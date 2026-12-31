// The app once it is paired: which page is shown, what is around it, and what all pages need. The place is in the address, so
// notifications can lead to it and the gesture for back works.

import { watch } from "./data/changes.js";
import { warnAboutUnsent } from "./push.js";
import { texts } from "./texts.js";
import { AccountPage, AccountsPage } from "./views/admin-accounts.js";
import { ApplicationsPage } from "./views/admin-applications.js";
import { AdminPeoplePage } from "./views/admin-people.js";
import { BoardsPage, TopicPage, TopicsPage } from "./views/boards-pages.js";
import { ChatPage } from "./views/chat-page.js";
import { Composer } from "./views/composer.js";
import { describe, openConnection } from "./views/connection.js";
import { chosenNow, ConversationPage, placeOf } from "./views/conversation-page.js";
import { element } from "./views/dom.js";
import { EmptyPage } from "./views/empty-page.js";
import { entryActions } from "./views/entry-actions.js";
import { pairPhone } from "./views/first-start.js";
import { closeLayers, notify } from "./views/layers.js";
import { setServerOpener } from "./views/links.js";
import { MessagesPage } from "./views/messages-page.js";
import { ComputersPage, MobileAccessPage } from "./views/access-pages.js";
import { MorePage } from "./views/more-pages.js";
import { buildSidebar, tabs, updateSidebar, updateTabBar } from "./views/navigation.js";
import { updatePictures } from "./views/parts.js";
import { PrivateChatPage } from "./views/private-chat-page.js";
import { ProtectionPage } from "./views/protection-page.js";
import { openServerForm, openServers } from "./views/servers.js";

/// How often the page looks at the clock, for what has waited too long and for the next try of a server.
const clockPause = 5_000;
/// The pages of the last tab that are not about a server.
const ownPages = ["access", "protection"];

const addressOf = place => `#/${place.map(encodeURIComponent).join("/")}`;
const placeIn = address => address.startsWith("#/") ? address.slice(2).split("/").map(decodeURIComponent) : [];

export class Shell {
	/// The tab in use, one of `tabs`, and the server, if there is one.
	tab = "chat";
	server = undefined;
	page = undefined;
	/// The private chat of the place, which belongs to the tab with the messages.
	openChat = undefined;
	/// By place. Those that are not on the page only stay if there is something in them.
	composers = new Map();
	/// What the last list of topics has said about them, by number, for the one that is opened next.
	topics = new Map();
	/// What else shows something that can change: the sheets.
	open = new Set();
	/// A server that was just added and is not in the list yet.
	awaited = undefined;
	/// While another computer is being paired, which takes the place of everything else.
	pairing = undefined;

	/// `outside` is where the app is shown.
	constructor(computers, outside) {
		Object.assign(this, { computers, outside });
		/// The computer that is connected to the server that is open.
		this.access = computers.all[0];
		this.host = element("div", { class: "page-host" });
		this.tabBar = element("nav", { class: "tab-bar", "aria-label": texts.tabs });
		this.sidebar = buildSidebar();
		this.root = element("div", { class: "shell" }, this.sidebar.root, element("div", { class: "main" }, this.host, this.tabBar));
	}

	start() {
		const { computers } = this;

		this.outside.replaceChildren(this.root);
		setServerOpener(address => openServerForm(this, { address }));
		watch(topics => this.update(topics));
		addEventListener("popstate", () => this.showPlace());
		document.addEventListener("visibilitychange", () => document.visibilityState === "visible" ? this.comeBack() : this.leave());
		setInterval(() => document.visibilityState === "visible" && this.page.update(), clockPause);

		if (!placeIn(location.hash).length && computers.settings.values.place) {
			history.replaceState(undefined, "", addressOf(computers.settings.values.place));
		}

		computers.connect();
		this.showPlace();
	}

	comeBack() {
		this.computers.comeBack();
		this.page.returned?.();
	}

