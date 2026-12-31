// The admin tasks of the bouncer, as `docs/phone.md` describes them: their protection for each phone, and what servers answer.

import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";

const openTime = 300;
const challengeTime = 300;
const challengeCount = 4;
const wrongLimit = 5;
/// In seconds, after each wrong PIN from the fifth one.
const pauses = [300, 900, 1_800, 3_600];

/// What has to be open, by `do`.
export const lockedTasks = ["kick", "ban", "liftBan", "createAccount", "changeAccount", "deleteAccount", "decideApplication", "deletePage"];
/// What only asks.
export const adminQuestions = ["challenge", "peopleDetails", "personDetails", "bans", "accounts", "accountGroups", "account", "draftAccount", "applications", "pages"];
/// What each needs in `may`, if it has another name.
const words = { liftBan: "bans", accountGroups: "accounts", account: "accounts", draftAccount: "accounts", changeAccount: "accounts", decideApplication: "applications", deletePage: "pages" };

const sha256 = data => createHash("sha256").update(data).digest();

/// The permission and protection of one phone. `refuse(code, more)` throws what the phone gets.
export class AdminLock {
	isAllowed = false;
	protection = "none";
	openUntil = 0;
	pauseUntil = 0;
	wrongPINs = 0;
	challenges = [];

	constructor(now, address, refuse) {
		Object.assign(this, { now, address, refuse });
	}

	get isOpen() {
		return this.isAllowed && (this.protection === "none" || this.openUntil > this.now());
	}

	get state() {
		const left = end => end > this.now() ? end - this.now() : undefined;

		return { isAllowed: this.isAllowed, protection: this.protection, passkey: this.passkey?.id, isOpen: this.isOpen, openFor: this.protection === "none" ? undefined : left(this.openUntil), wrongPINs: this.wrongPINs, pauseFor: left(this.pauseUntil) };
	}

	challenge(purpose) {
		const challenge = randomBytes(32).toString("base64url");

		this.challenges = [...this.challenges, { challenge, purpose, end: this.now() + challengeTime }].slice(-challengeCount);

		return { challenge, expiresIn: challengeTime };
	}

	unlock({ proof }) {
		if (!this.isAllowed) this.refuse("adminOff");

		this.check(proof, "admin");
		this.openUntil = this.now() + openTime;
	}

	setProtection({ protection, pin, passkey, proof }) {
		if (this.protection !== "none") this.check(proof, "protection");

		Object.assign(this, { protection, pin, passkey, openUntil: 0, wrongPINs: 0, pauseUntil: 0 });
	}

	check(proof, purpose) {
		if (!proof) this.refuse("locked");

		if (this.protection === "pin") return this.checkPIN(proof);

		if (!proof.passkey || !this.isSigned(proof.passkey, purpose)) this.refuse("proofRefused");
	}

	checkPIN({ pin }) {
		if (!pin) this.refuse("proofRefused");

		if (this.pauseUntil > this.now()) this.refuse("pause", { count: this.wrongPINs, retryAfter: this.pauseUntil - this.now() });

		if (pin === this.pin) {
			this.wrongPINs = 0;

			return;
		}

		this.wrongPINs += 1;

		const pause = this.wrongPINs >= wrongLimit ? pauses[Math.min(this.wrongPINs - wrongLimit, pauses.length - 1)] : undefined;

		if (pause) this.pauseUntil = this.now() + pause;

		this.refuse("wrongPIN", { count: this.wrongPINs, retryAfter: pause });
	}

	isSigned({ id, clientData, authenticatorData, signature }, purpose) {
		const [client, authenticator] = [Buffer.from(clientData, "base64url"), Buffer.from(authenticatorData, "base64url")];
		const { type, challenge, origin } = JSON.parse(client);
		const known = this.challenges.find(other => other.challenge === challenge && other.purpose === purpose && other.end > this.now());
		const { origin: expected, hostname } = new URL(this.address());

		this.challenges = this.challenges.filter(other => other !== known);

		return Boolean(known) && id === this.passkey.id && type === "webauthn.get" && origin === expected && authenticator.subarray(0, 32).equals(sha256(hostname)) && (authenticator[32] & 5) === 5
			&& verify("sha256", Buffer.concat([authenticator, sha256(client)]), createPublicKey({ key: Buffer.from(this.passkey.publicKey, "base64url"), format: "der", type: "spki" }), Buffer.from(signature, "base64url"));
	}
}

