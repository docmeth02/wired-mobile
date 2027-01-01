// What the user wants done and the bouncer has not confirmed yet. It is stored before it is sent, so closing the app loses nothing.
//
// Each has one identifier from the first try on, by which the bouncer recognises what it has done already. When it was sent and nobody
// can know any more whether it was done, or when it took too long, the user decides.

import { AskError } from "../link/session.js";
import { announce } from "./changes.js";

/// So long it is sent without asking again.
const patience = 10 * 60 * 1000;
/// So long the bouncer surely remembers what it has done. It is an hour, and the clocks may differ a little.
const memory = 55 * 60 * 1000;
/// So long something that was sent is shown until it comes back as a line or message.
const settleTime = 3_000;
/// What somebody else can read. It stays to be seen if it fails.
const posts = ["say", "send", "reply", "beginTopic"];
/// It comes to the same if it is done twice or late, so nobody has to be asked. A later one takes the place of an earlier one.
const markers = ["read", "readMessages"];
/// Why a marker waits for another time: the server or an answer was not there.
const absences = ["notConnected", "unanswered", "noAnswer"];

/// Why it is not on its way: "failed" with an error, "unsure" if nobody knows whether it was done, "late" if it was never sent, or nothing.
/// It has an `epoch` once it was sent, that of the bouncer then.
export function troubleOf(item, epoch) {
	if (item.error) return item.error.isUnsure ? "unsure" : "failed";

	if (isMarker(item)) return undefined;

	if (isForgotten(item, epoch)) return "unsure";

	if (Date.now() - item.since <= patience) return undefined;

	return item.epoch ? "unsure" : "late";
}

/// It was sent, and the bouncer doesn't know any more whether it has done it. `present` is its epoch, if there is a way.
const isForgotten = ({ epoch, sentAt }, present) => Boolean(epoch) && (Date.now() - sentAt > memory || present !== undefined && epoch !== present);

export const isPost = item => posts.includes(item.body.do);
const isMarker = item => markers.includes(item.body.do);
const isWhole = ({ id, body, since }) => Boolean(id && body?.do && since);

/// What must stay in its order: all for the same place or the same entry. The rest can overtake. A private message has its lane from the
/// beginning, see `laneAfter`.
function laneOf(item) {
	if (item.lane) return item.lane;

	const { do: task, server, place, id, conversation, person, chat, topic, entry } = item.body;

	return JSON.stringify(isMarker(item) || isPost(item) ? [task, server, place, id, conversation ?? person ?? chat, topic] : [server, entry]);
}

const isSame = (one, other) => one !== undefined && one === other;

/// The first message to a guest is for the person, and the next ones are for the conversation that it has made. They must not overtake it.
function laneAfter(items, item) {
	const { do: task, server, conversation, person, chat } = item.body;
	const before = task === "send" && chat === undefined && items.findLast(({ body, isDone }) => !isDone && body.do === task && body.server === server && body.chat === undefined
		&& (isSame(body.conversation, conversation) || isSame(body.person, person)));

	return laneOf(before || item);
}

export class Outbox {
	items = [];
	/// The lanes that are being worked on, and those of them that have to begin again, as something has changed meanwhile.
	busy = new Set();
	/// The identifiers of markers that are being sent.
	marking = new Set();
	again = new Set();
	/// Who waits for the end of one, by identifier.
	waiting = new Map();
	/// The end of the last writing.
	writing = Promise.resolve();

	/// `storage` is where everything is kept, `session()` is the present connection, and `rests` knows when servers want to be left alone. `upload(item, isWanted)` brings its
	/// pictures to the server first. `failed(item, error)` is for what nobody waits for.
	constructor({ storage, session, rests, upload, failed, storageFailed }) {
		Object.assign(this, { storage, session, rests, upload, failed, storageFailed });
	}

	async load() {
		const records = await this.storage.read("outbox", store => store.getAll());

		this.items = await this.storage.openRecords("outbox", records, {
			isWhole,
			// JSON has no bytes, so they are stored beside it.
			open: async (item, { files }) => ({ ...item, files: await Promise.all(files.map(async ({ sealed, ...file }) => ({ ...file, data: await this.storage.openBytes(sealed) }))) }),
		});
		this.items.sort((one, other) => one.order - other.order);
	}

	/// What the user has to know of, in the order in which it was made.
	get unsent() {
		return this.items.filter(item => !isMarker(item) && !item.isDone);
	}

	/// What stays here if the app is stopped now. The rest is on its way.
	get stuck() {
		const epoch = this.session()?.epoch;

		return this.unsent.filter(item => !epoch || troubleOf(item, epoch) || item.files.some(({ picture }) => !picture));
	}