	leave() {
		const count = this.computers.all.reduce((sum, { outbox }) => sum + outbox.stuck.length, 0);

		if (count) {
			warnAboutUnsent(texts.notSentTitle, texts.notSentLeft(count)).catch(console.warn);
		}
	}

	// MARK: Places

	/// `place` is the server, the tab, and what is open there. `chosen` is for a conversation, see there.
	go(place, { isReplacing = false, chosen } = {}) {
		const address = addressOf(place);

		if (address === location.hash) return;

		if (isReplacing) {
			history.replaceState(history.state, "", address);
		} else {
			history.pushState({ from: location.hash, chosen }, "", address);
		}

		this.showPlace();
	}

	/// To the page that the button names, which is not always the last one.
	goBack(place) {
		if (history.state?.from === addressOf(place)) {
			history.back();
		} else {
			this.go(place, { isReplacing: true });
		}
	}

	openTab(tab) {
		this.go([this.server?.id ?? "", tab], { isReplacing: true });
	}

	chooseServer(id) {
		if (this.computers.of(id)) {
			this.awaited = undefined;
			this.go([id, this.tab === "more" ? "chat" : this.tab], { isReplacing: true });
		} else {
			this.awaited = id;
		}
	}

	openMessageTo(person) {
		this.go([this.server.id, "messages", placeOf(person)], { chosen: chosenNow(this, person) });
	}

	/// What a notification is about.
	openAddress(address) {
		const place = placeIn(new URL(address, location.href).hash);

		this.pairing?.abort();

		if (place.length) this.go(place);
	}

	showPlace() {
		const { servers } = this.computers;
		const [id, tab, ...rest] = placeIn(location.hash);

		this.server = servers.find(server => server.id === id) ?? servers.find(({ state }) => state.kind === "connected") ?? servers[0];
		this.access = this.computers.of(this.server?.id) ?? this.access;

		// A place on a server that is gone says nothing about another one.
		const isHere = this.server?.id === id;

		// A notification leads to the applications, which belong to the last tab.
		this.tab = tab === "chats" ? "messages" : tab === "applications" ? "more" : tabs.includes(tab) ? tab : "chat";
		this.openChat = tab === "chats" && isHere ? rest[0] : undefined;

		// First, as the next page can be for the same place and use the same composer.
		this.page?.close?.();

		const page = this.makePage(tab === "applications" && isHere ? [tab] : isHere || ownPages.includes(rest[0]) ? rest : []);

		closeLayers();
		this.page = page;
		this.host.replaceChildren(page.root);

		if (page.opened) {
			page.opened();
		} else {
			page.update();
		}

		this.updateFrame();
		updatePictures();
		this.rememberPlace();
	}

	makePage([first, second, third]) {
		if (this.tab === "more") {
			switch (first) {
			case "access": return this.makeAccessPage(second);
			case "protection": return new ProtectionPage(this);
			case "people": return new AdminPeoplePage(this);
			case "accounts": return third ? new AccountPage(this, second, third) : new AccountsPage(this);
			case "applications": return new ApplicationsPage(this);
			default: return new MorePage(this);
			}
		}

		if (!this.server) return new EmptyPage(this);

		switch (this.tab) {
		case "messages":
			// One that is not there yet can be on its way, and an invitation has no page of its own.
			if (this.openChat) return this.isChatKnown ? new PrivateChatPage(this, this.openChat) : new MessagesPage(this);

			return first ? new ConversationPage(this, first) : new MessagesPage(this);
		case "boards": return second ? new TopicPage(this, first, second) : first ? new TopicsPage(this, first) : new BoardsPage(this);
		default: return new ChatPage(this);
		}
	}

	/// The list of the computers, or one of them. A single one needs no list.
	makeAccessPage(id) {
		const { all, areSeveral } = this.computers;
		const access = areSeveral ? all.find(other => other.id === id) : all[0];

		return access ? new MobileAccessPage(this, access) : new ComputersPage(this);
	}

