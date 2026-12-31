// The three levels of the boards: all boards, the topics of one, and a topic.

import { formatDay, formatMoment } from "../format.js";
import { texts } from "../texts.js";
import { Topic } from "../data/lists.js";
import { bannerState, buildBanner } from "./banner.js";
import { buildMarker, flash, isMarker, pendingAfter } from "./chat-page.js";
import { Composer } from "./composer.js";
import { element, show, showList, symbol, symbolButton } from "./dom.js";
import { buildEntry } from "./entry.js";
import { openSheet } from "./layers.js";
import { ListPage } from "./page.js";
import { badge, failure, largeTitle, pushedHeader, rootHeader, rootHeaderState, unsentNote, unsentState, waiting, wayLabel } from "./parts.js";
import { Transcript } from "./transcript.js";

const partLength = 30;
/// Among the newest topics is the one that somebody has just written in.
const newestTopics = 5;
const allTopics = 100;

const boardOf = (app, server, id) => app.access.model.servers.get(server)?.boards?.find(board => `${board.id}` === id);
const pushedState = app => [app.access.name, wayLabel(app.access.session.state)];

export class BoardsPage extends ListPage {
	constructor(app) {
		super(app, largeTitle(texts.boards));
	}

	update() {
		const { app } = this;
		const { id: server, boards = [], features } = app.server;

		show(this.header, rootHeaderState(app), () => rootHeader(app));
		show(this.banner, bannerState(app), () => buildBanner(app));
		showList(this.rows, boards.map(({ id, name, about, isClosed, canBeginTopics, topicCount, unreadCount }) => ({ key: id, name, about, isClosed, canBeginTopics, topicCount, unreadCount })), ({ key, name, about, isClosed, canBeginTopics, topicCount, unreadCount }) => element("button", {
			class: `row board ${unreadCount ? "new" : ""}`, type: "button", onclick: () => app.go([server, "boards", key]),
		}, symbol(canBeginTopics === false ? "megaphone" : "boards"), element("span", { class: "row-text" },
			element("span", {}, name, isClosed && element("span", { class: "lock", role: "img", "aria-label": texts.closedBoard }, symbol("lock"))), element("small", {}, about || texts.topicCount(topicCount ?? 0))),
		badge(unreadCount, texts.unread(unreadCount)), symbol("chevron-right", "small")));
		show(this.foot, [boards.length, features], () => !boards.length && element("p", { class: "empty" }, features && !features.includes("boards") ? texts.serverHasNoBoards : texts.noBoards));
	}
}

export class TopicsPage extends ListPage {
	topics = undefined;
	older = undefined;
	problem = undefined;

	constructor(app, board) {
		super(app);
		Object.assign(this, { board, server: app.server.id });
	}

	opened() {
		this.update();
		this.load();
	}

	returned() {
		this.load();
	}

	/// The newest part again, or the one after the last.
	async load(before) {
		const { app, server } = this;

		this.problem = undefined;

		try {
			const { topics, older } = await app.access.ask({ do: "topics", server, board: boardOf(app, server, this.board)?.id ?? Number(this.board), before, limit: before === undefined ? Math.max(partLength, Math.min(100, this.topics?.length ?? 0)) : partLength });
			const known = new Set(topics.map(({ first }) => first.id));

			this.topics = before === undefined ? topics : [...this.topics.filter(({ first }) => !known.has(first.id)), ...topics];
			this.older = older;
			app.topics = new Map(this.topics.map(topic => [topic.first.id, { ...topic, server }]));
		} catch (error) {
			this.problem = error;
		}

		this.update();
	}

