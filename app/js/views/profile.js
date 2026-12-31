// What others see of the user: nick and status on this server, and the picture on all of them.

import { base64 } from "../link/bytes.js";
import { drawSmaller, encodeSmall } from "../data/pictures.js";
import { texts } from "../texts.js";
import { element, symbol } from "./dom.js";
import { notify, openSheet } from "./layers.js";
import { avatar } from "./parts.js";

/// More than is shown anywhere now. The bouncer makes what servers get.
const side = 256;
/// What the bouncer takes.
const maximumBytes = 48 * 1024;
/// The short side of what a section is taken from, so that also a large photo follows the finger.
const sourceSide = 1024;
const largestZoom = 4;
const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const keyStep = 10;

/// Shows the square of a photo that is used. The user moves the photo below it and makes it larger.
class Section {
	zoom = 1;

	constructor(source) {
		this.source = source;
		this.middle = { x: source.width / 2, y: source.height / 2 };
		this.canvas = element("canvas", { width: side, height: side, role: "img", tabindex: 0, "aria-label": texts.ownPicture });
		this.canvas.addEventListener("pointerdown", event => {
			// A second finger changes nothing.
			if (this.last) return;

			this.last = event;
			this.canvas.setPointerCapture(event.pointerId);
		});
		this.canvas.addEventListener("pointermove", event => {
			if (event.pointerId !== this.last?.pointerId) return;

			this.move(event.clientX - this.last.clientX, event.clientY - this.last.clientY);
			this.last = event;
		});
		this.canvas.addEventListener("lostpointercapture", event => {
			if (event.pointerId === this.last?.pointerId) this.last = undefined;
		});
		this.canvas.addEventListener("keydown", event => {
			const direction = directions[event.key];

			if (direction) {
				event.preventDefault();
				this.move(...direction.map(value => value * keyStep));
			}
		});

		this.element = element("div", { class: "section" }, this.canvas, element("input", {
			type: "range", min: 1, max: largestZoom, step: 0.01, value: 1, "aria-label": texts.pictureSize,
			oninput: ({ target }) => {
				this.zoom = Number(target.value);
				this.draw();
			},
		}), element("p", { class: "faint" }, texts.movePicture));
		this.draw();
	}

	get length() {
		return Math.min(this.source.width, this.source.height) / this.zoom;
	}

	/// By so many pixels of the page.
	move(x, y) {
		const scale = this.length / this.canvas.clientWidth;

		this.middle.x -= x * scale;
		this.middle.y -= y * scale;
		this.draw();
	}

	draw() {
		const { source, middle, length } = this;
		const context = this.canvas.getContext("2d");
		const within = (value, size) => Math.min(Math.max(value, length / 2), size - length / 2);

		Object.assign(middle, { x: within(middle.x, source.width), y: within(middle.y, source.height) });
		context.imageSmoothingQuality = "high";
		context.clearRect(0, 0, side, side);
		context.drawImage(source, middle.x - length / 2, middle.y - length / 2, length, length, 0, 0, side, side);
	}
}

export function openProfile(app, person) {
	const server = app.server.id;
	const [nickField, statusField] = ["nick", "status"].map(name => element("input", { name, value: person[name], autocomplete: "off", maxlength: "200" }));
	const picture = element("div", { class: "own-picture" });
	/// The new one: a section, `null` for none, or `undefined` as long as it stays.
	let section;

	/// Nothing can be tapped until a picture is ready, so that saving doesn't miss it.
	const work = async task => {
		form.inert = true;

		try {
			await task();
		} catch (error) {
			console.warn(error);
			notify(texts.unreadablePicture);
		} finally {
			form.inert = false;
		}
	};
	const choose = isCamera => {
		const input = element("input", { type: "file", accept: "image/*", capture: isCamera && "user", hidden: true });

		input.addEventListener("change", async () => {
			const [file] = input.files;

			input.remove();

			if (!file) return;

			await work(async () => {
				section = new Section(await drawSmaller(file, { shortest: sourceSide }));
				update();
			});
		});
		// Safari doesn't open it when it is not a part of the page.
		picture.append(input);
		input.click();
	};
	const button = (name, title, onclick) => element("button", { class: "button quiet", type: "button", onclick }, symbol(name), title);
	const update = () => {
		const hasPicture = section === undefined ? person.icon : section;

		picture.replaceChildren(section?.element ?? avatar(app.access, server, { ...person, icon: section === undefined ? person.icon : undefined, isIdle: false }, "own"),
			element("div", { class: "choices" }, button("photo", texts.photoLibrary, () => choose(false)), button("camera", texts.camera, () => choose(true)),
				hasPicture && button("trash", texts.removeOwnPicture, () => { section = null; update(); })), element("p", { class: "faint" }, texts.pictureNote));
	};

	const save = async () => {
		const data = section && base64(await encodeSmall(section.canvas, maximumBytes));
		const nick = nickField.value.trim(), status = statusField.value.trim();

		if (nick && nick !== person.nick) app.perform({ do: "setNick", server, text: nick });

		if (status !== person.status) app.perform({ do: "setStatus", server, text: status });

		if (section !== undefined) app.computers.all.forEach(access => access.perform({ do: "setIcon", data: data ?? undefined }));
	};

	const form = element("form", {
		class: "form",
		onsubmit: event => {
			event.preventDefault();
			work(async () => {
				await save();
				layer.close();
			});
		},
	}, picture, element("label", {}, texts.nick, nickField), element("label", {}, texts.status, statusField),
	element("button", { class: "button primary", type: "submit" }, texts.save));

	update();

	const layer = openSheet(texts.profile, () => form, { done: texts.cancel });
}
