// What opens when a line is held: emoji to react with, the line itself, and a menu.

import { texts } from "../texts.js";
import { element, symbolButton } from "./dom.js";
import { menu, notify, openLayer, openSheet } from "./layers.js";

const quick = ["👍", "❤️", "😂", "🎉", "😮", "😢"];
const more = [..."😀😄😁😅🤣🙂😉😊😍🥰😘😋😜🤪🤔🤨😐🙄😏😴🤒🥳😎🤓😕😟😳🥺😭😱😤😡🤬💀💩👻👽🤖🙈🙉🙊💋💔💯💥💦💨👋👌🤞🤘👈👉👆👇👎✊👏🙌🙏💪👀🧠🐶🐱🦊🐻🐼🐸🐙🦉🦄🌵🌲🌷🌞🌙🌈🔥🌊🍎🍕🍰🍪☕🍺🍷⚽🎸🎧🎬🚀⛵🏠💡📷📌✅❌❓❗"];
const margin = 12;

/// `line` is the element that was held, which is shown again above the rest.
export function openEntryMenu(app, server, entry, line, actions) {
	const close = () => layer.close();
	const rows = [
		actions.canReply(entry) && { title: texts.reply, symbol: "reply", run: () => actions.reply(entry) },
		entry.text && { title: texts.copy, symbol: "copy", run: () => copy(entry.text) },
		actions.canChange(entry) && { title: texts.edit, symbol: "pencil", run: () => actions.edit(entry) },
		actions.canDelete(entry) && { title: texts.delete, symbol: "trash", isDangerous: true, run: () => actions.delete(entry) },
	].filter(Boolean);
	const react = emoji => () => {
		close();
		actions.react(entry, emoji, !entry.reactions?.some(reaction => reaction.emoji === emoji && reaction.isOwn));
	};
	const copyOfLine = line.cloneNode(true);

	// It is only to be seen here.
	copyOfLine.inert = true;

	const content = element("div", { class: "held" }, actions.canReact(entry) && element("div", { class: "emoji-row" }, quick.map(emoji => element("button", { type: "button", "aria-label": texts.reactWith(emoji), onclick: react(emoji) }, emoji)),
		symbolButton("smile", texts.moreEmoji, () => { close(); openEmoji(react); })), element("div", { class: "held-line" }, copyOfLine), menu(texts.actionsFor(entry.nick), rows, close));
	const layer = openLayer("held-layer", texts.actionsFor(entry.nick), content);

	placeHeld(layer, content, line);
}

/// The line stays where it was, if there is room for the rest.
export function placeHeld(layer, content, line) {
	const { height } = content.getBoundingClientRect();
	const above = content.querySelector(".emoji-row")?.offsetHeight ?? 0;

	content.style.setProperty("top", `${Math.max(margin, Math.min(line.getBoundingClientRect().top - above - margin, layer.clientHeight - height - margin))}px`);
}

function openEmoji(react) {
	openSheet(texts.moreEmoji, close => element("div", { class: "emoji-grid" }, more.map(emoji => element("button", {
		type: "button", "aria-label": texts.reactWith(emoji),
		onclick: () => {
			close();
			react(emoji)();
		},
	}, emoji))), { done: texts.cancel });
}

export async function copy(text) {
	try {
		await navigator.clipboard.writeText(text);
		notify(texts.copied);
	} catch (error) {
		console.warn(error);
		notify(texts.notCopied);
	}
}
