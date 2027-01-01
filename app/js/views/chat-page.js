import { formatTime } from "../format.js";
import { texts } from "../texts.js";
import { Chat } from "../data/lists.js";
import { isHappening } from "../data/model.js";
import { bannerState, buildBanner } from "./banner.js";
import { element, show, symbol, symbolButton } from "./dom.js";
import { buildEntry } from "./entry.js";
import { openSheet } from "./layers.js";
import { avatar, note, rootHeader, rootHeaderState, timeLabel, unsentState } from "./parts.js";
import { openPeople, peopleList, peopleState } from "./people.js";
import { styled, styledLine } from "./styled.js";
import { Transcript } from "./transcript.js";

const dayInSeconds = 24 * 60 * 60;
const newMarker = { key: "new" };
const maximumFaces = 3;

const composerPlace = server => `chat ${server}`;

/// The public chat of the server in use.
export class ChatPage {
	/// The first line that was new when the user came here: its number, or its key where the server gives none.
	marker = undefined;

	constructor(app) {
		const { id } = app.server;

		this.app = app;
		this.server = id;
		this.lines = new Chat(app.access, id);
		this.header = element("div", {});
		this.banner = element("div", {});
		this.people = element("aside", { class: "people-aside", "aria-label": texts.people });
		this.composer = app.takeComposer(composerPlace(id), {
			label: texts.messageToEveryone,
			limits: () => ({ ...app.limitsOf(id), actions: true }),
			send: (message, pictures) => {
				app.perform({ do: "say", server: id, ...message }, pictures);
				this.transcript.scrollToEnd();
			},
			change: (entry, message) => app.perform({ do: "edit", server: id, entry: entry.id, ...message }),
		});
		this.actions = app.entryActions(id, {
			items: () => this.source.items,
			reply: entry => this.composer.reply(entry),
			edit: entry => this.composer.edit(entry),
			show: entry => this.showEntry(entry),
		});
		this.source = pendingAfter(app, this.lines, item => item.body.do === "say" && item.body.server === id, item => this.pendingEntry(item), () => this.marker,
			item => app.computers.settings.values.showsHappenings || !isHappening(item));
		this.transcript = new Transcript({
			source: this.source, keyOf: ({ key }) => key, explain: error => app.explain(error), atEnd: () => this.read(),
			stateOf: entry => [entry.pending && unsentState(app, entry.pending), entry.answered !== undefined && this.actions.find(entry.answered)?.text, app.access.gaps.filling.has(entry.key)],
			build: entry => entry === newMarker ? buildMarker(texts.new) : entry.kind === "gap" ? this.buildGap(entry) : buildEntry(app, id, entry, this.actions),
		});
		this.jump = symbolButton("chevron-down", texts.toTheEnd, () => this.transcript.scrollToEnd(), { class: "symbol-button jump", hidden: true });
		this.transcript.root.addEventListener("scroll", () => { this.jump.hidden = this.transcript.isAtEnd; });
		this.root = element("div", { class: "page chat-page" }, element("div", { class: "column" }, this.header, this.banner, element("div", { class: "transcript-place" }, this.transcript.root, this.jump), this.composer.root), this.people);
		this.mark();
	}

	/// It is on the page now.
	opened() {
		this.update();
		this.transcript.draw();

		const marker = this.transcript.nodes.get(newMarker.key)?.node;

		// Where the user stopped reading, if the new lines don't fit.
		if (marker && marker.getBoundingClientRect().top < this.transcript.root.getBoundingClientRect().top) {
			marker.scrollIntoView({ block: "start" });
		}

		this.transcript.fill();
		this.read();
	}

	/// The app is in front again.
	returned() {
		this.mark();
		this.update();
		this.read();
	}

	close() {
		this.lines.close();
		this.app.putAwayComposer(composerPlace(this.server));
	}

	get info() {
		return this.app.access.model.servers.get(this.server);
	}

	mark() {
		const { count = 0, first } = this.info.unread ?? {};
		// Where the server gives no numbers, only their count is known.
		const others = this.app.access.model.tailOf(this.server).filter(({ isOwn, kind }) => !isOwn && ["said", "action"].includes(kind));

		this.marker = count ? first ?? others.slice(-count)[0]?.key : undefined;
	}

	/// Lines that this phone doesn't have. They are mostly there before anybody sees it.
	buildGap(gap) {
		const { gaps } = this.app.access;

		if (gaps.filling.has(gap.key)) return element("div", {});

		return element("div", { class: "gap" }, gap.before === undefined ? note(texts.missingLines) :
			element("button", { class: "button quiet", type: "button", onclick: () => gaps.fill(this.server, gap) }, texts.loadMissingLines));
	}

	update() {
		const { app, info } = this;

		if (!info) return;

		show(this.header, [rootHeaderState(app), info.topic, facesState(info)], () => [rootHeader(app, peopleButton(app, info)), info.topic?.text && this.topicButton(info.topic)]);
		show(this.banner, bannerState(app), () => buildBanner(app));
		show(this.people, peopleState(info), () => peopleList(app, info));
		show(this.transcript.foot, this.footNote(), () => note(this.footNote()));
		this.transcript.update();

		// Whoever sees it has read it.
		if (this.transcript.isAtEnd) this.read();
	}

