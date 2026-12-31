// Starts the app: one step after the other until it can be used.

import { Computers } from "./computers.js";
import { followKeyboard } from "./keyboard.js";
import { parseCode } from "./link/bouncer.js";
import { canNotify } from "./push.js";
import { Shell } from "./shell.js";
import { texts } from "./texts.js";
import { takeOver, takeTurn } from "./turn.js";
import { registerWorker } from "./updates.js";
import { askForNotifications, mustBeInstalled, pairPhone, showInstallation, showObstacle } from "./views/first-start.js";
import { ask, notify } from "./views/layers.js";

const host = document.getElementById("app");
/// Where the name of the computer is kept while the app begins anew after it has removed this phone.
const removedKey = "removed";
let shell, computers;

const hasCode = () => location.hash && !location.hash.startsWith("#/");

/// The code of a link to the app. It is taken out of the address, as it is a secret.
function takeCode() {
	if (!hasCode()) return undefined;

	const { hash } = location;

	history.replaceState(undefined, "", location.pathname);

	return hash;
}

function showElsewhere() {
	computers?.close();
	showObstacle(host, texts.openElsewhere, texts.openElsewhereNote, texts.useHere, takeOver);
}

async function start() {
	followKeyboard();
	// The browser doesn't load the page again if only this part of the address is another one.
	addEventListener("hashchange", () => hasCode() && location.reload());
	registerWorker(restart => ask(texts.newVersion, undefined, texts.restart, restart, { isDangerous: false }), address => shell?.openAddress(address));

	if (mustBeInstalled) {
		showInstallation(host);

		return;
	}

	if (!await takeTurn(showElsewhere)) {
		showElsewhere();

		return;
	}

	computers = new Computers({
		problem: notify,
		damaged: () => notify(texts.damaged),
		undone: (access, item, error) => shell.undone(access, item, error),
		removed: async access => {
			await computers.forget(access);
			sessionStorage.setItem(removedKey, access.name);
			location.reload();
		},
	});

	await computers.load();

	const code = takeCode();
	const removed = sessionStorage.getItem(removedKey);

	if (removed) {
		sessionStorage.removeItem(removedKey);
		notify(texts.removed(removed));
	}

	const wasFirst = !computers.all.length;

	if (wasFirst) await pairPhone(host, computers, { content: code });

	// Without it, the system may delete everything when space runs low. The page Mobile Access says how it is.
	await navigator.storage?.persist?.();

	if (canNotify && Notification.permission === "default" && !computers.settings.values.hasAskedForNotifications) {
		await askForNotifications(host, computers);
		await computers.settings.change({ hasAskedForNotifications: true });
	}

	shell = new Shell(computers, host);
	shell.start();

	if (code && !wasFirst) {
		const known = computers.knownBy(parseCode(code) ?? {});

		if (known) {
			notify(texts.alreadyPaired(known.name));
		} else {
			shell.addComputer(code);
		}
	}
}

start().catch(error => {
	console.error(error);
	showObstacle(host, texts.cannotStart, texts.cannotStartNote, texts.tryAgain, () => location.reload());
});
