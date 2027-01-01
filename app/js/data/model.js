// What the app knows of the servers, from the snapshot and the events of the bouncer. See docs/phone.md for what they mean.

import { announce } from "./changes.js";
import { readEvent, readSnapshot } from "./incoming.js";
import { lastOf } from "./storage.js";

/// How many lines are in memory without anybody having asked for more. A snapshot has less, so that what is known of it is found here. Who
/// has come and gone between them doesn't count.
const tailLength = 60;
/// Of those who have come and gone, so many are kept for each server.
const maximumHappenings = 200;
/// Nobody has all lines of a busy server in memory. Those before are in the storage.
const maximumTail = 400;
/// A gap leaves so much room in the order of the lines for those that are missing in it.
const gapRoom = 1_000_000;

const isConnected = server => server?.state?.kind === "connected";
const storesChat = server => Boolean(server?.features?.includes("history"));
const isWholeServer = ({ id, state }) => Boolean(id && state);
const isWholeConversation = ({ id, person, chat, last, unread }) => Boolean(id && (person || chat) && last && unread);
/// What somebody has written in a private chat, and not what has happened there.
const isWritten = ({ kind }) => !["joined", "left", "declined", "ended"].includes(kind);

/// Whether it is no line of the public chat, but somebody who has come, gone or changed their name.
export const isHappening = ({ kind }) => ["joined", "left", "renamed"].includes(kind);

const isLine = line => !isHappening(line);

/// Whether a private chat goes on.
export const isActive = ({ chat }) => Boolean(chat && !chat.ended);

/// Whether both are the same one. A guest has a conversation only sometimes, and nobody in a chat that has ended has an identifier.
export const isSamePerson = (one, other) => Boolean(one.id) && one.id === other.id || Boolean(one.conversation) && one.conversation === other.conversation;

export class Model {
	servers = new Map();
	/// The lines of the public chat that are in memory, by server, up to the newest one. Where some are missing, there is one of the kind "gap".
	tails = new Map();
	/// By server and conversation: the person, the last message, and what is unread. A private chat is one as well, with `chat` as it came
	/// from the bouncer in place of the person, and in `invited` those whom this phone has invited and who have not answered yet.
	conversations = new Map();
	/// The identifiers of all messages, as one can come again after the bouncer has begun anew.
	knownMessages = new Set();
	/// The longer lists that somebody is looking at: `Chat`, `Conversation` and `Topic`. They hear what has changed.
	openLists = new Set();
	session = { epoch: undefined, number: 0, mail: 0, order: 0, time: undefined };
	/// The phones of the bouncer, as soon as it has said them.
	devices = undefined;

	/// `storage` has what was there before, and `writer` stores what changes. `problem(text)` is for what somebody should see, `named(name)` for a new name of the bouncer, and
	/// `arrived(task, server, line)` for a new line or message of the user, with what the user of a phone does for one. `mayFill(server)` is
	/// called when the server is there again, and when it can say what is missing in a gap or what became of lines with `hasDoubts`.
	constructor(storage, writer, { problem, named, arrived, mayFill, listChanged, forgetPictures, serverRemoved, serversChanged }) {
		Object.assign(this, { storage, writer, problem, named, arrived, mayFill, listChanged, forgetPictures, serverRemoved, serversChanged });
	}

	async load() {
		const [servers, conversations, known, session] = await Promise.all([
			this.storage.read("servers", store => store.getAll()), this.storage.read("conversations", store => store.getAll()), this.storage.read("messages", store => store.getAllKeys()),
			this.storage.read("values", values => values.get("session")),
		]);

		this.session = { ...this.session, ...session };

		// It was stored by a version that didn't know private chats, so the bouncer has to tell all of them once more.
		if (!this.session.hasChats) this.session.epoch = undefined;

		this.knownMessages = new Set(known);

		for (const server of await this.storage.openRecords("servers", servers, { isWhole: isWholeServer })) {
			this.servers.set(server.id, server);
		}

		for (const { server, conversation } of await this.storage.openRecords("conversations", conversations, { isWhole: isWholeConversation, open: (conversation, { server }) => ({ server, conversation }) })) {
			this.conversationsOf(server).set(conversation.id, conversation);
		}

		await Promise.all([...this.servers.keys()].map(id => this.loadTail(id)));
	}

