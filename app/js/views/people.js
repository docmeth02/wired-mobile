import { texts } from "../texts.js";
import { element, show, symbol } from "./dom.js";
import { openSheet } from "./layers.js";
import { avatar, note, sectionTitle } from "./parts.js";

export const peopleState = ({ people, user, state }) => [people, user, state.kind];

/// Those who are here, and those who have not done anything for a while. `chosen(person)` is what a tap does.
export function peopleList(app, info, chosen = person => app.openMessageTo(person)) {
	const { people = [], user } = info;
	const groups = [[texts.hereCount, people.filter(({ isIdle }) => !isIdle)], [texts.idleCount, people.filter(({ isIdle }) => isIdle)]];

	if (!people.length) return note(texts.nobodyHere);

	return groups.filter(([, group]) => group.length).map(([title, group]) => [sectionTitle(title(group.length)), group.map(person => personRow(app, info, person, person.id === user, chosen))]).flat(2);
}

/// Without `chosen`, it only says who it is.
export function personRow(app, { id }, person, isOwn, chosen) {
	const { nick, status, isMember, isAdmin } = person;
	const content = [
		avatar(app.access, id, person, "medium"),
		element("span", { class: "row-text" }, element("span", {}, element("b", { dir: "auto" }, nick), isOwn && element("span", { class: "faint" }, ` ${texts.you}`), isAdmin && element("span", { role: "img", "aria-label": texts.admin, class: "admin" }, symbol("shield"))),
			status && element("small", { dir: "auto" }, status)),
		isMember !== undefined && element("span", { class: "role" }, isMember ? texts.member : texts.guest),
	];

	if (isOwn || !chosen) return element("div", { class: "row person" }, content);

	return element("button", { class: "row person", type: "button", "aria-label": texts.messageTo(nick), onclick: () => chosen(person) }, content);
}

/// The people of the server in use. A tap writes to somebody. `above(close)` returns what stands before them.
export function openPeople(app, { title = texts.people, above = () => {} } = {}) {
	const host = element("div", {});
	const update = () => app.server && show(host, peopleState(app.server), () => peopleList(app, app.server, person => {
		layer.close();
		app.openMessageTo(person);
	}));
	const stop = app.whileOpen(update);
	const layer = openSheet(title, close => [above(close), host, note(texts.tapToWrite)], { closed: stop });

	update();
}
