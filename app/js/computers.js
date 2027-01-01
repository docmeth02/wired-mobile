// All computers that this phone is paired with. Each has a pairing, a connection and a storage of its own. What is chosen for the phone
// counts for all of them.

import { Access } from "./access.js";
import { announce } from "./data/changes.js";
import { Settings } from "./data/settings.js";
import { phoneStore, Store, storeName } from "./data/storage.js";
import { forgetKey, unsubscribe } from "./push.js";

export class Computers {
	settings = new Settings();
	/// Those that are paired, in the order in which they are shown.
	all = [];
	/// Those that have a storage, but no pairing that can be read, by number.
	unpaired = new Map();
	isConnected = false;

	/// `notices` are those of `Access`, with the computer in front.
	constructor({ problem, damaged, undone, removed }) {
		this.noticesOf = access => ({
			problem, damaged, undone: (...about) => undone(access(), ...about), removed: () => removed(access()),
			isOfOther: server => ![undefined, access()].includes(this.of(server)),
		});
	}

	async load() {
		await this.settings.load();

		for (const access of await Promise.all([1, ...await phoneStore.get("computers") ?? []].map(number => this.open(number)))) {
			if (access.bouncer) {
				this.all.push(access);
			} else {
				this.unpaired.set(access.number, access);
			}
		}

		// It may not have been possible when the last one was forgotten. Nobody waits for it, as it needs the network.
		if (!this.all.length) unsubscribe().catch(console.warn);
	}

	async open(number) {
		const access = new Access(number, number === 1 ? phoneStore : new Store(storeName(number)), this.settings, this.noticesOf(() => access));

		await access.load();

		return access;
	}

	get areSeveral() {
		return this.all.length > 1;
	}

	/// All servers, those of the first computer first.
	get servers() {
		return this.all.flatMap(({ model }) => [...model.servers.values()]);
	}

	/// The computer that is connected to a server.
	of(server) {
		return this.all.find(({ model }) => model.servers.has(server));
	}

	/// The one that has shown this code, if this phone is paired with it.
	knownBy({ key }) {
		return this.all.find(({ bouncer }) => bouncer.key === key);
	}

	// MARK: Pairing

	/// The next one to be paired. A try that got no answer is found again in its storage.
	async next() {
		let number = 1;

		while (this.all.some(access => access.number === number)) number += 1;

		if (!this.unpaired.has(number)) this.unpaired.set(number, await this.open(number));

		return this.unpaired.get(number);
	}

	/// `code` is what `parseCode` returns, `name` that of this phone.
	async pair(access, code, name) {
		// First, so that a pairing is found again if the app is closed right after it. Without one, the number means nothing.
		if (access.number > 1) await phoneStore.update("computers", (numbers = []) => [...new Set([...numbers, access.number])]);

		await access.pair(code, name);

		this.unpaired.delete(access.number);
		this.all.push(access);

		if (this.isConnected) access.connect();

		announce("servers", "way");
	}

	/// Deletes everything that came from a computer. The page has to begin anew after it. Nobody can check whether the computer has
	/// forgotten the subscription, so that ends as well, and those that are left get another one.
	async forget(access) {
		access.session?.close();
		await forgetKey();

		if (access.number > 1) {
			await phoneStore.update("computers", (numbers = []) => numbers.filter(number => number !== access.number));
			await access.storage.forget();
		}

		if (!this.areSeveral) {
			await phoneStore.forget();
		} else if (access.number === 1) {
			await phoneStore.forgetComputer();
		}

		await unsubscribe().catch(console.warn);
	}

	// MARK: All of them

	connect() {
		this.isConnected = true;
		this.all.forEach(access => access.connect());
	}

	close() {
		this.all.forEach(({ session }) => session?.close());
	}

	comeBack() {
		this.all.forEach(access => access.comeBack());
	}

	async saveData(isOn) {
		await this.settings.change({ savesData: isOn });
		// When it is off, those that were left out are loaded now.
		this.all.forEach(({ pictures }) => pictures.tryAgain());
	}

	async keep(days) {
		await this.settings.change({ keepDays: days });
		await Promise.all(this.all.map(({ model }) => model.forgetOlderThan(days)));
	}
}
