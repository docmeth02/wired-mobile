// The small parts that several pages are made of.

import { formatClock, formatLine } from "../format.js";
import { texts } from "../texts.js";
import { troubleOf } from "../data/outbox.js";
import { element, symbol } from "./dom.js";

const colorCount = 6;
const second = 1_000;
const wayStates = { direct: "way-direct", detour: "way-detour", slowDetour: "way-slow-detour", connecting: "way-connecting", none: "way-none" };

/// The color that belongs to a nick, as on the Mac.
const colorOf = nick => [...nick].reduce((sum, letter) => sum + letter.codePointAt(0), 0) % colorCount + 1;

export const nickLabel = nick => element("span", { class: `nick nick-${colorOf(nick)}`, dir: "auto" }, nick);

/// The picture of somebody, or the first letter of the nick. `owner` is the access, `size` one of the words in the style sheet.
export function avatar(access, server, { nick = "", icon, isIdle }, size) {
	const letter = [...new Intl.Segmenter().segment(nick)][0]?.segment.toUpperCase() ?? "";
	const result = element("span", { class: `avatar ${size} color-${colorOf(nick)}${isIdle ? " idle" : ""}`, "aria-hidden": "true" }, letter);

	if (icon) {
		showPicture(access, result, server, `icon ${icon}`, { do: "icon", icon }, address => {
			const image = element("img", { src: address, alt: "" });

			// The letter stays if it is no picture after all.
			image.addEventListener("load", () => {
				result.replaceChildren(image);
				result.classList.add("drawn");
			});
		});
	}

	return result;
}

// MARK: Pictures

/// Elements that wait for a picture, or show one.
const holders = new Map();

/// Calls `shown(address)` as soon as the picture is there, `failed()`, or `leftOut(load)` if it only comes when the user wants it. It is
/// held until the element is gone.
export function showPicture(access, host, server, id, question, shown, failed = () => {}, leftOut = () => {}) {
	host.dataset.held = "";
	holders.set(host, { access, server, id, holder: access.pictures.hold(server, id, question), shown, failed, leftOut });
	updatePicture(host);
}

function updatePicture(host) {
	const waiting = holders.get(host);
	const { address, failure, isLeftOut } = waiting.holder;

	if (address && !waiting.isShown) {
		waiting.isShown = true;
		waiting.shown(address);
	} else if (failure && !waiting.isShown) {
		waiting.failed();
	} else if (isLeftOut && !waiting.isLeftOut) {
		waiting.leftOut(() => waiting.access.pictures.ask(waiting.holder));
	}

	waiting.isLeftOut = isLeftOut;
}

/// Some have been loaded. Those of elements that are not on the page any more are let go.
export function updatePictures() {
	for (const [host, { access, server, id }] of holders) {
		if (host.isConnected) {
			updatePicture(host);
		} else {
			holders.delete(host);
			access.pictures.release(server, id);
		}
	}
}

// MARK: Headers

export const badge = (count, label) => count ? element("span", { class: "badge", role: "img", "aria-label": label }, `${count}`) : undefined;

export const dot = isOn => element("span", { class: `dot ${isOn ? "on" : ""}`, "aria-hidden": "true" });

export const wayLabel = state => texts.ways[state];
export const waySymbol = state => element("span", { class: `way ${state}` }, symbol(wayStates[state]));

/// The way in use to a computer, always at the top. It opens the page "Connection".
export const wayButton = (app, access = app.access) => element("button", {
	class: `symbol-button way ${access.session.state}`, type: "button", "aria-label": texts.connectionTo(access.name, wayLabel(access.session.state)), onclick: () => app.openConnection(access),
}, symbol(wayStates[access.session.state]));

/// Whether the server can be used right now.
const isOnline = (app, server) => Boolean(app.access.session.used) && server?.state?.kind === "connected";

/// By server, on all computers.
const unreadOnOthers = ({ computers, server }) => computers.all.flatMap(({ model }) => [...model.servers.keys()].filter(id => id !== server?.id).map(id => model.unreadMessages(id)));

/// The top of the four tabs: the server, the way, and what the tab adds on the right.
export function rootHeader(app, right) {
	const { server } = app;
	const others = unreadOnOthers(app).reduce((sum, count) => sum + count, 0);

	return element("header", { class: "bar" }, element("button", { class: "server-button", type: "button", onclick: () => app.openServers() },
		dot(isOnline(app, server)), element("span", { class: "title" }, server?.name ?? texts.servers), symbol("chevron-down", "small"),
		badge(others, texts.newOnOthers(others))), wayButton(app), element("span", { class: "spring" }), right);
}

/// What has to be the same for `rootHeader` to look the same.
export const rootHeaderState = app => {
	const { access, server } = app;

	return [server?.id, server?.name, isOnline(app, server), access.name, access.session.state, unreadOnOthers(app)];
};

