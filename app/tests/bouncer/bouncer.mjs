// A bouncer that only pretends to be connected to servers. It speaks docs/phone.md over the relay's way, and does on demand what a real
// one hardly ever does: it loses answers, forgets everything, or can't be reached.

import { AdminLock, adminQuestions, lockedTasks } from "./admin.mjs";
import { readFileSync } from "node:fs";
import { answerEnvelope, base64URL, deviceOf, makeKeys, PhoneLine } from "./line.mjs";
import { startServer } from "./server.mjs";

const lineNumber = 0;
const keptEvents = 5_000;
const partSize = 192 * 1024;
const strangers = { messages: 20, bytes: 64 * 1024 };
/// What the reference server allows in a minute, and what it counts together. More is refused until the minute is over.
const minute = 60;
const limits = [
	{ tasks: ["history", "topics", "replies"], count: 60 }, { tasks: ["picture"], count: 120 }, { tasks: ["read"], count: 120 }, { tasks: ["reply", "beginTopic"], count: 10 },
	{ tasks: ["edit", "delete"], count: 30 }, { tasks: ["react"], count: 30 },
];
/// Which feature of the server each needs.
const needs = { history: "history", topics: "boards", replies: "boards", reply: "boards", beginTopic: "boards", edit: "changes", delete: "changes", react: "reactions", upload: "pictures", picture: "pictures" };
/// What has to be a whole number, if it is there.
const numbers = ["before", "limit", "upTo", "entry", "topic", "board", "answering", "offset", "length", "size", "total"];

/// Their answers are not remembered either, as it is the same if they come twice.
const markers = ["read", "readMessages"];
/// These change nothing, so they are answered anew each time.
const questions = [...adminQuestions, "ways", "history", "topics", "replies", "picture", "icon", "devices", "stored", "seen", "subscribe", "notifications"];

const isUnread = ({ isOwn, kind }) => !isOwn && ["said", "action"].includes(kind);

export class AskProblem extends Error {
	constructor(code, more = {}) {
		super(code);
		this.answer = { code, ...more };
	}
}

/// `servers` are made with `harbor.mjs`. `now()` is the time of the page in seconds. `replaced` is for `startServer`. `beside`
/// is another bouncer, at whose relay this one is as well, and which has to be closed after it.
export async function startBouncer({ name = "Mac mini", servers, now, replaced, beside }) {
	const bouncer = new Bouncer(name, servers, now, await makeKeys());

	if (beside) {
		beside.server.others.set(bouncer.keys.signingKey, (wire, pass) => bouncer.connect(wire, pass));
		bouncer.server = { ...beside.server, close: () => {} };

		return bouncer;
	}

	bouncer.server = await startServer({ replaced, connected: (wire, pass) => bouncer.connect(wire, pass) });

	return bouncer;
}

class Bouncer {
	epoch = crypto.randomUUID();
	number = 0;
	events = [];
	/// By the hash of the token.
	devices = new Map();
	secrets = new Map();
	wires = new Set();
	lines = new Set();
	answers = new Map();
	/// The number of the last message. They begin at the time and only rise, so that an old one never means a new message.
	mail;
	/// So many answers to a pairing get lost, with the connection.
	lostPairings = 0;
	messages = [];
	/// Private chats by identifier, and their lines, which have the same numbers as messages.
	chats = new Map();
	chatLines = [];
	readMessages = {};
	uploads = new Map();
	versions = [1];
	/// Requests of phones that get no answer, by their kind.
	unanswered = new Set();
	/// The same for what is asked on a line, by `do`.
	hung = new Set();

	// MARK: What tests change and look at

	isReachable = true;
	/// The relay has had enough of the phone.
	isTooMuch = false;
	/// Who has come to the relay, in order.
	visits = [];
	/// The kinds of all single requests, in order.
	requests = [];
	/// For the direct way: gets the offer of a phone and returns the answer.
	introduce = undefined;
	/// So many answers get lost, with the connection, after the thing was done.
	lostAnswers = 0;
	/// Whether answers wait until `releaseAnswers`, also those that are asked for again.
	holdsAnswers = false;
	held = [];
	/// Whether it begins anew at that moment.
	forgetsWithAnswer = false;
	/// When each of the limits was used, by server.
	uses = new Map();
	/// What was refused as it was too much, by `do`.
	refusals = [];
	/// What it can't do, by `do`.
	broken = new Set();
	/// The bodies of all that was done, in order, and of all that was asked.
	done = [];
	asked = [];
	/// The parts that have gone out and come in, to see that none is too large.
	partSizes = [];

