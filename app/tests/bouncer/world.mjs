// The servers of the design, with made-up people.

import { readFileSync } from "node:fs";
import { makeDesk } from "./admin.mjs";

const names = { alex: "Alex", bo: "Bo", juniper: "Juniper", mira: "Mira", noor: "Noor", okapi: "Okapi", tomas: "Tomás", wren: "Wren" };
const loginOf = nick => Object.keys(names).find(login => names[login] === nick) ?? nick.toLowerCase();

const person = (login, status, more = {}) => ({ id: `${login}-1`, nick: names[login], login, status, isMember: true, isIdle: false, isAdmin: false, icon: login, ...more });

/// What a server that knows Wired 1.2 has. `id` is an UUID on a real one.
export class Server {
	lastEntry = 100;
	entries = [];
	boards = [];
	topics = [];
	files = new Map();
	pictures = new Map();
	/// The guests with whom there is a conversation.
	guests = new Set();
	unread = { count: 0 };
	invitations = [];
	/// Who has come and gone between the lines that the bouncer has.
	happenings = [];
	topic = undefined;
	people = [];
	state = { kind: "connected" };
	/// Those of whose pictures the bouncer knows the size. After a restart, it only knows what it has seen since.
	knownPictures = new Set();
	/// What those who run it can do, if the user is one of them.
	desk = undefined;
	/// What it has been told that the user has read.
	heard = [];
	/// Counts the connections, as people have another identifier in each.
	connection = 1;
	/// Whether the bouncer has got the lines since it was started.
	isLoaded = true;
	features = ["history", "changes", "reactions", "styles", "boards", "pictures"];
	limits = { textBytes: 32_000, lines: 200, pictures: 4, historySeconds: 30 * 86_400, editSeconds: 900 };

	constructor(id, name, values = {}) {
		Object.assign(this, { id, name, address: `${id}.example`, login: "alex", ownNick: "Alex", user: "alex-1", store: `store-${id}`, about: "" }, values);
	}

	description() {
		const { id, name, address, login, state, about, user, features, store, limits, topic, unread, invitations } = this;

		return state.kind === "connected" ? { id, name, address, login, state, about, user, features, store, limits, may: this.desk?.may, topic, unread, invitations } : { id, name, address, login, state, topic, unread };
	}

	full = () => ({ ...this.description(), people: this.state.kind === "connected" ? this.people.map(this.known) : [], boards: this.isLoaded ? this.boards : [], lines: this.isLoaded ? this.newest() : [], happenings: this.happenings });

	/// Changes of the topic are only in the history.
	newest = () => this.see(this.entries.filter(({ kind }) => kind !== "topic").slice(-50));

	/// The bouncer has these in its hands now.
	see(entries) {
		entries.forEach(({ pictures }) => pictures?.forEach(({ id }) => this.knownPictures.add(id)));

		return entries;
	}

	/// Another connection to the server: everybody has another number, and nobody knows the guests.
	connectAgain() {
		const rename = id => id.replace(/\d+$/, `${this.connection}`);

		this.connection += 1;
		this.people.forEach(person => { person.id = rename(person.id); });
		this.user = rename(this.user);
		this.guests.clear();
	}

	/// A person as phones get it. Guests have no conversation before the first message.
	known = person => ({ ...person, conversation: person.isMember || this.guests.has(person.id) ? this.conversationOf(person) : undefined });

	/// The same in a private chat.
	participant = person => (({ id, nick, login, isMember, conversation }) => ({ id, nick, login, isMember, conversation, isOwn: id === this.user }))(this.known(person));

	// Members keep theirs, and a guest only as long as they are there.
	conversationOf = ({ id, login, isMember }) => isMember ? `${this.id} ${login}` : `${this.id} guest ${id}`;

	make({ nick, kind = "said", isStored = this.features.includes("history"), ...entry }) {
		const id = this.lastEntry += 1;

		// The key is only the number, so it is the same on several servers.
		return {
			key: isStored ? `${id}` : crypto.randomUUID(), id: isStored ? id : undefined, kind, nick, login: loginOf(nick), icon: names[loginOf(nick)] && loginOf(nick), isMember: loginOf(nick) !== "bo", isOwn: nick === this.ownNick, isForUser: false,
			isEdited: false, pictures: [], reactions: [], ...entry,
		};
	}

