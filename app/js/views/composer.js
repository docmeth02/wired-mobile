// The field below a chat, a conversation or a topic, with what belongs to it: the line that is answered or changed, pictures, and
// the row for the format.

import { texts } from "../texts.js";
import { shrink } from "../data/pictures.js";
import { cut, readStyle, writeStyle } from "../data/style.js";
import { element, show, symbol, symbolButton } from "./dom.js";
import { Editor, fieldColors } from "./editor.js";
import { menu, notify, openLayer } from "./layers.js";
import { nickLabel } from "./parts.js";
import { plainLine } from "./quote.js";

const actionPrefix = "/me ";
/// With a keyboard, Return sends. On a phone, it begins a new line, as the button is beside it.
const hasKeyboard = matchMedia("(hover: hover) and (pointer: fine)");

export class Composer {
	/// What this message answers, or which entry is changed.
	answered = undefined;
	edited = undefined;
	pictures = [];
	isFormatting = false;

	/// `limits()` are those of the server and what it can do, with `actions` where "/me" means something. `send(message, pictures)` gets `text`, `style`, `isAction` and `answering`,
	/// and `change(entry, message)` the new text of an entry. `isReady()` is false as long as something else is missing.
	constructor({ label, limits, send, change, isReady = () => true }) {
		Object.assign(this, { limits, send, change, isReady });
		this.editor = new Editor(label, () => this.update());
		this.editor.pastedPictures = files => this.addPictures(files);
		this.above = element("div", {});
		this.strip = element("div", {});
		this.sendHost = element("span", {});
		this.tools = element("div", {});
		this.plus = symbolButton("plus", texts.add, () => this.openMenu(), { class: "symbol-button plus", "aria-haspopup": "menu" });
		this.root = element("div", { class: "composer" }, this.above, this.strip,
			element("div", { class: "field" }, this.plus, this.editor.root, this.sendHost), this.tools);
		this.editor.root.addEventListener("keydown", event => this.pressed(event));
		this.update();
	}

	/// It is on the page from now on, until `close`.
	open() {
		document.addEventListener("selectionchange", this.selectionChanged);
	}

	close() {
		document.removeEventListener("selectionchange", this.selectionChanged);
	}

	get isUnused() {
		return this.editor.isEmpty && !this.pictures.length && !this.answered && !this.edited;
	}

	selectionChanged = () => this.isFormatting && this.update();

	pressed(event) {
		const isLine = this.limits().lines === 1;

		if (event.key === "Enter" && !event.shiftKey && !event.isComposing && (hasKeyboard.matches || isLine)) {
			event.preventDefault();
			this.submit();
		} else if (event.key === "Escape" && (this.answered || this.edited)) {
			event.preventDefault();
			this.cancel();
		}
	}

	// MARK: What it is about

	reply(entry) {
		this.cancel();
		this.answered = entry;
		this.update();
		this.editor.focus();
	}

	edit(entry) {
		this.answered = undefined;
		this.edited = entry;
		this.editor.fill(entry);
		this.editor.focus();
		getSelection().selectAllChildren(this.editor.root);
		getSelection().collapseToEnd();
	}

	cancel() {
		if (this.edited) {
			this.editor.clear();
		}

		this.answered = this.edited = undefined;
		this.update();
	}

	// MARK: Look

	update() {
		// While the editor is made.
		if (!this.root) return;

		const about = this.edited ?? this.answered;
		const canSend = this.isReady() && (!this.editor.isEmpty || this.pictures.length > 0);

		show(this.above, about && [Boolean(this.edited), about.key, about.text], () => about && element("div", { class: "about" }, symbol(this.edited ? "pencil" : "reply"),
			element("span", {}, this.edited ? element("b", {}, texts.editing) : nickLabel(about.nick), " ", element("span", { class: "faint" }, plainLine(about))),
			symbolButton("xmark", texts.cancel, () => this.cancel())));
		show(this.strip, this.pictures.map(({ address }) => address), () => this.pictures.length && element("div", { class: "attachments" }, this.pictures.map((picture, index) => element("div", {},
			element("img", { src: picture.address, alt: texts.pictureNumber(index + 1) }), symbolButton("xmark", texts.removePicture, () => this.removePicture(picture))))));
		show(this.sendHost, canSend, () => canSend && element("button", { class: "symbol-button send", type: "button", "aria-label": this.edited ? texts.save : texts.send, onmousedown: keepFocus, onclick: () => this.submit() },
			element("span", {}, symbol(this.edited ? "check" : "arrow-up"))));
		show(this.tools, this.isFormatting && this.editor.formats, () => this.isFormatting && this.buildTools(this.editor.formats));
	}

