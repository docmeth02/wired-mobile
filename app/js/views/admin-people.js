// Who is on a server, for those who run it: what the server knows of them, kicking, banning, and who is banned.

import { formatMoment } from "../format.js";
import { texts } from "../texts.js";
import { AdminPage, askTask, listState, taskButton } from "./admin-page.js";
import { element, show, showList, symbol } from "./dom.js";
import { notify, openSheet } from "./layers.js";
import { avatar, note, segments } from "./parts.js";

/// What the page is for. One of them is enough.
export const peopleWords = ["peopleDetails", "personDetails", "kick", "ban", "bans"];
/// So often the list of details is asked for at most, as people come and go.
const detailsPause = 5_000;

const timeSince = moment => texts.timeSpan(Math.max(0, Math.floor((Date.now() / 1000 - moment) / 60)));
const roleOf = ({ login, isMember }) => isMember === undefined ? login : texts.loginAndRole(login, isMember);

export class AdminPeoplePage extends AdminPage {
	title = texts.people;
	words = peopleWords;
	part = "online";
	loadedAt = 0;

	constructor(app) {
		super(app);
		this.rows = element("div", { class: "rows" });
		this.foot = element("div", {});
	}

	get lists() {
		return ["peopleDetails", "bans"].filter(this.can);
	}

	get people() {
		return this.access.model.peopleOf(this.server);
	}

	load() {
		this.loadedAt = Date.now();
		this.loadedFor = this.idsOfPeople();
		super.load();
	}

	idsOfPeople = () => this.people.map(({ id }) => id).join(" ");

	build() {
		const { app, admin, server, people } = this;
		const bans = admin.listOf(server, "bans");
		const hasBans = this.can("bans");

		// Servers only tell the details when they are asked.
		if (this.can("peopleDetails") && this.idsOfPeople() !== this.loadedFor && Date.now() - this.loadedAt > detailsPause) this.load();

		if (!hasBans) this.part = "online";

		show(this.tools, [this.part, people.length, bans.bans?.length, hasBans], () => hasBans && segments(texts.people, [
			["online", texts.onlineCount(people.length)], ["bans", texts.bansCount(bans.bans?.length)],
		], this.part, part => {
			this.part = part;
			this.update();
		}));

		if (this.part === "bans") {
			show(this.content, ["bans", bans, Math.floor(Date.now() / 60_000)], () => listState(bans, app, () => this.load(), () => this.buildBans(bans)));

			return;
		}

		show(this.content, "online", () => [this.rows, this.foot]);
		show(this.foot, [this.can("kick"), this.can("ban"), people.length], () => people.length ? (this.can("kick") || this.can("ban")) && note(texts.tapToRemove) : note(texts.nobodyHere));

		const details = new Map((admin.listOf(server, "peopleDetails").people ?? []).map(detail => [detail.person, detail]));
		const { user } = this.access.model.servers.get(server);

		showList(this.rows, people.map(({ id, nick, login, icon, isMember, isIdle }) => {
			const { client, activeSince, onlineSince } = details.get(id) ?? {};

			return {
				key: id, nick, icon, isIdle, isOwn: id === user, role: roleOf({ login, isMember }), client, isLinked: id !== user,
				idle: isIdle ? activeSince ? texts.idleFor(timeSince(activeSince)) : texts.idle : texts.active, online: onlineSince && texts.onlineFor(timeSince(onlineSince)),
			};
		}), item => this.buildPerson(item));
	}

	buildPerson({ key: id, nick, icon, isIdle, isOwn, role, client, idle, online }) {
		return element(isOwn ? "div" : "button", { class: "row person online-person", type: !isOwn && "button", onclick: !isOwn && (() => this.openPerson(id)) }, avatar(this.access, this.server, { nick, icon, isIdle }, "medium"),
			element("span", { class: "row-text" }, element("span", {}, element("b", { dir: "auto" }, nick), isOwn && element("span", { class: "faint" }, ` ${texts.you}`)), element("small", { dir: "auto" }, role), client && element("small", { dir: "auto" }, client)),
			element("span", { class: "times" }, element("span", {}, idle), online && element("small", {}, online)));
	}

