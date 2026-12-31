// What the pages with admin tasks have in common.

import { texts } from "../texts.js";
import { bannerState, buildBanner } from "./banner.js";
import { element, show } from "./dom.js";
import { ask, notify } from "./layers.js";
import { Page } from "./page.js";
import { failure, note, pushedHeader, waiting } from "./parts.js";
import { doAdmin, prepareProof, proofNote, showOpenBar } from "./proof.js";

/// A subclass has `title`, `words` for what the user has to be able to do, at least one of them, `lists` with the names of those that it
/// shows, and `build()`, which fills the page below the bar.
export class AdminPage extends Page {
	constructor(app) {
		super(app);
		this.server = app.server.id;
		// An answer can come when the user is at a server of another computer already.
		this.access = app.access;
		this.bar = element("div", {});
		this.tools = element("div", {});
		this.content.before(this.bar, this.tools);
	}

	get admin() {
		return this.access.admin;
	}

	/// What the user can do there, and only when the phone may.
	can = word => this.admin.can(this.server, word);

	/// Where the button for back leads.
	get back() {
		return { back: texts.more, backTo: [this.server, "more"] };
	}

	returned() {
		if (!this.tools.hidden) this.load();
	}

	load() {
		this.lists.forEach(name => this.admin.load(this.server, name));
	}

	update() {
		const { app, admin } = this;
		const isConnected = this.access.model.servers.get(this.server)?.state.kind === "connected";
		const obstacle = !admin.isAllowed ? "adminOff" : !isConnected ? "notConnected" : !this.words.some(this.can) ? "notAllowed" : undefined;

		this.tools.hidden = Boolean(obstacle);
		show(this.header, [this.access.session.state, this.access.name, this.headerState], () => pushedHeader(app, { ...this.back, title: this.title, right: this.headerButton?.() }));
		show(this.banner, bannerState(app), () => buildBanner(app));
		showOpenBar(app, this.bar);

		if (this.tools.hidden) {
			this.known = undefined;
			show(this.content, [obstacle], () => note(texts.errors[obstacle]));

			return;
		}

		// With a new connection, or when more is allowed, nothing of before counts.
		const known = JSON.stringify([this.access.session.epoch, this.lists]);

		if (this.access.session.used && known !== this.known) {
			this.known = known;
			this.load();
		}

		// So that the next tap can ask for Face ID at once.
		if (this.access.session.used && !admin.isOpen) prepareProof(app);

		this.build();
	}
}

/// The rows of a list, that it is loaded, or why it can't be.
export function listState({ isLoaded, error }, app, tryAgain, build) {
	if (isLoaded) return build();

	return error ? failure(app.explain(error), tryAgain) : waiting();
}

/// The button of an admin task in a sheet, with what comes next below it. The sheet stays open when it fails, and says why.
/// `body()` returns what is asked, and `done(answer, body)` is called when it was done. `form` is the id of its form if it stands elsewhere.
export function taskButton(app, { title, look, form, reason, body, done }) {
	let isBusy = false;
	const problem = element("p", { class: "problem", role: "alert" });
	// It is not really disabled, as it would lose the focus.
	const setBusy = value => {
		isBusy = value;
		button.setAttribute("aria-disabled", `${value}`);
	};
	const button = element("button", {
		class: look, type: "submit", form,
		onclick: async event => {
			if (button.form && !button.form.reportValidity()) return;

			event.preventDefault();

			if (isBusy) return;

			setBusy(true);
			problem.textContent = "";

			try {
				// The form can be changed while it is waited for.
				const asked = body();
				const answer = await doAdmin(app, reason(), asked);

				if (answer) done(answer, asked);
			} catch (error) {
				problem.textContent = app.explain(error);
			} finally {
				setBusy(false);
			}
		},
	}, title);

	return [problem, button, proofNote(app) && note(proofNote(app))];
}

/// Does one without a sheet. What goes wrong is said for a moment.
export async function runTask(app, reason, body) {
	try {
		return await doAdmin(app, reason, body);
	} catch (error) {
		notify(app.explain(error));

		return undefined;
	}
}

/// The same after a question.
export const askTask = (app, { title, text, action, reason, body, isDangerous }) => ask(title, text, action, () => runTask(app, reason, body), { isDangerous });
