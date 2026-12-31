import { texts } from "../texts.js";
import { element, show, showList, symbol, symbolButton } from "./dom.js";
import { ask, notify, openSheet } from "./layers.js";
import { badge, computerRow, dot, note, sectionTitle } from "./parts.js";

const second = 1_000;

/// The list of servers: another one is chosen here, connected, added or removed.
export function openServers(app) {
	const host = element("div", {});
	const update = () => serverList(app, host, () => layer.close());
	const stop = app.whileOpen(update);
	// For the time until the next try.
	const timer = setInterval(update, second);
	const layer = openSheet(texts.servers, () => [host, note(app.computers.areSeveral ? texts.serversOfSeveral : texts.serversNote(app.access.name))], {
		closed: () => {
			stop();
			clearInterval(timer);
		},
	});

	update();
}

/// Fills `host` with the groups. `chosen()` is called when a server was opened.
function serverList(app, host, chosen = () => {}) {
	showGroups(app, host, server => describe(app, server), item => buildServer(app, item, chosen));
}

/// The servers by their state, each with what `describe(server)` returns, and a button for another one.
export function showGroups(app, host, describe, build) {
	const all = app.computers.servers;
	const groups = [
		[texts.connected, all.filter(({ state }) => state.kind === "connected")],
		[texts.notConnected, all.filter(({ state }) => !["connected", "off"].includes(state.kind))],
		[texts.bookmarks, all.filter(({ state }) => state.kind === "off")],
	].filter(([, group]) => group.length);

	showList(host, [
		...groups.flatMap(([title, group]) => [{ key: title, isTitle: true }, ...group.map(describe)]),
		{ key: "add", isAdd: true },
	], item => {
		if (item.isAdd) return element("button", { class: "row add", type: "button", onclick: () => openServerForm(app) }, symbol("plus"), element("span", {}, texts.addServerMore));

		return item.isTitle ? sectionTitle(item.key) : build(item);
	});
}

/// Connects a server that isn't connected, or leaves it. `look` is that of the button with a text.
export function connectionButton(app, { id: server, name, kind, fingerprint }, look) {
	if (fingerprint) return element("button", { class: look, type: "button", "aria-label": texts.checkCertificateOf(name), onclick: () => askAboutCertificate(app, { id: server, name, state: { fingerprint } }) }, texts.checkCertificate);

	if (kind === "connected") {
		return symbolButton("eject", texts.disconnectFrom(name), () => ask(texts.disconnectQuestion(name), texts.disconnectNote, texts.disconnect, () => app.perform({ do: "disconnect", server })));
	}

	return kind !== "connecting" && element("button", { class: look, type: "button", "aria-label": texts.connectTo(name), onclick: () => app.perform({ do: "connect", server }) }, kind === "off" ? texts.connect : texts.tryNow);
}

/// With several computers, whether nobody knows how a server is, as its own one can't be reached. The banner only says it of the computer
/// of the open server.
export const isOutOfReach = ({ computers }, server) => computers.areSeveral && computers.of(server).session.state === "none";

function describe(app, { id, name, address, login, state, people = [], user }) {
	const access = app.computers.of(id);
	const { areSeveral } = app.computers;
	const count = access.model.unreadMessages(id);
	const isAway = isOutOfReach(app, id);
	const nick = people.find(person => person.id === user)?.nick ?? login;
	const notes = {
		connected: () => count ? texts.newMessages(nick, count) : texts.nickAndHere(nick, people.filter(({ isIdle }) => !isIdle).length),
		off: () => texts.asLogin(login),
	};

	return { key: id, name: name || address, kind: state.kind, fingerprint: state.fingerprint, note: isAway ? texts.unreachable(access.name) : notes[state.kind]?.() ?? texts.stateNote(state), isAway, computer: areSeveral && access.name, count, isSelected: id === app.server?.id };
}

function buildServer(app, { key: server, name, kind, fingerprint, note: text, isAway, computer, count, isSelected }, chosen) {
	return element("div", { class: `server-row ${isSelected ? "selected" : ""}` },
		element("button", { class: "row", type: "button", "aria-current": isSelected && "true", onclick: () => { chosen(); app.chooseServer(server); } }, dot(kind === "connected" && !isAway), element("span", { class: "row-text" }, element("b", { dir: "auto" }, name), element("small", {}, text), computer && element("small", { class: "of-computer", dir: "auto" }, symbol("desktop"), computer)), badge(count, texts.unread(count))),
		connectionButton(app, { id: server, name, kind, fingerprint }, "small-button"),
		symbolButton("ellipsis", texts.moreAbout(name), () => openServer(app, server)));
}

