// What several pages need for private chats: who is in one, how it is called, inviting, joining and leaving.

import { isActive, isSamePerson } from "../data/model.js";
import { formatShort } from "../format.js";
import { texts } from "../texts.js";
import { element, show, symbol } from "./dom.js";
import { ask, notify, openSheet } from "./layers.js";
import { avatar, note, sectionTitle, timeLabel } from "./parts.js";
import { personRow } from "./people.js";

/// So many people the bouncer takes at once.
const maximumPeople = 50;

/// Those in a chat as they are on the server now, or as they were in the chat if they are gone.
function peopleOf({ access: { model } }, server, people) {
	const present = model.peopleOf(server);

	return people.map(person => ({ ...person, ...present.find(({ id }) => id === person.id) ?? present.find(other => isSamePerson(other, person)) }));
}

/// The others, by whom the user knows a chat.
const othersIn = ({ people }) => people.filter(({ isOwn }) => !isOwn);

/// What a chat is called, and the first others with their pictures.
export function describeChat(app, server, { chat }) {
	const others = othersIn(chat);

	return { title: others.map(({ nick }) => nick).join(", ") || texts.privateChat, faces: peopleOf(app, server, others.slice(0, 2)).map(({ nick, icon }) => ({ nick, icon })), count: chat.count, isEnded: Boolean(chat.ended) };
}

/// Those in which the user is, the one with the latest line first.
export const activeChats = ({ access: { model } }, server) => [...model.conversationsOf(server).values()].filter(isActive).sort((one, other) => other.last.date - one.last.date);

/// Two pictures in the place of one.
export const facesOf = (app, server, faces) => faces.length > 1 ? element("span", { class: "avatar-pair" }, faces.map(face => avatar(app.access, server, face, "paired"))) :
	faces.length ? avatar(app.access, server, faces[0], "large") : element("span", { class: "avatar large plain" }, symbol("people"));

// MARK: Beginning and inviting

/// Lets the user choose people of the server. `chosen(people)` gets them, and `except` are left out.
function pickPeople(app, { title, server, except = [], chosen }) {
	const picked = new Set();
	const host = element("div", {});
	const invite = element("button", {
		class: "text-button strong", type: "button", disabled: true,
		onclick: () => {
			const people = candidates().filter(({ id }) => picked.has(id));

			layer.close();
			chosen(people);
		},
	}, texts.invite(0));
	const candidates = () => app.access.model.peopleOf(server).filter(person => person.id !== app.access.model.servers.get(server)?.user && !except.some(other => isSamePerson(other, person)));
	const count = () => {
		const number = candidates().filter(({ id }) => picked.has(id)).length;

		invite.textContent = texts.invite(number);
		invite.disabled = !number || number > maximumPeople;
	};
	const buildRow = person => {
		const row = element("button", {
			class: "row person", type: "button", role: "checkbox", "aria-checked": `${picked.has(person.id)}`,
			onclick: () => {
				if (!picked.delete(person.id)) picked.add(person.id);

				row.setAttribute("aria-checked", `${picked.has(person.id)}`);
				count();
			},
		}, element("span", { class: "check", "aria-hidden": "true" }, symbol("check")), avatar(app.access, server, person, "medium"),
		element("span", { class: "row-text" }, element("b", { dir: "auto" }, person.nick), person.status && element("small", { dir: "auto" }, person.status)));

		return row;
	};
	const update = () => {
		const people = candidates();

		show(host, people, () => people.length ? [...people.filter(({ isIdle }) => !isIdle), ...people.filter(({ isIdle }) => isIdle)].map(buildRow) : note(texts.nobodyToInvite));
		count();
	};
	const layer = openSheet(title, () => [note(texts.privateChatNote), host], { done: texts.cancel, action: invite, closed: app.whileOpen(update) });

	update();
}

export const openNewChat = app => pickPeople(app, { title: texts.newPrivateChat, server: app.server.id, chosen: people => beginChat(app, app.server.id, people) });

/// Goes to the chat when it is there, if the user is still where they have begun it.
async function beginChat(app, server, people) {
	const { hash } = location;
	const { chat } = await perform(app, { do: "beginChat", server, people: people.map(({ id }) => id) }) ?? {};

	if (!chat) return;

	app.computers.of(server)?.model.noteInvited(server, chat, people);

	if (location.hash === hash) app.go([server, "chats", chat]);
}