	/// What `isWanted(item)` picks of what the user has written, as long as it is not among `lines`, which are those of the chat or the like.
	pending(lines, isWanted) {
		const { epoch } = this.session() ?? {};
		const isThere = ({ entry, line }) => lines.some(({ id, key }) => entry === undefined ? line !== undefined && line === (key ?? id) : id === entry);

		// If nobody knows whether it was sent, a line with the same text could also be from another device.
		return this.items.filter(item => isPost(item) && isWanted(item) && (troubleOf(item, epoch) || !isThere(item)));
	}

	/// A new line or message of the user has come, which can be before the answer. `task` is what makes one. The first item that it can be
	/// gets it, and no other one, so nobody takes the second of two equal ones for the first.
	arrived(task, server, { id, key = id, text, answered, kind, pictures, conversation, person, topic }) {
		const sent = this.items.filter(({ body, files, epoch, line }) => epoch && line === undefined && body.do === task && body.server === server && body.text === text
			&& body.answering === answered && body.topic === topic && Boolean(body.isAction) === (kind === "action") && files.length === pictures.length
			&& (task !== "send" || (body.conversation ?? body.chat) === conversation || body.person !== undefined && body.person === person.id));
		const item = this.items.find(({ entry }) => entry !== undefined && entry === id) ?? sent.find(({ entry }) => entry === undefined);

		if (item) {
			item.line = key;
			announce("outbox");
		}
	}

	/// Returns when it is done, with the answer, and throws an `AskError` if the bouncer says no. `pictures` are those of `shrink`.
	add(body, pictures = []) {
		const end = this.begin(body, pictures);

		// Whoever doesn't wait sees it in the list, or hears of it by `failed`.
		end.catch(error => error instanceof AskError || this.storageFailed(error));

		return end;
	}

	async begin(body, pictures) {
		const item = { id: crypto.randomUUID(), body, files: pictures, since: Date.now(), order: (this.items.at(-1)?.order ?? 0) + 1, epoch: undefined };

		item.lane = laneAfter(this.items, item);

		const older = isMarker(item) ? this.items.filter(other => laneOf(other) === laneOf(item) && !this.marking.has(other.id)) : [];
		const end = new Promise((resolve, reject) => this.waiting.set(item.id, { resolve, reject }));

		// Before anything that takes time, so that the next one can't get in front of it.
		this.items = [...this.items, item];
		announce("outbox");
		await Promise.all(older.map(other => this.remove(other)));
		await this.store(item);
		this.send();

		return end;
	}

	/// The user wants it sent, although nobody knows whether it was, or it is late.
	async sendAnyway(item) {
		const next = { ...item, since: Date.now(), error: undefined, line: undefined };

		// For the same identifier, the bouncer says what came of it, and does it only if it has not. That is of no use if it was an error, or
		// if it has forgotten it.
		if (item.error && item.error.code !== "noAnswer" || isForgotten(item, this.session()?.epoch)) {
			// The server forgets pictures that nothing uses.
			Object.assign(next, { id: crypto.randomUUID(), epoch: undefined, files: item.files.map(file => ({ ...file, picture: undefined })) });
		}

		this.items = this.items.map(other => other === item ? next : other);
		this.session()?.giveUp(item.id, "mayNotSend");
		announce("outbox");
		await this.store(next, item);
		this.send();
	}

	async remove(item) {
		this.items = this.items.filter(({ id }) => id !== item.id);
		this.waiting.delete(item.id);
		this.session()?.giveUp(item.id, "mayNotSend");
		announce("outbox");
		await this.delete(item);
	}

	/// Nobody could see any more what was written for a server that is gone. The rest ends by itself. `has(server)` says which ones are there.
	forgetServers(has) {
		this.items.filter(item => isPost(item) && !has(item.body.server)).forEach(item => this.remove(item));
	}

	/// What was written in a conversation that the user has removed. Before the first message to a guest, it had no name yet, only the
	/// `people` who are in it.
	forgetConversation(server, id, people) {
		this.items.filter(({ body }) => body.do === "send" && body.server === server && ((body.chat ?? body.conversation) === id || body.chat === undefined && body.conversation === undefined && people.includes(body.person)))
			.forEach(item => this.remove(item));
	}

	// MARK: Sending

	/// Begins with everything that can go out now.
	send() {
		for (const lane of new Set(this.items.map(laneOf))) {
			if (this.busy.has(lane)) {
				this.again.add(lane);
			} else {
				this.busy.add(lane);
				this.sendLane(lane).catch(error => {
					this.busy.delete(lane);
					this.storageFailed(error);
				});
			}
		}
	}