	add(entry) {
		const added = this.make(entry);

		this.entries.push(added);

		return added;
	}

	addPicture(data, more = {}) {
		const id = this.lastEntry += 1;
		const picture = { id, format: data[0] === 0xff ? "jpeg" : "png", size: data.length, name: "", ...sizeOf(data), ...more };

		this.files.set(id, data);
		this.pictures.set(id, picture);

		return picture;
	}

	pictureNamed = (name, title) => this.addPicture(readFileSync(new URL(`../pictures/${name}`, import.meta.url)), { name: title });

	/// The part before a number. What was deleted since the server has counted them is missing in it, so it can be empty and still have more
	/// before it.
	part(all, { before = Infinity, limit = 50 }) {
		const earlier = all.filter(({ id }) => id < before);
		const entries = earlier.slice(-Math.min(limit, 100));

		return { entries: this.see(entries.filter(({ id }) => !this.missing.has(id))), older: earlier.length > entries.length ? entries[0].id : undefined };
	}

	/// The numbers of those that are missing in all parts.
	missing = new Set();

	history = page => this.part(this.entries, page);

	find = id => this.entries.find(entry => entry.id === id) ?? this.topics.flatMap(({ first, replies }) => [first, ...replies]).find(entry => entry.id === id);

	edit({ entry: id, text, style, title }) {
		const topic = this.topics.find(({ first }) => first.id === id);

		if (topic && title) topic.title = title;

		return [Object.assign(this.find(id), { text, style, isEdited: true })];
	}

	delete({ entry: id, withReplies }) {
		if (withReplies) {
			this.topics = this.topics.filter(({ first }) => first.id !== id);

			return {};
		}

		const isAnswered = [...this.entries, ...this.topics.flatMap(({ first, replies }) => [first, ...replies])].some(({ answered }) => answered === id);

		// Only what somebody has answered leaves a place behind.
		if (isAnswered) return { changed: [Object.assign(this.find(id), { kind: "deleted", text: "", style: undefined, pictures: [], reactions: [] })] };

		const { key } = this.find(id);
		const isLine = this.entries.some(entry => entry.id === id);

		this.entries = this.entries.filter(entry => entry.id !== id);
		this.topics.forEach(topic => { topic.replies = topic.replies.filter(reply => reply.id !== id); });

		return { removed: isLine ? [key] : [] };
	}

	react({ entry: id, emoji, isAdded, nick }) {
		const entry = this.find(id);
		const isOwn = nick === this.ownNick;
		const known = entry.reactions.find(reaction => reaction.emoji === emoji);
		const reactions = known ? entry.reactions.map(reaction => reaction === known ? { ...known, count: known.count + (isAdded ? 1 : -1), isOwn: isOwn ? isAdded : known.isOwn } : reaction) : [...entry.reactions, { emoji, count: 1, isOwn }];

		return [Object.assign(entry, { reactions: reactions.filter(({ count }) => count > 0) })];
	}

	// MARK: Boards

	addBoard(name, about, more = {}) {
		const board = { id: this.lastEntry += 1, name, about, isClosed: false, canBeginTopics: true, canReply: true, topicCount: 0, unreadCount: 0, ...more };

		this.boards.push(board);

		return board;
	}

	addTopic(board, title, first, replies = [], unreadCount = 0) {
		const topic = { board: board.id, title, first: this.make({ kind: "post", ...first }), replies: [], unreadCount };

		topic.replies = replies.map(reply => this.make({ kind: "post", ...reply }));
		this.topics.push(topic);
		this.count(topic);

		return topic;
	}

	count(topic) {
		const board = this.boards.find(({ id }) => id === topic.board);
		const all = this.topics.filter(({ board: other }) => other === board.id);

		Object.assign(board, { topicCount: all.length, unreadCount: all.reduce((sum, { unreadCount }) => sum + unreadCount, 0) });
	}