	/// The last lines that are stored, before `order` if there is one.
	async storedLines(server, limit, order = Infinity) {
		const records = [];

		await this.storage.read("lines", lines => lastOf(lines.index("order"), IDBKeyRange.bound([server, -Infinity], [server, order], false, true), limit, record => records.push(record)));

		return this.storage.openRecords("lines", records.reverse(), { open: (line, { order }) => ({ ...line, order }) });
	}

	async loadTail(server) {
		let tail = [], part;

		do {
			part = await this.storedLines(server, tailLength, tail[0]?.order);
			tail = [...part, ...tail];
		} while (part.length === tailLength && tail.filter(isLine).length < tailLength);

		this.tails.set(server, tail);
	}

	/// Something is missing here, so the bouncer shall say how everything is, and not only what is new.
	startAnew() {
		this.session = { ...this.session, epoch: undefined };
		this.writer.setSession(this.session);
	}

	/// The time when the newest of what is shown was the present.
	touch() {
		this.session = { ...this.session, time: Date.now() };
		this.writer.setSession(this.session);
	}

	// MARK: Snapshot and events

	takeSnapshot(body, have) {
		const { servers, messages, chats, chatLines, readMessages } = readSnapshot(body);
		const gone = [...this.servers.keys()].filter(id => !servers.some(server => server.id === id));

		this.session = { ...this.session, hasChats: true };
		this.advance(have);
		gone.forEach(id => this.removeServer(id));

		for (const { lines = [], happenings = [], ...server } of servers) {
			const known = this.servers.get(server.id);

			if (this.hasOtherStore(server, known)) {
				this.forgetLines(server.id);
			}

			// Nobody knows what was said between the last line here and the first one that comes now.
			this.setServer({ ...server, store: server.store ?? known?.store, mayMissLines: true, hasDoubts: known?.hasDoubts });
			this.addLines(server.id, lines, false);
			this.addHappenings(server.id, happenings, lines[0]?.key);
		}

		// Also those of servers that had gone before, when the app was closed in between.
		this.serversChanged(id => this.servers.has(id));
		messages.forEach(message => this.addMessage(message));
		chats.forEach(chat => this.setChat(chat));
		chatLines.forEach(line => this.addChatLine(line));
		this.endChats(new Set(chats.map(({ id }) => id)));

		for (const [conversation, upTo] of Object.entries(readMessages)) {
			this.markMessagesRead(conversation, upTo);
		}

		announce("servers", "lines", "people", "boards", "conversations");
	}

	takeEvent(body, have) {
		this.advance(have);

		const event = readEvent(body);
		const { event: name } = event;

		// A newer bouncer may have more events than this app knows.
		this[`on${name[0].toUpperCase()}${name.slice(1)}`]?.(event);
	}

	advance({ epoch, number }) {
		this.session = { ...this.session, epoch, number, time: Date.now() };
		this.writer.setSession(this.session);
	}

	onServer({ server }) {
		const known = this.servers.get(server.id);

		if (this.hasOtherStore(server, known)) {
			this.forgetLines(server.id);
		}

		this.setServer({
			...server, store: server.store ?? known?.store, boards: known?.boards, unread: server.unread ?? known?.unread,
			topic: server.topic ?? (isConnected(server) ? known?.topic : undefined),
			// Nobody is there without a connection. With a new one, they come right after this.
			people: isConnected(server) && known?.people || [],
			// While the bouncer was not there, only a server that stores its chat can say what is missing.
			mayMissLines: known?.mayMissLines || storesChat(server) && !isConnected(known), hasDoubts: known?.hasDoubts,
		});

		if (isConnected(server) && !isConnected(known)) this.mayFill(server.id);
	}

	onServerRemoved({ server }) {
		this.removeServer(server);
		this.serversChanged(id => this.servers.has(id));
	}

	onPeople({ server, people }) {
		this.changeServer(server, { people }, "people");
	}