	constructor(name, servers, now, keys) {
		Object.assign(this, { name, now, keys, mail: Math.round(now() * 1000) });
		this.servers = new Map(servers.map(server => [server.id, server]));
		/// What the phone wants to be notified of.
		this.choice = { off: [], minutes: 1 };
		/// The avatars that the phone has sent.
		this.ownIcons = [];
	}

	get address() {
		return this.server.address;
	}

	/// The content of a new code.
	code() {
		const secret = base64URL(crypto.getRandomValues(new Uint8Array(16)));

		this.secrets.set(secret, false);

		return `${this.address}#1~${secret}~${this.keys.key}~${this.keys.signingKey}~${this.server.relay}`;
	}

	cut() {
		this.wires.forEach(wire => wire.close());
	}

	setReachable(isReachable) {
		this.isReachable = isReachable;

		if (!isReachable) this.cut();
	}

	/// As after a restart without its memory. The servers have kept what is theirs.
	forget() {
		Object.assign(this, { epoch: crypto.randomUUID(), number: 0, events: [], mail: Math.max(this.mail + 1, Math.round(this.now() * 1000)), messages: [], chats: new Map(), chatLines: [], readMessages: {} });
		this.devices.forEach(device => Object.assign(device, { start: this.mail, confirmed: this.mail, confirmedLines: this.mail }));
		this.servers.forEach(server => {
			server.knownPictures.clear();

			if (server.state.kind === "connected") server.connectAgain();
		});
		this.answers.clear();
		this.cut();
	}

	/// The same as a phone sees it that is faster than the servers: they are there again after `connectServers`.
	restart() {
		this.connecting = [...this.servers.values()].filter(({ state }) => state.kind === "connected");
		this.connecting.forEach(server => Object.assign(server, { state: { kind: "connecting" }, isLoaded: false }));
		this.forget();
	}

	connectServers() {
		this.connecting.forEach(server => this.setState(server, { kind: "connected" }));
	}

	releaseAnswers() {
		this.holdsAnswers = false;
		this.held.splice(0).forEach(send => send());
	}

	close() {
		return this.server.close();
	}

	// MARK: Connections

	/// What the relay does as well: without a good pass, only pairing is possible, and the news that a phone was removed.
	connect(wire, pass) {
		const isStranger = ![...this.devices.values()].some(device => device.pass === pass);
		let messages = 0;

		this.visits.push(isStranger ? "stranger" : "phone");

		if (!this.isReachable || this.isTooMuch) {
			wire.close(this.isTooMuch ? 4429 : 4404, "not now");

			return;
		}

		const line = this.addLine({ send: data => wire.send(Buffer.concat([Buffer.alloc(4), data])), close: () => wire.close() });

		this.wires.add(wire);
		wire.closed = () => {
			this.wires.delete(wire);
			this.lines.delete(line);
		};
		wire.received = async data => {
			messages += 1;

			if (isStranger && data !== "ping" && (messages > strangers.messages || data.byteLength > strangers.bytes)) {
				wire.close(4429, "too much");

				return;
			}

			if (data === "ping") {
				wire.send("pong");
			} else if (data.readUInt32BE(0) === lineNumber) {
				await line.receive(data.subarray(4));
			} else {
				wire.send(Buffer.concat([data.subarray(0, 4), await answerEnvelope(this.keys, data.subarray(4), request => this.answer(request))]));
			}
		};
	}

	/// `wire` has `send` and `close`. What arrives on it goes to `receive` of the result.
	addLine(wire) {
		return new PhoneLine(this.keys, wire, {
			tokenOf: device => this.devices.get(device)?.token,
			opened: line => {
				this.lines.add(line);

				const version = Math.max(...this.versions.filter(version => line.versions.includes(version)));

				if (version > 0) {
					line.send({ kind: "welcome", epoch: this.epoch, version, bouncer: { id: "computer", name: this.name }, device: this.devices.get(line.device).id });
				} else {
					line.send({ kind: "welcome", versions: this.versions });
					line.sending.then(() => line.wire.close());
				}
			},
			message: (line, message) => this.receive(line, message),
		});
	}

