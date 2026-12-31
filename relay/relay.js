// Brings phones and their bouncer together. Both connect to it, and it passes on what it can't read.
//
//   /bouncer/<key>  The bouncer with this public key. It proves that by signing the first message, and hears "ready".
//   /phone/<key>/<pass>  A paired phone that looks for it.
//   /phone/<key>    A stranger, such as a phone that is about to be paired.
//
// The bouncer says which passes are good, so that strangers can't take the places of its phones. See "At the relay" in docs/phone.md.
// Phones only see their own messages. For the bouncer, each one begins with the number of the phone, four bytes. Without
// anything after it, it means that the phone has gone, or that it shall go.

import { DurableObject } from "cloudflare:workers";

/// A point on the curve P-256 without compression, 65 bytes in Base64URL.
const path = /^\/(?:(bouncer)\/([\w-]{87})|(phone)\/([\w-]{87})(?:\/([\w-]{22}))?)$/;
const purpose = new TextEncoder().encode("wired-relay ");
const numberLength = 4;
/// With the number of the phone, this must fit into what the bouncer takes, see `RelayWay.swift`. A larger one would end its connection.
const maximumMessage = 4 * 1024 * 1024 + 60 * 1024;
/// Only for a bouncer that has never named passes.
const maximumPhones = 32;
const unproven = { places: 4, placesOfNetwork: 2 };
const signatureLength = 64;
const maximumPasses = 64;
const maximumConnectionsOfPass = 6;
/// Enough for pairing, and to hear that a phone was removed.
const strangers = { places: 4, placesOfNetwork: 2, time: 60_000, messages: 20, bytes: 64 * 1024 };
/// What each side may send within a window, so that nobody can use up the relay for all.
const window = 10_000;
const limits = {
	phone: { messages: 200, bytes: 20 * 1024 * 1024 },
	bouncer: { messages: 5_000, bytes: 200 * 1024 * 1024 },
};

/// Why a connection ends, for the page and the bouncer.
const codes = { dismissed: 4400, unproven: 4401, away: 4404, late: 4408, replaced: 4409, tooMuch: 4429 };

function parse(request) {
	const [, bouncer, itsKey, phone, key, pass] = path.exec(new URL(request.url).pathname) ?? [];

	return { role: bouncer ?? phone, key: itsKey ?? key, pass };
}

/// Whoever has an address of IPv6 has a whole network of them, whose first half is the same.
function network(request) {
	const address = request.headers.get("CF-Connecting-IP") ?? "";

	if (!address.includes(":")) return address;

	const [start, end] = address.split("::").map(part => part.split(":").filter(Boolean));
	const zeros = end ? Array(Math.max(8 - start.length - end.length, 0)).fill("0") : [];

	return [...start, ...zeros, ...end ?? []].slice(0, 4).join(":");
}

/// A page only hears why it was refused if the connection was open.
function refusal(code, reason) {
	const [client, server] = Object.values(new WebSocketPair());

	server.accept();
	server.close(code, reason);

	return new Response(null, { status: 101, webSocket: client });
}

async function hashOf(pass) {
	const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pass));

	return new Uint8Array(hash).toBase64({ alphabet: "base64url", omitPadding: true });
}

export default {
	async fetch(request, environment) {
		const { key } = parse(request);

		if (!key) {
			return new Response("This is the relay of Wired Classic for phones.\n", { status: 404 });
		}

		if (request.headers.get("Upgrade") !== "websocket") {
			return new Response("Only WebSockets.\n", { status: 426, headers: { Upgrade: "websocket" } });
		}

		// Before a meeting is opened, as anybody can make up keys. Whole mobile networks can share one address, so there is more room for all
		// together than for those who look for the same bouncer.
		const from = network(request);
		const answers = await Promise.all([
			environment.CONNECTIONS_OF_NETWORK.limit({ key: from }),
			environment.CONNECTIONS_TO_BOUNCER.limit({ key: `${from} ${key}` }),
		]);

		if (!answers.every(({ success }) => success)) {
			return refusal(codes.tooMuch, "too many connections");
		}

		return environment.MEETINGS.get(environment.MEETINGS.idFromName(key)).fetch(request);
	},
};

/// One for each bouncer. It sleeps while nothing is said, and the connections stay. What it has to know then is attached to them.
export class Meeting extends DurableObject {
	/// What each phone and the bouncer have sent lately. Only for the limits, so it may be forgotten when it sleeps.
	sent = new Map();

