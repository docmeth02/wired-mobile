// The accounts of a server: all of them, one of them, and new ones.

import { texts } from "../texts.js";
import { AdminPage, listState, taskButton } from "./admin-page.js";
import { element, show, showList, symbol, symbolButton } from "./dom.js";
import { notify, openSheet } from "./layers.js";
import { avatar, failure, note, row, sectionTitle, segments, selectRow, switchRow, waiting } from "./parts.js";
import { doAdmin } from "./proof.js";

/// The rows that are shown at once, as a server can have thousands of accounts.
const partLength = 100;
/// So many names can be asked for their groups at once.
const groupsLength = 50;
/// What stands before the name of a group elsewhere, so no name can begin with it, and none can have a colon.
const namePattern = "[^#:][^:]*";

const privilegeGroups = {
	basic: ["getUserInfo", "broadcast", "setTopic", "postNews", "clearNews"],
	files: ["download", "upload", "uploadAnywhere", "viewDropBoxes", "createFolders", "alterFiles", "deleteFiles"],
	users: ["createAccounts", "editAccounts", "deleteAccounts", "elevatePrivileges", "kickUsers", "banUsers", "cannotBeKicked"],
};
const rightGroups = {
	chat: ["read-history", "read-latest", "style-text", "react", "send-pictures", "moderate"],
	boards: ["read-boards", "start-topics", "write-replies", "manage-boards"],
	accounts: ["change-password", "edit-profile", "read-connects", "hide-activity", "invite", "approve-accounts", "page-sysop", "answer-pages", "change-settings", "read-events"],
};
const limitNames = ["downloadSpeed", "uploadSpeed", "downloads", "uploads"];
const maximumLimit = 4_000_000;

export class AccountsPage extends AdminPage {
	title = texts.accounts;
	words = ["accounts"];
	lists = ["accounts"];
	part = "user";
	search = "";
	shownCount = partLength;
	/// The groups of users by name, as far as the server was asked.
	groups = new Map();

	constructor(app) {
		super(app);
		this.rows = element("div", { class: "rows" });
		this.foot = element("div", {});
		this.switcher = element("div", {});
		this.field = element("input", {
			type: "search", placeholder: texts.search, "aria-label": texts.search, autocomplete: "off", autocapitalize: "off", spellcheck: "false",
			oninput: () => {
				this.search = this.field.value.trim().toLowerCase();
				this.shownCount = partLength;
				this.update();
			},
		});
		this.tools.append(this.switcher, element("div", { class: "search-field" }, this.field));
	}

	get headerState() {
		return this.can("createAccount");
	}

	headerButton = () => this.can("createAccount") && symbolButton("plus", texts.newAccount, () => openNewAccount(this.app, this.server, this.part));

	build() {
		const { app, admin, server, part, search } = this;
		const list = admin.listOf(server, "accounts");
		const { users = [], groups = [], isLoaded, isCut, error } = list;

		// Somebody can be in another group now.
		if (this.list !== list) {
			this.list = list;
			this.groups = new Map();
		}

		show(this.switcher, [part, users.length, groups.length], () => segments(texts.accounts, [["user", texts.usersCount(users.length)], ["group", texts.groupsCount(groups.length)]], part, other => {
			this.part = other;
			this.shownCount = partLength;
			this.update();
		}));

		if (!isLoaded) {
			show(this.content, ["none", error], () => listState(list, app, () => this.load()));

			return;
		}

		const found = (part === "user" ? users : groups).filter(name => name.toLowerCase().includes(search));
		const shown = found.slice(0, this.shownCount);
		const online = new Map();

		this.access.model.peopleOf(server).forEach(({ login }) => online.set(login, (online.get(login) ?? 0) + 1));

		show(this.content, "list", () => [this.rows, this.foot]);
		showList(this.rows, shown.map(name => ({ key: `${part} ${name}`, name, detail: part === "user" ? texts.accountDetail(this.groups.get(name), online.get(name) ?? 0) : undefined })), item => this.buildAccount(item));
		show(this.foot, [found.length - shown.length, found.length === 0, isCut], () => [
			found.length > shown.length && element("button", { class: "button plain", type: "button", onclick: () => {
				this.shownCount += partLength;
				this.update();
			} }, texts.showMore),
			!found.length && note(search ? texts.nothingFound : texts.noAccounts), isCut && note(texts.isCut),
		]);

		if (part === "user") this.loadGroups(shown);
	}