	/// Single requests.
	async answer({ kind, token, secret, attempt, name, offer }) {
		this.requests.push(kind);

		if (this.unanswered.has(kind)) return new Promise(() => {});

		if (kind === "pair") {
			const use = this.secrets.get(secret);

			// The same phone once more, which has not heard the answer.
			if (use?.attempt === attempt && attempt) return this.loses("lostPairings") ?? use.answer;
			if (use !== false) return { refusal: use ? "spentCode" : "wrongCode" };
			if (Buffer.from(attempt ?? "", "base64url").length !== 16) return { refusal: "failed" };

			const token = base64URL(crypto.getRandomValues(new Uint8Array(32)));

			const pass = base64URL(crypto.getRandomValues(new Uint8Array(16)));

			const answer = { token, signingKey: this.keys.signingKey, relay: this.server.relay, pass, bouncer: this.name };

			this.secrets.set(secret, { attempt, answer });
			this.devices.set(await deviceOf(token), { id: crypto.randomUUID(), token, pass, name, paired: this.now(), lastUse: this.now(), start: this.mail, confirmed: this.mail, confirmedLines: this.mail,
				admin: new AdminLock(this.now, () => this.address, (code, more) => { throw new AskProblem(code, more); }) });

			return this.loses("lostPairings") ?? answer;
		}

		if (!token || !this.devices.has(await deviceOf(token))) return { refusal: "unknownDevice" };

		if (kind === "ways") return { relay: this.server.relay, webRTC: this.introduce && "stun:127.0.0.1:9" };

		return kind === "connect" && this.introduce ? { answer: await this.introduce(offer) } : { refusal: "unknown" };
	}

	/// Cuts everything in place of an answer, as often as `name` says. Nobody waits for this then.
	loses(name) {
		if (!this[name]) return undefined;

		this[name] -= 1;
		this.cut();

		return new Promise(() => {});
	}

	receive(line, message) {
		switch (message.kind) {
		case "ping":
			line.send({ kind: "pong" });
			break;
		case "use":
			this.lines.forEach(other => { if (other.device === line.device) other.isUsed = other === line; });
			this.catchUp(line, message);
			break;
		case "ask": return this.ask(line, message);
		}
	}

	catchUp(line, { epoch, number }) {
		const first = this.events[0]?.number ?? this.number + 1;

		if (epoch !== this.epoch || number + 1 < first || number > this.number) {
			const { start, confirmed, confirmedLines } = this.devices.get(line.device);
			const chatLines = this.chatLines.filter(({ mail }) => mail > confirmedLines);

			line.send({ kind: "snapshot", number: this.number, body: {
				servers: [...this.servers.values()].map(server => server.full()), readMessages: this.readMessages, messages: this.messages.filter(({ mail }) => mail > (epoch === this.epoch ? confirmed : start)),
				chatLines, chats: [...this.chats.values()].filter(({ id, ended }) => !ended || chatLines.some(({ conversation }) => conversation === id)), admin: this.devices.get(line.device).admin.state,
			} });
		} else {
			this.events.filter(event => event.number > number).forEach(event => line.send(event));
			this.tellAdmin(line.device);
		}
	}

	/// As it is now, also for those who get it later.
	emit(change) {
		const body = JSON.parse(JSON.stringify(change));
		const event = { kind: "event", number: this.number += 1, body };

		this.events = [...this.events, event].slice(-keptEvents);
		this.lines.forEach(line => line.isUsed && line.send(event));
	}

	// MARK: Admin tasks

	/// Lets the phones do admin tasks, or not any more, as the command at the bouncer does.
	allowAdmin(isAllowed = true) {
		for (const [device, { admin }] of this.devices) {
			Object.assign(admin, { isAllowed, openUntil: 0 });
			this.tellAdmin(device);
		}
	}

	/// The protection of the phone, when there is only one.
	get adminLock() {
		return [...this.devices.values()][0].admin;
	}

	tellAdmin(device) {
		this.lines.forEach(line => line.isUsed && line.device === device && line.send({ kind: "admin", body: this.devices.get(device).admin.state }));
	}

