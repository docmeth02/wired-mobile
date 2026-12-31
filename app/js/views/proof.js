// What stands before an admin task: Face ID or the PIN, whatever the user has chosen, and the bar that says that they are open.

import { wasCancelled } from "../passkey.js";
import { texts } from "../texts.js";
import { element, show, symbol } from "./dom.js";
import { notify } from "./layers.js";
import { countdown } from "./parts.js";
import { askForPIN } from "./pin-pad.js";

/// Asks for the proof if there is a protection, and does `use(proof)` with it. `reason` says what it is for. Returns `false` if the user
/// has given none, and throws what `use` throws, except for a wrong PIN, which can be typed again.
export async function withProof(app, purpose, reason, use) {
	const { admin } = app.access;

	if (admin.protection === "pin") return askForPIN(app, { reason, use: pin => use({ pin }) });

	if (admin.protection === "none") {
		await use();

		return true;
	}

	let passkey;

	try {
		passkey = await admin.sign(purpose);
	} catch (error) {
		// The next tap needs another challenge at once.
		prepareProof(app, purpose);

		if (!wasCancelled(error)) throw error;

		notify(texts.notConfirmed);

		return false;
	}

	await use({ passkey });

	return true;
}

/// Does an admin task, and asks for the proof before if they are locked. Returns the answer, or nothing if the user has given none.
export async function doAdmin(app, reason, body) {
	const { admin } = app.access;

	if (admin.isOpen) {
		try {
			return await admin.ask(body);
		} catch (error) {
			// The five minutes were over just now. Nobody is asked for the PIN of a computer whose page they have left.
			if (error.code !== "locked" || app.access.admin !== admin) throw error;
		}
	}

	return await withProof(app, "admin", reason, proof => admin.ask({ do: "unlock", proof })) ? admin.ask(body) : undefined;
}

/// Gets ready to ask for Face ID, as soon as something can be tapped that needs it. If it fails now, it is tried again with the tap.
export const prepareProof = (app, purpose = "admin") => app.access.admin.prepare(purpose).catch(error => console.info(`There is no challenge yet: ${error.message}`));

/// What comes after a tap on the button of an admin task.
export const proofNote = ({ access: { admin } }) => admin.isOpen ? undefined : texts.askedNext(admin.protection);

/// Fills `host` with the bar that says how long admin tasks are open. Without a protection, there is nothing to say.
export function showOpenBar(app, host) {
	const { admin } = app.access;

	show(host, admin.isOpen && admin.openEnd, () => admin.isOpen && admin.openFor > 0 && element("div", { class: "open-bar" }, symbol("lock-open"),
		element("span", {}, texts.openFor, " ", countdown(() => admin.openFor, () => showOpenBar(app, host))),
		element("button", { class: "text-button strong", type: "button", onclick: () => admin.ask({ do: "lock" }).catch(error => notify(app.explain(error))) }, texts.lockNow)));
}