	openPerson(id) {
		const { app, server } = this;
		const person = this.people.find(other => other.id === id);

		if (!person) return;

		const details = element("dl", {});
		const problem = element("p", { class: "problem" });
		const showDetails = ({ client, address, host, onlineSince }) => details.replaceChildren(...[
			[texts.client, client], [texts.address, address], [texts.hostName, host !== address && host], [texts.onlineSince, onlineSince && formatMoment(onlineSince)],
		].filter(([, value]) => value).map(([title, value]) => element("div", {}, element("dt", {}, title), element("dd", { dir: "auto" }, value))));

		showDetails(this.admin.listOf(server, "peopleDetails").people?.find(detail => detail.person === id) ?? {});
		openSheet(person.nick, close => [
			whoCard(app, server, person), details, problem,
			element("div", { class: "form" },
				element("button", { class: "button quiet", type: "button", onclick: () => { close(); app.openMessageTo(person); } }, texts.sendMessage),
				...["kick", "ban"].filter(this.can).map(task => element("button", { class: "button quiet dangerous", type: "button", onclick: () => { close(); openRemoval(app, server, person, task); } }, texts.removals[task].more))),
		]);

		if (this.can("personDetails")) this.access.ask({ do: "personDetails", server, person: id }).then(showDetails, error => { problem.textContent = app.explain(error); });
	}

	buildBans({ bans, isCut }) {
		return [
			element("div", { class: "rows" }, bans.map(({ id, end, nick, login, byNick, byLogin, reason, address }) => element("div", { class: "row ban" }, element("span", { class: "round-symbol" }, symbol("ban")),
				element("span", { class: "row-text" }, element("b", { dir: "auto" }, address || nick || login), element("small", { dir: "auto" }, texts.bannedBy(nick || login, byNick || byLogin, reason)),
					element("small", {}, end ? texts.banEnds(texts.timeSpan(Math.max(1, Math.ceil((end - Date.now() / 1000) / 60)))) : texts.banStays)),
				element("button", { class: "small-button", type: "button", "aria-label": texts.liftBanOf(address || nick), onclick: () => this.lift(id, address || nick) }, texts.lift)))),
			note(bans.length ? texts.bansNote : texts.noBans), isCut && note(texts.isCut),
		];
	}

	lift(ban, who) {
		askTask(this.app, { title: texts.liftQuestion(who), text: texts.liftNote, action: texts.liftBan, reason: texts.toLift(who), body: { do: "liftBan", server: this.server, ban }, isDangerous: false });
	}
}

const whoCard = (app, server, person) => element("div", { class: "who" }, avatar(app.access, server, { ...person, isIdle: false }, "large"),
	element("div", {}, element("b", { dir: "auto" }, person.nick), element("small", { dir: "auto" }, texts.onServer(roleOf(person), app.access.model.servers.get(server)?.name ?? ""))));

/// Says what happens and to whom, before somebody is kicked or banned. `task` is one of these.
function openRemoval(app, server, person, task) {
	const { nick, id } = person;
	const { title, points, action, reason } = texts.removals[task];
	const message = element("input", { autocomplete: "off", maxlength: "200" });

	openSheet(title(nick), close => element("form", { class: "form" }, whoCard(app, server, person),
		element("ul", { class: "points" }, points(nick).map((text, index) => element("li", {}, symbol(["leave", "ban", "chat"].at(task === "kick" && index ? 2 : index)), element("span", {}, text)))),
		element("label", {}, texts.message, message),
		...taskButton(app, {
			title: action(nick), look: "button danger", reason: () => reason(nick, app.access.model.servers.get(server)?.name ?? ""), body: () => ({ do: task, server, person: id, text: message.value.trim() }),
			done: ({ isBanned }) => {
				close();

				if (isBanned === false) notify(texts.notBanned(nick));
			},
		})), { done: texts.cancel });
}
