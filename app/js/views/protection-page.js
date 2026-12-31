// What has to be shown before an admin task. Each phone has its own, and the computer checks it.

import { canUsePasskey, createPasskey, wasCancelled } from "../passkey.js";
import { texts } from "../texts.js";
import { bannerState, buildBanner } from "./banner.js";
import { element, show, symbol } from "./dom.js";
import { ask, notify } from "./layers.js";
import { Page } from "./page.js";
import { note, pushedHeader, sectionTitle } from "./parts.js";
import { choosePIN, forgottenNote } from "./pin-pad.js";
import { prepareProof, withProof } from "./proof.js";

export class ProtectionPage extends Page {
	hasPasskeys = false;

	async opened() {
		this.update();
		this.hasPasskeys = await canUsePasskey();
		this.update();
	}

	update() {
		const { app, hasPasskeys } = this;
		const { access } = app;
		const { protection, isKnown } = access.admin;
		const choices = ["passkey", "pin", "none"].filter(choice => choice !== "passkey" || hasPasskeys || protection === "passkey");

		// Before the tap, see `prepare`. It only asks when there is none yet.
		if (access.session.used) prepareProof(app, "protection");

		show(this.header, [access.session.state, access.name], () => pushedHeader(app, { back: texts.more, backTo: [app.server?.id ?? "", "more"], title: texts.protection }));
		show(this.banner, bannerState(app), () => buildBanner(app));
		show(this.content, [protection, isKnown, choices, access.name, access.device], () => [
			element("div", { class: "lead" }, element("span", { class: "hero-symbol" }, symbol("shield")), element("p", {}, texts.protectionLead)),
			element("div", { role: "radiogroup", "aria-label": texts.protection, class: "rows" }, choices.map(choice => element("button", {
				class: "row two-lines", type: "button", role: "radio", "aria-checked": `${protection === choice}`, disabled: !isKnown,
				onclick: () => (choice === "pin" || choice !== protection) && this.choose(choice),
			}, element("span", { class: "row-text" }, element("span", {}, texts.protectionTitles[choice]), element("small", {}, texts.protectionNotes[choice])), symbol("check")))),
			element("div", { class: "left-notes" }, note(texts.protectionNote(access.name)), protection !== "none" && [sectionTitle(texts.forgotten), note(forgottenNote(app))]),
		].flat());
	}

	/// The new one is made first, as nothing may stand between the tap and the question of the system.
	async choose(choice) {
		const { app } = this;
		const { admin, name } = app.access;
		const change = {};

		try {
			if (choice === "passkey") {
				change.passkey = await createPasskey(texts.passkeyName(name));
			} else if (choice === "pin") {
				change.pin = await choosePIN(app);

				if (!change.pin) return;
			} else if (!await confirmed()) {
				return;
			}

			await withProof(app, "protection", texts.toChangeProtection, proof => admin.ask({ do: "setProtection", protection: choice, ...change, proof }));
		} catch (error) {
			notify(wasCancelled(error) ? texts.notConfirmed : app.explain(error));
		}
	}
}

const confirmed = () => new Promise(resolve => ask(texts.noProtectionQuestion, texts.noProtectionNote, texts.turnOff, () => resolve(true), { closed: () => resolve(false) }));