	buildAccount({ name, detail }) {
		return element("button", { class: "row two-lines account", type: "button", onclick: () => this.app.go([this.server, "more", "accounts", this.part, name]) }, avatar(this.access, this.server, { nick: name }, "medium"),
			element("span", { class: "row-text" }, element("b", { dir: "auto" }, name), detail && element("small", { dir: "auto" }, detail)), symbol("chevron-right", "small"));
	}

	/// They only say something more, so the list is there without them.
	async loadGroups(names) {
		const { app, server, groups } = this;
		const missing = names.filter(name => !groups.has(name)).slice(0, groupsLength);

		if (!missing.length || this.loadingGroups === groups) return;

		this.loadingGroups = groups;

		try {
			const { groups: found = {} } = await this.access.ask({ do: "accountGroups", server, names: missing });

			missing.forEach(name => groups.set(name, found[name]));
		} catch (error) {
			console.info(`The groups of the accounts are not known: ${error.message}`);
			missing.forEach(name => groups.set(name, undefined));
		}

		// Otherwise it was about an older list.
		if (this.loadingGroups !== groups) return;

		this.loadingGroups = undefined;
		this.update();
	}
}

/// The name and type stay as they are, as servers can't change them.
export class AccountPage extends AdminPage {
	words = ["accounts"];
	lists = ["accounts"];
	/// Counts the drafts that were asked for, as only the last one counts.
	draftNumber = 0;
	account = undefined;
	draft = undefined;
	obstacle = undefined;
	/// The account of the group, whose rights count.
	group = undefined;

	constructor(app, kind, name) {
		super(app);
		Object.assign(this, { kind, name, title: name });
		this.problem = element("p", { class: "problem page-problem", role: "alert" });
		this.tools.append(this.problem);
	}

	get back() {
		return { back: texts.accounts, backTo: [this.server, "more", "accounts"] };
	}

	/// What the user has changed is still there after looking at another page.
	get changes() {
		return this.admin.drafts.get(this.key) ?? {};
	}

	get key() {
		// Behind the same identifier, there can be another server or user after a change.
		const { address, login } = this.access.model.servers.get(this.server) ?? {};

		return JSON.stringify([this.server, address, login, this.kind, this.name]);
	}

	get headerState() {
		return [Object.keys(this.changes).length > 0, this.isSaving, Boolean(this.obstacle)];
	}

	headerButton = () => element("button", { class: "text-button strong", type: "button", disabled: !Object.keys(this.changes).length || this.isSaving || Boolean(this.obstacle), onclick: () => this.save() }, texts.save);

	load() {
		super.load();
		this.loadAccount();
	}

	async loadAccount() {
		const { app, admin, server, kind, name, key } = this;

		try {
			({ account: this.account } = await this.access.ask({ do: "account", server, kind, name }));
			this.failure = undefined;
			this.isGroupOld = true;
		} catch (error) {
			this.failure = error;
			this.update();

			return;
		}

		// Some of it can be as wanted by now.
		if (admin.drafts.has(key)) admin.drafts.set(key, differences(this.changes, this.account));

		await this.refresh();
	}

	/// Shows what the changes would do.
	async refresh() {
		this.update();

		try {
			await this.loadDraft();
			this.problem.textContent = "";
		} catch (error) {
			// Nobody knows what the server would say, so it can be tried.
			this.obstacle = undefined;
			this.problem.textContent = this.app.explain(error);
		}

		this.update();
	}

	/// What the automatic rights would be, and whether the server would take it.
	async loadDraft() {
		const { app, server, kind, name, changes } = this;
		const number = this.draftNumber += 1;

		if (!Object.keys(changes).length) {
			this.draft = this.obstacle = undefined;
		} else {
			const { account, obstacle, rights = [] } = await this.access.ask({ do: "draftAccount", server, kind, name, changes });

			if (number !== this.draftNumber) return;

			this.draft = account;
			this.obstacle = obstacle && texts.obstacles[obstacle](rights.map(right => texts.rights[right] ?? right));
		}

		await this.loadGroup();
	}

