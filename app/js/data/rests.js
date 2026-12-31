// When a server wants to be left alone. It refuses what is asked too often, and says when it can be asked again.

import { AskError } from "../link/session.js";

/// What servers count together, by one name for all of it. Everything else counts on its own.
const groups = { topics: "history", replies: "history", delete: "edit" };
/// Longer than any limit of a server. A timer can't count much further either.
const maximumRest = 24 * 60 * 60;

export class Rests {
	/// When each is over, by server and group.
	ends = new Map();

	/// `ended(server)` is called when one is over.
	constructor(ended) {
		this.ended = ended;
	}

	nameOf = ({ do: task, server }) => JSON.stringify([server, groups[task] ?? task]);

	/// So many milliseconds are left before this can be asked.
	left(body) {
		return Math.max(0, (this.ends.get(this.nameOf(body)) ?? 0) - Date.now());
	}

	/// Throws what the server would say as well.
	check(body) {
		const left = this.left(body);

		if (left) throw new AskError({ code: "refused", retryAfter: Math.ceil(left / 1000) });
	}

	note(body, { code, retryAfter }) {
		if (code !== "refused" || !(retryAfter > 0)) return;

		const name = this.nameOf(body);
		const time = Math.min(retryAfter, maximumRest) * 1000;
		const end = Date.now() + time;

		this.ends.set(name, end);
		setTimeout(() => {
			// It may have begun anew meanwhile.
			if (this.ends.get(name) !== end) return;

			this.ends.delete(name);
			this.ended(body.server);
		}, time);
	}
}