	readTopic({ id }) {
		const topic = this.topics.find(({ first }) => first.id === id);

		topic.unreadCount = 0;
		this.count(topic);
	}

	topicsOf({ board, limit }) {
		const last = ({ first, replies }) => (replies.at(-1) ?? first).id;
		const all = this.topics.filter(topic => topic.board === board).sort((one, other) => last(other) - last(one)).slice(0, limit);

		this.see(all.map(({ first }) => first));

		return { topics: all.map(({ replies, ...topic }) => ({ ...topic, replyCount: replies.length, lastEntry: last({ replies, ...topic }) })) };
	}

	repliesTo = ({ topic: id, ...page }) => this.part(this.topics.find(({ first }) => first.id === id).replies, page);

	beginTopic({ board: id, title, ...entry }, emit) {
		const topic = this.addTopic(this.boards.find(board => board.id === id), title, entry);

		emit({ event: "boards", boards: this.boards });

		return { entry: topic.first.id };
	}

	reply({ topic: id, answering, ...entry }, emit) {
		const topic = this.topics.find(({ first }) => first.id === id);
		const reply = this.make({ kind: "post", answered: answering, ...entry });

		topic.replies.push(reply);

		if (!reply.isOwn) topic.unreadCount += 1;

		this.count(topic);
		emit({ event: "boards", boards: this.boards });

		if (!reply.isOwn) emit({ event: "posted", board: topic.board, topic: id, entry: reply.id, summary: `${reply.nick}: ${reply.text}` });

		return { entry: reply.id };
	}
}

/// The size of a JPEG or PNG.
function sizeOf(data) {
	if (data[0] !== 0xff) return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };

	for (let place = 2; place < data.length;) {
		const [marker, length] = [data[place + 1], data.readUInt16BE(place + 2)];

		if (marker >= 0xc0 && marker <= 0xc3) return { width: data.readUInt16BE(place + 7), height: data.readUInt16BE(place + 5) };

		place += 2 + length;
	}

	return { width: 0, height: 0 };
}

const ranges = (text, ...parts) => parts.map(([kind, part]) => `${kind}:${Buffer.byteLength(text.slice(0, text.indexOf(part)))},${Buffer.byteLength(part)}`).join(" ");

/// All servers of the design, as they are at `now`, in seconds.
export function makeWorld(now) {
	const minutes = count => now - count * 60;
	const harbor = new Server("harbor", "Harbor Lights", { about: "A small harbor for field recordings, zines and long walks." });

	harbor.people = [person("mira", "Mixing recordings", { isAdmin: true }), person("noor", "Sorting photos"), person("alex", "Keeping the lights on", { isAdmin: true }), person("tomas", "Tea is ready"), person("okapi", "New coat, new me"),
		person("juniper", "Reading proofs", { isIdle: true }), person("wren", "Awake after dark", { isIdle: true }), person("bo", "Just drifting by", { isIdle: true, isMember: false, login: "guest" })];
	harbor.topic = { text: "Listening session on Friday at 20:00, bring headphones", nick: "Mira", date: minutes(600) };

	for (let index = 0; index < 220; index += 1) {
		const nick = ["Noor", "Juniper", "Okapi", "Tomás"][index % 4];

		harbor.add({ nick, text: `${nick} said this as number ${index + 1}, a while ago.`, date: minutes(3_000 - index * 10) });
	}

	const walk = harbor.add({ nick: "Noor", text: "And this was the lighthouse walk, ten minutes before the rain:", date: minutes(8), pictures: [harbor.pictureNamed("lighthouse.jpg", "Lighthouse at dusk.jpg")],
		reactions: [{ emoji: "😍", count: 6, isOwn: true }, { emoji: "🌊", count: 2, isOwn: false }, { emoji: "🌧️", count: 1, isOwn: false }] });
	const cover = harbor.add({ nick: "Juniper", text: "That is the cover. No discussion.", date: minutes(6), answered: walk.id });

	harbor.add({ nick: "Tomás", kind: "action", text: "puts the kettle on", date: minutes(5) });

	const coat = "Is that me in the yellow coat? I look almost athletic.";

	harbor.add({ nick: "Okapi", text: coat, style: ranges(coat, ["bold", "athletic"]), date: minutes(3), reactions: [{ emoji: "😂", count: 6, isOwn: true }] });
	harbor.add({ nick: "Alex", text: "It is you. The coat stays.", date: minutes(1) });
	harbor.unread = { count: 4, first: cover.id };
	addBoards(harbor, now);
	harbor.desk = makeDesk(now);

	const owls = new Server("owls", "Night Owls");

	owls.people = [person("alex", ""), person("wren", "Awake?")];

	const tide = new Server("tide", "Tide Tables", { state: { kind: "lost", reason: "Can't be reached", nextTry: now + 40 } });
	const zine = new Server("zine", "Zine Library", { state: { kind: "off" } });
	const foghorn = new Server("foghorn", "Foghorn Archive", { state: { kind: "off" }, login: "" });

	return { harbor, owls, tide, zine, foghorn, all: [harbor, owls, tide, zine, foghorn], make: ({ address, login }) => new Server(crypto.randomUUID(), address, { address, login, people: [person("alex", "")] }) };
}