	/// In order. What waits for a decision of the user holds up nothing: most likely, it was sent before.
	async sendLane(lane) {
		let tried = new Set();

		while (true) {
			if (this.again.delete(lane)) {
				tried = new Set();
			}

			const epoch = this.session()?.epoch;
			const item = this.items.find(other => laneOf(other) === lane && !tried.has(other.id) && !other.isDone && !troubleOf(other, epoch));

			// Whoever knows of the rest begins again when it is over.
			if (!epoch || !item || this.mustRest(item)) {
				// At once, so that nobody who comes now finds it busy.
				this.busy.delete(lane);

				return;
			}

			tried.add(item.id);
			await this.sendItem(item);
		}
	}

	mustRest({ body, files }) {
		return Boolean(this.rests.left(body)) || files.some(({ picture }) => !picture) && Boolean(this.rests.left({ do: "upload", server: body.server }));
	}

	async sendItem(item) {
		const session = this.session();
		const isHere = () => this.items.includes(item);
		let result;

		try {
			if (item.files.some(({ picture }) => !picture)) {
				item.files = await this.upload(item, isHere);
			}

			const { epoch } = session;

			// The way was lost meanwhile. The next one begins again.
			if (!epoch || !isHere() || troubleOf(item, epoch)) return;

			if (isMarker(item)) {
				this.marking.add(item.id);
			} else if (!item.epoch) {
				// First, as the app can be closed right after it was sent.
				Object.assign(item, { epoch, sentAt: Date.now() });
				await this.store(item);
			}

			const body = item.files.length ? { ...item.body, pictures: item.files.map(({ picture }) => picture) } : item.body;

			result = await session.ask(body, {
				id: item.id, isLasting: true, maySend: epoch => isHere() && (isMarker(item) || item.epoch === epoch && !troubleOf(item, epoch)),
			}).catch(error => {
				this.rests.note(item.body, error);

				throw error;
			}).finally(() => this.marking.delete(item.id));
		} catch (error) {
			if (!(error instanceof AskError)) throw error;

			// Nobody has to know of a marker. It waits, if there is no later one yet.
			if (isMarker(item) && (absences.includes(error.code) || this.mustRest(item))) {
				if (this.items.some(other => other.order > item.order && laneOf(other) === laneOf(item))) await this.remove(item);

				return;
			}

			// `troubleOf` says what is the matter then, or it goes out again. The user can have taken it out as well.
			if (error.code === "mayNotSend" || error.code === "noConnection" || !isHere()) {
				announce("outbox");

				return;
			}

			await this.fail(item, error);

			return;
		}

		const waiting = this.waiting.get(item.id);

		if (isPost(item)) {
			// The line itself may come a moment later.
			Object.assign(item, { isDone: true, entry: result.entry });
			announce("outbox");
			setTimeout(() => this.settle(item), settleTime);
			await this.delete(item);
		} else {
			await this.remove(item);
		}

		waiting?.resolve(result);
	}

	/// Its place in the list is taken by the real one, or it comes no more.
	settle(item) {
		this.items = this.items.filter(({ id }) => id !== item.id);
		this.waiting.delete(item.id);
		announce("outbox");
	}

	async fail(item, error) {
		const waiting = this.waiting.get(item.id);

		if (isPost(item)) {
			// Without an answer, or when the server has given none, nobody knows.
			item.error = { code: error.code, text: error.text, retryAfter: error.retryAfter, isUnsure: ["unanswered", "noAnswer"].includes(error.code) };
			announce("outbox");
			await this.store(item);
		} else {
			await this.remove(item);

			if (!isMarker(item)) {
				this.failed(item, error);
			}
		}

		waiting?.reject(error);
	}

	// MARK: Storage

	/// What the item is when its turn comes. It takes the place of `replaced`.
	store(item, replaced = item) {
		return this.write(async () => {
			// The user has taken it out meanwhile.
			if (!this.items.includes(item)) return undefined;

			const { files: open, ...content } = item;
			const [sealed, ...files] = await Promise.all([this.storage.seal(content), ...open.map(async ({ data, ...file }) => ({ ...file, sealed: await this.storage.sealBytes(data) }))]);

			return store => {
				if (replaced.id !== item.id) {
					store.delete(replaced.id);
				}

				store.put({ id: item.id, sealed, files });
			};
		});
	}

	delete({ id }) {
		return this.write(() => store => { store.delete(id); });
	}

	/// `prepare()` returns what to do with the store. One after the other, so that an older state never takes the place of a newer one, and
	/// nothing comes back after it was deleted.
	write(prepare) {
		this.writing = this.writing.then(async () => {
			const work = await prepare();

			if (work) await this.storage.transact("outbox", "readwrite", transaction => { work(transaction.objectStore("outbox")); });
		}).catch(error => this.storageFailed(error));

		return this.writing;
	}
}