	/// Returns nothing if it is another question.
	performAdmin(line, task, server, body) {
		const { admin } = this.devices.get(line.device);
		const refuse = (code, more) => { throw new AskProblem(code, more); };

		if (["unlock", "lock", "setProtection"].includes(task)) {
			try {
				if (task === "lock") admin.openUntil = 0;
				else admin[task](body);
			} finally {
				this.tellAdmin(line.device);
			}

			return {};
		}

		if (task === "challenge") return admin.challenge(body.purpose);
		if (![...adminQuestions, ...lockedTasks].includes(task)) return undefined;
		if (!admin.isAllowed) refuse("adminOff");
		if (server.state.kind !== "connected") refuse("notConnected");
		if (!server.desk) refuse("notPossible");
		if (lockedTasks.includes(task) && !admin.isOpen) refuse("locked");

		const emit = event => this.emit({ ...event, server: server.id });

		return server.desk.perform(server, task, body, { refuse, emit, changed: list => { emit({ event: "listChanged", list }); }, now: this.now() }) ?? {};
	}

	// MARK: Questions

	async ask(line, { id, body }) {
		this.asked.push(body);

		if (this.hung.has(body.do)) return;

		let answer = this.answers.get(id);

		if (!answer) {
			try {
				answer = { body: await this.perform(line, body) ?? {} };
			} catch (error) {
				if (!(error instanceof AskProblem)) throw error;

				answer = { error: error.answer };
			}

			if (!questions.includes(body.do)) {
				if (!markers.includes(body.do)) this.answers.set(id, answer);

				this.done.push(body);

				if (this.lostAnswers > 0 && !markers.includes(body.do)) {
					this.lostAnswers -= 1;

					if (this.forgetsWithAnswer) {
						this.forget();
					} else {
						line.wire.close();
					}

					return;
				}
			}
		}

		const send = () => line.send({ kind: "answer", id, ...answer });

		if (this.holdsAnswers && !questions.includes(body.do)) {
			this.held.push(send);
		} else {
			send();
		}
	}

