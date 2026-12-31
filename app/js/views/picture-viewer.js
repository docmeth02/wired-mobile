import { texts } from "../texts.js";
import { element, symbolButton } from "./dom.js";
import { openLayer } from "./layers.js";

/// Shows a picture as large as the screen, and with a tap in its real size.
export function openPicture(address, label) {
	const image = element("img", { src: address, alt: label });
	const frame = element("button", { class: "picture-frame", type: "button", "aria-label": texts.changeSize, onclick: () => frame.classList.toggle("real-size") }, image);
	const layer = openLayer("picture-viewer", label, [frame, symbolButton("xmark", texts.done, () => layer.close(), { autofocus: true })]);
}