/// The top of a page below a tab. `title` is a text or an element.
export const pushedHeader = (app, { back, backTo, title, right, access = app.access }) => element("header", { class: "bar pushed" },
	element("button", { class: "back", type: "button", onclick: () => app.goBack(backTo) }, symbol("chevron-left"), element("span", {}, back)),
	typeof title === "string" ? element("h1", { class: "title" }, title) : title, element("span", { class: "right" }, right, wayButton(app, access)));

export const largeTitle = title => element("h1", { class: "large-title" }, title);

export const sectionTitle = title => element("h3", { class: "section-title" }, title);

/// A row that leads somewhere, or only says something when there is no `onclick`.
export const row = ({ name, title, value, onclick, note }) => element(onclick ? "button" : "div", { class: "row", type: onclick && "button", onclick },
	name && symbol(name), element("span", { class: "row-text" }, element("span", {}, title), note && element("small", {}, note)), value !== undefined && element("span", { class: "row-value" }, value),
	onclick && symbol("chevron-right", "small"));

/// Two or more lists in the place of one. `parts` are pairs of a name and a title, and `chosen(name)` is called with another one.
export const segments = (label, parts, open, chosen) => element("div", { class: "segments", role: "group", "aria-label": label }, parts.map(([name, title]) => element("button", { type: "button", "aria-pressed": `${name === open}`, onclick: () => name !== open && chosen(name) }, title)));

/// A row with a menu of the system. `options` have a `value`, a `text`, and `isDisabled` if they can't be chosen.
export function selectRow({ title, note, value, options, isDisabled, change }) {
	const select = element("select", { "aria-label": title, disabled: isDisabled, onchange: () => change(select.value) },
		options.map(option => element("option", { value: option.value, selected: option.value === value, disabled: option.isDisabled }, option.text)));

	return element("label", { class: "row select-row" }, element("span", { class: "row-text" }, element("span", {}, title), note && element("small", {}, note)), select, symbol("up-down", "small"));
}

/// A row that turns something on or off. `change(isOn)` is called after a tap.
export function switchRow({ name, title, note, isOn, isDisabled, change }) {
	const result = element("button", {
		class: "row", type: "button", role: "switch", "aria-checked": `${isOn}`, disabled: isDisabled,
		onclick: () => {
			isOn = !isOn;
			result.setAttribute("aria-checked", `${isOn}`);
			change(isOn);
		},
	}, name && symbol(name), element("span", { class: "row-text" }, element("span", {}, title), note && element("small", {}, note)),
	element("span", { class: "switch", "aria-hidden": "true" }));

	return result;
}

export const note = text => element("p", { class: "note" }, text);

/// While something is loaded, or why it can't be.
export const waiting = () => element("p", { class: "note waiting", role: "status" }, texts.loading);

export const failure = (text, tryAgain) => element("div", { class: "failure", role: "status" }, element("p", {}, text), element("button", { class: "small-button", type: "button", onclick: tryAgain }, texts.tryAgain));

// MARK: What was not sent

/// What stands below something that has not gone out, with what the user can do.
export function unsentNote(app, item, { session, outbox } = app.access) {
	const trouble = troubleOf(item, session.epoch);
	const minutes = Math.floor((Date.now() - item.since) / 60_000);

	if (!trouble) return element("p", { class: "unsent" }, symbol("clock"), texts.notSentYet);

	const text = { failed: () => app.explain(item.error), unsure: () => texts.maybeSent, late: () => texts.notSent(minutes) }[trouble]();

	return [
		element("p", { class: "unsent failed" }, symbol("warn"), text),
		element("div", { class: "unsent-actions" },
			element("button", { class: "small-button filled", type: "button", onclick: () => outbox.sendAnyway(item) }, texts.send),
			element("button", { class: "small-button outlined dangerous", type: "button", onclick: () => outbox.remove(item) }, texts.delete)),
	];
}

/// What has to be the same for `unsentNote` to look the same.
export const unsentState = (app, item, { session } = app.access) => {
	const trouble = troubleOf(item, session.epoch);

	return [item.id, Boolean(item.isDone), trouble, trouble === "late" && Math.floor((Date.now() - item.since) / 60_000), item.error];
};

/// Counts down to the end of something, second by second. `left()` returns the seconds, and `ended()` is called once at the end.
export function countdown(left, ended) {
	// A screen reader only says it when it gets there, and not each second.
	const result = element("b", { class: "countdown", role: "timer" }, formatClock(left()));
	const timer = setInterval(() => {
		const seconds = left();

		if (result.isConnected && seconds > 0) {
			result.textContent = formatClock(seconds);

			return;
		}

		clearInterval(timer);

		if (result.isConnected) ended();
	}, second);

	return result;
}

export const timeLabel = (seconds, format = formatLine) => element("time", { datetime: new Date(seconds * 1000).toISOString() }, format(seconds));


/// With several computers, which one something is about. `chosen(access)` is called with another one.
export const computerRow = ({ computers }, access, chosen) => computers.areSeveral && selectRow({
	title: texts.computer, value: access.id, options: computers.all.map(({ id, name }) => ({ value: id, text: name })), change: id => chosen(computers.all.find(other => other.id === id)),
});