	update(topics) {
		const { app, server } = this;
		const board = boardOf(app, server, this.board);

		if (topics?.has(`posted ${server} ${this.board}`)) this.load();

		show(this.header, [pushedState(app), board?.name, board?.canBeginTopics], () => pushedHeader(app, {
			back: texts.boards, backTo: [server, "boards"], title: board?.name ?? "",
			right: board?.canBeginTopics && symbolButton("compose", texts.newTopic, () => this.openNewTopic(board)),
		}));
		show(this.banner, bannerState(app), () => buildBanner(app));

		const pending = app.access.outbox.unsent.filter(({ body }) => body.do === "beginTopic" && body.server === server && `${body.board}` === this.board);

		showList(this.rows, [
			...pending.map(item => ({ key: item.id, item: unsentState(app, item) })),
			...(this.topics ?? []).map(({ title, first, replyCount, unreadCount }) => ({ key: first.id, title, nick: first.nick, date: first.date, replyCount, unreadCount })),
		], ({ key, item, ...topic }) => item ? this.buildPending(pending.find(({ id }) => id === key)) : this.buildTopic(key, topic));
		show(this.foot, [this.topics?.length, this.older, this.problem && app.explain(this.problem)], () => {
			if (this.problem) return failure(app.explain(this.problem), () => this.load());

			if (!this.topics) return waiting();

			if (!this.topics.length) return element("p", { class: "empty" }, texts.noTopics);

			return this.older && element("button", { class: "button quiet", type: "button", onclick: () => this.load(this.older) }, texts.olderTopics);
		});
	}

	buildTopic(id, { title, nick, date, replyCount = 0, unreadCount }) {
		return element("button", { class: `row topic-row ${unreadCount ? "new" : ""}`, type: "button", onclick: () => this.app.go([this.server, "boards", this.board, id]) },
			element("span", { class: "row-text" }, element("span", { dir: "auto" }, title), element("small", {}, texts.byAndReplies(nick, replyCount)), element("small", {}, texts.startedOn(formatDay(date)))),
			badge(unreadCount, texts.unread(unreadCount)), symbol("chevron-right", "small"));
	}

	buildPending(item) {
		return element("div", { class: "row topic-row pending" }, element("div", { class: "row-text" }, element("span", {}, item.body.title), unsentNote(this.app, item)));
	}

	openNewTopic(board) {
		const { app, server } = this;
		const title = element("input", { maxlength: "200", autofocus: true, autocomplete: "off" });
		const composer = new Composer({
			label: texts.text, limits: () => app.limitsOf(server), isReady: () => Boolean(title.value.trim()),
			send: (message, pictures) => {
				app.perform({ do: "beginTopic", server, board: board.id, title: title.value.trim(), text: message.text, style: message.style }, pictures).then(() => this.load(), console.info);
				layer.close();
			},
		});
		const layer = openSheet(texts.newTopic, () => element("div", { class: "form new-topic" }, element("label", {}, texts.title, title), composer.root), {
			done: texts.cancel,
			closed: () => {
				composer.close();
				composer.removePictures();
			},
		});

		composer.open();

		title.addEventListener("input", () => composer.update());
	}
}

export class TopicPage {
	constructor(app, board, id) {
		const { id: server } = app.server;

		Object.assign(this, { app, board, server });
		this.list = new Topic(app.access, server, board, Number(id));
		this.header = element("div", {});
		this.banner = element("div", {});
		this.problemHost = element("div", {});
		this.composerPlace = `topic ${server} ${id}`;
		this.composer = app.takeComposer(this.composerPlace, {
			label: texts.writeReply, limits: () => app.limitsOf(server),
			send: ({ text, style, answering }, pictures) => {
				app.perform({ do: "reply", server, topic: this.list.id, text, style, answering }, pictures).then(() => this.load(newestTopics), console.info);
				this.transcript.scrollToEnd();
			},
			change: (entry, message) => this.changed(app.perform({ do: "edit", server, entry: entry.id, ...message, title: entry === this.list.first ? this.list.title : undefined }), entry),
		});
		this.actions = app.entryActions(server, {
			items: () => this.source.items, isOnBoard: true,
			reply: entry => this.composer.reply(entry),
			edit: entry => this.composer.edit(entry),
			show: entry => flash(this.transcript.showItem(entry.key)),
			changed: (work, entry) => this.changed(work, entry),
			deletesAll: entry => entry === this.list.first,
			deleted: entry => entry === this.list.first && app.go([server, "boards", board], { isReplacing: true }),
			formatDate: formatMoment,
		});
		this.source = pendingAfter(app, this.list, ({ body }) => body.do === "reply" && body.server === server && body.topic === this.list.id, item => this.pendingEntry(item), () => this.marker);
		this.transcript = new Transcript({
			source: this.source, keyOf: ({ key }) => key, isFromStart: true, explain: error => app.explain(error), atEnd: () => this.read(),
			stateOf: entry => [entry.pending && unsentState(app, entry.pending), entry.answered !== undefined && this.actions.find(entry.answered)?.text],
			build: entry => {
				if (isMarker(entry)) return buildMarker(texts.newReplies);

				if (entry === Topic.gap) return element("div", { class: "gap" }, element("button", { class: "button quiet", type: "button", onclick: () => this.run(() => this.list.fillGap()) }, texts.olderReplies));

				return buildEntry(app, server, entry, this.actions);
			},
		});
		this.transcript.root.classList.add("topic-entries");
		this.root = element("div", { class: "page" }, element("div", { class: "column" }, this.header, this.banner, this.problemHost, this.transcript.root, this.composer.root));
	}

