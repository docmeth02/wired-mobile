import { texts } from "../texts.js";
import { bannerState, buildBanner } from "./banner.js";
import { element, show } from "./dom.js";
import { Page } from "./page.js";
import { largeTitle, wayButton } from "./parts.js";
import { openServerForm } from "./servers.js";

/// What is there before the first server was added.
export class EmptyPage extends Page {
	update() {
		const { app } = this;
		const { name, session } = app.access;

		show(this.header, [name, session.state], () => element("header", { class: "bar" }, element("span", { class: "spring" }), wayButton(app)));
		show(this.banner, bannerState(app), () => buildBanner(app));
		show(this.content, name, () => [largeTitle(texts.noServers), element("div", { class: "form" }, element("p", {}, texts.noServersNote(name)),
			element("button", { class: "button primary", type: "button", onclick: () => openServerForm(app) }, texts.addServer))]);
	}
}
