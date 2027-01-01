// A line of the public chat, or an entry of a topic: they look the same. With what a finger or a pointer can do with it.

import { formatSize } from "../format.js";
import { texts } from "../texts.js";
import { element, symbol, symbolButton } from "./dom.js";
import { openEntryMenu } from "./entry-menu.js";
import { avatar, nickLabel, showPicture, timeLabel, unsentNote } from "./parts.js";
import { openPicture } from "./picture-viewer.js";
import { plainLine } from "./quote.js";
import { styled } from "./styled.js";

const holdTime = 450;
/// A finger that moves further is scrolling.
const holdTolerance = 10;
const swipeStart = 12;
const swipeDistance = 60;
const maximumSwipe = 84;
/// The system goes back when a finger comes in from the edge.
const edge = 24;

/// What a page offers for its entries: `reply`, `edit`, `delete`, `react` with the entry each, `find(id)` for the one that is answered,
/// `showAnswered(id)`, and `formatDate`.
export function buildEntry(app, server, entry, actions) {
	if (entry.kind === "deleted") return element("p", { class: "entry-note" }, texts.deletedEntry);

	if (entry.kind === "topic") return element("p", { class: "entry-note" }, nickLabel(entry.nick), " ", texts.hasSetTopic, " ", element("span", { class: "strong" }, plainLine(entry)));

	if (texts.chatEvents[entry.kind]) return element("p", { class: "entry-note happening" }, nickLabel(entry.nick), " ", texts.chatEvents[entry.kind], entry.newNick && [" ", nickLabel(entry.newNick)]);

	const result = entry.kind === "action" ? buildAction(app, entry) : buildLine(app, server, entry, actions);

	if (entry.isForUser) {
		result.classList.add("for-user");
		result.setAttribute("aria-description", texts.isForUser);
	}

	// A picture alone has nothing that could be done with it where nobody can answer.
	if (!entry.pending && (entry.text || actions.canReply(entry) || actions.canChange(entry))) {
		const openMenu = () => openEntryMenu(app, server, entry, result, actions);

		result.append(symbolButton("ellipsis", texts.actionsFor(entry.nick), openMenu, { class: "symbol-button entry-menu" }));
		connectGestures(result, openMenu, actions.canReply(entry) ? () => actions.reply(entry) : undefined);
	}

	return result;
}

const buildAction = (app, { nick, pending, ...text }) => element("article", { class: "entry action" }, element("p", {}, nickLabel(nick), " ", element("i", {}, styled(text))), pending && unsentNote(app, pending));

function buildLine(app, server, entry, actions) {
	const { nick, date, isOwn, isEdited, answered, pictures = [], reactions = [], pending } = entry;

	return element("article", { class: `entry ${isOwn ? "own" : ""} ${pending ? "pending" : ""}` },
		element("header", {}, avatar(app.access, server, entry, "small"), nickLabel(nick), isOwn && element("span", { class: "faint" }, texts.you), element("span", { class: "spring" }),
			isEdited && element("span", { class: "faint" }, texts.edited), timeLabel(date, actions.formatDate)),
		answered !== undefined && buildAnswered(actions.find(answered), () => actions.showAnswered(answered)),
		entry.text && styled(entry),
		pictures.map(picture => buildPicture(app, server, picture)), pending?.files.map(buildOwnPicture),
		reactions.length > 0 && element("div", { class: "reactions" }, reactions.map(reaction => buildReaction(entry, reaction, actions))),
		pending && unsentNote(app, pending));
}

const buildAnswered = (entry, onclick) => element("button", { class: "answered", type: "button", "aria-label": texts.showAnswered, onclick: entry && onclick },
	element("span", {}, symbol("reply"), entry?.nick && nickLabel(entry.nick), element("span", { class: "faint" }, entry ? plainLine(entry) : texts.olderEntry)));

function buildReaction(entry, { emoji, count, isOwn }, actions) {
	return element("button", {
		class: `reaction ${isOwn ? "own" : ""}`, type: "button", "aria-label": texts.reactions(emoji, count), "aria-pressed": `${Boolean(isOwn)}`, onclick: () => actions.react(entry, emoji, !isOwn),
	}, element("span", {}, element("span", { class: "emoji" }, emoji), `${count}`));
}

// MARK: Pictures

