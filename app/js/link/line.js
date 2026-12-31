// One way to the bouncer that is open, with keys of its own. See `Line.swift` for the other side.

import { curve, deriveKey, nonceLength } from "./bouncer.js";
import { base64URL, bytes, decode, join } from "./bytes.js";

const keyLength = 65;
/// The versions of docs/phone.md that this app knows.
export const versions = [1];

/// Encrypts one direction. The number of the message is the nonce, so none can be left out, repeated or moved.
class Cipher {
	count = 0n;

	constructor(key) {
		this.key = key;
	}

	next() {
		const iv = new Uint8Array(nonceLength);

		new DataView(iv.buffer).setBigUint64(4, this.count);
		this.count += 1n;

		return { name: "AES-GCM", iv };
	}

	seal(data) {
		return crypto.subtle.encrypt(this.next(), this.key, data);
	}

	open(data) {
		return crypto.subtle.decrypt(this.next(), this.key, data);
	}
}

/// Does one thing after the other, as encryption takes a different time for each message. The first failure ends it.
class Queue {
	last = Promise.resolve();

	constructor(failed) {
		this.failed = failed;
	}

	add(work) {
		this.last = this.last.then(work);
		this.last.catch(this.failed);
	}
}

/// `wire` has `send(bytes)`, `sent()`, which returns when all of that has left the phone, and `close()`. It calls `received(bytes)` and
/// `closed(reason)`.
export class Line {
	/// When the question went out whether it is still there, as long as there is no answer. Behind a picture, that can be seconds after
	/// `waitsSince`, when it was put in line.
	askedAt = undefined;
	waitsSince = undefined;
	lastPing = 0;
	/// How long the last answer took, in milliseconds.
	delay = undefined;

	constructor(name, wire, bouncer, handlers) {
		Object.assign(this, { name, wire, bouncer, handlers });
		this.sending = new Queue(error => this.end(error.message));
		this.receiving = new Queue(error => this.end(error.message));
		wire.received = data => this.receiving.add(() => this.receive(data));
		// After what has arrived before, as the last message can say why.
		wire.closed = reason => this.receiving.add(() => this.end(reason));
	}

	async greet() {
		this.own = await crypto.subtle.generateKey(curve, false, ["deriveBits"]);
		this.sender = await crypto.subtle.exportKey("raw", this.own.publicKey);
		this.fixed = await this.agree(decode(this.bouncer.key));

		const material = await crypto.subtle.importKey("raw", this.fixed, "HKDF", false, ["deriveKey"]);
		const key = await deriveKey(material, this.sender, "hello", "encrypt");
		const device = base64URL(await crypto.subtle.digest("SHA-256", decode(this.bouncer.token)));
		const nonce = crypto.getRandomValues(new Uint8Array(nonceLength));
		const hello = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, bytes(JSON.stringify({ device, versions })));

		this.wire.send(join(this.sender, nonce, hello));
	}

	async agree(key) {
		const receiver = await crypto.subtle.importKey("raw", key, curve, false, []);

		return crypto.subtle.deriveBits({ name: "ECDH", public: receiver }, this.own.privateKey, 256);
	}

	async receive(data) {
		if (this.down) {
			const message = JSON.parse(new TextDecoder().decode(await this.down.open(data)));

			// It may have ended meanwhile. What is dropped here comes again on another way.
			if (!this.hasEnded) {
				this.handlers.received(this, message);
			}

			return;
		}

		if (data.byteLength !== keyLength) {
			throw new Error("This is not the key of a bouncer.");
		}

		const material = await crypto.subtle.importKey("raw", join(await this.agree(data), this.fixed, decode(this.bouncer.token)), "HKDF", false, ["deriveKey"]);
		const salt = join(this.sender, data);

		this.up = new Cipher(await deriveKey(material, salt, "up", "encrypt"));
		this.down = new Cipher(await deriveKey(material, salt, "down", "decrypt"));
	}

	/// Returns when it was given to the wire, or never if the line ends before.
	send(message) {
		return new Promise(resolve => this.sending.add(async () => {
			const sealed = await this.up.seal(bytes(JSON.stringify(message)));

			if (!this.hasEnded) {
				this.wire.send(new Uint8Array(sealed));
				resolve();
			}
		}));
	}

	/// Asks whether the bouncer still answers, and returns when the question has left the phone. With the number, the bouncer knows that this
	/// way is used, whatever has arrived in which order.
	async ping(number) {
		this.lastPing = performance.now();
		this.waitsSince ??= this.lastPing;
		await this.send({ kind: "ping", number });
		await this.wire.sent();

		if (this.waitsSince !== undefined) {
			this.askedAt ??= performance.now();
		}
	}

	/// Other messages don't count as an answer, as only one direction may be dead.
	pong() {
		if (this.waitsSince !== undefined) {
			this.delay = Math.round(performance.now() - (this.askedAt ?? this.waitsSince));
			this.forgetQuestion();
		}
	}

	forgetQuestion() {
		this.askedAt = this.waitsSince = undefined;
	}

	/// How long there has been no answer to a question that has gone out.
	get silence() {
		return this.askedAt === undefined ? 0 : performance.now() - this.askedAt;
	}

	/// How long a question can't even go out.
	get jam() {
		return this.waitsSince === undefined || this.askedAt !== undefined ? 0 : performance.now() - this.waitsSince;
	}

	end(reason) {
		if (this.hasEnded) return;

		this.hasEnded = true;
		this.wire.close();
		this.handlers.ended(this, reason);
	}
}
