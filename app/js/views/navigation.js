// The tabs: at the bottom of a phone, and in the sidebar where there is room for one.

import { texts } from "../texts.js";
import { element, show, symbol } from "./dom.js";
import { avatar, badge, dot } from "./parts.js";
import { activeChats, describeChat } from "./private-chats.js";
import { connectionButton, isOutOfReach, showGroups } from "./servers.js";

export const tabs = ["chat", "messages", "boards", "more"];

function countsOf({ computers }, server) {
	const { model } = computers.of(server);

	return { messages: model.unreadMessages(server), boards: model.unreadPosts(server) };
}

export function updateTabBar(app, host) {
	const counts = app.server ? countsOf(app, app.server.id) : {};

	show(host, [app.tab, app.server?.id, counts], () => tabs.map(tab => element("button", { type: "button", "aria-current": tab === app.tab && "page", onclick: () => app.openTab(tab) },
		element("span", { class: "tab-symbol" }, symbol(tab), badge(counts[tab], texts.unread(counts[tab]))), element("span", {}, texts[tab]))));
}

export function buildSidebar() {
	const [servers, own] = [element("div", { class: "scroller" }), element("div", {})];

	return { root: element("nav", { class: "sidebar", "aria-label": texts.servers }, servers, own), servers, own };
}

export function updateSidebar(app, { servers, own }) {
	const { access, server: open, tab } = app;
	const person = open && access.model.ownPerson(open);
	const chatsOf = id => id === open?.id ? activeChats(app, id).map(chat => ({ id: chat.id, title: describeChat(app, id, chat).title, count: chat.unread.length, isOpen: chat.id === app.openChat })) : [];

	showGroups(app, servers, ({ id, name, address, state }) => ({ key: id, name: name || address, kind: state.kind, isAway: isOutOfReach(app, id), fingerprint: state.fingerprint, tab: id === open?.id && (app.openChat ? "private chat" : tab), counts: countsOf(app, id), chats: chatsOf(id) }), item => buildServer(app, item));
	show(own, [open?.id, person, tab === "more"], () => element("button", { class: `row ${tab === "more" ? "selected" : ""}`, type: "button", "aria-current": tab === "more" && "page", "aria-label": texts.more, onclick: () => app.openTab("more") },
		person && avatar(access, open.id, { ...person, isIdle: false }, "medium"), element("span", { class: "row-text" }, element("b", { dir: "auto" }, person?.nick ?? texts.more), person?.status && element("small", { dir: "auto" }, person.status)), symbol("more")));
}

function buildServer(app, { key: id, name, kind, isAway, fingerprint, tab, counts, chats }) {
	const row = (look, isSelected, title, count, onclick) => element("button", { class: `row sidebar-tab ${isSelected ? "selected" : ""}`, type: "button", "aria-current": isSelected && "page", onclick },
		symbol(look), element("span", { class: "row-text", dir: "auto" }, title), badge(count, texts.unread(count)));

	return element("div", {}, element("div", { class: "sidebar-server" }, element("button", { class: "row", type: "button", "aria-expanded": `${Boolean(tab)}`, onclick: () => app.chooseServer(id) },
		symbol(tab ? "chevron-down" : "chevron-right", "small"), dot(kind === "connected" && !isAway), element("b", { dir: "auto" }, name), !tab && badge(counts.messages, texts.unread(counts.messages))),
	connectionButton(app, { id, name, kind, fingerprint }, "text-button")),
	// Private chats stand below the public one, as on the Mac.
	tab && tabs.filter(other => other !== "more").flatMap(other => [row(other, other === tab, texts[other], counts[other], () => app.openTab(other)),
		...other === "chat" ? chats.map(chat => row("people", chat.isOpen, chat.title, chat.count, () => app.go([id, "chats", chat.id], { isReplacing: true }))) : []]));
}
