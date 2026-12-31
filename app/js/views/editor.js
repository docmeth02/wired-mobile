// A field for text with formatting. The browser changes its elements, and `read` says what they mean for Wired.

import { texts } from "../texts.js";
import { cut, readStyle, toAddress, writeStyle } from "../data/style.js";
import { element } from "./dom.js";
import { openSheet } from "./layers.js";

const blockTags = ["DIV", "P", "LI", "UL", "OL", "BLOCKQUOTE", "PRE"];
/// The browser can't set code by itself, but a font by its name.
const codeFont = "monospace";
/// How the colors are written in the field. The style sheet shows them so that they can be read.
export const fieldColors = { red: "#c0001a", yellow: "#8a6206", green: "#1e7a3c", cyan: "#0a7284", blue: "#0a58c8", magenta: "#a3298f" };

const run = (command, value) => document.execCommand(command, false, value);

export class Editor {
	/// `changed()` is called after each change of the text or the selection.
	constructor(label, changed) {
		this.changed = changed;
		this.root = element("div", {
			class: "editor", contenteditable: "true", role: "textbox", "aria-multiline": "true", "aria-label": label, "data-placeholder": label, dir: "auto", autocapitalize: "sentences",
			oninput: () => this.update(), onpaste: event => this.paste(event), ondrop: event => event.preventDefault(),
		});
		this.update();
	}

	get isEmpty() {
		return !this.root.textContent.trim();
	}

	update() {
		this.root.classList.toggle("hinting", !this.root.textContent && !this.root.querySelector("li, blockquote"));
		this.changed();
	}

	/// Only text, as nobody knows what else a page has put there. Pictures are for whoever has made this field.
	paste(event) {
		const { clipboardData } = event;
		const files = [...clipboardData.files].filter(({ type }) => type.startsWith("image/"));

		event.preventDefault();

		if (files.length) {
			this.pastedPictures?.(files);
		} else {
			run("insertText", clipboardData.getData("text/plain"));
		}
	}

	focus() {
		this.root.focus();

		if (this.selection) {
			const selection = getSelection();

			selection.removeAllRanges();
			selection.addRange(this.selection);
		}
	}

	/// Remembers what is selected, before something else gets the focus.
	keepSelection() {
		const selection = getSelection();

		this.selection = selection.rangeCount && this.root.contains(selection.anchorNode) ? selection.getRangeAt(0).cloneRange() : undefined;
	}

	clear() {
		this.root.replaceChildren();
		this.selection = undefined;
		this.update();
	}

	/// Puts a text there that exists already, for example to change it.
	fill({ text, style }) {
		const ranges = readStyle(text, style);
		const places = [...new Set([0, text.length, ...ranges.flatMap(({ start, end }) => [start, end]), ...[...text.matchAll(/\n/g)].flatMap(({ index }) => [index, index + 1])])].sort((one, other) => one - other);
		let line = element("div");
		const lines = [line];
		const place = start => {
			const quote = ranges.find(range => range.kind === "quote" && range.start <= start && range.end >= start);
			const item = ranges.find(range => range.kind === "item" && range.start <= start && range.end >= start);
			let result = line;

			if (item) result = element("ul", {}, element("li", {}, ...result.childNodes));
			if (quote) result = element("blockquote", {}, result);

			return result;
		};
		const wrap = (piece, { kind, argument }) => {
			switch (kind) {
			case "bold": return element("b", {}, piece);
			case "italic": return element("i", {}, piece);
			case "strike": return element("s", {}, piece);
			case "code": return element("font", { face: codeFont }, piece);
			case "color": return fieldColors[argument] ? element("font", { color: fieldColors[argument] }, piece) : piece;
			case "link": return element("a", { href: argument }, piece);
			default: return piece;
			}
		};
		let lineStart = 0;

		for (let index = 0; index + 1 < places.length; index += 1) {
			const [start, end] = [places[index], places[index + 1]];

			if (text.slice(start, end) === "\n") {
				lines[lines.length - 1] = place(lineStart);
				line = element("div");
				lineStart = end;
				lines.push(line);
			} else {
				line.append(ranges.filter(range => range.start <= start && range.end >= end).reduce(wrap, text.slice(start, end)));
			}
		}

		lines[lines.length - 1] = place(lineStart);
		lines.forEach(each => each.childNodes.length || each.append(element("br")));
		this.root.replaceChildren(...lines);
		this.selection = undefined;
		this.update();
	}