function addBoards(server, now) {
	const hours = count => now - count * 3_600;
	const [announcements, walks, recordings] = [server.addBoard("Announcements", "What everybody should know", { canBeginTopics: false }), server.addBoard("Lighthouse Walks", "Every second Saturday"), server.addBoard("Field Recordings", "Everything that hums")];

	server.addBoard("Zine No. 5", "Proofs, pages and the cover");
	server.addBoard("Tape Swap", "Looking for ferry horns, any year");
	server.addBoard("Crew", "Only for chosen accounts and groups", { isClosed: true });
	server.addTopic(announcements, "Listening session on Friday", { nick: "Mira", text: "At 20:00. Bring headphones.", date: hours(30) });
	server.addTopic(recordings, "Harbor at dawn, eleven minutes", { nick: "Noor", text: "Recorded from the pier.", date: hours(20) }, [], 3);

	for (const [title, nick, count, days] of [["Rules for dogs, cake and umbrellas", "Okapi", 0, 28], ["Listening stop at the old foghorn", "Wren", 8, 18], ["Who has the spare headlamps?", "Tomás", 2, 12], ["Route for the winter: the north pier", "Juniper", 5, 9], ["Photos from the last walk", "Noor", 12, 6]]) {
		server.addTopic(walks, title, { nick, text: title, date: hours(days * 24) }, Array.from({ length: count }, (_, index) => ({ nick: "Mira", text: `Reply ${index + 1}`, date: hours(days * 24 - 1 - index) })));
	}

	const text = "We meet at ten o’clock by the red boat. Please bring:\nHeadphones, for the listening stop at the old foghorn\nCake, which is not optional";
	const answer = "It is mandatory. We would lose you in the fog otherwise.";
	const topic = server.addTopic(walks, "Saturday: from the harbor to the lighthouse", {
		nick: "Mira", text, style: ranges(text, ["bold", "ten o’clock"], ["item", "Headphones, for the listening stop at the old foghorn"], ["item", "Cake, which is not optional"], ["italic", "not"]), date: hours(1.5),
		pictures: [server.pictureNamed("harbor.jpg", "Harbor.jpg")], reactions: [{ emoji: "⛵", count: 7, isOwn: true }, { emoji: "🍰", count: 5, isOwn: true }, { emoji: "🥾", count: 3, isOwn: false }],
	}, [
		{ nick: "Okapi", text: "Is the yellow coat allowed again? I am asking for a friend.", date: hours(1), reactions: [{ emoji: "😂", count: 4, isOwn: false }] },
		{ nick: "Tomás", text: answer, style: ranges(answer, ["bold", "mandatory"]), date: hours(0.7) },
		{ nick: "Noor", text: "I’ll bring the good microphones, and lemon cake.", date: hours(0.2) },
	], 2);

	topic.replies[1].answered = topic.replies[0].id;
}