const privileges = ["getUserInfo", "broadcast", "postNews", "clearNews", "setTopic", "download", "upload", "uploadAnywhere", "createFolders", "alterFiles", "deleteFiles", "viewDropBoxes", "createAccounts", "editAccounts", "deleteAccounts", "elevatePrivileges", "kickUsers", "banUsers", "cannotBeKicked"];
/// The rights, each with what it follows: a privilege, a password, or nothing.
const rights = {
	"read-history": "password", "read-latest": true, "style-text": true, "send-pictures": "password", react: true, moderate: "editAccounts", "read-boards": true, "start-topics": "postNews", "write-replies": "password", "manage-boards": "clearNews",
	"change-password": "password", "edit-profile": "password", "read-connects": "getUserInfo", "hide-activity": false, invite: "createAccounts", "approve-accounts": "createAccounts", "page-sysop": true, "answer-pages": "elevatePrivileges", "change-settings": "elevatePrivileges", "read-events": "elevatePrivileges",
};

const derive = (source, { privileges: given, hasPassword }) => typeof source === "boolean" ? source : source === "password" ? hasPassword : Boolean(given[source]);

/// What a server knows of its accounts, bans, applications and pages, and what the user can do with them. `refuse` as above.
export class AdminDesk {
	may = ["peopleDetails", "personDetails", "kick", "ban", "bans", "accounts", "createAccount", "deleteAccount", "deleteEntries", "applications", "pages"];
	details = new Map();
	bans = [];
	accounts = [];
	applications = [];
	pages = [];
	/// What the user of the phone can't give.
	missing = { privileges: [], rights: [], limits: false };

	add(kind, name, values = {}) {
		const account = { kind, name, group: "", hasPassword: kind === "group" || name !== "guest", limits: { downloadSpeed: 0, uploadSpeed: 0, downloads: 0, uploads: 0 }, settings: {}, ...values, privileges: Object.fromEntries(privileges.map(key => [key, Boolean(values.privileges?.includes(key))])) };

		this.accounts.push(account);

		return account;
	}

	find = ({ kind, name }) => this.accounts.find(account => account.kind === kind && account.name === name);

	describe({ settings, ...account }) {
		return {
			...account, rights: Object.fromEntries(Object.entries(rights).map(([name, source]) => [name, { setting: settings[name] ?? "automatic", automatic: derive(source, account) }])),
			mayGive: { privileges: privileges.filter(name => !this.missing.privileges.includes(name)), rights: Object.keys(rights).filter(name => !this.missing.rights.includes(name)), limits: !this.missing.limits },
		};
	}

	static change = (account, { password, group = account.group, privileges: given, limits, rights: chosen = {} }) => ({
		...account, group, hasPassword: password === undefined ? account.hasPassword : password !== "", privileges: { ...account.privileges, ...given }, limits: { ...account.limits, ...limits },
		settings: { ...account.settings, ...chosen },
	});