	/// The group of the account can be gone. Then another one can still be chosen.
	async loadGroup() {
		const { group } = this.shown;

		if (!this.isGroupOld && this.group?.name === (group || undefined)) return;

		if (this.group?.name !== group) this.group = undefined;

		this.groupFailure = undefined;
		this.isGroupOld = false;

		if (!group) return;

		let answer;

		try {
			answer = { group: (await this.access.ask({ do: "account", server: this.server, kind: "group", name: group })).account };
		} catch (error) {
			answer = { groupFailure: error };
		}

		// Another one can have been chosen meanwhile.
		if (this.shown.group === group) Object.assign(this, answer);
	}

	/// The account with all changes. Those that were made since the last draft are not in it yet.
	get shown() {
		return changed(this.draft ?? this.account, this.changes);
	}

	change(values) {
		this.noteChanges(values);

		return this.refresh();
	}

	/// `values` are changes as the bouncer wants them. What is as before is no change.
	noteChanges(values) {
		const changes = { ...this.changes };

		for (const [name, value] of Object.entries(values)) {
			changes[name] = typeof value === "object" ? { ...changes[name], ...value } : value;
		}

		this.admin.drafts.set(this.key, differences(changes, this.account));
	}

	async save() {
		const { app, admin, server, kind, name, key, changes } = this;

		this.isSaving = true;
		this.problem.textContent = "";
		this.update();

		try {
			if (await doAdmin(app, texts.toChangeAccount(name), { do: "changeAccount", server, kind, name, changes })) {
				const { password, ...later } = this.changes;

				// The user can have changed more meanwhile. What was saved is no change any more, but nobody can see that of a password.
				admin.drafts.set(key, password === changes.password ? later : { ...later, password });
				notify(texts.accountSaved);
				await this.loadAccount();
			}
		} catch (error) {
			this.problem.textContent = app.explain(error);
		}

		this.isSaving = false;
		this.update();
	}

	build() {
		const { app, admin, server, account, failure: problem, obstacle } = this;

		if (!account || problem) {
			show(this.content, ["none", problem], () => problem ? failure(app.explain(problem), () => this.loadAccount()) : waiting());

			return;
		}

		const { groups = [] } = admin.listOf(server, "accounts");
		const { shown, changes } = this;

		// The sheet with privileges is open over the page.
		this.updatePrivileges?.();

		// Somebody is typing there. The field says when they are done.
		if (this.content.contains(document.activeElement) && document.activeElement.matches("input")) return;

		show(this.content, [shown, changes, this.group, this.groupFailure, groups, obstacle, this.can("deleteAccount")], () => this.buildAccount(shown, groups));
	}

	buildAccount(shown, groups) {
		const { app, server, kind, name, changes, obstacle, groupFailure } = this;
		const isUser = kind === "user";
		const hasGroup = isUser && Boolean(shown.group);
		// Until it has come, nothing is said about it.
		const counting = hasGroup ? this.group : shown;

		return [
			obstacle && element("p", { class: "obstacle", role: "status" }, symbol("warn"), element("span", {}, obstacle)),
			element("div", { class: "account-head" }, avatar(this.access, server, { nick: name }, "profile"), element("div", {}, element("b", { dir: "auto" }, name), element("small", {}, texts.accountKinds[kind]), shown.inviter && element("small", { dir: "auto" }, texts.invitedBy(shown.inviter)))),
			element("div", { class: "rows" },
				isUser && row({ title: texts.password, value: changes.password ? texts.newPasswordSet : shown.hasPassword ? texts.passwordSet : texts.none, onclick: () => this.openPassword(shown) }),
				isUser && selectRow({
					title: texts.group, value: shown.group, change: group => this.change({ group }),
					// The group can be gone, or the list not there yet.
					options: ["", ...new Set([...groups, shown.group].filter(Boolean))].map(group => ({ value: group, text: group || texts.none })),
				})),
			hasGroup && note(texts.groupDecides(shown.group)),
			counting ? this.buildRights(counting, hasGroup) : groupFailure ? failure(app.explain(groupFailure), () => this.refresh()) : waiting(),
			Object.keys(changes).length > 0 && element("button", { class: "button plain", type: "button", onclick: () => this.discard() }, texts.discardChanges),
			this.can("deleteAccount") && element("button", { class: "button plain dangerous", type: "button", onclick: () => this.openDeletion() }, texts.deleteAccountMore),
		].flat();
	}

