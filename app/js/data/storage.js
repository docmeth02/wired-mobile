// Everything that the app and its service worker keep: one database for each computer. The first one also has what belongs to the phone.
//
// What somebody has written, and all that opens the way to the computer, is encrypted with a key that the browser keeps and gives to no
// script. So a copy of the database alone can't be read. It doesn't protect from somebody who can open the app on this phone, or from a
// script within it, which could have it decrypted. The numbers, dates and identifiers by which something is found, the place where the user
// was and what is chosen for this phone are not encrypted.

const phoneName = "wired-classic";
const nonceLength = 12;
/// The single values of the first database that belong to the phone, and not to the computer.
const phoneValues = ["storageKey", "settings", "senderKey", "received", "computers"];

/// The databases of other computers have a number behind the name, from 2 on.
export const storeName = number => number === 1 ? phoneName : `${phoneName} ${number}`;

/// Goes through what `source.openCursor` gives, the last one first, until there are `limit` of those that `take(record)` does not refuse
/// with `false`.
export function lastOf(source, range, limit, take) {
	const request = source.openCursor(range, "prev");
	let count = 0;

	request.onsuccess = () => {
		const cursor = request.result;

		if (!cursor || count === limit) return;

		if (take(cursor.value) !== false) count += 1;

		cursor.continue();
	};
}

export class Store {
	/// The database that is open. Opening it takes longer than most of the work.
	opening = undefined;
	isForgotten = false;
	ownKey = undefined;
	/// Is called when something that was stored can't be read any more.
	tellDamaged = () => {};

	constructor(name) {
		this.name = name;
	}

	open() {
		this.opening ??= new Promise((resolve, reject) => {
			const request = indexedDB.open(this.name, 1);

			request.onupgradeneeded = () => {
				const database = request.result;
				const lines = database.createObjectStore("lines", { keyPath: ["server", "key"] });
				const messages = database.createObjectStore("messages", { keyPath: "id" });

				// Single values: the pairing and the key for pushes, both encrypted, the key for that, the settings, and what has arrived.
				database.createObjectStore("values");
				database.createObjectStore("servers", { keyPath: "id" });
				database.createObjectStore("conversations", { keyPath: ["server", "id"] });
				database.createObjectStore("outbox", { keyPath: "id" });
				// Pictures of the chat and of people.
				database.createObjectStore("files", { keyPath: ["server", "id"] }).createIndex("use", ["usedAt", "size"]);
				lines.createIndex("order", ["server", "order"]);
				lines.createIndex("date", "date");
				messages.createIndex("conversation", ["server", "conversation", "date"]);
				messages.createIndex("date", "date");
			};
			request.onsuccess = () => {
				// Another page wants to delete it, or the system has closed it.
				request.result.onversionchange = () => { request.result.close(); this.opening = undefined; };
				request.result.onclose = () => { this.opening = undefined; };
				resolve(request.result);
			};
			request.onerror = () => {
				this.opening = undefined;
				reject(request.error);
			};
		});

		return this.opening;
	}

	/// Does `work(transaction)` as a whole or not at all, and returns the result of the request that it returns. It is done when this returns.
	async transact(stores, mode, work) {
		const begin = async () => (await this.open()).transaction(stores, mode);
		let transaction;

		try {
			transaction = await begin();
		} catch (error) {
			// iOS closes databases in the background without telling.
			if (error.name === "NotFoundError" || this.isForgotten) throw error;

			this.opening = undefined;
			transaction = await begin();
		}

		return new Promise((resolve, reject) => {
			const request = work(transaction);

			transaction.oncomplete = () => resolve(request?.result);
			transaction.onerror = transaction.onabort = () => reject(transaction.error);
		});
	}

	read = (store, work) => this.transact(store, "readonly", transaction => work(transaction.objectStore(store)));

	get = name => this.read("values", values => values.get(name));
	set = (name, value) => this.transact("values", "readwrite", transaction => transaction.objectStore("values").put(value, name));

