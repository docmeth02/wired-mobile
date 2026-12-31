import { texts } from "../texts.js";
import { hostOf } from "../data/style.js";
import { ask } from "./layers.js";

/// Opens another server of Wired, which only the app can.
let addServer;

export const setServerOpener = open => { addServer = open; };

/// Shows where a link really leads, before it is opened.
export function askAboutLink(address) {
	const host = hostOf(address);

	if (address.startsWith("wired:")) {
		ask(texts.addServerFromLink(host), address, texts.addServer, () => addServer(new URL(address.replace(/^wired:/, "https:")).host), { isDangerous: false });
	} else {
		ask(texts.openLink(host), address, texts.open, () => open(address, "_blank", "noopener,noreferrer"), { isDangerous: false });
	}
}