	async opened() {
		const last = this.app.topics.get(this.list.id);
		const known = last?.server === this.server ? last : undefined;

		this.take(known);
		this.update();
		await this.load(known ? undefined : allTopics);
		this.setMarker();
		this.update();

		if (this.marker !== undefined) {
			this.transcript.showItem("new");
		}
	}

	returned() {
		this.load(newestTopics);
	}

	close() {
		this.list.close();
		this.app.putAwayComposer(this.composerPlace);
	}

	/// The replies, and the topic itself among so many of the newest ones. `changed` is the number of one that is different now.
	load(limit, changed) {
		return this.run(async () => {
			const { app, server, board, list } = this;

			// The first entry and the title only come with the list of topics.
			if (limit) {
				const { topics } = await app.access.ask({ do: "topics", server, board: boardOf(app, server, board)?.id ?? Number(board), limit });

				this.take(topics.find(({ first }) => first.id === list.id));
			}

			await list.refresh(changed);
		});
	}

	take(topic) {
		if (topic) {
			const { first, title, replyCount, unreadCount } = topic;

			Object.assign(this.list, { first, title, replyCount, unreadCount });
		}
	}

	async run(work) {
		this.problem = undefined;

		try {
			await work();
		} catch (error) {
			this.problem = error;
		}

		this.update();
	}

	/// The bouncer tells nobody about changes on boards, so they are asked for.
	changed(work, { id }) {
		work.then(() => this.load(allTopics, id), console.info);
	}

	/// The first reply that the user has not read. Only their number is known.
	setMarker() {
		const { unreadCount, replies } = this.list;
		const others = replies.filter(({ isOwn, kind }) => !isOwn && kind !== "deleted");

		this.marker = unreadCount && unreadCount <= others.length ? others.at(-unreadCount).id : undefined;
	}

	update(topics) {
		const { app, server, board, list } = this;
		const info = boardOf(app, server, board);

		if ([list.id, "somewhere"].some(topic => topics?.has(`posted ${server} ${board} ${topic}`))) this.load(newestTopics);

		show(this.header, [pushedState(app), info?.name, list.title, list.replyCount], () => [
			pushedHeader(app, { back: info?.name ?? texts.boards, backTo: [server, "boards", board], title: "", right: list.replyCount !== undefined && element("span", { class: "reply-count" }, texts.replyCount(list.replyCount)) }),
			list.title && element("h1", { class: "topic-title", dir: "auto" }, list.title),
		]);
		show(this.banner, bannerState(app), () => buildBanner(app));
		show(this.problemHost, [this.problem && app.explain(this.problem), list.isLoaded], () => this.problem ? failure(app.explain(this.problem), () => this.load(allTopics)) : !list.isLoaded && waiting());
		this.composer.root.hidden = info?.canReply === false;
		this.transcript.update();
		this.read();
	}

	pendingEntry(item) {
		const { nick, login, icon } = this.app.access.model.ownPerson(this.app.access.model.servers.get(this.server)) ?? { nick: texts.me };
		const { text, style, answering } = item.body;

		return { key: item.id, kind: "post", nick, login, icon, date: item.since / 1000, text, style, answered: answering, isOwn: true, pending: item };
	}

	/// A topic that is open on the screen counts as read as soon as its end was there.
	read() {
		const { app, server, list } = this;
		const upTo = (list.replies.at(-1) ?? list.first)?.id;

		if (document.visibilityState !== "visible" || !list.isLoaded || !this.transcript.isAtEnd || !list.unreadCount || upTo === this.readUpTo) return;

		this.readUpTo = upTo;
		app.access.perform({ do: "read", server, place: "topic", id: list.id, upTo });
	}
}
