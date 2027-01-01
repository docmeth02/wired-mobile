// What the user has chosen for this phone.

import { announce } from "./changes.js";
import { phoneStore } from "./storage.js";

const defaults = {
	/// How long messages and lines are kept, in days. Without a number, for ever.
	keepDays: 30,
	/// Whether pictures are only loaded with a tap and avatars not at all, and the connection is checked less often.
	savesData: false,
	/// Whether the public chat says who comes, goes and changes their name.
	showsHappenings: true,
	/// Where the user was, and what the first start has asked already.
	place: undefined,
	hasAskedForNotifications: false,
};

export class Settings {
	values = defaults;

	async load() {
		this.values = { ...defaults, ...await phoneStore.get("settings") };
	}

	async change(change) {
		this.values = { ...this.values, ...change };
		announce("settings");
		await phoneStore.set("settings", this.values);
	}
}
