// The longer lists that somebody looks at. Each has `items` in ascending order, `hasOlder`, and `loadOlder()`, which adds a part before them.

import { announce } from "./changes.js";
import { compare } from "./compare.js";
import { putInPlace } from "./model.js";
import { lastOf } from "./storage.js";

const partLength = 50;
/// So many parts with nothing in them are passed over at once.
const maximumEmptyParts = 5;

/// Stored lines keep their `order`, by which the ones before them are found.
const replaceIn = (items, changed) => items.map(item => changed.has(item?.key) ? { ...changed.get(item.key), order: item.order } : item);

/// The public chat of a server: what this phone has stored, and before that what the server has.
export class Chat {
	earlier = [];
	isStorageRead = false;
	/// Where the next part of the server ends, once it has said so.
	before = undefined;
	isWhole = false;

	constructor(access, server) {
		Object.assign(this, { access, server });
		access.model.openLists.add(this);
	}

	close() {
		this.access.model.openLists.delete(this);
		this.access.model.shorten(this.server);
	}

	get items() {
		return [...this.earlier, ...this.access.model.tailOf(this.server)];
	}

	get hasOlder() {
		return !this.isStorageRead || !this.isWhole && Boolean(this.access.model.servers.get(this.server)?.features?.includes("history"));
	}

	async loadOlder() {
		const { items, server } = this;
		const known = new Set(items.map(({ key }) => key));
		// They may have been replaced or deleted while the answer was on the way.
		const add = older => {
			const fits = this.items[0]?.key === items[0]?.key;

			if (fits) this.earlier = [...older.filter(({ key }) => !known.has(key)), ...this.earlier];

			return fits;
		};

		if (!this.isStorageRead) {
			const stored = await this.access.model.storedLines(server, partLength, items[0]?.order);

			if (add(stored)) {
				this.isStorageRead = stored.length < partLength;
				compare(this.access, server, stored);
			}

			if (stored.length) {
				announce("lines");

				return;
			}
		}

		// A part can have fewer lines than asked for, or none, and there are more before it all the same.
		for (let count = 0; count < maximumEmptyParts && this.hasOlder; count += 1) {
			const { entries, older } = await this.access.ask({ do: "history", server, before: this.before ?? items.find(({ id }) => id !== undefined)?.id, limit: partLength });

			if (!add(entries)) break;

			this.before = older;
			this.isWhole = older === undefined;

			if (entries.length) break;
		}

		announce("lines");
	}

	// MARK: What the model tells

	isChatOf = server => server === this.server;

	fill(server, key, lines) {
		if (server === this.server) {
			this.earlier = putInPlace(this.earlier, key, lines);
		}
	}

	replace(server, changed) {
		if (server === this.server) {
			this.earlier = replaceIn(this.earlier, changed);
		}
	}

	remove(server, keys) {
		if (server === this.server) {
			this.earlier = this.earlier.filter(({ key }) => !keys.has(key));
		}
	}

	reset(server) {
		if (server === this.server) {
			this.earlier = [];
			this.before = undefined;
			this.isWhole = false;
		}
	}
}

/// Private messages, which are only on this phone.
export class Conversation {
	items = [];
	hasOlder = true;

	constructor(access, server, id) {
		Object.assign(this, { access, server, id });
		access.model.openLists.add(this);
	}

	close() {
		this.access.model.openLists.delete(this);
	}

	async loadOlder() {
		const { server, id } = this;
		const known = new Set(this.items.map(item => item.id));
		const records = [];
		// First, as they can be written while the others are read.
		const waiting = this.access.writer.waitingFor("messages").filter(({ conversation }) => conversation === id);
		const range = IDBKeyRange.bound([server, id, -Infinity], [server, id, this.items[0]?.date ?? Infinity]);

		// With those of the same moment, of which some are known.
		await this.access.storage.read("messages", messages => lastOf(messages.index("conversation"), range, partLength, record => !known.has(record.id) && Boolean(records.push(record))));

		const older = await this.access.storage.openRecords("messages", records.reverse());
		// One can have come while these were read.
		const all = new Map([...older, ...waiting, ...this.items].map(message => [message.id, message]));

		// Several can have the same date, and that of a server can be wrong. The bouncer has numbered them as they came.
		this.items = [...all.values()].sort((one, other) => one.mail - other.mail);
		this.hasOlder = records.length === partLength;
		announce("conversations");
	}

	add(server, message) {
		if (server === this.server && message.conversation === this.id && !this.items.some(({ id }) => id === message.id)) {
			this.items = [...this.items, message];
		}
	}
}

/// A topic of a board: what began it, and the replies. It is read from the start, so older ones only come when somebody asks for them.
export class Topic {
	first = undefined;
	title = undefined;
	replies = [];
	older = undefined;
	isLoaded = false;

	constructor(access, server, board, id) {
		Object.assign(this, { access, server, board, id });
		access.model.openLists.add(this);
	}

	close() {
		this.access.model.openLists.delete(this);
	}

	/// `first` stays at the top. Where replies are missing after it, there is an item that only has this key.
	static gap = { key: "gap" };
	hasOlder = false;

	get items() {
		return [...this.first ? [this.first] : [], ...this.older ? [Topic.gap] : [], ...this.replies];
	}

	/// Asks for the newest replies again, for example after somebody has written one. `changed` is the number of one that is not the same
	/// any more, which can be an older one.
	async refresh(changed) {
		const { entries, older } = await this.ask();
		const start = older ?? 0;

		if (this.isLoaded) {
			const known = new Set(this.replies.map(({ key }) => key));

			entries.filter(({ key, isOwn }) => isOwn && !known.has(key)).forEach(reply => this.access.outbox.arrived("reply", this.server, { ...reply, topic: this.id }));
		}

		// Those before the new part stay, if there is no gap between them.
		const kept = this.replies.some(({ id }) => id >= start) ? this.replies.filter(({ id }) => id < start) : [];

		this.replies = [...kept, ...entries];
		this.older = kept.length ? this.older : older;

		if (kept.some(({ id }) => id === changed)) {
			const part = await this.ask(changed + 1);

			// It may be deleted, so what the server has takes the place of all in this part.
			this.replies = [...this.replies.filter(({ id }) => id < (part.older ?? 0)), ...part.entries, ...this.replies.filter(({ id }) => id > changed)];
		}

		this.isLoaded = true;
		announce("topic");
	}

	async fillGap() {
		const { entries, older } = await this.ask(this.older);
		const known = new Set(this.replies.map(({ key }) => key));

		this.replies = [...entries.filter(({ key }) => !known.has(key)), ...this.replies];
		this.older = older;
		announce("topic");
	}

	ask(before) {
		return this.access.ask({ do: "replies", server: this.server, topic: this.id, before, limit: partLength });
	}

	// MARK: What the model tells

	replace(server, changed) {
		if (server === this.server) {
			[this.first] = replaceIn([this.first], changed);
			this.replies = replaceIn(this.replies, changed);
			announce("topic");
		}
	}

	remove(server, keys) {
		if (server === this.server) {
			this.replies = this.replies.filter(({ key }) => !keys.has(key));
			announce("topic");
		}
	}
}
