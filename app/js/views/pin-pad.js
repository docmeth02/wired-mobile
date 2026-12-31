// Typing a PIN, and choosing one. It is only held here until the computer has checked it.

import { texts } from "../texts.js";
import { element, show, symbol } from "./dom.js";
import { openSheet } from "./layers.js";
import { countdown, note } from "./parts.js";

const minimumLength = 4;
const maximumLength = 8;
const digits = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

/// Opens the pad. `typed(pin, close)` is called with a PIN that is long enough, and returns or throws nothing: what it wants to say goes to
/// `say(lead, problem)` of the pad, which also empties it.
function openPad(app, { title, lead, action, hint, typed, closed }) {
	const { admin } = app.access;
	let [pin, problem, isBusy] = ["", "", false];
	const host = element("div", {});
	const enter = async () => {
		if (pin.length < minimumLength || isBusy) return;

		isBusy = true;
		update();
		await typed(pin, pad);
		isBusy = false;
		update();
	};
	const press = digit => {
		if (isBusy || pin.length === maximumLength) return;

		pin += digit;
		problem = "";
		update();
	};
	const erase = () => {
		if (isBusy) return;

		pin = pin.slice(0, -1);
		update();
	};
	const pad = {
		close: () => layer.close(),
		say: (newLead, newProblem = "") => {
			[lead, pin, problem] = [newLead ?? lead, "", newProblem];
			update();
		},
	};
	const key = (content, onclick, properties = {}) => element("button", { class: "key", type: "button", onclick, ...properties }, content);
	// The keys stay, so that fast taps hit them and the focus is kept.
	const [dots, enterKey] = [element("div", { class: "pin-dots", role: "img" }), key(action, enter, { class: "key enter" })];
	const [leadText, problemText] = [element("p", { class: "pin-lead" }), element("p", { class: "problem", role: "alert" })];
	const keys = element("div", { class: "keys" }, digits.map(digit => key(digit, () => press(digit))), key(symbol("backspace"), erase, { class: "key plain", "aria-label": texts.deleteDigit }), key("0", () => press("0")), enterKey);
	const update = () => {
		const isOther = show(host, Boolean(admin.pauseFor), () => admin.pauseFor ? buildPause(app, () => update()) : [leadText, dots, problemText, keys, note(hint)]);
		// What had the focus is gone. The first time, it is on the title anyway.
		if (isOther) host.closest("dialog")?.querySelector("h2").focus();

		leadText.textContent = lead;
		problemText.textContent = problem;
		dots.setAttribute("aria-label", texts.digitsEntered(pin.length));
		dots.replaceChildren(...[...pin].map(() => element("span", {})));
		// It is not really disabled, as it would lose the focus, and then a keyboard could not go on.
		enterKey.setAttribute("aria-disabled", `${pin.length < minimumLength || isBusy}`);
	};
	const stop = app.whileOpen(update);
	const layer = openSheet(title, () => host, { done: texts.cancel, closed: () => {
		stop();
		closed();
	} });

	layer.addEventListener("keydown", event => {
		if (admin.pauseFor) return;

		if (/^\d$/.test(event.key)) press(event.key);
		else if (event.key === "Backspace") erase();
		// The digit that was tapped last still has the focus, and must not come once more.
		else if (event.key === "Enter" && !event.target.closest("button:not(.key)")) enter();
		else return;

		event.preventDefault();
	});
	update();
}

/// After too many wrong ones. `ended()` is called when it is over.
function buildPause(app, ended) {
	const { admin, name } = app.access;

	return element("div", { class: "pause" }, element("span", { class: "hero-symbol waiting-symbol" }, symbol("clock")),
		element("h3", {}, texts.tryAgainIn, " ", countdown(() => admin.pauseFor, ended)), element("p", {}, texts.pauseNote(admin.wrongPINs)), element("p", {}, texts.pauseGoesOn),
		element("button", { class: "button quiet", type: "button", onclick: () => openForgotten(app) }, texts.forgotPIN), note(texts.checksPIN(name)));
}

/// How somebody gets in again who has forgotten it. Only the computer can help.
export const forgottenNote = ({ access: { name, device } }) => texts.forgottenNote(name, device?.slice(0, 8).toUpperCase());

function openForgotten(app) {
	openSheet(texts.forgotten, () => element("div", { class: "padded" }, element("p", {}, forgottenNote(app))));
}

/// Asks for the PIN that is set. `use(pin)` gives it to the computer. Returns whether that has worked, or `false` if the user has closed it.
export function askForPIN(app, { reason, use }) {
	return new Promise(resolve => {
		let isDone = false;

		openPad(app, {
			title: texts.pinForAdmin, lead: reason, action: texts.ok, hint: texts.pinHint(app.access.name), closed: () => resolve(isDone),
			typed: async (pin, pad) => {
				try {
					await use(pin);
					isDone = true;
					pad.close();
				} catch (error) {
					pad.say(undefined, app.explain(error));
				}
			},
		});
	});
}

/// Lets the user choose a PIN and type it twice. Returns it, or nothing if the user has closed it.
export function choosePIN(app) {
	return new Promise(resolve => {
		let first, chosen;

		openPad(app, {
			title: texts.choosePIN, lead: texts.pinLength, action: texts.next, hint: texts.choosePINNote, closed: () => resolve(chosen),
			typed: (pin, pad) => {
				if (first === undefined) {
					first = pin;
					pad.say(texts.pinOnceMore);
				} else if (first === pin) {
					chosen = pin;
					pad.close();
				} else {
					first = undefined;
					pad.say(texts.pinLength, texts.pinsDiffer);
				}
			},
		});
	});
}