	onJoined({ server, person }) {
		this.changeServer(server, { people: [...this.peopleOf(server).filter(({ id }) => id !== person.id), person] }, "people");
	}

	onPersonChanged({ server, person }) {
		this.changeServer(server, { people: this.peopleOf(server).map(other => other.id === person.id ? person : other) }, "people");
	}

	onLeft({ server, person }) {
		// It is only the identifier here.
		this.changeServer(server, { people: this.peopleOf(server).filter(({ id }) => id !== person) }, "people");
	}

	onHappened({ server, happening }) {
		this.addHappenings(server, [{ ...happening, after: this.tailOf(server).at(-1)?.key }]);
	}

	onTopic({ server, topic }) {
		this.changeServer(server, { topic });
	}

	onSaid({ server, entries }) {
		this.addLines(server, entries, true);
	}

	onEdited({ server, entries }) {
		this.replaceLines(server, entries);
	}

	onRemoved({ server, keys }) {
		this.removeLines(server, keys);
	}

	removeLines(server, keys) {
		const gone = new Set(keys);

		this.tails.set(server, this.tailOf(server).filter(({ key }) => !gone.has(key)));
		keys.forEach(key => this.writer.add("lines", lines => {
			const request = lines.get([server, key]);

			request.onsuccess = () => {
				lines.delete([server, key]);

				if (request.result) this.forgetPicturesOf([request.result]);
			};

			return request;
		}));
		this.openLists.forEach(list => list.remove?.(server, gone));
		announce("lines");
	}

	onUnread({ server, count, first }) {
		this.changeServer(server, { unread: { count, first } });
	}

	onMessage({ message }) {
		this.addMessage(message);
	}

	onMessagesRead({ conversation, upTo }) {
		this.markMessagesRead(conversation, upTo);
	}

	onInvitations({ server, invitations }) {
		this.changeServer(server, { invitations });
	}

	onChat({ chat }) {
		this.setChat(chat);
	}

	onChatLine({ line }) {
		this.addChatLine(line);
	}

	onBoards({ server, boards }) {
		this.changeServer(server, { boards }, "boards");
	}

	onListChanged({ server, list }) {
		this.listChanged(server, list);
	}

	onPosted({ server, board, topic }) {
		// The bouncer doesn't always find out in which topic it was.
		announce("boards", `posted ${server} ${board}`, `posted ${server} ${board} ${topic ?? "somewhere"}`);
	}

	onProblem({ text }) {
		this.problem(text);
	}

	onBouncer({ name }) {
		this.named(name);
	}

	onDevices({ devices }) {
		this.devices = devices;
		announce("devices");
	}

	// MARK: Servers

	hasOtherStore = (server, known) => Boolean(server.store && known?.store && server.store !== known.store);

	peopleOf = server => this.servers.get(server)?.people ?? [];
	tailOf = server => this.tails.get(server) ?? [];

	setServer(server, ...topics) {
		this.servers.set(server.id, server);
		this.writer.put("servers", { id: server.id }, server);
		announce("servers", ...topics);
	}

	changeServer(id, change, ...topics) {
		const server = this.servers.get(id);

		// What was on the way when it was removed.
		if (server) {
			this.setServer({ ...server, ...change }, ...topics);
		}
	}

	removeServer(id) {
		this.servers.delete(id);
		this.forgetLines(id);
		this.writer.add("servers", servers => servers.delete(id), { name: `servers ${JSON.stringify({ id })}` });

		for (const conversation of this.conversationsOf(id).keys()) this.deleteConversation(id, conversation);

		this.writer.add("messages", messages => deleteAll(messages.index("conversation"), rangeOf(id), message => this.knownMessages.delete(message)));
		this.conversations.delete(id);
		this.serverRemoved(id);
		announce("servers", "conversations");
	}

	/// The user of this phone on that server.
	ownPerson(server) {
		return this.peopleOf(server.id).find(({ id }) => id === server.user);
	}

	// MARK: Lines of the chat

	forgetLines(server) {
		this.tails.set(server, []);
		// Each is one request, so it leaves alone what is written after it in the same transaction. A cursor would go on to that as well.
		this.writer.add("lines", lines => lines.delete(rangeOf(server)));
		this.writer.add("files", files => files.delete(rangeOf(server)));
		this.forgetPictures(server);
		this.openLists.forEach(list => list.reset?.(server));
		announce("lines");
	}

