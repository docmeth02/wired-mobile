// What comes before the app can be used: the Home Screen, the pairing, and the question about notifications.

import { parseCode, Refusal } from "../link/bouncer.js";
import { texts } from "../texts.js";
import { readPicture, scan } from "../scanner.js";
import { element, symbol, symbolButton } from "./dom.js";
import { notify, openSheet } from "./layers.js";
import { allowNotifications } from "./notifications.js";

const stepCount = 2;

/// In Safari on iPhone and iPad, an app in the Home Screen has a storage of its own. Only these browsers have `standalone`.
export const mustBeInstalled = "standalone" in navigator && !navigator.standalone && navigator.maxTouchPoints > 1;

const appIcon = look => element("span", { class: `app-icon ${look}` }, element("img", { src: "icons/icon-192.png", alt: "" }));
const page = (...content) => element("main", { class: "first-start", tabindex: "-1" }, ...content);
const stepNote = number => element("p", { class: "step" }, texts.step(number, stepCount));

const emphasized = text => text.split("*").map((part, index) => index % 2 ? element("b", {}, part) : part);

export function showInstallation(host) {
	host.replaceChildren(page(appIcon("large"), element("h1", {}, texts.appName), element("p", { class: "lead" }, texts.installLead), element("h2", {}, texts.installTitle),
		element("ol", {}, texts.installSteps.map(({ text, symbol: name }) => element("li", {}, element("span", {}, emphasized(text), name && [" ", symbol(name)])))), element("p", { class: "faint" }, texts.installNote)));
}

/// Something that keeps the app from starting, with a way out if there is one.
export function showObstacle(host, title, text, action, run) {
	host.replaceChildren(page(appIcon("large"), element("h1", {}, title), element("p", { class: "lead" }, text), action && element("button", { class: "button primary", type: "button", onclick: run }, action)));
}

// MARK: Pairing

/// Resolves with the computer when this phone is paired. `content` is a code that came with the link to the app. With `leaving`, an
/// `AbortController`, the user can go back to what was there before, and then nothing is returned.
export async function pairPhone(host, computers, { content, leaving } = {}) {
	const access = await computers.next();

	// The user has gone somewhere else meanwhile.
	if (leaving?.signal.aborted) return undefined;

	return new Promise(resolve => new Pairing(host, computers, access, leaving, resolve).begin(content));
}

class Pairing {
	constructor(host, computers, access, leaving, done) {
		Object.assign(this, { host, computers, access, leaving, done });
		leaving?.signal.addEventListener("abort", () => {
			this.camera?.abort();
			done();
		});
	}

	/// While the computer is asked, nobody knows whether this phone is paired, so it is too late to leave.
	setBusy(isBusy) {
		this.host.querySelectorAll(".first-start button").forEach(button => { button.disabled = isBusy; });
	}

	/// The first computer is a part of the first start, and another one can be left out.
	get top() {
		return this.leaving ? element("p", { class: "leave" }, element("button", { class: "text-button", type: "button", onclick: () => this.leaving.abort() }, texts.cancel)) : stepNote(1);
	}

	get title() {
		return element("h1", {}, this.leaving ? texts.addComputer : texts.pairTitle);
	}

	begin(content) {
		if (content === undefined || !this.take(content)) {
			this.showWays();
		}
	}

	/// Goes on with a code, or says what is wrong with it. Returns whether it is one.
	take(content) {
		const code = parseCode(content);

		if (code?.key) {
			const known = this.computers.knownBy(code);

			if (known) {
				notify(texts.alreadyPaired(known.name));

				return false;
			}

			this.camera?.abort();
			this.showQuestion(code);

			return true;
		}

		notify(code ? texts.newerCode : texts.notACode);

		return false;
	}

	showWays() {
		const input = element("input", { type: "file", accept: "image/*", hidden: true, onchange: () => this.readPhoto(input) });

		this.finder = element("div", { class: "finder" });
		this.showFinder();
		this.host.replaceChildren(page(this.top, this.title, element("p", {}, this.leaving ? texts.moreComputersNote : texts.pairLead), element("p", { class: "faint" }, texts.pairHelp), this.finder,
			element("div", { class: "buttons" }, input, element("button", { class: "button quiet", type: "button", onclick: () => input.click() }, symbol("photo"), texts.choosePhoto),
				element("button", { class: "button quiet", type: "button", onclick: () => this.openLink() }, symbol("link"), texts.pasteCode)), element("p", { class: "note" }, texts.codeLasts)));
	}