	buildRights({ privileges, limits, rights, mayGive }, isFixed) {
		return [
			sectionTitle(texts.privileges),
			element("div", { class: "rows" }, Object.entries(privilegeGroups).map(([group, names]) => row({
				title: texts.privilegeGroups[group], value: texts.someOf(names.filter(name => privileges[name]).length, names.length), onclick: () => this.openPrivileges(group, isFixed),
			}))),
			sectionTitle(texts.limits),
			element("div", { class: "rows" }, limitNames.map(name => this.buildLimit(name, limits[name] ?? 0, isFixed || !mayGive.limits))),
			rights && [sectionTitle(texts.rightsTitle), element("p", { class: "section-note" }, texts.rightsNote), Object.entries(rightGroups).map(([group, names]) => {
				const known = names.filter(name => rights[name]);

				return known.length > 0 && [sectionTitle(texts.rightGroups[group]), element("div", { class: "rows" }, known.map(name => this.buildRight(name, rights[name], isFixed, mayGive.rights.includes(name))))];
			})],
		].flat(3);
	}

	buildLimit(name, value, isDisabled) {
		const field = element("input", {
			inputmode: "numeric", pattern: "[0-9]*", autocomplete: "off", value: value || "", placeholder: texts.noLimit, disabled: isDisabled,
			oninput: () => {
				const number = Number(field.value.trim() || 0);

				if (Number.isInteger(number) && number >= 0 && number <= maximumLimit) this.noteChanges({ limits: { [name]: number } });

				this.update();
			},
			onchange: () => {
				// What was no number is not in the changes.
				field.value = this.shown.limits[name] || "";
				this.refresh();
			},
			onblur: () => this.update(),
		});

		return element("label", { class: "row limit-row" }, element("span", { class: "row-text" }, element("span", {}, texts.limitNames[name])), field);
	}

	buildRight(name, { setting, automatic }, isDisabled, canGive) {
		return selectRow({
			title: texts.rights[name], note: texts.rightNotes[name], value: setting, isDisabled, change: value => this.change({ rights: { [name]: value } }),
			options: [{ value: "automatic", text: texts.automatic(automatic) }, { value: "given", text: texts.yes, isDisabled: !canGive && setting !== "given" }, { value: "denied", text: texts.no }],
		});
	}

	openPrivileges(group, isFixed) {
		const host = element("div", {});

		this.updatePrivileges = () => {
			const { privileges, mayGive } = (isFixed ? this.group : this.shown) ?? {};

			if (privileges) {
				show(host, [privileges, mayGive], () => privilegeGroups[group].map(name => switchRow({
					title: texts.privilegeNames[name], isOn: Boolean(privileges[name]), isDisabled: isFixed || !privileges[name] && !mayGive.privileges.includes(name),
					change: isOn => this.change({ privileges: { [name]: isOn } }),
				})));
			}
		};
		openSheet(texts.privilegeGroups[group], () => [host, note(isFixed ? texts.groupDecides(this.shown.group) : texts.onlyOwnRights)], { closed: () => { this.updatePrivileges = undefined; } });
		this.updatePrivileges();
	}

	openPassword({ hasPassword }) {
		const field = passwordField();

		openSheet(texts.password, close => element("form", {
			class: "form",
			onsubmit: event => {
				event.preventDefault();
				close();
				this.change({ password: field.value });
			},
		}, element("label", {}, texts.newPassword, field), element("button", { class: "button primary", type: "submit" }, texts.usePassword),
		hasPassword && element("button", { class: "button quiet dangerous", type: "button", onclick: () => { close(); this.change({ password: "" }); } }, texts.removePassword), note(texts.accountPasswordNote)), { done: texts.cancel });
		field.required = true;
	}