	nextOrder(distance = 1) {
		this.session = { ...this.session, order: this.session.order + distance };

		return this.session.order;
	}

	/// The newest lines. Those that are known already keep their place.
	addLines(server, entries, areNew) {
		const tail = [...this.tailOf(server)];
		const places = new Map(tail.map(({ key }, index) => [key, index]));
		const last = lastNumber(tail);
		const added = [], late = [];
		let hasDoubts = false;

		if (entries.length && this.servers.get(server)?.mayMissLines) {
			// What the bouncer has goes back to a line that is here, so nothing is between.
			const isConnected = !tail.some(isLine) || entries.some(({ key, id }) => places.has(key) || id <= last);

			if (!isConnected) added.push(this.makeGap(server, last, entries[0]));

			// Those that don't come now can have changed meanwhile, or were deleted.
			const keys = new Set(entries.map(({ key }) => key));

			hasDoubts = tail.some(({ id, key }) => id !== undefined && !keys.has(key));
			this.changeServer(server, { mayMissLines: false, hasDoubts: hasDoubts || this.servers.get(server).hasDoubts });
		}

		for (const entry of entries) {
			const place = places.get(entry.key);

			if (place !== undefined) {
				tail[place] = { ...entry, order: tail[place].order };
				this.storeLine(server, tail[place]);
			} else if (entry.id < last) {
				late.push(entry);
			} else {
				added.push({ ...entry, order: this.nextOrder() });
				this.storeLine(server, added.at(-1));
			}
		}

		late.forEach(entry => this.insertLine(server, tail, entry));
		this.tails.set(server, [...tail, ...added]);
		this.shorten(server);
		this.writer.setSession(this.session);

		if (added[0]?.kind === "gap" || hasDoubts) this.mayFill(server);

		if (areNew) {
			added.filter(({ isOwn }) => isOwn).forEach(line => this.arrived("say", server, line));
		}

		announce("lines");
	}

	/// One that is older than the newest. Before the first one in memory, it was too old to be kept, or is in the storage.
	insertLine(server, tail, entry) {
		const place = tail.findIndex(({ id }) => id > entry.id);

		if (place < 1) return;

		const line = { ...entry, order: (tail[place - 1].order + tail[place].order) / 2 };

		tail.splice(place, 0, line);
		this.storeLine(server, line);
	}

	/// In their order, each behind the line that it names. Those without one were before `first`, or there are no lines.
	addHappenings(server, happenings, first) {
		const tail = [...this.tailOf(server)];
		const shown = new Set([...this.openLists].filter(list => list.isChatOf?.(server)).flatMap(({ items }) => items.map(({ key }) => key)));
		const placeOf = wanted => tail.findIndex(({ key }) => key === wanted);
		let place = 0;

		for (const { after, ...happening } of happenings.filter(isHappening)) {
			const known = placeOf(happening.key), line = after ?? first;

			if (known >= 0) {
				place = known + 1;
			} else if (shown.has(happening.key)) {
				// It is among the older ones that the user has loaded.
				continue;
			} else if (line === undefined) {
				place = tail.push(happening);
			} else if (placeOf(line) >= 0) {
				place = Math.max(place, placeOf(line) + (after === undefined ? 0 : 1));

				// What had happened there before the bouncer was started again.
				while (after !== undefined && tail[place] && isHappening(tail[place])) place += 1;

				tail.splice(place, 0, happening);
				place += 1;
			}
		}

		this.giveOrder(server, tail);
		this.tails.set(server, tail);

		const old = tail.filter(isHappening).slice(0, -maximumHappenings);

		if (old.length) this.removeLines(server, old.map(({ key }) => key));

		this.shorten(server);
		this.writer.setSession(this.session);
		announce("lines");
	}