	/// Changes a value without anybody else changing it in between.
	update(name, change) {
		return this.transact("values", "readwrite", transaction => {
			const values = transaction.objectStore("values");
			const request = values.get(name);

			request.onsuccess = () => values.put(change(request.result), name);

			return request;
		});
	}

	/// Deletes the database. Nothing can be written any more until the page is opened anew.
	async forget() {
		(await this.end()).close();
		await deleteDatabase(this.name);
	}

	/// The same for the first one, but leaves what belongs to the phone, as other computers still need it.
	async forgetComputer() {
		const database = await this.end();

		await clear(database);
		database.close();
	}

	async end() {
		const database = await this.open();

		this.opening = Promise.reject(new Error("Everything was deleted from this phone."));
		this.opening.catch(() => {});
		this.isForgotten = true;

		return database;
	}

	// MARK: Encryption

	storageKey() {
		this.ownKey ??= (async () => {
			const known = await this.get("storageKey");

			if (known) return known;

			const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);

			await this.set("storageKey", key);

			return key;
		})();
		this.ownKey.catch(() => { this.ownKey = undefined; });

		return this.ownKey;
	}

	async sealBytes(data) {
		const iv = crypto.getRandomValues(new Uint8Array(nonceLength));

		return { iv, data: await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await this.storageKey(), data) };
	}

	openBytes = async ({ iv, data }) => crypto.subtle.decrypt({ name: "AES-GCM", iv }, await this.storageKey(), data);

	seal = value => this.sealBytes(new TextEncoder().encode(JSON.stringify(value)));
	unseal = async sealed => JSON.parse(new TextDecoder().decode(await this.openBytes(sealed)));

	/// A single value that is encrypted. It counts as missing if it is damaged.
	async getSealed(name) {
		const sealed = await this.get(name);

		if (!sealed) return undefined;

		await this.storageKey();

		try {
			return await this.unseal(sealed);
		} catch (error) {
			console.warn(`“${name}” is damaged: ${error.message || error.name}`);
			this.tellDamaged();

			return undefined;
		}
	}

	setSealed = async (name, value) => this.set(name, await this.seal(value));

	/// Opens records of a store and returns what `open(content, record)` makes of each. One that is damaged or not `isWhole(content)` must
	/// not keep the app from starting, so it is deleted.
	async openRecords(name, records, { isWhole = () => true, open = content => content } = {}) {
		// Without the key, nothing can be read. That says nothing about the records.
		await this.storageKey();

		const damaged = [];
		const opened = await Promise.all(records.map(async record => {
			try {
				const content = await this.unseal(record.sealed);

				if (!isWhole(content)) throw new Error("something is missing");

				return { content: await open(content, record) };
			} catch (error) {
				console.warn(`A record of “${name}” is damaged: ${error.message || error.name}`);
				damaged.push(record);

				return undefined;
			}
		}));

		if (damaged.length) {
			await this.transact(name, "readwrite", transaction => {
				const store = transaction.objectStore(name);
				const { keyPath } = store;

				damaged.forEach(record => store.delete(Array.isArray(keyPath) ? keyPath.map(part => record[part]) : record[keyPath]));
			});
			this.tellDamaged();
		}

		return opened.filter(Boolean).map(({ content }) => content);
	}
}

/// All but what belongs to the phone.
const clear = database => new Promise((resolve, reject) => {
	const transaction = database.transaction([...database.objectStoreNames], "readwrite");
	const values = transaction.objectStore("values");
	const names = values.getAllKeys();

	[...database.objectStoreNames].filter(name => name !== "values").forEach(name => transaction.objectStore(name).clear());
	names.onsuccess = () => names.result.filter(name => !phoneValues.includes(name)).forEach(name => values.delete(name));
	transaction.oncomplete = resolve;
	transaction.onerror = transaction.onabort = () => reject(transaction.error);
});

const deleteDatabase = name => new Promise((resolve, reject) => {
	const request = indexedDB.deleteDatabase(name);

	request.onsuccess = resolve;
	request.onerror = () => reject(request.error);
});

/// What belongs to the phone, and to the first computer.
export const phoneStore = new Store(storeName(1));