	/// Does what was asked, and returns the answer. `changed(list)` tells the phones.
	perform(server, task, body, { refuse, changed, emit, now }) {
		if (!this.may.includes(words[task] ?? task)) refuse("notPossible");

		const found = ["account", "draftAccount", "changeAccount", "deleteAccount"].includes(task) ? this.find(body) : undefined;

		if (["account", "changeAccount", "deleteAccount"].includes(task) && !found) refuse("refused", { number: 513, text: "Account not found" });

		switch (task) {
		case "peopleDetails": return { people: server.people.map(({ id, login }) => ({ person: id, ...this.details.get(login), address: undefined, host: undefined })) };
		case "personDetails": {
			const person = server.people.find(({ id }) => id === body.person);

			if (!person) refuse("personIsGone");

			return this.details.get(person.login);
		}
		case "kick":
		case "ban": {
			const person = server.people.find(({ id }) => id === body.person);

			if (!person) refuse("personIsGone");

			server.people = server.people.filter(other => other !== person);
			emit({ event: "left", person: person.id });

			if (task === "kick") return {};

			this.bans.unshift({ id: this.bans.length + 1, date: now, end: now + 3_600, nick: person.nick, login: person.login, isMember: person.isMember, byNick: "Alex", byLogin: "alex", reason: body.text, address: this.details.get(person.login)?.address });
			changed("bans");

			return { isBanned: true };
		}
		case "bans": return { bans: this.bans };
		case "liftBan":
			this.bans = this.bans.filter(({ id }) => id !== body.ban);

			return changed("bans");
		case "accounts": return Object.fromEntries(["user", "group"].map(kind => [`${kind}s`, this.accounts.filter(account => account.kind === kind).map(({ name }) => name).sort()]));
		case "accountGroups": return { groups: Object.fromEntries(this.accounts.filter(({ kind, name }) => kind === "user" && body.names.includes(name)).map(({ name, group }) => [name, group])) };
		case "account": return { account: this.describe(found) };
		case "draftAccount": {
			const account = this.describe(AdminDesk.change(found, body.changes));
			const names = Object.entries(account.rights).filter(([name, { setting, automatic }]) => this.missing.rights.includes(name) && (setting === "given" || setting === "automatic" && automatic)).map(([name]) => name);

			return { account, ...names.length && { obstacle: "rights", rights: names } };
		}
		case "createAccount": {
			if (this.find(body)) refuse("refused", { number: 514, text: "Account already exists" });

			const account = this.add(body.kind, body.name, { hasPassword: body.kind === "group" });

			Object.assign(account, AdminDesk.change(account, body.changes));

			return changed("accounts");
		}
		case "changeAccount":
			Object.assign(found, AdminDesk.change(found, body.changes));

			return changed("accounts");
		case "deleteAccount":
			this.accounts = this.accounts.filter(account => account !== found);

			return changed("accounts");
		case "applications": return { applications: this.applications };
		case "decideApplication":
			this.applications = this.applications.filter(({ login }) => login !== body.login);

			return changed("applications");
		case "pages": return { pages: this.pages };
		case "deletePage":
			this.pages = this.pages.filter(({ id }) => id !== body.page);

			return changed("pages");
		}
	}
}

/// Those of Harbor Lights in the design.
export function makeDesk(now) {
	const desk = new AdminDesk();
	const minutes = count => now - count * 60;

	for (const [login, client, idle, online, address] of [["alex", "via Mobile Access", 0, 527, "198.51.100.7"], ["guest", "Wired Classic 1.4.2 on macOS 12.7", 48, 378, "198.51.100.23"], ["juniper", "Wired Classic 2.1 on macOS 26.4", 26, 562, "203.0.113.5"], ["mira", "Wired Classic 2.1 on macOS 26.4", 0, 604, "203.0.113.9"],
		["noor", "Wired Classic 2.1 on macOS 15.7", 0, 549, "203.0.113.14"], ["okapi", "Wired Classic 2.0 on macOS 14.8", 0, 495, "203.0.113.77"], ["tomas", "Wired Classic 2.1 on Windows 11", 0, 508, "192.0.2.4"], ["wren", "Wired Classic 2.1 on Linux", 74, 421, "192.0.2.61"]]) {
		desk.details.set(login, { client, activeSince: minutes(idle), onlineSince: minutes(online), address, host: `${login}.example.net` });
	}

	desk.add("group", "crew", { privileges: ["getUserInfo", "download", "upload", "kickUsers", "banUsers", "createAccounts", "editAccounts"] });
	desk.add("group", "walkers", { privileges: ["download"] });
	["alex", "mira"].forEach(name => desk.add("user", name, { group: "crew" }));
	["guest", "heath", "ines", "juniper", "noor", "pelle", "runa", "tomas", "wren"].forEach(name => desk.add("user", name, { privileges: ["getUserInfo"] }));
	desk.add("user", "okapi", { privileges: ["getUserInfo", "download", "upload"], settings: { "read-history": "given", "send-pictures": "denied" }, inviter: "mira" });
	desk.bans.push({ id: 1, date: minutes(18), end: now + 42 * 60, nick: "Gull", login: "guest", isMember: false, byNick: "Mira", byLogin: "mira", reason: "Spam in the chat", address: "198.51.100.90" });
	desk.applications.push({ login: "heron", date: minutes(75), text: "I run the tape label two piers down. Mira said I should ask here.", address: "203.0.113.40" }, { login: "gull_23", date: minutes(697), text: "", address: "203.0.113.41" });
	desk.pages.push({ id: 1, date: minutes(125), nick: "Wren", login: "wren", isMember: true, icon: "wren", conversation: "harbor wren", text: "The clock of the server is an hour off since Sunday." });

	return desk;
}