	/// To those of `tail` that are new. Several in a row share the room evenly, as halving it for each would soon use it up.
	giveOrder(server, tail) {
		for (let start = 0; start < tail.length; start += 1) {
			if (tail[start].order !== undefined) continue;

			const count = tail.slice(start).findIndex(({ order }) => order !== undefined);
			const next = tail[start + count]?.order, last = tail[start - 1]?.order ?? next - 1;

			// Without a next one, they are the newest.
			for (let index = 0; index < (count < 0 ? 1 : count); index += 1) {
				tail[start + index] = { ...tail[start + index], order: count < 0 ? this.nextOrder() : last + (next - last) * (index + 1) / (count + 1) };
				this.storeLine(server, tail[start + index]);
			}
		}
	}

	/// Between the line with the number `after` and the next one, if they have numbers. Nobody can fill it otherwise.
	makeGap(server, after, { id: before, date, key }) {
		const gap = { key: `gap ${key}`, kind: "gap", after, before: after === undefined ? undefined : before, date, order: this.nextOrder(gapRoom) };

		this.storeLine(server, gap);

		return gap;
	}

	/// Takes the end of what is missing in a gap. `older` is where the part before it ends, if the server has more. Returns the gap that is
	/// left, if there is one.
	fillGap(server, gap, entries, older) {
		const missing = entries.filter(({ id }) => id > (gap.after ?? 0) && id < gap.before);
		const isLeft = older > (gap.after ?? 0);
		// They end where the gap was.
		const lines = missing.map((entry, index) => ({ ...entry, order: gap.order - missing.length + 1 + index }));

		if (isLeft) {
			lines.unshift({ ...gap, key: `gap ${older}`, before: older, date: missing[0]?.date ?? gap.date, order: gap.order - missing.length });
		}

		this.writer.add("lines", store => store.delete([server, gap.key]));
		lines.forEach(line => this.storeLine(server, line));
		this.tails.set(server, putInPlace(this.tailOf(server), gap.key, lines));
		this.openLists.forEach(list => list.fill?.(server, gap.key, lines));
		announce("lines");

		return isLeft ? lines[0] : undefined;
	}

	/// While somebody reads, there must be no gap between what was loaded and the newest.
	shorten(server) {
		const tail = this.tailOf(server);

		if (tail.length > maximumTail && ![...this.openLists].some(list => list.isChatOf?.(server))) {
			let count = 0;

			this.tails.set(server, tail.slice(Math.max(0, tail.findLastIndex(line => isLine(line) && (count += 1) === tailLength))));
		}
	}

	/// `isKnown` if it only takes the place of one that is stored.
	storeLine(server, { order, ...entry }, isKnown = false) {
		this.writer.add("lines", (lines, sealed) => {
			const request = lines.get([server, entry.key]);

			request.onsuccess = () => {
				const known = request.result;

				if (known && isKnown) this.forgetPicturesOf([known], entry.pictures);

				if (known || !isKnown) {
					lines.put({ server, key: entry.key, date: entry.date, order: known?.order ?? order, sealed });
				}
			};

			return request;
		}, { content: entry });
	}

	/// `records` are stored lines or messages that are being deleted or changed, and `kept` are the pictures that stay.
	async forgetPicturesOf(records, kept = []) {
		const gone = new Map();

		for (const { server, sealed } of records) {
			try {
				const { pictures = [] } = await this.storage.unseal(sealed);
				const ids = pictures.map(({ id }) => id).filter(id => !kept.some(other => other.id === id));

				if (ids.length) gone.set(server, [...gone.get(server) ?? [], ...ids]);
			} catch (error) {
				// Nobody knows its pictures any more. They go when nobody has looked at them for long enough.
				console.warn(`The pictures of a damaged record stay for now: ${error.message || error.name}`);
			}
		}

		try {
			for (const [server, ids] of gone) await this.forgetPictures(server, ids);
		} catch (error) {
			console.warn(error);
		}
	}

	replaceLines(server, entries) {
		const changed = new Map(entries.map(entry => [entry.key, entry]));

		this.tails.set(server, this.tailOf(server).map(line => changed.has(line.key) ? { ...changed.get(line.key), order: line.order } : line));
		entries.forEach(entry => this.storeLine(server, entry, true));
		this.openLists.forEach(list => list.replace?.(server, changed));
		announce("lines");
	}