	showFinder() {
		this.finder.replaceChildren(element("button", { class: "button primary", type: "button", onclick: () => this.scan() }, symbol("camera"), texts.scan));
	}

	async scan() {
		const video = element("video", { playsinline: true, muted: true });
		const camera = new AbortController();

		this.camera = camera;
		this.finder.replaceChildren(video, element("span", { class: "corners", "aria-hidden": "true" }), element("p", {}, texts.holdCode), symbolButton("xmark", texts.cancel, () => camera.abort()));

		let last;

		try {
			// Each code is only said to be wrong once.
			await scan(video, content => content !== last && this.take(last = content), camera.signal);
		} catch (error) {
			console.warn(error);
			notify(texts.noCamera);
		}

		if (this.finder.isConnected) this.showFinder();
	}

	async readPhoto(input) {
		const [file] = input.files;

		input.value = "";

		if (!file) return;

		try {
			const content = await readPicture(file);

			if (content) {
				this.take(content);
			} else {
				notify(texts.noCode);
			}
		} catch (error) {
			console.warn(error);
			notify(texts.unreadablePicture);
		}
	}

	openLink() {
		const field = element("input", { inputmode: "url", autocomplete: "off", autocapitalize: "none", spellcheck: "false", required: true, autofocus: true });

		openSheet(texts.pasteCode, close => element("form", {
			class: "form",
			onsubmit: event => {
				event.preventDefault();

				if (this.take(field.value)) close();
			},
		}, element("label", {}, texts.codeLink, field), element("button", { class: "button primary", type: "submit" }, texts.useLink)), { done: texts.cancel });
	}

	/// A link can come from anybody, so nothing is paired before the user has said so.
	showQuestion(code) {
		const name = element("input", { value: phoneName(), autocomplete: "off", maxlength: "60", required: true });
		const problem = element("p", { class: "problem", role: "alert" });
		const submit = element("button", { class: "button primary", type: "submit" }, texts.pair);

		this.host.replaceChildren(page(this.top, element("p", { class: "success" }, symbol("check"), texts.readyToPair), this.title, element("p", {}, texts.readyToPairNote), element("form", {
			class: "form",
			onsubmit: async event => {
				event.preventDefault();
				problem.textContent = "";
				this.setBusy(true);
				submit.textContent = texts.pairing;

				try {
					await this.computers.pair(this.access, code, name.value.trim());
					this.done(this.access);
				} catch (error) {
					console.warn(error);
					problem.textContent = error instanceof Refusal ? texts.pairProblems[error.reason] ?? texts.pairProblems.wrongCode : texts.pairProblems.other;
				} finally {
					this.setBusy(false);
					submit.textContent = texts.pair;
				}
			},
		}, element("label", {}, texts.phoneName, name), element("p", { class: "faint" }, texts.phoneNameNote), problem, submit, element("button", { class: "button plain", type: "button", onclick: () => this.showWays() }, texts.otherCode))));
	}
}

function phoneName() {
	const { userAgent, maxTouchPoints } = navigator;
	const { iPhone, iPad, Android, other } = texts.phoneNames;

	if (userAgent.includes("iPhone")) return iPhone;

	// An iPad says that it is a Mac.
	if (userAgent.includes("iPad") || userAgent.includes("Macintosh") && maxTouchPoints > 1) return iPad;

	return userAgent.includes("Android") ? Android : other;
}

// MARK: Notifications

/// Resolves when the user has decided.
export const askForNotifications = (host, computers) => new Promise(resolve => {
	const [{ name }] = computers.all;

	host.replaceChildren(page(stepNote(2), element("p", { class: "success" }, symbol("check"), texts.pairedWith(name)), element("h1", {}, texts.notifications), element("p", {}, texts.notificationsAbout(name)),
		element("div", { class: "samples", "aria-hidden": "true" }, texts.notificationSamples.map(({ title, text, time }) => element("div", {}, appIcon("small"),
			element("div", {}, element("p", { class: "sample-title" }, element("b", {}, title), element("span", { class: "faint" }, time)), element("p", {}, text))))),
		element("p", { class: "faint" }, texts.notificationContent), element("span", { class: "spring" }),
		element("button", { class: "button primary", type: "button", onclick: () => allowNotifications(computers).then(resolve) }, symbol("bell"), texts.allowNotifications),
		element("button", { class: "button plain", type: "button", onclick: resolve }, texts.notNow)));
});
