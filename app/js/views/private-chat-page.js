import { Conversation } from "../data/lists.js";
import { isActive } from "../data/model.js";
import { formatLine } from "../format.js";
import { texts } from "../texts.js";
import { bannerState, buildBanner } from "./banner.js";
import { pendingAfter } from "./chat-page.js";
import { element, show, symbol, symbolButton } from "./dom.js";
import { buildEntry } from "./entry.js";
import { note, pushedHeader, unsentState } from "./parts.js";
import { beginAgain, describeChat, openChatPeople } from "./private-chats.js";
import { removeButton } from "./remove-conversation.js";
import { Transcript } from "./transcript.js";

const never = () => false;
/// Nothing in it has a number on the server, so its lines can only be copied.
const actions = { formatDate: formatLine, find: () => undefined, canReply: never, canChange: never, canDelete: never, canReact: never };

/// A private chat, also after its end.
export class PrivateChatPage {
	constructor(app, id) {
		const { id: server } = app.server;

		Object.assign(this, { app, server, id });
		this.header = element("div", {});
		this.banner = element("div", {});
		this.end = element("div", { class: "chat-end" });
		this.list = new Conversation(app.access, server, id);
		this.composerPlace = `private chat ${server} ${id}`;
		this.composer = app.takeComposer(this.composerPlace, {
			label: texts.messageToChat,
			limits: () => ({ ...app.limitsOf(server), actions: true }),
			send: ({ text, style, isAction }, pictures) => {
				app.perform({ do: "send", server, chat: id, text, style, isAction }, pictures);
				this.transcript.scrollToEnd();
			},
		});
		this.source = pendingAfter(app, this.list, ({ body }) => body.do === "send" && body.server === server && body.chat === id, item => this.pendingLine(item));
		this.transcript = new Transcript({
			source: this.source, keyOf: line => line.id, explain: error => app.explain(error), atEnd: () => this.read(),
			stateOf: line => [line.pending && unsentState(app, line.pending)],
			build: line => this.buildLine(line),
		});
		this.root = element("div", { class: "page" }, element("div", { class: "column" }, this.header, this.banner, this.transcript.root, this.end, this.composer.root));
	}

	/// Nothing if this phone has forgotten it.
	get known() {
		return this.app.access.model.chatNamed(this.server, this.id);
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
		const { app, known, server, id } = this;

		if (!known) {
			app.go([server, "messages"], { isReplacing: true });

			return;
		}

		const { access } = app;
		const { keepDays } = access.settings.values;
		const { title, count, isEnded } = describeChat(app, server, known);
		const { name } = access.model.servers.get(server);

		show(this.header, [title, count, isEnded, access.name, access.session.state], () => pushedHeader(app, {
			back: texts.messages, backTo: [server, "messages"],
			title: element("div", { class: "title person-title chat-title" }, element("div", {}, element("h1", { dir: "auto" }, title), element("small", {}, isEnded ? texts.endedChat : texts.privateChatOf(count)))),
			right: isEnded ? removeButton(app, server, id) : symbolButton("people", texts.peopleInChat, () => openChatPeople(app, server, id)),
		}));
		show(this.banner, bannerState(app), () => buildBanner(app));
		show(this.transcript.foot, keepDays, () => note(texts.conversationKept(keepDays)));
		show(this.end, [known.chat.ended, name], () => isEnded && [
			element("p", {}, texts.chatEnded(known.chat.ended.reason, name)),
			element("button", { class: "button quiet", type: "button", onclick: () => beginAgain(app, server, this.known) }, symbol("people"), texts.startAgain),
		]);
		this.end.hidden = !isEnded;
		this.composer.root.hidden = !isActive(known);
		this.transcript.update();

		if (this.transcript.isAtEnd) this.read();
	}

	/// What is written here stands like a line of the public chat.
	buildLine({ id, person, ...line }) {
		// The page says it below the last line.
		if (line.kind === "ended") return element("div", {});

		return buildEntry(this.app, this.server, { ...line, key: id, nick: person?.nick ?? "", login: person?.login, icon: person?.icon }, actions);
	}

	pendingLine(item) {
		const { model } = this.app.access;
		const { text, style, isAction } = item.body;

		return { id: item.id, kind: isAction ? "action" : "said", person: model.ownPerson(model.servers.get(this.server)) ?? { nick: texts.me }, isOwn: true, date: item.since / 1000, text, style, pending: item };
	}

	read() {
		const { app, known, server, id: conversation } = this;

		if (document.visibilityState !== "visible" || !known?.unread.length) return;

		app.access.model.markMessagesRead(conversation);
		app.access.perform({ do: "readMessages", server, conversation, upTo: known.mail });
	}
}
