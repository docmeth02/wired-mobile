import { formatMoment, formatTime } from "../format.js";
import { texts } from "../texts.js";
import { Conversation } from "../data/lists.js";
import { bannerState, buildBanner } from "./banner.js";
import { pendingAfter } from "./chat-page.js";
import { element, show } from "./dom.js";
import { buildOwnPicture, buildPicture, connectGestures } from "./entry.js";
import { openMessageMenu } from "./message-menu.js";
import { avatar, note, pushedHeader, unsentNote, unsentState } from "./parts.js";
import { removeButton } from "./remove-conversation.js";
import { styled } from "./styled.js";
import { Transcript } from "./transcript.js";

/// After such a pause, the time is said again. In seconds.
const stampPause = 15 * 60;
/// Before there is a conversation, its place is that of the person.
const personPrefix = "to:";

export const placeOf = ({ id, conversation }) => conversation ?? `${personPrefix}${id}`;

/// A member can be there several times, with one conversation. This one was tapped, which counts until there is a newer message.
export const chosenNow = ({ access, server }, { id, conversation }) => ({ person: id, after: access.model.conversationsOf(server.id).get(conversation)?.mail ?? 0 });

/// The private messages with one person.
export class ConversationPage {
	constructor(app, place) {
		const { id: server } = app.server;

		Object.assign(this, { app, server, place, chosen: history.state?.chosen });
		this.header = element("div", {});
		this.banner = element("div", {});
		this.personId = place.startsWith(personPrefix) ? place.slice(personPrefix.length) : undefined;
		this.list = new Conversation(app.access, server, place);
		this.composerPlace = `messages ${server} ${place}`;
		this.composer = app.takeComposer(this.composerPlace, {
			label: texts.replyTo(this.person?.nick ?? ""),
			limits: () => app.limitsOf(server),
			send: ({ text, style }, pictures) => {
				app.perform({ do: "send", server, ...this.receiver, text, style }, pictures);
				this.transcript.scrollToEnd();
			},
		});
		this.source = pendingAfter(app, this.list, ({ body }) => body.do === "send" && body.server === server && body.chat === undefined && (body.conversation === undefined ? body.person === (this.personId ?? this.person?.id) : body.conversation === place), item => ({
			key: item.id, id: item.id, isOwn: true, date: item.since / 1000, text: item.body.text, style: item.body.style, pending: item,
		}));
		this.transcript = new Transcript({
			source: this.source, keyOf: ({ id }) => id, explain: error => app.explain(error), atEnd: () => this.read(),
			stateOf: (message, previous) => [message.pending && unsentState(app, message.pending), needsStamp(message, previous)],
			build: (message, previous) => this.buildMessage(message, previous),
		});
		this.transcript.root.classList.add("bubbles");
		this.root = element("div", { class: "page" }, element("div", { class: "column" }, this.header, this.banner, this.transcript.root, this.composer.root));
	}

	/// How the bouncer knows whom it is for.
	get receiver() {
		return this.personId === undefined ? { conversation: this.place, person: this.present?.id } : { person: this.personId };
	}

	get known() {
		return this.app.access.model.conversationsOf(this.server).get(this.place);
	}

	/// Who gets what is written here, if they are there: who was tapped, or else who has written or got the last message.
	get present() {
		const { model } = this.app.access;
		const people = model.peopleOf(this.server);

		if (this.personId !== undefined) return people.find(({ id }) => id === this.personId);

		const { user } = model.servers.get(this.server) ?? {};
		const members = people.filter(({ id, conversation }) => conversation === this.place && id !== user);
		const { chosen, known } = this;
		const last = chosen && (known?.mail ?? 0) <= chosen.after ? chosen.person : known?.person.id;

		return members.find(({ id }) => id === last) ?? members.find(({ isIdle }) => !isIdle) ?? members[0];
	}

	/// As they are now, or as they were when they wrote last.
	get person() {
		return this.present ?? this.known?.person;
	}

	opened() {
		this.update();
		this.transcript.fill();
	}

	returned() {
		this.update();
	}

	close() {
		this.list.close();
		this.app.putAwayComposer(this.composerPlace);
	}

	update() {
		const { app, person, known } = this;
		const { access } = app;

		// The first message has made it a conversation.
		if (this.personId !== undefined && person?.conversation) {
			app.go([this.server, "messages", placeOf(person)], { isReplacing: true });

			return;
		}

		show(this.header, [person, Boolean(known), access.name, access.session.state], () => pushedHeader(app, {
			back: texts.messages, backTo: [this.server, "messages"],
			title: element("div", { class: "title person-title" }, person && avatar(access, this.server, { ...person, isIdle: false }, "header"),
				element("div", {}, element("h1", { dir: "auto" }, person?.nick ?? texts.gone), person?.status && element("small", { dir: "auto" }, person.status))),
			right: known && removeButton(app, this.server, this.place),
		}));
		show(this.banner, bannerState(app), () => buildBanner(app));
		show(this.transcript.foot, access.settings.values.keepDays, () => note(texts.conversationKept(access.settings.values.keepDays)));
		// Nobody can answer to what was said to everyone.
		this.composer.root.hidden = known?.kind === "broadcast" || known?.kind === "page";
		this.transcript.update();

		if (this.transcript.isAtEnd) this.read();
	}

	buildMessage(message, previous) {
		const { text, date, isOwn, pictures = [], pending } = message;
		const { app, server } = this;
		const bubble = text && element("div", { class: "bubble" }, styled(message));
		const result = element("article", { class: `message ${isOwn ? "own" : ""} ${pending ? "pending" : ""}`, "aria-label": texts.messageAt(isOwn ? texts.me : this.person?.nick ?? "", formatMoment(date)) },
			needsStamp(message, previous) && element("p", { class: "stamp" }, isSameDay(message, previous) ? formatTime(date) : formatMoment(date)),
			bubble, pictures.map(picture => buildPicture(app, server, picture)), pending?.files.map(buildOwnPicture), pending && unsentNote(app, pending));

		if (bubble && !pending) {
			connectGestures(bubble, () => openMessageMenu(message, bubble));
		}

		return result;
	}

	read() {
		const { app, known, server, place: conversation } = this;

		if (document.visibilityState !== "visible" || !known?.unread.length) return;

		app.access.model.markMessagesRead(conversation);
		app.access.perform({ do: "readMessages", server, conversation, upTo: known.mail });
	}
}

const needsStamp = ({ date }, previous) => !previous || date - previous.date > stampPause;
const isSameDay = ({ date }, previous) => Boolean(previous) && new Date(date * 1000).toDateString() === new Date(previous.date * 1000).toDateString();
