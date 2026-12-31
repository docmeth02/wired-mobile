// Writes what has changed, together with the number of the event that has changed it. So after the app was closed at any moment, the
// bouncer sends exactly what is missing.

const retryPause = 5_000;

export class Writer {
	/// What waits. The later of two changes with the same name takes the place of the earlier one.
	changes = new Map();
	/// What is being written.
	present = new Map();
	last = 0;

	/// `storage` is where it is written. `written(session)` is called when everything up to that session is really stored, without one if none was set yet, and `failed(error)` when it is not.
	constructor(storage, written, failed) {
		Object.assign(this, { storage, written, failed });
	}

	/// `apply(store, sealed)` does the change with what `content` was, encrypted. The next one waits for the request that it returns.
	add(store, apply, { content, name = `change ${this.last += 1}` } = {}) {
		// At its new place in the order, as others may have come in between.
		this.changes.delete(name);
		this.changes.set(name, { store, apply, content });
		this.write();
	}

	/// `content` is a record with an identifier, which is encrypted as a whole.
	put(store, keys, content) {
		this.add(store, (target, sealed) => target.put({ ...keys, sealed }), { content, name: `${store} ${JSON.stringify(keys)}` });
	}

	/// The epoch, the number, and what belongs to them.
	setSession(session) {
		this.session = session;
		this.add("values", values => values.put(session, "session"), { name: "session" });
	}

	/// What is not in a store yet, as it was given.
	waitingFor(name) {
		return [...this.present.values(), ...this.changes.values()].filter(({ store, content }) => store === name && content).map(({ content }) => content);
	}

	async write() {
		if (this.isWriting) return;

		this.isWriting = true;
		// What happens at the same moment is written at once.
		await Promise.resolve();

		while (this.changes.size) {
			const { changes, session } = this;

			[this.present, this.changes] = [changes, new Map()];

			let failure;

			try {
				const all = await Promise.all([...changes.values()].map(async ({ content, ...change }) => ({ ...change, sealed: content && await this.storage.seal(content) })));

				await this.storage.transact([...new Set(all.map(({ store }) => store))], "readwrite", transaction => applyInOrder(all, transaction, error => {
					failure = error;
					transaction.abort();
				}));
				this.present = new Map();
				this.written(session);
			} catch (error) {
				// Nothing of it was written. It comes before everything that has changed since.
				[this.present, this.changes] = [new Map(), new Map([...changes, ...this.changes])];
				this.failed(failure ?? error);
				await new Promise(resolve => setTimeout(resolve, retryPause));
			}
		}

		this.isWriting = false;
	}
}

/// The next change only begins when the one before has requested all that it does. Otherwise, a line that is deleted right after it was
/// changed would be written again.
function applyInOrder(changes, transaction, failed) {
	const next = index => {
		try {
			for (let place = index; place < changes.length; place += 1) {
				const { store, apply, sealed } = changes[place];
				const request = apply(transaction.objectStore(store), sealed);

				if (request) {
					request.addEventListener("success", () => next(place + 1));

					return;
				}
			}
		} catch (error) {
			failed(error);
		}
	};

	next(0);
}