	perform(line, { do: task, server: id, ...body }) {
		const server = this.servers.get(id);
		const emit = event => this.emit({ ...event, server: id });
		const { state } = server ?? {};

		if (id && !server) throw new AskProblem("notPossible");

		if (this.broken.has(task)) throw new AskProblem("failed");

		if (numbers.some(name => body[name] !== undefined && !(Number.isSafeInteger(body[name]) && body[name] >= 0))) throw new AskProblem("failed", { text: "The question can't be read." });

		if (server && ["say", "send", "history", "edit", "delete", "react", "topics", "replies", "reply", "beginTopic", "setTopic", "upload", "beginChat", "invite", "joinChat", "declineInvitation", "leaveChat"].includes(task) && state.kind !== "connected") throw new AskProblem("notConnected");

		if (needs[task] && !server.features.includes(needs[task])) throw new AskProblem("notPossible");

		this.count(server, task);

		const answer = this.performAdmin(line, task, server, body);

		if (answer) return answer;

		switch (task) {
		case "say": {
			if (body.text === "refuse this") throw new AskProblem("refused", { text: "You are too fast.", number: 541, retryAfter: 20 });

			const entry = server.add({ nick: server.ownNick, text: body.text, style: body.style, answered: body.answering, kind: body.isAction ? "action" : "said", pictures: this.picturesOf(server, body.pictures), date: this.now() });

			emit({ event: "said", entries: server.see([entry]) });

			return { entry: entry.id };
		}
		case "history": return server.history(body);
		case "edit": return this.changed(server, { changed: server.edit(body) });
		case "delete": return this.changed(server, server.delete(body));
		case "react": return this.changed(server, { changed: server.react({ ...body, nick: server.ownNick }) });
		case "setTopic":
			server.topic = { text: body.text, nick: server.ownNick, date: this.now() };
			server.add({ nick: server.ownNick, kind: "topic", text: body.text, date: this.now() });

			return emit({ event: "topic", topic: server.topic });
		case "read":
			if (body.place === "chat") {
				// More can have come since the phone has said it.
				const rest = body.upTo === undefined ? [] : server.entries.filter(entry => isUnread(entry) && entry.id > body.upTo);

				if (rest.length < server.unread.count) this.countUnread(server, { count: rest.length, first: rest[0]?.id });
			}

			// For phones, it is read all the same. Only the server doesn't hear of it.
			if (state.kind !== "connected") throw new AskProblem("notConnected");

			server.heard.push(body);

			if (body.place === "chat") return undefined;

			server.readTopic(body);

			return emit({ event: "boards", boards: server.boards });
		case "send": {
			if (body.chat) {
				if (!this.openChat(body.chat)) throw new AskProblem("notPossible");

				return this.chatLine(server, body.chat, this.ownPerson(server), { kind: body.isAction ? "action" : "said", text: body.text, style: body.style, pictures: this.picturesOf(server, body.pictures), isOwn: true });
			}

			// The user can be there several times as well.
			const members = server.people.filter(person => server.conversationOf(person) === body.conversation && person.id !== server.user);
			const person = (body.conversation === undefined ? server.people : members).find(({ id }) => id === body.person) ?? members.find(({ isIdle }) => !isIdle) ?? members[0];

			if (!person) throw new AskProblem("personIsGone");

			return this.message(server, person, { text: body.text, style: body.style, pictures: this.picturesOf(server, body.pictures), isOwn: true });
		}
		case "readMessages":
			if (!(body.upTo > (this.readMessages[body.conversation] ?? 0)) || ![...this.messages, ...this.chatLines].some(({ conversation, mail }) => conversation === body.conversation && mail >= body.upTo)) return undefined;

			this.readMessages[body.conversation] = body.upTo;

			// The bouncer doesn't say the server, as the conversation can only be on one.
			return this.emit({ event: "messagesRead", conversation: body.conversation, upTo: body.upTo });
		case "stored":
			if (body.upTo <= this.mail) Object.assign(this.devices.get(line.device), { confirmed: body.upTo }, body.withChats && { confirmedLines: body.upTo });

			return undefined;
		case "beginChat": {
			const people = server.people.filter(({ id }) => body.people.includes(id));

			if (!people.length) throw new AskProblem("personIsGone");

			return { chat: this.beginChat(server, []).id };
		}
		case "invite":
			if (!this.openChat(body.chat)) throw new AskProblem("notPossible");

			return undefined;
		case "joinChat":
		case "declineInvitation": {
			const invitation = server.invitations.find(({ id }) => id === body.invitation);

			if (!invitation) throw new AskProblem("notPossible");

			this.invitations(server, server.invitations.filter(other => other !== invitation));

			if (task === "joinChat") this.beginChat(server, [server.people.find(({ id }) => id === invitation.person.id)], invitation.id);

			return undefined;
		}
		case "leaveChat": return this.endChat(server, body.chat, "left");
		case "topics": return server.topicsOf(body);
		case "replies": return server.repliesTo(body);
		case "beginTopic": return server.beginTopic({ ...body, nick: server.ownNick, date: this.now(), pictures: this.picturesOf(server, body.pictures) }, emit);
		case "reply": return server.reply({ ...body, nick: server.ownNick, date: this.now(), pictures: this.picturesOf(server, body.pictures) }, emit);
		case "upload": return this.upload(server, body);
		case "picture":
			// The server gives nothing without the right size, and the bouncer only knows that of what it has seen.
			if (!server.knownPictures.has(body.id) && body.size !== server.pictures.get(body.id)?.size) throw new AskProblem("notPossible");

			return this.part(server.files.get(body.id), body.offset ?? 0, body.length ?? partSize);
		case "setIcon": {
			const icon = body.data && `own-${this.ownIcons.push(body.data) - 1}`;

			for (const each of this.servers.values()) {
				if (each.people.some(({ id }) => id === each.user)) this.changeOwn(each, { icon });
			}

			return undefined;
		}
		case "icon":
			if (body.icon.startsWith("own-")) return { data: this.ownIcons[Number(body.icon.slice(4))], format: "png" };

			return { data: readFileSync(new URL(`../pictures/${body.icon}.png`, import.meta.url)).toString("base64"), format: "png" };
		case "setNick": return this.changeOwn(server, { nick: body.text });
		case "setStatus": return this.changeOwn(server, { status: body.text });
		case "acceptCertificate":
			if (body.fingerprint !== state.fingerprint) throw new AskProblem("notPossible");

			return this.setState(server, { kind: "connected" });
		case "changeServer":
			if (body.address !== undefined && body.address !== server.address && body.password === undefined) throw new AskProblem("needsPassword");

			Object.assign(server, body);

			return this.emit({ event: "server", server: server.description() });
		case "connect": return this.setState(server, { kind: "connected" });
		case "disconnect": return this.setState(server, { kind: "off" });
		case "removeServer":
			this.servers.delete(id);

			return emit({ event: "serverRemoved" });
		case "addServer": {
			const added = this.makeServer(body);

			this.servers.set(added.id, added);
			this.emit({ event: "server", server: added.description() });

			return { server: added.id };
		}
		case "devices": return { devices: this.listDevices(line) };
		case "removeDevice": {
			const [hash] = [...this.devices].find(([, device]) => device.id === body.id);

			this.devices.delete(hash);
			this.emit({ event: "devices", devices: this.listDevices() });
			this.lines.forEach(other => other.device === hash && setTimeout(() => other.wire.close(), 100));

			return undefined;
		}
		case "rename":
			this.name = body.name;

			return this.emit({ event: "bouncer", name: body.name });
		case "subscribe":
			this.subscription = body;

			return undefined;
		case "seen": return undefined;
		case "notifications": return this.choice;
		case "setNotifications":
			this.choice = body;

			return undefined;
		default: throw new AskProblem("unknown");
		}
	}

