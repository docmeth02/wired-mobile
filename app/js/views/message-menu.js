import { texts } from "../texts.js";
import { element } from "./dom.js";
import { copy, placeHeld } from "./entry-menu.js";
import { menu, openLayer } from "./layers.js";

/// What opens when a private message is held. Wired has no replies and no changes for these.
export function openMessageMenu({ text }, bubble) {
	const held = bubble.cloneNode(true);

	held.inert = true;

	const content = element("div", { class: "held" }, element("div", { class: "held-line" }, held), menu(texts.message, [{ title: texts.copy, symbol: "copy", run: () => copy(text) }], () => layer.close()));
	const layer = openLayer("held-layer", texts.message, content);

	placeHeld(layer, content, bubble);
}