	buildTools(formats) {
		const tool = (format, label, content) => element("button", { type: "button", "aria-label": label, "aria-pressed": `${Boolean(formats[format])}`, onmousedown: keepFocus, onclick: () => this.editor.toggle(format) }, element("span", {}, content));
		const other = (label, content, onclick) => element("button", { type: "button", "aria-label": label, onmousedown: keepFocus, onclick }, element("span", {}, content));

		return element("div", { class: "format-row", role: "toolbar", "aria-label": texts.format }, tool("bold", texts.bold, element("b", {}, "B")), tool("italic", texts.italic, element("i", {}, "I")),
			other(texts.color, element("span", { class: "color-dot colored", "data-color": formats.color }), () => this.openColors()), other(texts.link, symbol("link"), () => this.editor.editLink()),
			tool("quote", texts.quotation, symbol("quote")), tool("list", texts.list, symbol("list")), tool("code", texts.code, symbol("code")),
			other(texts.closeFormat, symbol("xmark"), () => { this.isFormatting = false; this.update(); }));
	}

	openColors() {
		this.editor.keepSelection();

		const choose = name => () => {
			layer.close();
			this.editor.setColor(name);
		};
		const layer = openLayer("menu-layer", texts.color, element("div", { class: "menu colors", role: "menu", "aria-label": texts.color },
			element("button", { type: "button", role: "menuitem", "aria-label": texts.colors.none, onclick: choose() }, element("span", { class: "color-dot" })),
			Object.keys(fieldColors).map(name => element("button", { type: "button", role: "menuitem", "aria-label": texts.colors[name], onclick: choose(name) }, element("span", { class: "color-dot colored", "data-color": name })))));

		placeAbove(layer, this.root);
	}

	openMenu() {
		const { pictures, styles } = this.limits();
		const rows = [];

		this.editor.keepSelection();

		if (pictures && !this.edited) {
			rows.push({ title: texts.photoLibrary, symbol: "photo", run: () => this.choosePictures(false) }, { title: texts.camera, symbol: "camera", run: () => this.choosePictures(true) });
		}

		if (styles) {
			rows.push({ title: texts.format, symbol: "format", run: () => { this.isFormatting = true; this.update(); this.editor.focus(); } });
		}

		if (!rows.length) {
			notify(texts.nothingToAdd);

			return;
		}

		this.plus.classList.add("open");

		const layer = openLayer("menu-layer", texts.add, menu(texts.add, rows, () => layer.close()), () => this.plus.classList.remove("open"));

		placeAbove(layer, this.root);
	}

	// MARK: Pictures

	choosePictures(isCamera) {
		const input = element("input", { type: "file", accept: "image/*", multiple: !isCamera, capture: isCamera && "environment", hidden: true });

		input.addEventListener("change", () => {
			this.addPictures([...input.files]);
			input.remove();
		});
		// Safari doesn't open it when it is not a part of the page.
		this.root.append(input);
		input.click();
	}

	async addPictures(files) {
		const { pictures: maximum = 0 } = this.limits();

		for (const file of files) {
			if (this.pictures.length >= maximum) {
				notify(texts.tooManyPictures(maximum));

				return;
			}

			try {
				const picture = await shrink(file);

				this.pictures = [...this.pictures, { ...picture, address: URL.createObjectURL(new Blob([picture.data], { type: picture.type })) }];
				this.update();
			} catch (error) {
				console.warn(error);
				notify(texts.unreadablePicture);
			}
		}
	}

	removePicture(picture) {
		URL.revokeObjectURL(picture.address);
		this.pictures = this.pictures.filter(other => other !== picture);
		this.update();
	}

	removePictures() {
		[...this.pictures].forEach(picture => this.removePicture(picture));
	}

	// MARK: Sending

	submit() {
		const message = this.editor.read();
		const { textBytes, lines, styles } = this.limits();
		const isAction = Boolean(this.limits().actions) && !this.edited && message.text.startsWith(actionPrefix);
		const pictures = this.pictures.map(({ address, ...picture }) => picture);

		// The browser formats by itself with some keys.
		if (!styles) message.style = undefined;

		if (!this.isReady() || !message.text && !pictures.length) return;

		if (isAction && pictures.length) {
			notify(texts.noPicturesInAction);

			return;
		}

		if (textBytes && new TextEncoder().encode(message.text).length > textBytes) {
			notify(texts.textTooLong);

			return;
		}

		if (lines && message.text.split("\n").length > lines) {
			notify(texts.tooManyLines(lines));

			return;
		}

		if (this.edited) {
			this.change(this.edited, message);
		} else {
			this.send({ ...isAction ? withoutPrefix(message) : message, isAction, answering: this.answered?.id }, pictures);
		}

		this.removePictures();
		this.answered = this.edited = undefined;
		this.editor.clear();
	}
}

/// A tap on a button beside the field must not close the keyboard.
const keepFocus = event => event.preventDefault();

function withoutPrefix({ text, style }) {
	const rest = text.slice(actionPrefix.length);

	return { text: rest, style: writeStyle(rest, cut(readStyle(text, style), actionPrefix.length, text.length)) || undefined };
}

function placeAbove(layer, host) {
	const { left, top } = host.getBoundingClientRect();

	layer.firstElementChild.style.setProperty("left", `${left + 12}px`);
	layer.firstElementChild.style.setProperty("bottom", `${innerHeight - top + 4}px`);
}