/// The place has the size of the picture from the beginning, so nothing moves when it comes.
const framed = ({ width, height }) => element("button", { class: "picture", type: "button", style: { "--ratio": width && height ? `${width / height}` : "1.5", "--width": `${width || 600}px` } });

export function buildPicture(app, server, picture) {
	const frame = framed(picture);
	const label = picture.name || texts.picture;
	const fail = () => {
		frame.replaceChildren(element("span", { class: "picture-note" }, symbol("photo"), texts.pictureFailed));
		frame.onclick = () => app.access.pictures.tryAgain();
	};
	const wait = () => {
		frame.replaceChildren(element("span", { class: "picture-note" }, texts.loading));
		frame.onclick = undefined;
	};
	const leaveOut = load => {
		frame.replaceChildren(element("span", { class: "picture-note" }, symbol("photo"), texts.loadPicture(picture.size && formatSize(picture.size))));
		frame.onclick = () => {
			wait();
			load();
		};
	};

	frame.setAttribute("aria-label", label);
	wait();
	showPicture(app.access, frame, server, picture.id, { do: "picture", id: picture.id, size: picture.size }, address => {
		const image = element("img", { src: address, alt: label });

		// What is known of its size doesn't say how it is turned.
		image.addEventListener("load", () => frame.style.setProperty("--ratio", `${image.naturalWidth / image.naturalHeight}`));
		image.addEventListener("error", fail);
		frame.replaceChildren(image);
		frame.onclick = () => openPicture(address, label);
	}, fail, leaveOut);

	return frame;
}

/// One that is still on this phone. The address is given back when the picture is drawn.
export function buildOwnPicture(file) {
	const frame = framed(file);
	const address = URL.createObjectURL(new Blob([file.data], { type: file.type }));
	const image = element("img", { src: address, alt: texts.picture });

	image.addEventListener("load", () => URL.revokeObjectURL(address));
	frame.append(image);

	return frame;
}

// MARK: Gestures

/// Holding opens the menu, and pulling to the right answers.
/// `hold()` is called for a long touch and the right button, and `swipe()` for a finger that goes to the right, or to the left with the
/// `direction` -1.
export function connectGestures(host, hold, swipe, direction = 1) {
	let start, timer, distance;

	/// What follows within `time` belongs to nothing.
	const ignoreClick = time => {
		host.addEventListener("click", stop, { capture: true, once: true });
		setTimeout(() => host.removeEventListener("click", stop, { capture: true }), time);
	};
	const end = () => {
		clearTimeout(timer);

		if (distance !== undefined) {
			// It comes at once, if at all.
			ignoreClick(50);
			host.classList.remove("swiping");
			host.style.removeProperty("--swipe");

			if (distance >= swipeDistance) swipe();
		}

		start = distance = undefined;
	};

	host.addEventListener("pointerdown", event => {
		if (event.pointerType === "mouse" || !event.isPrimary) return;

		start = { x: event.clientX, y: event.clientY };
		timer = setTimeout(() => {
			start = undefined;
			// The finger is still there.
			ignoreClick(1_000);
			hold();
		}, holdTime);
	});
	host.addEventListener("pointermove", event => {
		if (!start) return;

		const [x, y] = [(event.clientX - start.x) * direction, event.clientY - start.y];

		if (Math.hypot(x, y) > holdTolerance) clearTimeout(timer);

		if (swipe && distance === undefined && x > swipeStart && x > Math.abs(y) * 1.5 && start.x > edge) {
			distance = 0;
			host.classList.add("swiping");
			host.setPointerCapture(event.pointerId);
		}

		if (distance !== undefined) {
			distance = Math.min(maximumSwipe, Math.max(0, x));
			host.style.setProperty("--swipe", `${distance * direction}px`);
			host.classList.toggle("answers", distance >= swipeDistance);
		}
	});
	host.addEventListener("pointerup", end);
	host.addEventListener("pointercancel", () => {
		distance = distance === undefined ? undefined : 0;
		end();
	});
	host.addEventListener("contextmenu", event => {
		// With the right button, a link and a selected text have a menu of the browser.
		if (event.target.closest("a") || !getSelection().isCollapsed) return;

		event.preventDefault();

		if (event.pointerType === "mouse" || event.pointerType === undefined) hold();
	});
}

function stop(event) {
	event.preventDefault();
	event.stopPropagation();
}