	// MARK: Formatting

	/// What the selection has, or what is typed next will have.
	get formats() {
		const isOn = command => document.activeElement === this.root && document.queryCommandState(command);
		const color = String(document.queryCommandValue("foreColor"));

		return {
			bold: isOn("bold"), italic: isOn("italic"), list: isOn("insertUnorderedList"),
			quote: Boolean(this.enclosing("blockquote")), link: Boolean(this.enclosing("a")), code: Boolean(this.enclosing(`font[face="${codeFont}"]`)),
			color: Object.keys(fieldColors).find(name => sameColor(fieldColors[name], color)),
		};
	}

	enclosing(selector) {
		const node = getSelection().anchorNode;
		const start = node?.nodeType === Node.TEXT_NODE ? node.parentElement : node;
		const result = this.root.contains(start) ? start.closest(selector) : undefined;

		return result && this.root.contains(result) ? result : undefined;
	}

	toggle(format) {
		this.root.focus();
		run("styleWithCSS", false);

		switch (format) {
		case "bold":
		case "italic": run(format); break;
		case "list": run("insertUnorderedList"); break;
		case "quote": run("formatBlock", this.formats.quote ? "div" : "blockquote"); break;
		case "code": this.formats.code ? run("removeFormat") : run("fontName", codeFont); break;
		}

		this.update();
	}

	setColor(name) {
		this.focus();
		run("styleWithCSS", false);
		run("foreColor", fieldColors[name] ?? getComputedStyle(this.root).color);
		this.update();
	}

	editLink() {
		const known = this.enclosing("a");

		this.keepSelection();

		const field = element("input", { inputmode: "url", autocapitalize: "none", autocomplete: "off", spellcheck: "false", value: known?.getAttribute("href"), autofocus: true });
		const problem = element("p", { class: "problem", role: "alert" });
		const layer = openSheet(texts.link, close => element("form", {
			class: "form",
			onsubmit: event => {
				const address = toAddress(field.value);

				event.preventDefault();

				if (!address) {
					problem.textContent = texts.notAnAddress;

					return;
				}

				close();
				this.setLink(address);
			},
		}, element("label", {}, texts.address, field), problem, element("button", { class: "button primary", type: "submit" }, texts.setLink),
		known && element("button", { class: "button plain", type: "button", onclick: () => { close(); known.replaceWith(...known.childNodes); this.update(); } }, texts.removeLink)), { done: texts.cancel });

		layer.addEventListener("close", () => this.focus());
	}

	setLink(address) {
		this.focus();

		if (getSelection().isCollapsed) {
			run("insertText", address);
			this.selectBefore(address.length);
		}

		run("createLink", address);
		getSelection().collapseToEnd();
		this.update();
	}

	/// Selects so many characters before the insertion point, which are in one text.
	selectBefore(length) {
		const selection = getSelection();
		const { focusNode, focusOffset } = selection;

		selection.setBaseAndExtent(focusNode, Math.max(0, focusOffset - length), focusNode, focusOffset);
	}

	// MARK: Reading

	/// The text with its formatting, as Wired sends it.
	read() {
		const reader = new Reader();

		reader.readChildren(this.root, {});

		return reader.result();
	}
}

/// "#c0001a" and "rgb(192, 0, 26)" are the same.
function sameColor(hex, other) {
	const values = other.startsWith("#") ? hexValues(other) : other.match(/\d+/g)?.map(Number);

	return values?.slice(0, 3).join() === hexValues(hex).join();
}