	footNote() {
		const { access } = this.app;
		const { state, limits, features } = this.info;

		if (!access.session.used && access.model.session.time) return texts.shownAsOf(formatTime(access.model.session.time / 1000), access.name);

		if (state.kind !== "connected") return texts.stateNote(state);

		const days = Math.floor((limits?.historySeconds ?? 0) / dayInSeconds);

		return features?.includes("history") && days ? texts.storedFor(days) : texts.keptHere(access.settings.values.keepDays);
	}

	pendingEntry(item) {
		const { nick, login, icon } = this.app.access.model.ownPerson(this.info) ?? { nick: texts.me };
		const { text, style, isAction, answering } = item.body;

		return { key: item.id, kind: isAction ? "action" : "said", nick, login, icon, date: item.since / 1000, text, style, answered: answering, isOwn: true, pending: item };
	}

	/// Everything up to the newest line was seen.
	read() {
		const { app, info, server } = this;

		if (document.visibilityState !== "visible" || !this.transcript.isAtEnd || !info) return;

		const tail = app.access.model.tailOf(server);
		// Without a number, all lines count as read.
		const upTo = tail.findLast(({ id }) => id !== undefined)?.id;
		const last = upTo ?? tail.at(-1)?.key;

		if (info.unread?.count && last !== undefined && last !== this.readUpTo) {
			this.readUpTo = last;
			app.access.model.changeServer(server, { unread: { count: 0 } });
			app.access.perform({ do: "read", server, place: "chat", upTo });
		}
	}

	showEntry(entry) {
		flash(this.transcript.showItem(entry.key));
	}

	topicButton({ text, style, nick, date }) {
		return element("button", {
			class: "topic", type: "button", "aria-label": texts.topicOfChat,
			onclick: () => openSheet(texts.topicOfChat, close => [
				element("div", { class: "padded" }, styled({ text, style }), nick && element("p", { class: "faint" }, texts.setBy(nick), date && [" · ", timeLabel(date)])),
				element("button", { class: "button quiet", type: "button", onclick: () => { close(); this.editTopic(text); } }, symbol("pencil"), texts.changeTopic),
			]),
		}, symbol("megaphone"), element("span", {}, styledLine({ text: text.replace(/\n/g, " "), style })));
	}

	editTopic(text) {
		const field = element("textarea", { rows: "3", autofocus: true, "aria-label": texts.topicOfChat });

		field.value = text;
		openSheet(texts.changeTopic, close => element("form", {
			class: "form",
			onsubmit: event => {
				event.preventDefault();
				close();
				this.app.perform({ do: "setTopic", server: this.server, text: field.value.trim() });
			},
		}, field, element("button", { class: "button primary", type: "submit" }, texts.save)), { done: texts.cancel });
	}
}

const presentPeople = ({ people = [] }) => people.filter(({ isIdle }) => !isIdle);
/// Some of the others who are here.
const facesOf = info => presentPeople(info).filter(({ id }) => id !== info.user).slice(0, maximumFaces);
const facesState = info => [facesOf(info).map(({ nick, icon }) => [nick, icon]), info.people?.length, presentPeople(info).length];

function peopleButton(app, info) {
	const here = presentPeople(info);

	return info.state.kind === "connected" && element("button", { class: "people-button", type: "button", "aria-label": texts.peopleHere(here.length, info.people.length - here.length), onclick: () => openPeople(app) },
		element("span", { class: "faces" }, facesOf(info).map(person => avatar(app.access, info.id, person, "small"))), element("span", {}, texts.here(here.length)));
}

export const buildMarker = label => element("div", { class: "marker", role: "separator", "aria-label": label }, element("span", {}, label));

/// Shows for a moment which line is meant.
export function flash(node) {
	node?.classList.add("flash");
	setTimeout(() => node?.classList.remove("flash"), 1_500);
}

/// A list with a line before the first new one, and what was not sent yet at its end. Without those that are not `isShown`.
export function pendingAfter(app, list, isOwn, build, marker = () => undefined, isShown = () => true) {
	const built = new WeakMap();

	return {
		get items() {
			const items = list.items.filter(isShown);
			const first = marker();
			const place = first === undefined ? -1 : items.findIndex(({ id, key }) => id === first || key === first);
			const pending = app.access.outbox.pending(items, isOwn);

			for (const item of pending) {
				if (!built.has(item)) built.set(item, build(item));
			}

			return [...place < 0 ? items : [...items.slice(0, place), newMarker, ...items.slice(place)], ...pending.map(item => built.get(item))];
		},
		get hasOlder() { return list.hasOlder; },
		async loadOlder() {
			const [first] = list.items;
			const isSeen = () => list.items.slice(0, first && list.items.indexOf(first)).some(isShown);
			let count;

			// A part can have nothing that is shown.
			do {
				count = list.items.length;
				await list.loadOlder();
			} while (!isSeen() && list.items.length > count && list.hasOlder);
		},
	};
}

export const isMarker = item => item === newMarker;
