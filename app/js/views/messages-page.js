import { isActive } from "../data/model.js";
import { formatShort } from "../format.js";
import { texts } from "../texts.js";
import { bannerState, buildBanner } from "./banner.js";
import { Page } from "./page.js";
import { element, show, showList, symbol, symbolButton } from "./dom.js";
import { connectGestures } from "./entry.js";
import { avatar, badge, largeTitle, note, rootHeader, rootHeaderState, sectionTitle, timeLabel } from "./parts.js";
import { openPeople } from "./people.js";
import { activeChats, describeChat, facesOf, invitationCard, isAnswered, openNewChat } from "./private-chats.js";
import { askToRemove } from "./remove-conversation.js";

/// What kind of conversation it is, if it isn't an ordinary one.
const kinds = { broadcast: texts.toEveryone, page: texts.toSysops };

/// The private messages of the server in use, one row for each conversation. Above them are the invitations to private chats, and those in
/// which the user is.
export class MessagesPage extends Page {
	constructor(app) {
		super(app, largeTitle(texts.messages));
		this.server = app.server.id;
		this.invitations = element("div", {});
		this.chatsTitle = element("div", {});
		this.chats = element("div", { class: "rows" });
		this.title = element("div", {});
		this.rows = element("div", { class: "rows" });
		this.foot = element("div", {});
		this.content.append(this.invitations, this.chatsTitle, this.chats, this.title, this.rows, this.foot);
	}

	update() {
		const { app, server } = this;
		const { model, settings } = app.access;
		const { keepDays } = settings.values;
		const chats = activeChats(app, server);
		const conversations = [...model.conversationsOf(server).values()].filter(conversation => !isActive(conversation)).sort((one, other) => other.last.date - one.last.date);
		const invitations = model.invitationsOf(server);
		const isEmpty = !conversations.length && !chats.length && !invitations.length;

		show(this.header, rootHeaderState(app), () => rootHeader(app, symbolButton("compose", texts.newMessage, () => this.openNewMessage())));
		show(this.banner, bannerState(app), () => buildBanner(app));
		showList(this.invitations, invitations.map(invitation => ({ ...invitation, key: invitation.id, isAnswered: isAnswered(app, invitation) })), invitation => invitationCard(app, server, invitation));
		show(this.chatsTitle, chats.length, () => chats.length > 0 && sectionTitle(texts.activeChats(chats.length)));
		showList(this.chats, chats.map(chat => this.describe(chat)), item => this.buildRow(item));
		show(this.title, chats.length > 0 && conversations.length > 0, () => chats.length > 0 && conversations.length > 0 && sectionTitle(texts.messages));
		showList(this.rows, conversations.map(conversation => this.describe(conversation)), item => this.buildRow(item));
		show(this.foot, [isEmpty, keepDays], () => [isEmpty && element("p", { class: "empty" }, texts.noMessages), note(texts.messagesKept(keepDays))]);
	}

	openNewMessage() {
		const { app } = this;

		openPeople(app, {
			title: texts.newMessage,
			above: close => element("button", { class: "row add", type: "button", onclick: () => { close(); openNewChat(app); } }, symbol("people"), element("span", {}, texts.newPrivateChatMore)),
		});
	}

	/// All that a row shows.
	describe({ id, kind, person, chat, last, unread }) {
		return { key: id, kind, person, chat: chat && describeChat(this.app, this.server, { chat }), last, count: unread.length, time: formatShort(last.date) };
	}

	buildRow({ key, kind, person, chat, last, count }) {
		const { app, server } = this;
		const { text, date, isOwn, hasPicture, nick } = last;
		const content = text.replace(/\s+/g, " ").slice(0, 200) || (hasPicture ? texts.picture : "");
		const title = chat ? [element("b", { dir: "auto" }, chat.title), chat.isEnded ? element("span", { class: "tag" }, texts.ended) : element("span", { class: "people-count" }, symbol("people", "small"), `${chat.count}`)] :
			[element("b", { dir: "auto" }, person.nick), kinds[kind] && element("span", { class: "tag" }, kinds[kind])];
		const line = !content ? chat && texts.nothingWritten : isOwn ? texts.ownMessage(content) : chat ? texts.messageOf(nick, content) : content;

		const row = element("button", { class: `row conversation ${count ? "new" : ""}`, type: "button", onclick: () => app.go([server, chat ? "chats" : "messages", key]) },
			chat ? facesOf(app, server, chat.faces) : kind === "broadcast" ? element("span", { class: "avatar large plain" }, symbol("megaphone")) : avatar(app.access, server, person, "large"),
			element("span", { class: "row-text" },
				element("span", { class: "first" }, title, element("span", { class: "spring" }), timeLabel(date, formatShort)),
				element("span", { class: "second" }, element("span", {}, line), badge(count, texts.unread(count)))));

		// Whoever is in a private chat has to leave it first.
		if (!chat || chat.isEnded) {
			const remove = () => askToRemove(app, server, key);

			row.append(element("span", { class: "row-end", "aria-hidden": "true" }, symbol("trash")));
			connectGestures(row, remove, remove, -1);
		}

		return row;
	}
}