	listDevices = line => [...this.devices].map(([hash, { id, name, paired, lastUse }]) => ({ id, name, paired, lastUse, isThis: line && hash === line.device }));

	/// Of what happens on boards, phones hear nothing.
	changed(server, { changed = [], removed = [] }) {
		if (server.entries.includes(changed[0])) this.emit({ event: "edited", server: server.id, entries: changed });

		if (removed.length) this.emit({ event: "removed", server: server.id, keys: removed });
	}

	/// Refuses what is too much for the server.
	count(server, task) {
		const limit = limits.find(({ tasks }) => tasks.includes(task));

		if (!limit) return;

		const name = `${server.id} ${limit.tasks[0]}`;
		const [now, uses] = [this.now(), this.uses.get(name) ?? []];
		const recent = uses.filter(time => now - time < minute);

		if (recent.length >= limit.count) {
			this.refusals.push(task);

			throw new AskProblem("refused", { text: "Too Many Requests", number: 541, retryAfter: Math.ceil(minute - (now - recent[0])) });
		}

		this.uses.set(name, [...recent, now]);
	}

	countUnread(server, unread) {
		server.unread = unread;
		this.emit({ event: "unread", server: server.id, ...unread });
	}

	/// Somebody deletes a line. Returns what the server makes of it.
	delete(server, { id }) {
		const result = server.delete({ entry: id });

		this.changed(server, result);

		return result;
	}

	changeOwn(server, change) {
		const person = Object.assign(server.people.find(({ id }) => id === server.user), change);

		if (change.nick) server.ownNick = change.nick;

		this.emit({ event: "personChanged", server: server.id, person: server.known(person) });
	}

	setState(server, state) {
		const isNew = state.kind === "connected" && server.state.kind !== "connected";
		const lines = isNew && !server.isLoaded ? server.newest() : [];

		if (isNew) {
			server.connectAgain();
			server.isLoaded = true;
		}

		if (state.kind !== "connected") {
			server.invitations = [];
			[...this.chats.values()].filter(chat => chat.server === server.id && !chat.ended).forEach(chat => this.endChat(server, chat.id, "lost"));
		}

		server.state = state;
		this.emit({ event: "server", server: server.description() });

		if (state.kind === "connected") {
			this.emit({ event: "people", server: server.id, people: server.people.map(server.known) });
			this.emit({ event: "topic", server: server.id, topic: server.topic ?? null });

			if (lines.length) this.emit({ event: "said", server: server.id, entries: lines });

			this.emit({ event: "boards", server: server.id, boards: server.boards });
		}
	}

	// MARK: Pictures

	upload(server, { upload, offset, total, data }) {
		const known = this.uploads.get(upload) ?? Buffer.alloc(0);
		const part = Buffer.from(data, "base64");

		if (known.length !== offset || !part.length) throw new AskProblem("failed");

		this.partSizes.push(part.length);

		const whole = Buffer.concat([known, part]);

		this.uploads.set(upload, whole);

		if (whole.length < total) return {};

		const picture = server.addPicture(whole);

		server.knownPictures.add(picture.id);

		return { picture };
	}

	picturesOf = (server, ids = []) => ids.map(id => server.pictures.get(id));

