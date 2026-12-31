// Fills the places where lines of a public chat are missing. The phone was away for longer than the bouncer remembers, or the bouncer from
// the server. A gap stands among the lines as one of the kind "gap", so it is stored where it is, and shown until it is filled.

import { announce } from "./changes.js";

const partLength = 100;
/// So many parts come by themselves each time. The user can ask for more.
const maximumParts = 10;

export class Gaps {
	/// The keys of those that are being filled.
	filling = new Set();

	constructor(access) {
		this.access = access;
	}

	/// Tries all of a server that are in memory. One after the other, so that the server is not asked any more once it refuses.
	async fillAll(server) {
		for (const gap of this.access.model.tailOf(server).filter(({ kind, before }) => kind === "gap" && before !== undefined)) {
			await this.fill(server, gap);
		}
	}

	/// From its end to its beginning, so that what is there has no gap to the newest line.
	async fill(server, gap) {
		const { model } = this.access;

		if (this.filling.has(gap.key)) return;

		let rest = gap;

		try {
			for (let count = 0; rest && count < maximumParts; count += 1) {
				const { key, before } = rest;

				this.filling.add(key);

				const { entries, older } = await this.access.ask({ do: "history", server, before, limit: partLength });

				rest = model.fillGap(server, rest, entries, older);
				this.filling.delete(key);
			}
		} catch (error) {
			// It stays to be seen, and is tried again with the next way or connection of the server.
			console.info(`Missing lines could not be loaded: ${error.message}`);
			this.filling.delete(rest.key);
		}

		announce("lines");
	}
}