	get isChatKnown() {
		return Boolean(this.access.model.chatNamed(this.server?.id, this.openChat));
	}

	rememberPlace() {
		const { settings } = this.computers;
		const place = [this.server?.id ?? "", this.tab];

		if (JSON.stringify(settings.values.place) !== JSON.stringify(place)) {
			settings.change({ place }).catch(error => this.access.storageFailed(error));
		}
	}

	// MARK: Changes

	update(topics) {
		const known = this.access.model.servers.get(this.server?.id);

		if (this.awaited && this.computers.of(this.awaited)) {
			this.chooseServer(this.awaited);
		} else if (!known && (this.server || this.computers.servers.length)) {
			// It was removed, or the first one was added.
			this.showPlace();
		} else if (this.openChat && this.isChatKnown && !(this.page instanceof PrivateChatPage)) {
			this.showPlace();
		} else {
			this.server = known;
			this.page.update(topics);
		}

		this.open.forEach(update => update());
		this.updateFrame();
		updatePictures();
	}

	updateFrame() {
		updateTabBar(this, this.tabBar);
		updateSidebar(this, this.sidebar);
	}

	/// Calls `update` with every change until the returned function is called.
	whileOpen(update) {
		this.open.add(update);

		return () => this.open.delete(update);
	}

	// MARK: What the pages need

	openServers = () => openServers(this);
	openConnection = (access = this.access) => openConnection(this, access);
	/// What is about no server is for the computer of the one that is open.
	perform = (body, pictures) => (this.computers.of(body.server) ?? this.access).perform(body, pictures);
	entryActions = (server, options) => entryActions(this, server, options);

	/// Shows how another computer is paired, in place of everything. `code` is one that came with a link.
	async addComputer(code) {
		closeLayers();
		// It was tapped twice.
		this.pairing?.abort();

		const leaving = this.pairing = new AbortController();
		const access = await pairPhone(this.outside, this.computers, { content: code, leaving });

		if (this.pairing !== leaving) return;

		this.pairing = undefined;
		this.outside.replaceChildren(this.root);

		if (!access) return;

		notify(texts.pairedWith(access.name));
		history.replaceState(history.state, "", addressOf([this.server?.id ?? "", "more", "access"]));
		this.showPlace();
	}

	/// The page that takes it has to put it away when it is closed.
	takeComposer(place, options) {
		const composer = Object.assign(this.composers.get(place) ?? new Composer(options), options);

		this.composers.set(place, composer);
		composer.open();

		return composer;
	}

	/// What somebody has begun to write is still there when they come back.
	putAwayComposer(place) {
		const composer = this.composers.get(place);

		composer.close();

		if (composer.isUnused) this.composers.delete(place);
	}

	/// What a text for a server may have.
	limitsOf(server) {
		const { limits = {}, features = [] } = this.access.model.servers.get(server) ?? {};

		return { ...limits, pictures: features.includes("pictures") ? limits.pictures : 0, styles: features.includes("styles") };
	}

	/// Why something was not done. An error can also be one that was stored, which only has `code` and `text`.
	explain({ code, text, retryAfter, message, count }) {
		if (code === "wrongPIN") return texts.wrongPIN(count);
		if (code === "refused" && retryAfter) return texts.refusedFor(retryAfter);

		// What a server says is more than its number, but only in its own language.
		return (code === "refused" || code === "failed") && text ? text : texts.errors[code] ?? message ?? texts.errors.failed;
	}

	/// Something that the user wanted is not going to happen.
	undone(access, item, error) {
		// Servers don't say when a chat to which somebody was invited has ended.
		const isGone = item.body.do === "joinChat" && error.code === "notPossible";

		notify(texts.undone(describe(access, item), isGone ? texts.chatIsGone : this.explain(error)));
	}
}
