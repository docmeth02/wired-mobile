// Reaches the bouncer through the relay of our own. One connection carries all requests of a page to one computer.

import { drained } from "./drained.js";

const numberLength = 4;
/// A connection that was not used for longer may have died without a word, for example while the phone slept.
const trustedFor = 5_000;
const probeTime = 3_000;
const openTime = 8_000;
/// All requests are small. The bouncer needs a few seconds for "connect".
const answerTime = 15_000;
/// The relay ends a connection with this code when too much has come from this phone, and wants to be left alone for a while.
const tooMuch = 4429;
const restTime = 60_000;

/// The open connection to each computer, or the one that is being opened, by the relay and the computer.
const connections = new Map();
/// Until when each relay wants to be left alone.
const rests = new Map();

/// Without a pass, the relay takes the phone for a stranger, who can only pair or hear that it was removed.
const addressOf = ({ relay, signingKey, pass }) => new URL(`phone/${signingKey}${pass ? `/${pass}` : ""}`, relay).href;

function openSocket(address) {
	const { origin } = new URL(address);

	if (Date.now() < (rests.get(origin) ?? 0)) {
		throw new Error("The relay wants to be left alone for a minute.");
	}

	const socket = new WebSocket(address);

	socket.binaryType = "arraybuffer";
	socket.addEventListener("close", ({ code }) => {
		if (code === tooMuch) rests.set(origin, Date.now() + restTime);
	});

	return socket;
}

/// The connection was cut, so the bouncer may have done what was asked without an answer.
export class RelayEnded extends Error {}

class Connection {
	hasEnded = false;
	/// Who waits for which answer.
	waiting = new Map();
	last = 0;
	lastUse = 0;

	constructor(address) {
		this.address = address;
		this.socket = openSocket(address);
		this.opened = new Promise((resolve, reject) => {
			const timer = setTimeout(() => this.end(new Error("The relay does not answer.")), openTime);

			this.socket.onopen = () => {
				clearTimeout(timer);
				this.lastUse = Date.now();
				resolve(this);
			};
			this.fail = reject;
		});
		// Whoever waits for it gets the error.
		this.opened.catch(() => {});
		this.socket.onclose = ({ code, reason }) => this.end(new RelayEnded(`The relay has ended the connection: ${code} ${reason}`));
		this.socket.onmessage = ({ data }) => this.receive(data);
	}

	receive(data) {
		this.lastUse = Date.now();

		if (typeof data === "string") {
			this.alive();
		} else {
			const number = new DataView(data).getUint32(0);

			this.waiting.get(number)?.resolve(new Uint8Array(data, numberLength));
			this.waiting.delete(number);
		}
	}

	end(error) {
		this.hasEnded = true;
		this.fail(error);
		this.waiting.forEach(({ reject }) => reject(error));
		this.waiting.clear();
		this.socket.close();
	}

	alive() {}

	/// Whether an answer still comes. It costs the relay nothing. All who ask at the same time get the same answer.
	async isAlive() {
		if (Date.now() - this.lastUse < trustedFor) return true;

		this.probe ??= new Promise(resolve => {
			this.alive = () => resolve(true);
			setTimeout(resolve, probeTime, false);
			this.socket.send("ping");
		}).finally(() => { this.probe = undefined; });

		return this.probe;
	}

	exchange(request) {
		const number = this.last += 1;
		const message = new Uint8Array(numberLength + request.byteLength);

		new DataView(message.buffer).setUint32(0, number);
		message.set(request, numberLength);

		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.waiting.delete(number);
				reject(new Error("The bouncer does not answer."));
			}, answerTime);

			this.waiting.set(number, {
				resolve: answer => { clearTimeout(timer); resolve(answer); },
				reject: error => { clearTimeout(timer); reject(error); },
			});
			this.socket.send(message);
		});
	}
}

/// A wire for `Line`: a connection of its own, on which each message has the number 0.
export async function openRelayWire(bouncer) {
	const socket = openSocket(addressOf(bouncer));
	const wire = {
		send: data => {
			const message = new Uint8Array(numberLength + data.byteLength);

			message.set(data, numberLength);
			socket.send(message);
		},
		sent: () => drained(socket),
		close: () => socket.close(),
	};

	socket.onmessage = ({ data }) => wire.received(new Uint8Array(data, numberLength));

	return new Promise((resolve, reject) => {
		// Without a network, it could try for minutes, beside the next ones.
		const timer = setTimeout(() => socket.close(), openTime);

		socket.onopen = () => {
			clearTimeout(timer);
			resolve(wire);
		};
		socket.onclose = ({ code, reason }) => {
			clearTimeout(timer);

			const text = `the relay has ended the connection: ${code} ${reason}`;

			reject(new Error(text));
			wire.closed?.(text);
		};
	});
}

/// An open connection that answers, a new one if necessary.
export async function openRelay(bouncer) {
	const address = addressOf(bouncer);
	const name = addressOf({ ...bouncer, pass: undefined });
	const known = connections.get(name);

	// The computer has given this phone a pass since.
	if (known && known.address !== address) {
		known.end(new Error("This address is not used any more."));
	}

	if (known) {
		await known.opened.catch(() => {});

		if (!known.hasEnded && !await known.isAlive()) {
			known.end(new Error("The relay does not answer any more."));
		}
	}

	// Somebody else may have opened another one in the meantime.
	if (connections.get(name)?.hasEnded ?? true) {
		connections.set(name, new Connection(address));
	}

	return connections.get(name).opened;
}
