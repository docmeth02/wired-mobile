// The last tab: the user, and what belongs to this phone.

import { texts } from "../texts.js";
import { peopleWords } from "./admin-people.js";
import { bannerState, buildBanner } from "./banner.js";
import { element, show, symbol } from "./dom.js";
import { ask, openSheet } from "./layers.js";
import { avatar, badge, note, rootHeader, rootHeaderState, row, sectionTitle, switchRow } from "./parts.js";
import { notificationState, openNotifications } from "./notifications.js";
import { Page } from "./page.js";
import { openProfile } from "./profile.js";
import { openServer } from "./servers.js";

/// In days. The last one is for ever.
const keepChoices = [7, 30, 90, 365, undefined];

export class MorePage extends Page {
	update() {
		const { app } = this;
		const { server, access, computers } = app;
		const own = server && access.model.ownPerson(server);

		show(this.header, rootHeaderState(app), () => rootHeader(app));
		show(this.banner, bannerState(app), () => buildBanner(app));
		show(this.content, [own, server?.id, server?.name, computers.all.map(({ name }) => name), computers.settings.values.keepDays, notificationState(), this.adminState()], () => [
			own && element("button", { class: "row profile", type: "button", onclick: () => openProfile(app, own) }, avatar(access, server.id, { ...own, isIdle: false }, "profile"),
				element("span", { class: "row-text" }, element("b", { dir: "auto" }, own.nick), element("small", { dir: "auto" }, own.status || texts.noStatus)), symbol("chevron-right", "small")),
			server && [sectionTitle(server.name || server.address), row({ name: "info", title: texts.serverInfo, onclick: () => openServer(app, server.id) })],
			this.buildAdmin(),
			sectionTitle(texts.thisPhone),
			row({ name: "bell", title: texts.notifications, value: texts.notificationStates[notificationState()], onclick: () => openNotifications(app) }),
			row({ name: "clock", title: texts.keepMessages, value: texts.days(computers.settings.values.keepDays), onclick: () => openKeeping(app) }),
			switchRow({ name: "photo", title: texts.dataSaver, note: texts.dataSaverNote, isOn: computers.settings.values.savesData, change: isOn => computers.saveData(isOn).catch(error => access.storageFailed(error)) }),
			switchRow({ name: "people", title: texts.happenings, note: texts.happeningsNote, isOn: computers.settings.values.showsHappenings, change: isOn => computers.settings.change({ showsHappenings: isOn }).catch(error => access.storageFailed(error)) }),
			row({ name: "desktop", title: texts.mobileAccess, value: computers.areSeveral ? texts.countComputers(computers.all.length) : access.name, onclick: () => app.go([server?.id ?? "", "more", "access"]) }),
		].flat());
	}

	/// What the page says about admin tasks, or nothing if this phone may do none.
	adminState() {
		const { access: { admin, model }, server } = this.app;

		if (!admin.isAllowed) return undefined;

		const can = word => server && admin.can(server.id, word);
		const requests = ["applications", "pages"].filter(can);

		["accounts", ...requests].forEach(name => server && admin.loadOnce(server.id, name));

		return {
			isLocked: !admin.isOpen, protection: admin.protection, online: peopleWords.some(can) ? model.peopleOf(server.id).length : undefined,
			hasAccounts: can("accounts"), accounts: admin.listOf(server?.id, "accounts").users?.length,
			hasRequests: requests.length > 0, requests: requests.reduce((sum, name) => sum + (admin.listOf(server.id, name)[name]?.length ?? 0), 0),
		};
	}

	buildAdmin() {
		const { app } = this;
		const state = this.adminState();

		if (!state) return undefined;

		const open = page => () => app.go([app.server?.id ?? "", "more", page]);

		return [
			element("div", { class: "section-head" }, sectionTitle(texts.adminTasks), state.isLocked && element("span", { class: "locked" }, symbol("lock"), texts.locked)),
			state.online !== undefined && row({ name: "people", title: texts.people, value: texts.countOnline(state.online), onclick: open("people") }),
			state.hasAccounts && row({ name: "person", title: texts.accounts, value: state.accounts, onclick: open("accounts") }),
			state.hasRequests && row({ name: "bell", title: texts.applicationsAndPages, value: badge(state.requests, texts.waitingRequests(state.requests)), onclick: open("applications") }),
			row({ name: "shield", title: texts.protection, value: texts.protections[state.protection], onclick: open("protection") }),
		];
	}
}

function openKeeping(app) {
	const { computers, access } = app;
	const { settings } = computers;

	openSheet(texts.keepMessages, close => [
		element("div", { role: "radiogroup", "aria-label": texts.keepMessages }, keepChoices.map(days => {
			const isChosen = settings.values.keepDays === days;

			return element("button", {
				class: "row", type: "button", role: "radio", "aria-checked": `${isChosen}`,
				onclick: () => {
					close();

					const change = () => computers.keep(days).catch(error => access.storageFailed(error));

					if (days && days < (settings.values.keepDays ?? Infinity)) {
						ask(texts.keepLess(texts.days(days)), texts.keepLessNote, texts.deleteOlder, change);
					} else {
						change();
					}
				},
			}, element("span", { class: "row-text" }, texts.days(days)), isChosen && symbol("check"));
		})),
		note(texts.keepNote),
	]);
}