/// Only the user can say that another certificate is right.
export function askAboutCertificate(app, { id: server, name, state: { fingerprint } }) {
	ask(texts.certificateQuestion(name), [texts.certificateNote(app.computers.of(server).name), element("code", { class: "fingerprint" }, fingerprint)], texts.trustServer, () => app.perform({ do: "acceptCertificate", server, fingerprint }));
}

/// What can be done with a server, and what it says about itself.
export function openServer(app, id) {
	const host = element("div", {});
	const update = () => {
		const server = app.computers.of(id)?.model.servers.get(id);

		if (server) show(host, [server.name, server.address, server.login, server.about, server.state], () => buildInfo(app, server, () => layer.close()));
	};
	const stop = app.whileOpen(update);
	const layer = openSheet(texts.serverInfo, () => host, { closed: stop });

	update();
}

const buildInfo = (app, server, close) => [
	element("div", { class: "padded" }, element("h3", { class: "info-title", dir: "auto" }, server.name || server.address), server.about && element("p", { dir: "auto" }, server.about)),
	element("dl", {}, [[texts.address, server.address], [texts.login, server.login || texts.guest], [texts.state, server.state.kind === "connected" ? texts.connected : server.state.kind === "off" ? texts.notConnected : texts.stateNote(server.state)]]
		.map(([title, value]) => element("div", {}, element("dt", {}, title), element("dd", {}, value)))),
	element("div", { class: "form" },
		element("button", { class: "button quiet", type: "button", onclick: () => { close(); openServerForm(app, { server }); } }, texts.changeServer),
		element("button", {
			class: "button quiet dangerous", type: "button",
			onclick: () => ask(texts.removeServerQuestion(server.name || server.address), texts.removeServerNote(app.computers.of(server.id).name), texts.removeServer, () => {
				close();
				app.perform({ do: "removeServer", server: server.id });
			}),
		}, texts.removeServer)),
];

/// Adds a server, or changes one. `address` can come from a link. With several computers, the user says which one shall connect to it.
export function openServerForm(app, { server, address = server?.address } = {}) {
	const input = (name, value, properties = {}) => element("input", { name, value, autocomplete: "off", autocapitalize: "none", spellcheck: "false", ...properties });
	let access = app.computers.of(server?.id) ?? app.access;
	const keeper = note(texts.passwordNote(access.name));
	const problem = element("p", { class: "problem", role: "alert" });
	const submit = element("button", { class: "button primary", type: "submit" }, server ? texts.save : texts.addServer);

	// Whether the computer has said that it needs one. Then an empty one says that there is none.
	let needsPassword = false;

	const send = async (form, close) => {
		const all = Object.fromEntries(new FormData(form));
		// What is empty at first says that something is there, but not what. So it only counts if the user has filled it.
		const known = { address: server?.address, login: server?.login ?? "", password: needsPassword ? undefined : "", nick: "" };
		const values = server ? Object.fromEntries(Object.entries(all).filter(([name, value]) => value !== known[name])) : all;

		// A guest has no password, so the one of the login before must not stay. For another address, the computer wants to hear that.
		if (server && all.login === "" && (values.login ?? values.address) !== undefined) {
			values.password ??= "";
		}

		if (server && !Object.keys(values).length) {
			close();

			return;
		}

		problem.textContent = "";
		submit.disabled = true;

		const work = access.perform(server ? { do: "changeServer", server: server.id, ...values } : { do: "addServer", ...values });

		if (!access.session.used) {
			notify(texts.waitsFor(access.name));
			close();

			return;
		}

		let answer;

		try {
			answer = await work;
		} catch (error) {
			problem.textContent = app.explain(error);
			submit.disabled = false;
			needsPassword = error.code === "needsPassword";

			return;
		}

		close();

		if (answer.server) app.chooseServer(answer.server);
	};

	openSheet(server ? texts.changeServer : texts.addServer, close => element("form", {
		class: "form",
		onsubmit: event => {
			event.preventDefault();
			send(event.target, close);
		},
	}, !server && computerRow(app, access, chosen => {
		access = chosen;
		keeper.textContent = texts.passwordNote(access.name);
	}), element("label", {}, texts.address, input("address", address, { required: true, inputmode: "url", placeholder: "wired.example.org", autofocus: !address })),
	element("label", {}, texts.login, input("login", server?.login, { placeholder: texts.guest })),
	element("label", {}, texts.password, input("password", undefined, { type: "password", placeholder: server && texts.unchanged })),
	element("label", {}, texts.nick, input("nick", undefined, { autocapitalize: "words", placeholder: server && texts.unchanged })),
	problem, submit, keeper), { done: texts.cancel });
}
