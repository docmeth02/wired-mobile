// The computers that this phone is paired with, which users know as Mobile Access.

import { formatDay, formatShort } from "../format.js";
import { texts } from "../texts.js";
import { bannerState, buildBanner } from "./banner.js";
import { element, show, symbol } from "./dom.js";
import { ask, notify, openSheet } from "./layers.js";
import { Page } from "./page.js";
import { dot, note, pushedHeader, row, sectionTitle, wayLabel, waySymbol } from "./parts.js";

/// How many servers a computer shall be connected to, and how many it is.
function countServers({ model }) {
	const wanted = [...model.servers.values()].filter(({ state }) => state.kind !== "off");

	return { wanted: wanted.length, connected: wanted.filter(({ state }) => state.kind === "connected").length };
}

async function loadDevices(access) {
	const { devices } = await access.ask({ do: "devices" });

	access.model.onDevices({ devices });
}

const addRow = app => element("button", { class: "row add", type: "button", onclick: () => app.addComputer() }, symbol("plus"), element("span", {}, texts.addComputerMore));

/// All of them, if there are several.
export class ComputersPage extends Page {
	opened() {
		this.returned();
		this.update();
	}

	returned() {
		// It only adds how many there are, so the page is good without it.
		this.app.computers.all.forEach(access => loadDevices(access).then(() => this.update(), error => console.info(`The devices are not known: ${error.message}`)));
	}

	update() {
		const { app } = this;
		const { all } = app.computers;

		show(this.header, [app.access.name, app.access.session.state], () => pushedHeader(app, { back: texts.more, backTo: [app.server?.id ?? "", "more"], title: texts.mobileAccess }));
		show(this.banner, bannerState(app), () => buildBanner(app));
		show(this.content, all.map(access => [access.name, Boolean(access.session.used), this.describe(access)]), () => [
			...all.map(access => this.buildComputer(access)), addRow(app), note(texts.computersNote), note(texts.computersTwice),
		]);
	}

	describe(access) {
		const { session, model } = access;
		const { wanted, connected } = countServers(access);

		if (session.state === "none") return texts.unreachableSince(model.session.time && formatShort(model.session.time / 1000));

		return [wayLabel(session.state), texts.someServers(connected, wanted), model.devices && texts.countDevices(model.devices.length)].filter(Boolean).join(" · ");
	}

	buildComputer(access) {
		return element("button", { class: "row device", type: "button", onclick: () => this.app.go([this.app.server?.id ?? "", "more", "access", access.id]) }, symbol("desktop"),
			element("span", { class: "row-text" }, element("span", { class: "first" }, element("b", { dir: "auto" }, access.name), dot(Boolean(access.session.used))), element("small", {}, this.describe(access))),
			symbol("chevron-right", "small"));
	}
}

/// One computer that this phone is paired with, and its other phones.
export class MobileAccessPage extends Page {
	problem = undefined;
	hasLastingStorage = undefined;

	constructor(app, access) {
		super(app);
		this.access = access;
	}

	async opened() {
		this.update();
		this.loadDevices();
		this.hasLastingStorage = await navigator.storage?.persisted?.();
		this.update();
	}

	returned() {
		this.loadDevices();
	}

	async loadDevices() {
		this.problem = undefined;

		try {
			await loadDevices(this.access);
		} catch (error) {
			this.problem = this.app.explain(error);
		}

		this.update();
	}

	update() {
		const { app, access, problem, hasLastingStorage } = this;
		const { areSeveral } = app.computers;
		const more = [app.server?.id ?? "", "more"];
		const { devices } = access.model;
		const { state, used } = access.session;
		const { wanted, connected } = countServers(access);

		show(this.header, [access.name, state], () => pushedHeader(app, areSeveral ? { back: texts.mobileAccess, backTo: [...more, "access"], title: access.name, access } : { back: texts.more, backTo: more, title: texts.mobileAccess, access }));
		show(this.banner, bannerState(app, access), () => buildBanner(app, access));
		show(this.content, [access.name, state, used?.delay, wanted, connected, devices, problem, hasLastingStorage], () => [
			element("div", { class: "hero" }, element("span", { class: "hero-symbol" }, symbol("desktop")), element("div", {}, element("h2", {}, access.name), element("p", {}, dot(Boolean(used)), used ? texts.isRunning : texts.unreachable(access.name)))),
			row({ title: texts.name, value: access.name, onclick: () => this.openRename() }),
			row({ title: texts.connection, value: element("span", { class: "with-symbol" }, waySymbol(state), used?.delay === undefined ? wayLabel(state) : texts.wayAndDelay(wayLabel(state), used.delay)), onclick: () => app.openConnection(access) }),
			row({ title: texts.servers, value: texts.someConnected(connected, wanted), onclick: () => app.openServers() }),
			sectionTitle(texts.pairedDevices),
			devices?.map(device => this.buildDevice(device)),
			problem ? note(problem) : !devices && note(texts.loading),
			note(texts.addDeviceNote),
			!areSeveral && [sectionTitle(texts.moreComputers), addRow(app), note(texts.moreComputersNote)],
			sectionTitle(texts.storage),
			note(hasLastingStorage === false ? texts.noLastingStorage : hasLastingStorage ? texts.lastingStorage : texts.unknownStorage),
		].flat(2));
	}

	buildDevice({ id, name, paired, lastUse }) {
		// Events are the same for all phones, so they don't say it.
		const isThis = id === this.access.device;

		return element("button", { class: "row device", type: "button", onclick: () => this.openRemoval({ id, name, isThis }) }, symbol("phone"),
			element("span", { class: "row-text" }, element("span", { class: "first" }, element("b", { dir: "auto" }, name), isThis && element("span", { class: "tag" }, texts.isThis)),
				element("small", {}, isThis || !lastUse ? texts.pairedOn(formatDay(paired)) : texts.lastUsed(formatShort(lastUse)))), symbol("chevron-right", "small"));
	}

	openRemoval({ id, name, isThis }) {
		const { access, app: { computers } } = this;

		if (isThis) {
			ask(texts.removeThisQuestion, (computers.areSeveral ? texts.removeThisOfSeveral : texts.removeThisNote)(access.name), texts.removeThis, async () => {
				try {
					// The bouncer locks this phone out with the answer, so it doesn't matter if none comes.
					await access.ask({ do: "removeDevice", id });
				} catch (error) {
					notify(this.app.explain(error));

					return;
				}

				await computers.forget(access);
				location.reload();
			});
		} else {
			ask(texts.removeDeviceQuestion(name), texts.removeDeviceNote, texts.removeDevice, () => access.perform({ do: "removeDevice", id }));
		}
	}

	openRename() {
		const field = element("input", { value: this.access.name, autocomplete: "off", maxlength: "60", autofocus: true, required: true });

		openSheet(texts.name, close => element("form", {
			class: "form",
			onsubmit: event => {
				event.preventDefault();
				close();
				this.access.perform({ do: "rename", name: field.value.trim() });
			},
		}, element("label", {}, texts.nameOfComputer, field), element("button", { class: "button primary", type: "submit" }, texts.save)), { done: texts.cancel });
	}
}
