// What the user has to know on every page: that nothing goes out, or that nothing can be stored.

import { texts } from "../texts.js";
import { element, symbol } from "./dom.js";
import { waySymbol } from "./parts.js";
import { askAboutCertificate } from "./servers.js";

/// `access` is the computer that the page is about.
export const bannerState = (app, access = app.access) => [access.session.state === "none", access.outbox.unsent.length, access.name, Boolean(access.storageFailure), access.outdated, app.tab !== "more" && app.server?.state.fingerprint];

export function buildBanner(app, access = app.access) {
	const count = access.outbox.unsent.length;
	const { outdated, name } = access;
	const line = (image, title, text, action) => element("div", { class: "banner", role: "status" }, image, element("div", {}, element("b", {}, title), element("p", {}, text)), action);

	return [
		outdated && line(symbol("warn"), texts.outdated(name), texts.outdatedNotes[outdated](name)),
		access.session.state === "none" && !outdated && line(waySymbol("none"), texts.unreachable(access.name), count ? texts.nothingGoesOut(count) : texts.nothingComesIn,
			element("button", { class: "text-button strong", type: "button", onclick: () => app.openConnection(access) }, texts.details)),
		access.storageFailure && line(symbol("warn"), texts.cannotStore, texts.cannotStoreNote),
		app.tab !== "more" && app.server?.state.fingerprint && line(symbol("warn"), texts.otherCertificate(app.server.name), texts.otherCertificateNote,
			element("button", { class: "text-button strong", type: "button", onclick: () => askAboutCertificate(app, app.server) }, texts.checkCertificate)),
	];
}