	// MARK: Private messages

	conversationsOf(server) {
		if (!this.conversations.has(server)) {
			this.conversations.set(server, new Map());
		}

		return this.conversations.get(server);
	}

	addMessage({ server, ...message }) {
		const { id, mail, conversation, person, isOwn, date, text, pictures, kind } = message;

		if (this.wasRemoved(conversation, mail)) return;

		const all = this.conversationsOf(server);
		const known = all.get(conversation) ?? { id: conversation, unread: [] };
		const isNew = !this.knownMessages.has(id);

		all.set(conversation, {
			...known, ...known.chat ? { invited: known.invited?.filter(other => !["joined", "declined"].includes(kind) || !isSamePerson(other, person)) } : { kind, person },
			mail: Math.max(known.mail ?? 0, mail),
			last: isNew && isWritten(message) || !known.last ? { text, date, isOwn, hasPicture: Boolean(pictures?.length), nick: person?.nick } : known.last,
			unread: isNew && !isOwn && isWritten(message) ? [...known.unread, { mail }] : known.unread,
		});
		this.storeConversation(server, conversation);
		this.session = { ...this.session, mail: Math.max(this.session.mail, mail) };
		this.writer.setSession(this.session);

		if (isNew) {
			this.knownMessages.add(id);
			this.writer.add("messages", (messages, sealed) => messages.put({ id, server, conversation, date, sealed }), { content: message });
			this.openLists.forEach(list => list.add?.(server, message));

			if (isOwn) this.arrived("send", server, message);
		}

		announce("conversations");
	}

	/// Only from this phone. What the bouncer still has of it, as it has not heard yet that it is stored here, can come once more after this.
	/// So the number up to which it was removed stays.
	removeConversation(server, id) {
		const all = this.conversationsOf(server);

		this.session = { ...this.session, removed: { ...this.session.removed, [id]: all.get(id)?.mail ?? 0 } };
		this.writer.setSession(this.session);
		all.delete(id);
		this.deleteConversation(server, id);
		this.writer.add("messages", messages => {
			const request = messages.index("conversation").getAll(IDBKeyRange.bound([server, id], [server, id, []]));

			request.onsuccess = () => {
				request.result.forEach(message => {
					messages.delete(message.id);
					this.knownMessages.delete(message.id);
				});
				this.forgetPicturesOf(request.result);
			};

			return request;
		});
		announce("conversations");
	}

	/// The record alone, without the messages.
	deleteConversation(server, id) {
		this.writer.add("conversations", conversations => conversations.delete([server, id]), { name: `conversations ${JSON.stringify({ server, id })}` });
	}

	wasRemoved = (id, mail = 0) => mail <= (this.session.removed?.[id] ?? -1);

	storeConversation(server, id) {
		this.writer.put("conversations", { server, id }, this.conversationsOf(server).get(id));
	}

	/// Up to a number. Without one, all of them, as the user has seen them here.
	markMessagesRead(conversation, upTo = Infinity) {
		for (const [server, all] of this.conversations) {
			const known = all.get(conversation);
			const unread = known?.unread.filter(({ mail }) => mail > upTo);

			if (known && unread.length !== known.unread.length) {
				all.set(conversation, { ...known, unread });
				this.storeConversation(server, conversation);
				announce("conversations");
			}
		}
	}

	// MARK: Private chats

	invitationsOf = server => this.servers.get(server)?.invitations ?? [];

	/// The one with this identifier, if it is a private chat.
	chatNamed(server, id) {
		const known = this.conversationsOf(server).get(id);

		return known?.chat && known;
	}

	setChat({ server, ...chat }) {
		// It has ended, so there is nothing new of it.
		if (this.wasRemoved(chat.id)) return;

		const known = this.conversationsOf(server).get(chat.id);
		// Their pictures are only known as long as they are there, but a chat is shown much longer.
		const seen = [...this.peopleOf(server), ...known?.chat.people ?? []];
		const people = chat.people.map(person => ({
			...person, icon: seen.find(other => other.icon && isSamePerson(other, person))?.icon ?? person.icon,
			// With the next connection, it can be that of somebody else.
			id: chat.ended ? undefined : person.id,
		}));

		this.conversationsOf(server).set(chat.id, { id: chat.id, unread: [], last: { text: "", date: chat.begun }, ...known, chat: { ...chat, people } });
		this.storeConversation(server, chat.id);
		announce("conversations");
	}