	constructor(context, environment) {
		super(context, environment);
		context.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
	}

	async fetch(request) {
		const { role, key, pass } = parse(request);
		const [client, server] = Object.values(new WebSocketPair());

		if (role === "bouncer") {
			this.receiveBouncer(server, key, network(request));
		} else {
			await this.receivePhone(server, pass, network(request));
		}

		return new Response(null, { status: 101, webSocket: client });
	}

	receiveBouncer(socket, key, network) {
		const challenge = crypto.getRandomValues(new Uint8Array(32));

		this.makeRoomForStranger(this.bouncers("unproven"), network, unproven);
		this.ctx.acceptWebSocket(socket, ["bouncer"]);
		socket.serializeAttachment({ role: "unproven", key, challenge, network, since: Date.now() });
		socket.send(challenge);
	}

	async receivePhone(socket, pass, network) {
		const refuse = (code, reason) => {
			socket.accept();
			socket.close(code, reason);
		};
		const hash = pass && await hashOf(pass);
		// Nothing may wait after this, as the bouncer could take a pass back meanwhile.
		const passes = await this.ctx.storage.get("passes");
		const isKnown = passes?.includes(hash);

		if (!this.bouncer()) return refuse(codes.away, "the bouncer is not here");
		if (!passes && this.open("phone").length >= maximumPhones) return refuse(codes.tooMuch, "too many phones");

		if (isKnown) {
			this.makeRoom(this.open(`pass ${hash}`), maximumConnectionsOfPass);
		} else if (passes) {
			this.makeRoomForStranger(this.open("stranger"), network, strangers);
		}

		const [number] = crypto.getRandomValues(new Uint32Array(1));
		const kind = isKnown ? [`pass ${hash}`] : passes ? ["stranger"] : [];

		this.ctx.acceptWebSocket(socket, ["phone", `phone ${number}`, ...kind]);
		socket.serializeAttachment({ role: "phone", number, since: Date.now(), ...isKnown && { hash }, ...passes && !isKnown && { network, messages: 0 } });
	}

	open(tag) {
		return this.ctx.getWebSockets(tag).filter(socket => socket.readyState === WebSocket.OPEN);
	}

	/// The oldest ones leave for a new one.
	makeRoom(sockets, places) {
		const present = sockets.sort((one, other) => one.deserializeAttachment().since - other.deserializeAttachment().since);

		present.slice(0, Math.max(present.length - places + 1, 0)).forEach(socket => socket.close(codes.replaced, "a newer one has come"));
	}

	/// Those of the same network leave first, so that one alone can't send away somebody else who is just arriving.
	makeRoomForStranger(sockets, network, { places, placesOfNetwork }) {
		this.makeRoom(sockets.filter(socket => socket.deserializeAttachment().network === network), placesOfNetwork);
		this.makeRoom(sockets.filter(socket => socket.readyState === WebSocket.OPEN), places);
	}

	/// The open connections that say they are the bouncer, and have proven it or not.
	bouncers(role) {
		return this.open("bouncer").filter(socket => socket.deserializeAttachment().role === role);
	}

	bouncer() {
		return this.bouncers("bouncer")[0];
	}

	async webSocketMessage(socket, message) {
		const { role, key, challenge } = socket.deserializeAttachment();

		// These only wait for their end. A late list of an old connection must not take the place of a newer one.
		if (role === "proving" || role === "replaced") return;

		if (role === "bouncer" && typeof message === "string") {
			await this.takePasses(socket, message);
		} else if (typeof message === "string" || message.byteLength > maximumMessage) {
			socket.close(codes.tooMuch, "unreadable");
		} else if (role === "unproven") {
			await this.prove(socket, key, challenge, message);
		} else if (role === "phone") {
			this.passToBouncer(socket, message);
		} else if (this.isTooMuch("bouncer", limits.bouncer, message)) {
			socket.close(codes.tooMuch, "too much");
		} else {
			this.passToPhone(message);
		}
	}

	async prove(socket, key, challenge, signature) {
		if (signature.byteLength !== signatureLength) {
			socket.close(codes.unproven, "wrong key");

			return;
		}

		// Each has only one try, and keeps nobody else from having one.
		socket.serializeAttachment({ role: "proving" });

		const algorithm = { name: "ECDSA", namedCurve: "P-256" };
		const isRight = await crypto.subtle.importKey("raw", Uint8Array.fromBase64(key, { alphabet: "base64url" }), algorithm, false, ["verify"])
			.then(key => crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, signature, new Uint8Array([...purpose, ...challenge])))
			.catch(() => false);