	part(data, offset, length) {
		const part = data.subarray(offset, offset + Math.min(length, partSize));

		this.partSizes.push(part.length);

		return { data: part.toString("base64"), total: data.length, format: data[0] === 0xff ? "jpeg" : "png" };
	}

	// MARK: Private chats

	ownPerson = server => server.people.find(({ id }) => id === server.user);
	openChat = id => this.chats.get(id)?.ended ? undefined : this.chats.get(id);

	setChat(chat, change) {
		const next = { ...chat, ...change };

		this.chats.set(chat.id, { ...next, count: next.people.length });
		this.emit({ event: "chat", server: chat.server, chat: this.chats.get(chat.id) });

		return this.chats.get(chat.id);
	}

	/// The user is in it, with these people.
	beginChat(server, people, id = crypto.randomUUID()) {
		return this.setChat({ id, server: server.id, begun: this.now() }, { people: [this.ownPerson(server), ...people].map(person => server.participant(person)) });
	}

	chatLine(server, chat, person, { kind = "said", text = "", style, pictures = [], isOwn = false, date = this.now(), reason }) {
		const line = { server: server.id, id: crypto.randomUUID(), mail: this.mail += 1, kind, conversation: chat, person: person && server.known(person), isOwn, date, text, style, pictures, reason };

		this.chatLines.push(line);
		this.emit({ event: "chatLine", server: server.id, line });
	}

	/// Somebody comes into a chat, or leaves it.
	joinChat(server, id, person) {
		const chat = this.chats.get(id);

		this.chatLine(server, id, person, { kind: "joined" });
		this.setChat(chat, { people: [...chat.people, server.participant(person)] });
	}

	quitChat(server, id, person) {
		const chat = this.chats.get(id);

		this.chatLine(server, id, person, { kind: "left" });
		this.setChat(chat, { people: chat.people.filter(other => other.id !== person.id) });
	}

	endChat(server, id, reason) {
		if (!this.openChat(id)) throw new AskProblem("notPossible");

		this.chatLine(server, id, undefined, { kind: "ended", reason });
		this.setChat(this.chats.get(id), { ended: { reason, date: this.now() } });
	}

	invitations(server, invitations) {
		server.invitations = invitations;
		this.emit({ event: "invitations", server: server.id, invitations });
	}

	invite(server, person) {
		const invitation = { id: crypto.randomUUID(), person: server.participant(person), date: this.now() };

		this.invitations(server, [...server.invitations, invitation]);

		return invitation.id;
	}

	// MARK: What others do

	say(server, entry) {
		const added = server.add({ date: this.now(), ...entry });

		this.emit({ event: "said", server: server.id, entries: server.see([added]) });

		if (isUnread(added)) this.countUnread(server, { count: server.unread.count + 1, first: server.unread.count ? server.unread.first : added.id });

		return added;
	}

	/// Somebody joins or leaves the server, or has another name from now on.
	happen(server, kind, person, newNick) {
		const happening = { key: crypto.randomUUID(), kind, nick: person.nick, newNick, date: this.now(), after: server.newest().at(-1)?.key };

		if (kind === "joined") server.people.push(person);
		if (kind === "left") server.people.splice(server.people.indexOf(person), 1);
		if (kind === "renamed") person.nick = newNick;

		server.happenings = [...server.happenings, happening].slice(-50);
		this.emit({ event: kind === "renamed" ? "personChanged" : kind, server: server.id, person: kind === "left" ? person.id : server.known(person) });
		this.emit({ event: "happened", server: server.id, happening });
	}

	message(server, person, { text, style, pictures, isOwn = false, kind = "message", date = this.now() }) {
		// The first message of a guest makes it a conversation.
		if (kind === "message" && !person.isMember && !server.guests.has(person.id)) {
			server.guests.add(person.id);

			if (server.people.includes(person)) this.emit({ event: "personChanged", server: server.id, person: server.known(person) });
		}

		const message = { server: server.id, id: crypto.randomUUID(), mail: this.mail += 1 + Math.floor(Math.random() * 3), kind, conversation: kind === "message" ? server.conversationOf(person) : `${server.id} ${kind}`, person: server.known(person), isOwn, date, text, style, pictures };

		server.see([{ pictures }]);
		this.messages.push(message);
		this.emit({ event: "message", server: server.id, message });

		return undefined;
	}
}
