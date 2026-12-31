// What opens over a page: sheets, menus and questions. They are dialogs of the browser, which keeps the focus in them, gives it back
// afterwards, and closes them with Escape or the gesture for back.

import { texts } from "../texts.js";
import { element, symbol } from "./dom.js";

const closingDistance = 90;
/// What `notify` says. It is a part of the page from the start, so that screen readers read it.
const notice = document.getElementById("notice");

/// Shows a dialog with `content`. It ends with a tap beside it or `close()`, and then calls `closed`.
export function openLayer(look, label, content, closed = () => {}) {
	const layer = element("dialog", { class: look, "aria-label": label }, content);

	layer.addEventListener("click", ({ target }) => target === layer && layer.close());
	layer.addEventListener("close", () => {
		if (layer.contains(notice)) showNotice(document.body);

		layer.remove();
		closed();
	});
	document.body.append(layer);
	layer.showModal();

	return layer;
}

/// Closes everything, for example before another page is shown.
export const closeLayers = () => document.querySelectorAll("dialog").forEach(layer => layer.close());

/// A sheet from below with a title. `build(close)` returns its content. `update()` shows it anew if `build` has given one.
/// `action` is a button on the right, and the one that closes it is on the left then.
export function openSheet(title, build, { done = texts.done, action, closed } = {}) {
	const body = element("div", { class: "sheet-body" });
	const head = element("header", { class: "sheet-head" }, element("div", { class: "grabber", "aria-hidden": "true" }), element("h2", { tabindex: "-1", autofocus: true }, title),
		element("button", { class: `text-button ${action ? "first" : "strong"}`, type: "button", onclick: () => layer.close() }, done), ...action ? [action] : []);
	const panel = element("div", { class: "panel" }, head, body);
	const layer = openLayer("sheet", title, panel, closed);

	body.append(...[build(() => layer.close())].flat().filter(Boolean));
	closeByPulling(layer, head, panel);

	return layer;
}

function closeByPulling(layer, head, panel) {
	let start;

	const end = distance => {
		start = undefined;
		panel.style.removeProperty("translate");

		if (distance > closingDistance) {
			layer.close();
		}
	};

	head.addEventListener("pointerdown", event => {
		if (event.pointerType === "touch") {
			start = event.clientY;
			head.setPointerCapture(event.pointerId);
		}
	});
	head.addEventListener("pointermove", event => {
		if (start !== undefined) {
			panel.style.setProperty("translate", `0 ${Math.max(0, event.clientY - start)}px`);
		}
	});
	head.addEventListener("pointerup", event => start !== undefined && end(event.clientY - start));
	head.addEventListener("pointercancel", () => end(0));
}

/// The rows of a menu: `title`, `symbol`, `run`, and `isDangerous`.
export const menu = (label, rows, close) => element("div", { class: "menu", role: "menu", "aria-label": label }, rows.map(({ title, symbol: name, run, isDangerous }) => element("button", {
	class: isDangerous ? "dangerous" : "", role: "menuitem", type: "button",
	onclick: () => {
		close();
		run();
	},
}, element("span", {}, title), symbol(name))));

/// Asks before something is done. `action` names it on the button. `closed()` is called at the end, also after `run()`.
export function ask(title, text, action, run, { isDangerous = true, closed } = {}) {
	const layer = openLayer("question", title, element("div", { class: "panel" }, element("h2", {}, title), text && element("p", {}, text),
		element("button", {
			class: `button ${isDangerous ? "danger" : "primary"}`, type: "button",
			onclick: () => {
				layer.close();
				run();
			},
		}, action),
		element("button", { class: "button plain", type: "button", autofocus: true, onclick: () => layer.close() }, texts.cancel)), closed);
}

const noticeTime = 6_000;
let timer;

/// Only what is in the uppermost dialog can be seen or read.
const showNotice = (host = [...document.querySelectorAll("dialog")].at(-1) ?? document.body) => host.append(notice);

/// Says something for a moment, for example why something was not done.
export function notify(text) {
	showNotice();
	notice.textContent = text;
	notice.hidden = false;
	clearTimeout(timer);
	timer = setTimeout(() => { notice.hidden = true; }, noticeTime);
}
