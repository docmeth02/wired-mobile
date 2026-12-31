// What this phone is notified of, and how. The bouncer keeps the choice, as it decides what it sends.

import { AskError } from "../link/session.js";
import { canNotify } from "../push.js";
import { texts } from "../texts.js";
import { element, symbol } from "./dom.js";
import { notify, openSheet } from "./layers.js";
import { computerRow, failure, note, sectionTitle, switchRow, waiting } from "./parts.js";

const kinds = ["message", "privateChat", "chat", "board", "broadcast", "page"];
/// Only for phones with admin tasks.
const adminKinds = ["application"];
/// In minutes. With 0, each comes on its own.
const groupings = [0, 1, 5, 15, 60];

/// "granted", "denied", "default" when nobody has asked yet, or "missing".
export const notificationState = () => canNotify ? Notification.permission : "missing";

export function openNotifications(app) {
	const host = element("div", {});
	const choices = element("div", {});
	let { access } = app;
	const update = () => {
		const state = notificationState();

		host.replaceChildren(
			element("div", { class: "padded" }, element("p", {}, texts.notificationsAbout(access.name)), element("p", { class: "faint" }, texts.notificationContent)),
			state === "default" ? element("div", { class: "form" }, element("button", { class: "button primary", type: "button", onclick: () => allowNotifications(app.computers).then(update) }, symbol("bell"), texts.allowNotifications)) :
				note(texts.notificationNotes[state]),
			...[state === "granted" && computerRow(app, access, chosen => { access = chosen; update(); })].filter(Boolean), choices);

		if (state === "granted") loadChoice(app, access, choices, () => access);
	};

	openSheet(texts.notifications, () => host);
	update();
}

/// `chosen()` is the computer that is shown. An answer of another one comes too late.
async function loadChoice(app, access, host, chosen) {
	if (chosen() !== access) return;

	host.replaceChildren(waiting());

	try {
		const { off, minutes } = await access.ask({ do: "notifications" });

		if (chosen() === access) host.replaceChildren(...buildChoice(app, access, host, chosen, { off, minutes }));
	} catch (error) {
		if (!(error instanceof AskError)) throw error;

		if (chosen() !== access) return;

		// An older bouncer has no choice.
		host.replaceChildren(...error.code === "unknown" ? [] : [failure(app.explain(error), () => loadChoice(app, access, host, chosen))]);
	}
}

function buildChoice(app, access, host, chosen, choice) {
	const change = values => {
		Object.assign(choice, values);
		// The app says why it was not done. Then the page shows again what counts.
		access.perform({ do: "setNotifications", ...choice }).catch(() => loadChoice(app, access, host, chosen));
	};
	const switches = [...kinds, ...access.admin.isAllowed ? adminKinds : []].map(kind => switchRow({
		title: texts.notificationKinds[kind], isOn: !choice.off.includes(kind),
		change: isOn => change({ off: isOn ? choice.off.filter(other => other !== kind) : [...choice.off, kind] }),
	}));
	const radios = groupings.map(minutes => element("button", {
		class: "row", type: "button", role: "radio", "aria-checked": `${choice.minutes === minutes}`,
		onclick: () => {
			change({ minutes });
			radios.forEach((radio, index) => radio.setAttribute("aria-checked", `${groupings[index] === minutes}`));
		},
	}, element("span", { class: "row-text" }, texts.groupings[minutes]), symbol("check")));

	return [
		sectionTitle(texts.notifyOf), element("div", { role: "group", "aria-label": texts.notifyOf }, switches),
		sectionTitle(texts.grouping), element("div", { role: "radiogroup", "aria-label": texts.grouping }, radios), note(texts.groupingNote),
	];
}

/// It has to follow a tap. Before there is a connection, the subscription goes to a computer with the first one.
export async function allowNotifications({ all }) {
	await Notification.requestPermission();

	try {
		await Promise.all(all.filter(({ session }) => session?.used).map(access => access.allowNotifications()));
	} catch (error) {
		console.warn(error);
		notify(texts.notSubscribed);
	}
}
