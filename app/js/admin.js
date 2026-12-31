// The admin tasks of this phone: whether it may do them, what has to be shown before, and what servers have said about them. The bouncer
// decides and checks all of it. What is here only tells the pages what to show.

import { announce } from "./data/changes.js";
import { AskError } from "./link/session.js";
import { signWithPasskey } from "./passkey.js";

/// A challenge that is almost over could be so before the user has shown Face ID.
const challengeReserve = 60_000;

/// When something is over that takes so many seconds from now.
const endOf = seconds => seconds > 0 ? Date.now() + seconds * 1000 : 0;
const keyOf = (server, name) => `${server} ${name}`;
/// The lists, each with the name of what the user has to be able to do for it.
const listNames = ["peopleDetails", "bans", "accounts", "applications", "pages"];
const secondsUntil = end => Math.max(0, Math.ceil((end - Date.now()) / 1000));

export class Admin {
	isAllowed = false;
	/// "none", "passkey" or "pin".
	protection = "none";
	/// The identifier of the passkey, if this is the protection.
	passkey = undefined;
	wrongPINs = 0;
	openEnd = 0;
	pauseEnd = 0;
	/// What the next proof has to sign, by its purpose. It is there before the tap, as iOS may refuse to ask for Face ID after waiting for
	/// the network.
	challenges = new Map();
	/// Those that are on their way, by purpose.
	preparations = new Map();
	/// The last answers, or why there is none, by server and name of the list.
	lists = new Map();
	/// How often each was asked for. Only the last answer counts.
	loads = new Map();
	/// Those from before the server was away, which have to be loaded again before they are shown the next time.
	old = new Set();
	/// What was changed in accounts and is not saved yet, by a list as JSON that begins with the server.
	drafts = new Map();

	constructor(access) {
		this.access = access;
	}

	/// How it is for this phone. A bouncer that knows no admin tasks says nothing about them.
	take(body) {
		const { isAllowed = false, protection = "none", passkey, openFor, wrongPINs = 0, pauseFor } = body ?? {};

		Object.assign(this, { isKnown: Boolean(body), isAllowed, protection, passkey, wrongPINs, openEnd: endOf(openFor), pauseEnd: endOf(pauseFor) });

		if (!isAllowed) {
			this.lists.clear();
			this.drafts.clear();
		}

		announce("admin");
	}

	/// A draft can have a password in it.
	forgetServer(server) {
		for (const all of [this.lists, this.loads]) {
			[...all.keys()].filter(key => key.startsWith(keyOf(server, ""))).forEach(key => all.delete(key));
		}

		[...this.drafts.keys()].filter(key => JSON.parse(key)[0] === server).forEach(key => this.drafts.delete(key));
	}

	get isOpen() {
		return this.isAllowed && (this.protection === "none" || this.openFor > 0);
	}

	/// In seconds, as the bouncer has said it.
	get openFor() {
		return secondsUntil(this.openEnd);
	}

	get pauseFor() {
		return secondsUntil(this.pauseEnd);
	}

	/// Whether the user can do this on the server.
	can(server, word) {
		const { may = [], state } = this.access.model.servers.get(server) ?? {};

		return this.isAllowed && state?.kind === "connected" && may.includes(word);
	}

	/// Something that counts, or changes something. It is not stored, as a PIN must not be on the disk, and it goes only to the bouncer that is
	/// there now: a later one doesn't know whether it was done.
	async ask(body) {
		const { epoch } = this;

		return this.access.ask(body, { maySend: present => present === epoch });
	}

	/// That of the bouncer which has said last how it is. It stays when the connection is lost for a moment, for example after the phone was
	/// locked.
	get epoch() {
		return this.access.session?.have.epoch;
	}

	// MARK: Passkeys

	/// Gets a challenge for later, if there is none that is good for long enough.
	prepare(purpose) {
		if (!this.preparations.has(purpose)) this.preparations.set(purpose, this.getChallenge(purpose).finally(() => this.preparations.delete(purpose)));

		return this.preparations.get(purpose);
	}

	/// Without a passkey, there is nothing to sign.
	async getChallenge(purpose) {
		const { epoch } = this;
		const known = this.challenges.get(purpose);

		if (this.protection !== "passkey" || known?.epoch === epoch && known.end > Date.now() + challengeReserve) return;

		const { challenge, expiresIn } = await this.ask({ do: "challenge", purpose });

		this.challenges.set(purpose, { challenge, epoch, end: endOf(expiresIn) });
	}

	/// Asks for Face ID, and returns what the bouncer checks.
	async sign(purpose) {
		await this.prepare(purpose);

		const { challenge } = this.challenges.get(purpose);

		// Each is good once.
		this.challenges.delete(purpose);

		return signWithPasskey(this.passkey, challenge);
	}

	// MARK: Lists

	listOf(server, name) {
		return this.lists.get(keyOf(server, name)) ?? {};
	}

	/// What was there stays until the answer comes, also if it is an error.
	async load(server, name) {
		const key = keyOf(server, name);
		const number = (this.loads.get(key) ?? 0) + 1;
		let answer;

		this.loads.set(key, number);
		this.old.delete(key);

		// So that it is loaded again when it changes.
		if (!this.lists.has(key)) this.lists.set(key, {});

		try {
			answer = { ...await this.access.ask({ do: name, server }), isLoaded: true };
		} catch (error) {
			if (!(error instanceof AskError)) throw error;

			answer = { ...this.lists.get(key), error };
		}

		// It can have been locked out meanwhile.
		if (!this.isAllowed || this.loads.get(key) !== number) return;

		this.lists.set(key, answer);
		announce("admin");
	}

	/// The list is not what it was. Nobody waits for one that was never shown.
	loadAgain(server, name) {
		if (this.lists.has(keyOf(server, name))) this.load(server, name);
	}

	/// The server was away, so more can have changed. What the user can do there comes later than the server.
	noteReturn(server) {
		listNames.map(name => keyOf(server, name)).filter(key => this.lists.has(key)).forEach(key => this.old.add(key));
	}

	/// Loads what was not asked for since the server is there.
	loadOnce(server, name) {
		const key = keyOf(server, name);

		if (this.can(server, name) && (!this.lists.has(key) || this.old.has(key))) this.load(server, name);
	}
}