		if (!isRight) {
			socket.close(codes.unproven, "wrong key");

			return;
		}

		// It may have been sent away meanwhile, and must not take the place of one that is there.
		if (socket.readyState !== WebSocket.OPEN) return;

		const previous = this.bouncer();

		previous?.serializeAttachment({ role: "replaced" });
		previous?.close(codes.replaced, "it has connected again");
		// The phones belong to the connection before, and their requests are lost with it.
		this.dismissPhones();
		socket.serializeAttachment({ role: "bouncer" });
		socket.send("ready");
	}

	/// They stay when the bouncer goes, so that its phones are known as soon as it is back.
	async takePasses(socket, text) {
		let passes;

		try {
			({ passes } = JSON.parse(text));
		} catch {
			passes = undefined;
		}

		if (!Array.isArray(passes) || passes.length > maximumPasses || !passes.every(hash => typeof hash === "string" && /^[\w-]{43}$/.test(hash))) {
			socket.close(codes.tooMuch, "unreadable");

			return;
		}

		await this.ctx.storage.put("passes", passes);

		// Those who came before the first passes, too. They come back with their own.
		for (const phone of this.open("phone")) {
			const { hash, messages } = phone.deserializeAttachment();

			if (messages === undefined && !passes.includes(hash)) phone.close(codes.dismissed, "it is not known any more");
		}
	}

	/// Whether the time of a stranger is over. Only strangers have a number of messages.
	isLate({ since, messages }) {
		return messages !== undefined && Date.now() - since > strangers.time;
	}

	isTooMuch(sender, limit, message) {
		const now = Date.now();
		let sent = this.sent.get(sender);

		if (!sent || now - sent.since > window) {
			this.sent.forEach((other, name) => { if (now - other.since > window) this.sent.delete(name); });
			sent = { since: now, messages: 0, bytes: 0 };
			this.sent.set(sender, sent);
		}

		sent.messages += 1;
		sent.bytes += message.byteLength;

		return sent.messages > limit.messages || sent.bytes > limit.bytes;
	}

	passToBouncer(socket, message) {
		const attachment = socket.deserializeAttachment(), { number, hash, since, messages } = attachment;

		if (messages !== undefined) {
			if (this.isLate({ since, messages })) return socket.close(codes.late, "the time is over");
			if (messages >= strangers.messages || message.byteLength > strangers.bytes) return socket.close(codes.tooMuch, "too much");

			socket.serializeAttachment({ ...attachment, messages: messages + 1 });
		}

		// All connections of a phone count together, so a new one doesn't begin anew.
		if (this.isTooMuch(hash ?? number, limits.phone, message)) return socket.close(codes.tooMuch, "too much");

		const bouncer = this.bouncer();

		if (!bouncer) {
			socket.close(codes.away, "the bouncer is not here");

			return;
		}

		const whole = new Uint8Array(numberLength + message.byteLength);
		new DataView(whole.buffer).setUint32(0, number);
		whole.set(new Uint8Array(message), numberLength);
		bouncer.send(whole);
	}

	passToPhone(message) {
		if (message.byteLength < numberLength) return;

		const [phone] = this.ctx.getWebSockets(`phone ${new DataView(message).getUint32(0)}`);

		if (message.byteLength === numberLength) {
			phone?.close(codes.dismissed, "unreadable");
		} else if (phone && this.isLate(phone.deserializeAttachment())) {
			phone.close(codes.late, "the time is over");
		} else {
			phone?.send(message.slice(numberLength));
		}
	}

	dismissPhones() {
		this.ctx.getWebSockets("phone").forEach(phone => phone.close(codes.away, "the bouncer has gone"));
	}

	webSocketClose(socket) {
		this.leave(socket);
	}

	webSocketError(socket) {
		this.leave(socket);
	}

	leave(socket) {
		const { role, number } = socket.deserializeAttachment();

		if (role === "phone") {
			const gone = new Uint8Array(numberLength);

			new DataView(gone.buffer).setUint32(0, number);
			this.bouncer()?.send(gone);
		} else if (role === "bouncer" && !this.bouncer()) {
			this.dismissPhones();
		}
	}
}