/// Returns nothing if it was not done. The app has said why then.
function perform(app, body) {
	if (!app.access.session.used) notify(texts.waitsFor(app.access.name));

	return app.perform(body).catch(() => undefined);
}

/// Another chat with those who were in one that has ended, as far as they are here.
export function beginAgain(app, server, { chat }) {
	const user = app.access.model.servers.get(server)?.user;
	const present = app.access.model.peopleOf(server).filter(({ id }) => id !== user);
	// A member can be there several times. Nobody else can have the name of a member, but anybody that of a guest.
	const people = othersIn(chat).map(person => {
		const same = present.filter(other => person.isMember ? isSamePerson(other, person) : !other.isMember && other.nick === person.nick && other.login === person.login);

		return same.find(({ isIdle }) => !isIdle) ?? same[0];
	});
	const found = [...new Set(people.filter(Boolean))];

	if (found.length) {
		beginChat(app, server, found);
	} else {
		notify(texts.nobodyOfThem);
	}
}

// MARK: Invitations

export const isAnswered = ({ access: { outbox } }, { id }) => outbox.items.some(({ body }) => body.invitation === id);

/// Somebody wants the user to come. It stays until there is an answer, or they are gone.
export function invitationCard(app, server, { id, person, date }) {
	const [{ nick, ...who }] = peopleOf(app, server, [person]);
	const join = async () => {
		const { hash } = location;
		const answer = await perform(app, { do: "joinChat", server, invitation: id });

		if (answer && location.hash === hash) app.go([server, "chats", id]);
	};
	const button = (look, title, onclick) => element("button", { class: `button ${look}`, type: "button", disabled: isAnswered(app, { id }), onclick }, title);

	return element("article", { class: "invitation", "aria-label": texts.invitesYou(nick) },
		element("div", {}, avatar(app.access, server, { ...who, nick }, "large"), element("div", {}, element("b", { dir: "auto" }, texts.invitesYou(nick)), element("p", { class: "faint" }, texts.toPrivateChat, date && [" · ", timeLabel(date, formatShort)]))),
		element("div", {}, button("", texts.decline, () => perform(app, { do: "declineInvitation", server, invitation: id })), button("primary", texts.join, join)));
}

// MARK: The people of a chat

export function openChatPeople(app, server, id) {
	const { model } = app.access;
	const host = element("div", {});
	const close = () => layer.close();
	const update = () => {
		const known = model.chatNamed(server, id);

		// There is nothing to do any more, and the page says why.
		if (!isActive(known ?? {})) {
			close();

			return;
		}

		const people = peopleOf(app, server, known.chat.people), invited = invitedTo(app, server, known);

		show(host, [people, known.chat.count, invited], () => buildPeople(app, server, known, { people, invited, close }));
	};
	const layer = openSheet(texts.people, () => host, { closed: app.whileOpen(update) });

	update();
}

/// Whoever has left the server doesn't come any more.
const invitedTo = ({ access: { model } }, server, { chat, invited = [] }) => model.peopleOf(server)
	.filter(person => invited.some(other => isSamePerson(other, person)) && !chat.people.some(other => isSamePerson(other, person)));

function buildPeople(app, server, { id, chat }, { people, invited, close }) {
	const write = person => {
		close();
		app.openMessageTo(person);
	};
	const isHere = person => app.access.model.peopleOf(server).some(other => other.id === person.id);
	const action = (name, title, onclick, look = "") => element("button", { class: `row add ${look}`, type: "button", onclick }, symbol(name), element("span", {}, title));

	return [
		sectionTitle(texts.inChat(chat.count)), people.map(person => personRow(app, { id: server }, person, person.isOwn, isHere(person) ? write : undefined)),
		invited.length > 0 && [sectionTitle(texts.invited(invited.length)), invited.map(person => personRow(app, { id: server }, { ...person, status: texts.notAnswered, isIdle: true }, false))],
		element("div", { class: "actions" }, action("person-add", texts.inviteSomeone, () => {
			close();
			pickPeople(app, {
				title: texts.inviteToChat, server, except: [...chat.people, ...invited],
				chosen: async people => await perform(app, { do: "invite", server, chat: id, people: people.map(person => person.id) }) && app.computers.of(server)?.model.noteInvited(server, id, people),
			});
		}), action("leave", texts.leaveChat, () => ask(texts.leaveChatQuestion, texts.leaveChatNote, texts.leave, () => {
			close();
			perform(app, { do: "leaveChat", server, chat: id });
			app.goBack([server, "messages"]);
		}), "dangerous")),
	].flat(3);
}
