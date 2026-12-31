// Whoever wants an account on a server, and what was written to those who run it.

import { formatMoment } from "../format.js";
import { texts } from "../texts.js";
import { AdminPage, askTask, listState, runTask } from "./admin-page.js";
import { element, show } from "./dom.js";
import { avatar, note, sectionTitle } from "./parts.js";

export class ApplicationsPage extends AdminPage {
	title = texts.applicationsAndPages;
	words = ["applications", "pages"];

	get lists() {
		return this.words.filter(this.can);
	}

	build() {
		const { app, admin, server, lists } = this;
		const states = lists.map(name => [name, admin.listOf(server, name)]);
		const builders = { applications: list => this.buildApplications(list), pages: list => this.buildPages(list) };

		// The day of each can become another one.
		show(this.content, [states, new Date().toDateString()], () => states.flatMap(([name, list]) => listState(list, app, () => admin.load(server, name), () => builders[name](list))));
	}

	buildApplications({ applications, isCut }) {
		return [
			sectionTitle(texts.applicationsCount(applications.length)), element("p", { class: "section-note" }, applications.length ? texts.applicationsNote : texts.noApplications),
			...applications.map(({ login, date, text, address }) => this.buildItem({ nick: login }, [formatMoment(date), address].filter(Boolean).join(" · "), text, [
				element("button", { class: "button quiet dangerous", type: "button", "aria-label": texts.declineOf(login), onclick: () => this.decline(login) }, texts.declineMore),
				element("button", { class: "button primary", type: "button", "aria-label": texts.acceptOf(login), onclick: () => runTask(this.app, texts.toAccept(login), { do: "decideApplication", server: this.server, login, isAccepted: true }) }, texts.accept),
			])),
			isCut && note(texts.isCut),
		];
	}

	decline(login) {
		askTask(this.app, { title: texts.declineQuestion(login), text: texts.declineNote, action: texts.decline, reason: texts.toDecline(login), body: { do: "decideApplication", server: this.server, login, isAccepted: false } });
	}

	buildPages({ pages, isCut }) {
		return [
			sectionTitle(texts.pagesCount(pages.length)), element("p", { class: "section-note" }, pages.length ? texts.pagesNote : texts.noPages),
			...pages.map(({ id, date, nick, login, icon, text, conversation }) => this.buildItem({ nick: nick || login, icon }, formatMoment(date), text, [
				conversation && element("button", { class: "button quiet", type: "button", onclick: () => this.app.go([this.server, "messages", conversation]) }, texts.sendMessage),
				element("button", { class: "button quiet dangerous", type: "button", "aria-label": texts.deletePageOf(nick || login), onclick: () => this.deletePage(id, nick || login) }, texts.deleteForAll),
			])),
			isCut && note(texts.isCut),
		];
	}

	deletePage(page, nick) {
		askTask(this.app, { title: texts.deletePageQuestion, text: texts.deletePageNote, action: texts.deleteForEverybody, reason: texts.toDeletePage(nick), body: { do: "deletePage", server: this.server, page } });
	}

	buildItem(person, detail, text, buttons) {
		return element("article", { class: "request", "aria-label": person.nick }, element("div", { class: "request-head" }, avatar(this.access, this.server, person, "medium"),
			element("div", {}, element("b", { dir: "auto" }, person.nick), element("small", {}, detail))), element("p", { class: text ? "" : "faint", dir: "auto" }, text || element("i", {}, texts.noText)), element("div", { class: "request-buttons" }, buttons));
	}
}
