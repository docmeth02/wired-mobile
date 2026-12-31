import { texts } from "../texts.js";
import { isPost } from "../data/outbox.js";
import { element, show, symbol } from "./dom.js";
import { openSheet } from "./layers.js";
import { dot, note, sectionTitle, unsentNote, unsentState, wayLabel, waySymbol } from "./parts.js";

const legend = ["direct", "detour", "slowDetour", "connecting", "none"];

/// The page "Connection": the way in use in words, the other ways, and what waits on this phone.
export function openConnection(app, access) {
	const host = element("div", {});
	const state = () => [access.session.state, access.name, ways(access), access.outbox.unsent.map(item => unsentState(app, item, access)), servers(access)];
	const update = () => show(host, state(), () => build(app, access, () => layer.close()));
	const stop = app.whileOpen(update);
	const layer = openSheet(texts.connection, () => host, { closed: stop });

	update();
}

function ways({ session }) {
	return session.ways.filter(({ name }) => !session.missing.has(name)).map(({ name }) => {
		const line = session.lines.get(name);

		return { name, isOpen: Boolean(line), delay: line?.delay, isUsed: line !== undefined && line === session.used };
	});
}

const servers = ({ model }) => [...model.servers.values()].map(({ name, state }) => [name, state.kind]);

function build(app, access, close) {
	const { session, outbox, name } = access;
	const { state, used } = session;
	const wanted = [...access.model.servers.values()].filter(server => server.state.kind !== "off");
	const lost = wanted.filter(server => server.state.kind !== "connected");

	return [
		element("div", { class: "hero" }, element("span", { class: "hero-symbol" }, waySymbol(state)), element("div", {}, element("h3", {}, texts.wayTo[state](name)),
			element("p", {}, used?.delay === undefined ? texts.wayNotes[state] : texts.wayWithDelay(texts.wayNotes[state], used.delay)))),
		outbox.unsent.length > 0 && [sectionTitle(texts.waitingHere), outbox.unsent.map(item => element("div", { class: "row waiting-item" }, element("div", { class: "row-text" }, element("span", { dir: "auto" }, describe(access, item)), unsentNote(app, item, access))))].flat(),
		sectionTitle(texts.waysTo(name)),
		ways(access).map(way => element("div", { class: "row way-row" }, waySymbol(way.name), element("span", { class: "row-text" }, element("b", {}, wayLabel(way.name)), element("small", {}, texts.wayRows[way.name])),
			element("span", { class: "row-value" }, way.isOpen ? texts.wayState(way.isUsed, way.delay) : texts.notOpen), way.isUsed && element("span", { class: "used", role: "img", "aria-label": texts.inUse }, symbol("check")))),
		sectionTitle(name),
		used && element("div", { class: "row status" }, symbol("desktop"), element("b", {}, texts.isRunning)),
		element("button", { class: "row status", type: "button", onclick: () => { close(); app.openServers(); } }, dot(wanted.length > lost.length), element("span", { class: "row-text" }, element("b", {}, texts.connectedTo(wanted.length - lost.length, wanted.length)),
			lost.length > 0 && element("small", {}, texts.serversLost(lost.map(server => server.name)))), symbol("chevron-right", "small")),
		sectionTitle(texts.symbols),
		element("div", { class: "legend" }, legend.map(way => element("div", {}, waySymbol(way), element("small", {}, wayLabel(way))))),
		note(texts.encrypted(name)),
	].flat();
}

/// What something in the outbox is about.
export function describe(access, item) {
	const { do: task, text, title, server } = item.body;
	const name = access.model.servers.get(server)?.name ?? "";

	if (isPost(item)) return title ?? (text || texts.picture);

	return texts.tasks[task]?.(name, item.body) ?? task;
}
