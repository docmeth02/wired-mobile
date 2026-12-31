// The bouncer's side of the envelope and of the encrypted line, as in docs/phone.md, `Envelope.swift` and `LineKeys.swift`.

const { subtle } = crypto;
const curve = { name: "ECDH", namedCurve: "P-256" };
const [keyLength, nonceLength] = [65, 12];
const encoder = new TextEncoder(), decoder = new TextDecoder();

export const base64URL = data => Buffer.from(data).toString("base64url");
export const deviceOf = async token => base64URL(await subtle.digest("SHA-256", Buffer.from(token, "base64url")));

/// The lasting keys of a bouncer.
export async function makeKeys() {
	const [fixed, signing] = await Promise.all([subtle.generateKey(curve, false, ["deriveBits"]), subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])]);

	return { fixed, key: base64URL(await subtle.exportKey("raw", fixed.publicKey)), signingKey: base64URL(await subtle.exportKey("raw", signing.publicKey)) };
}

const agree = async (own, other) => new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: await subtle.importKey("raw", other, curve, false, []) }, own.privateKey, 256));

async function derive(secret, salt, purpose, use) {
	const material = await subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);

	return subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: encoder.encode(`wired-mobile ${purpose}`) }, material, { name: "AES-GCM", length: 256 }, false, [use]);
}

/// Answers one request in an envelope with what `answer(request)` returns.
export async function answerEnvelope(keys, data, answer) {
	const [sender, nonce, sealed] = [data.subarray(0, keyLength), data.subarray(keyLength, keyLength + nonceLength), data.subarray(keyLength + nonceLength)];
	const secret = await agree(keys.fixed, sender);
	const request = JSON.parse(decoder.decode(await subtle.decrypt({ name: "AES-GCM", iv: nonce }, await derive(secret, sender, "request", "decrypt"), sealed)));
	const iv = crypto.getRandomValues(new Uint8Array(nonceLength));
	const result = await subtle.encrypt({ name: "AES-GCM", iv }, await derive(secret, sender, "answer", "encrypt"), encoder.encode(JSON.stringify(await answer(request))));

	return Buffer.concat([iv, Buffer.from(result)]);
}

const nonceOf = count => {
	const iv = new Uint8Array(nonceLength);

	new DataView(iv.buffer).setBigUint64(4, count);

	return { name: "AES-GCM", iv };
};

/// The real one writes the fields of an object in any order, and in another one after each start.
const mixed = (_, value) => value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(() => Math.random() - 0.5)) : value;

/// One phone on one way. `wire` has `send` and `close`. `tokenOf(device)` returns nothing for a phone that is not paired.
export class PhoneLine {
	sent = 0n;
	received = 0n;
	work = Promise.resolve();

	constructor(keys, wire, { tokenOf, opened, message }) {
		Object.assign(this, { keys, wire, tokenOf, opened, message });
	}

	/// One after the other, as each has its number.
	receive(data) {
		this.work = this.work.then(() => this.up ? this.open(data) : this.greet(data)).catch(error => {
			this.failure = error;
			this.wire.close();
		});

		return this.work;
	}

	async greet(data) {
		const [sender, nonce, sealed] = [data.subarray(0, keyLength), data.subarray(keyLength, keyLength + nonceLength), data.subarray(keyLength + nonceLength)];
		const fixed = await agree(this.keys.fixed, sender);
		const hello = JSON.parse(decoder.decode(await subtle.decrypt({ name: "AES-GCM", iv: nonce }, await derive(fixed, sender, "hello", "decrypt"), sealed)));
		const token = this.tokenOf(hello.device);

		if (!token) {
			this.wire.close();

			return;
		}

		const own = await subtle.generateKey(curve, false, ["deriveBits"]);
		const answer = Buffer.from(await subtle.exportKey("raw", own.publicKey));
		const secret = Buffer.concat([await agree(own, sender), fixed, Buffer.from(token, "base64url")]);
		const salt = Buffer.concat([sender, answer]);

		[this.up, this.down] = [await derive(secret, salt, "up", "decrypt"), await derive(secret, salt, "down", "encrypt")];
		Object.assign(this, { device: hello.device, versions: hello.versions });
		this.wire.send(answer);
		this.opened(this);
	}

	async open(data) {
		const iv = nonceOf(this.received);

		this.received += 1n;
		await this.message(this, JSON.parse(decoder.decode(await subtle.decrypt(iv, this.up, data))));
	}

	send(message) {
		const iv = nonceOf(this.sent);

		this.sent += 1n;
		// Now, as what is in it can change before its turn.
		const text = JSON.stringify(message, mixed);

		this.sending = (this.sending ?? Promise.resolve()).then(async () => this.wire.send(Buffer.from(await subtle.encrypt(iv, this.down, encoder.encode(text)))));
	}
}