	addChatLine(line) {
		const { server, conversation: id, date } = line;

		if (this.wasRemoved(id)) return;

		if (!this.chatNamed(server, id)) this.setChat({ id, server, begun: date, people: [], count: 0 });

		this.addMessage(line);
	}

	/// The bouncer knows no others that go on.
	endChats(present) {
		for (const [server, all] of this.conversations) {
			for (const { id, chat } of [...all.values()]) {
				if (chat && !chat.ended && !present.has(id)) this.setChat({ ...chat, server, ended: { date: Date.now() / 1000 } });
			}
		}
	}

	/// The bouncer only tells who comes and who declines, so this phone remembers whom it has invited. The answer to a new chat can be
	/// faster than the news of it.
	noteInvited(server, id, people) {
		if (!this.chatNamed(server, id)) this.setChat({ id, server, begun: Date.now() / 1000, people: [], count: 1 });

		const known = this.chatNamed(server, id);
		const { invited = [], chat } = known;
		const added = people.filter(person => ![...invited, ...chat.people].some(other => isSamePerson(other, person)));

		this.conversationsOf(server).set(id, { ...known, invited: [...invited, ...added] });
		this.storeConversation(server, id);
		announce("conversations");
	}

	/// With the invitations, which want an answer as well.
	unreadMessages(server) {
		return [...this.conversationsOf(server).values()].reduce((sum, { unread }) => sum + unread.length, this.invitationsOf(server).length);
	}

	unreadPosts(server) {
		return (this.servers.get(server)?.boards ?? []).reduce((sum, { unreadCount = 0 }) => sum + unreadCount, 0);
	}

	// MARK: Age

	/// Deletes what is older than so many days. Without a number, everything stays.
	async forgetOlderThan(days) {
		if (!days) return;

		const limit = Date.now() / 1000 - days * 24 * 60 * 60;
		const range = IDBKeyRange.upperBound(limit);
		const [lines, messages] = await Promise.all(["lines", "messages"].map(name => this.storage.read(name, store => store.index("date").getAll(range))));

		await this.storage.transact(["lines", "messages", "files"], "readwrite", transaction => {
			deleteAll(transaction.objectStore("lines").index("date"), range);
			deleteAll(transaction.objectStore("messages").index("date"), range);
			// Those of boards and private chats as well, which nothing here belongs to. They are loaded again when somebody looks at them.
			deleteAll(transaction.objectStore("files").index("use"), IDBKeyRange.upperBound([limit * 1000, Infinity]));
		});
		messages.forEach(({ id }) => this.knownMessages.delete(id));
		await this.forgetPicturesOf([...lines, ...messages]);

		for (const [server, tail] of this.tails) {
			this.tails.set(server, tail.filter(({ date }) => date > limit));
		}

		for (const [server, all] of this.conversations) {
			for (const { id, last, chat } of [...all.values()]) {
				if (last.date <= limit && !isActive({ chat })) {
					all.delete(id);
					this.deleteConversation(server, id);
				}
			}
		}

		announce("lines", "conversations");
	}
}

/// The highest number among lines, if they have any.
const lastNumber = lines => lines.findLast(({ id }) => id !== undefined)?.id;

/// Puts lines where the one with this key is.
export const putInPlace = (lines, key, others) => lines.flatMap(line => line.key === key ? others : [line]);

/// All records of a server in a store or an index that begins with it.
const rangeOf = server => IDBKeyRange.bound([server], [server, []]);

/// `source` is a store or an index. `deleted(key)` hears what is gone. Not by a cursor, which would go on to what is written meanwhile.
function deleteAll(source, range, deleted = () => {}) {
	const request = source.getAllKeys(range);
	const store = source.objectStore ?? source;

	request.onsuccess = () => request.result.forEach(key => {
		store.delete(key);
		deleted(key);
	});

	return request;
}