	discard() {
		this.admin.drafts.delete(this.key);
		this.draft = this.obstacle = undefined;
		this.update();
		this.loadAccount();
	}

	openDeletion() {
		const { app, admin, server, kind, name, key } = this;
		let withEntries = false;

		openSheet(texts.deleteAccountQuestion(name), close => element("form", { class: "form" }, element("p", {}, texts.deleteAccountNotes[kind]),
			kind === "user" && this.can("deleteEntries") && switchRow({ title: texts.withEntries, note: texts.withEntriesNote, isOn: false, change: isOn => { withEntries = isOn; } }),
			...taskButton(app, {
				title: texts.deleteAccount, look: "button danger", reason: () => texts.toDeleteAccount(name), body: () => ({ do: "deleteAccount", server, kind, name, withEntries }),
				done: () => {
					close();
					admin.drafts.delete(key);
					app.goBack(this.back.backTo);
				},
			})), { done: texts.cancel });
	}
}

const passwordField = () => element("input", { type: "password", autocomplete: "new-password", maxlength: "255" });

/// Those of the changes that would make the account another one.
function differences({ password, group, privileges = {}, limits = {}, rights = {} }, account) {
	const only = (values, isOther) => {
		const others = Object.entries(values).filter(isOther);

		return others.length ? Object.fromEntries(others) : undefined;
	};
	const all = {
		// A new one is a change, also if it is the same.
		password: password === "" && !account.hasPassword ? undefined : password, group: group === account.group ? undefined : group,
		privileges: only(privileges, ([name, value]) => value !== account.privileges[name]), limits: only(limits, ([name, value]) => value !== account.limits[name]),
		rights: only(rights, ([name, setting]) => setting !== account.rights?.[name]?.setting),
	};

	return Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined));
}

/// An account as it is with these changes.
const changed = (account, { password, group = account.group, privileges, limits, rights = {} }) => ({
	...account, group, hasPassword: password === undefined ? account.hasPassword : password !== "",
	privileges: { ...account.privileges, ...privileges }, limits: { ...account.limits, ...limits },
	rights: account.rights && { ...account.rights, ...Object.fromEntries(Object.entries(rights).map(([name, setting]) => [name, { ...account.rights[name], setting }])) },
});

function openNewAccount(app, server, kind) {
	const { admin } = app.access;
	const form = element("form", { class: "form", id: "new-account" });
	const name = element("input", { required: true, pattern: namePattern, title: texts.accountNameNote, maxlength: "255", autocomplete: "off", autocapitalize: "off", spellcheck: "false" });
	const password = passwordField();
	const forUsers = element("div", {});
	let group = "";
	const update = () => show(forUsers, [kind, group], () => kind === "user" && [
		element("label", {}, texts.password, password),
		selectRow({ title: texts.group, value: group, change: value => { group = value; }, options: ["", ...admin.listOf(server, "accounts").groups ?? []].map(value => ({ value, text: value || texts.none })) }),
	]);
	const [problem, button, proof] = taskButton(app, {
		title: texts.create, look: "text-button strong last", form: form.id, reason: () => texts.toCreateAccount(name.value.trim()),
		body: () => ({ do: "createAccount", server, kind, name: name.value.trim(), changes: kind === "user" ? { password: password.value, group } : {} }),
		done: (_, { kind, name, changes }) => {
			layer.close();

			// Its rights are still to be chosen.
			if (!changes.group) app.go([server, "more", "accounts", kind, name]);
		},
	});

	form.append(...[
		problem, element("label", {}, texts.name, name),
		selectRow({ title: texts.type, value: kind, options: Object.entries(texts.accountKinds).map(([value, text]) => ({ value, text })), change: value => {
			kind = value;
			update();
		} }), forUsers, note(texts.newAccountNote), proof,
	].filter(Boolean));
	update();

	const layer = openSheet(texts.newAccount, () => form, { done: texts.cancel, action: button });
}