const hexValues = hex => hex.match(/[\da-f]{2}/gi).map(value => parseInt(value, 16));

class Reader {
	lines = [];
	line = undefined;

	openLine(formats) {
		if (!this.line) {
			this.line = { pieces: [], item: formats.item, quote: formats.quote, depth: formats.depth };
			this.lines.push(this.line);
		}

		return this.line;
	}

	readChildren(node, formats) {
		node.childNodes.forEach(child => this.readNode(child, formats));
	}

	readNode(node, formats) {
		if (node.nodeType === Node.TEXT_NODE) {
			node.data.split("\n").forEach((part, index) => {
				if (index) {
					this.openLine(formats);
					this.line = undefined;
				}

				if (part) {
					this.openLine(formats).pieces.push({ text: part.replaceAll("\u00a0", " "), formats });
				}
			});
		} else if (node.nodeName === "BR") {
			this.openLine(formats);
			this.line = undefined;
		} else if (node.nodeType === Node.ELEMENT_NODE) {
			const isBlock = blockTags.includes(node.nodeName);

			if (isBlock) this.line = undefined;

			this.readChildren(node, this.formatsOf(node, formats));

			if (isBlock) this.line = undefined;
		}
	}

	formatsOf(node, formats) {
		switch (node.nodeName) {
		case "B":
		case "STRONG": return { ...formats, bold: true };
		case "I":
		case "EM": return { ...formats, italic: true };
		case "S":
		case "STRIKE":
		case "DEL": return { ...formats, strike: true };
		case "A": return { ...formats, link: toAddress(node.getAttribute("href") ?? "") };
		case "UL":
		case "OL": return { ...formats, depth: Math.min((formats.depth ?? 0) + 1, 4) };
		// Two items one after the other are not the same.
		case "LI": return { ...formats, item: node };
		case "BLOCKQUOTE": return { ...formats, quote: true };
		case "FONT": {
			const color = node.getAttribute("color");

			return {
				...formats, code: formats.code || node.getAttribute("face") === codeFont,
				color: color ? Object.keys(fieldColors).find(name => sameColor(fieldColors[name], color)) : formats.color,
			};
		}
		default: return formats;
		}
	}

	result() {
		const ranges = [];
		/// The last range of each kind, which grows as long as the next piece has the same.
		const open = new Map();
		let text = "";

		const cover = (kind, value, start, end, gap) => {
			const last = open.get(kind);

			if (last && last.value === value && last.range.end >= start - gap) {
				last.range.end = end;
			} else {
				const range = { kind, argument: typeof value === "string" ? value : undefined, start, end };

				open.set(kind, { value, range });
				ranges.push(range);
			}
		};

		this.lines.forEach((line, index) => {
			const start = index ? text.length + 1 : 0;

			text += index ? "\n" : "";

			for (const { text: piece, formats } of line.pieces) {
				const from = text.length;

				text += piece;

				// Only a link can be combined with code.
				for (const kind of formats.code ? ["code", "link"] : ["bold", "italic", "strike", "color", "link"]) {
					if (formats[kind]) {
						cover(kind, formats[kind], from, text.length, 0);
					}
				}
			}

			if (line.quote) cover("quote", true, start, text.length, 1);

			if (line.item && text.length > start) {
				cover("item", line.item, start, text.length, 1);
				open.get("item").range.argument = line.depth > 1 ? `${line.depth}` : undefined;
			}
		});

		return trimmed(text, ranges);
	}
}

/// Without empty lines and spaces around it. The formatting moves with it.
function trimmed(text, ranges) {
	const start = text.length - text.trimStart().length;
	const end = Math.max(start, text.trimEnd().length);
	const part = text.slice(start, end);

	return { text: part, style: writeStyle(part, cut(ranges, start, end)) || undefined };
}
