// Everything that comes from the bouncer goes through here once. Servers decide what is in it, and one wrong date or missing nick must not
// stop a page. What is missing stays missing where docs/phone.md allows it.

/// The last second that `Date` knows.
const lastDate = 8_640_000_000_000;

const text = value => typeof value === "string" ? value : "";
const list = (value, part) => (Array.isArray(value) ? value : []).filter(item => item && typeof item === "object").map(part);
/// For a wrong one, when it came. An older date could delete it at once.
const date = value => Math.abs(value) <= lastDate ? Number(value) : Date.now() / 1000;
const words = value => (Array.isArray(value) ? value : []).filter(item => typeof item === "string");
const optional = (value, part) => value === undefined || value === null ? undefined : part(value);

const reaction = value => ({ ...value, emoji: text(value.emoji), count: Number(value.count) || 0 });
const picture = value => ({ ...value, name: text(value.name) });

const person = value => ({ ...value, nick: text(value.nick), login: text(value.login), status: text(value.status) });

/// A line of the chat, or an entry of a board.
const entry = value => ({
	...value, key: String(value.key ?? value.id), kind: text(value.kind), nick: text(value.nick), login: text(value.login), text: text(value.text), date: date(value.date),
	pictures: list(value.pictures, picture), reactions: list(value.reactions, reaction),
});

/// Who has come, gone or changed their name between two lines.
const happening = value => ({ ...value, key: String(value.key), kind: text(value.kind), nick: text(value.nick), newNick: optional(value.newNick, text), date: date(value.date) });

const message = value => ({
	...value, kind: text(value.kind), text: text(value.text), date: date(value.date), person: person(value.person ?? {}), pictures: list(value.pictures, picture),
});

/// A line of a private chat. At its end, nobody has said it.
const chatLine = value => ({ ...message(value), person: optional(value.person, person) });

const participant = value => ({ ...value, nick: text(value.nick), login: text(value.login) });
const chat = value => ({
	...value, begun: date(value.begun), people: list(value.people, participant), count: Number(value.count) || 0, ended: optional(value.ended, ended => ({ reason: text(ended.reason), date: date(ended.date) })),
});
const invitation = value => ({ ...value, person: participant(value.person ?? {}), date: optional(value.date, date) });

const topicOfChat = value => ({ ...value, text: text(value.text), nick: text(value.nick), date: optional(value.date, date) });
const board = value => ({ ...value, name: text(value.name), about: text(value.about) });
const state = value => ({ ...value, kind: text(value?.kind), nextTry: optional(value?.nextTry, date) });
const device = value => ({ ...value, name: text(value.name), paired: date(value.paired), lastUse: optional(value.lastUse, date) });

/// Only the fields that are there, as what is missing means something for a server.
function present(value, parts) {
	return { ...value, ...Object.fromEntries(Object.entries(parts).filter(([name]) => value[name] !== undefined).map(([name, part]) => [name, part(value[name])])) };
}

const server = value => present({ ...value, name: text(value.name), address: text(value.address), login: text(value.login), state: state(value.state) }, {
	topic: topic => optional(topic, topicOfChat), people: people => list(people, person), boards: boards => list(boards, board), lines: lines => list(lines, entry),
	happenings: happenings => list(happenings, happening),
	invitations: invitations => list(invitations, invitation), may: words,
});

export const readSnapshot = body => ({
	servers: list(body.servers, server), messages: list(body.messages, message), chats: list(body.chats, chat), chatLines: list(body.chatLines, chatLine), readMessages: body.readMessages ?? {},
});

/// `person` is only the identifier of somebody who has left, and `server` that of the one that the event belongs to.
export const readEvent = body => present(body, {
	server: value => typeof value === "object" ? server(value) : value, person: value => typeof value === "object" ? person(value) : value,
	people: people => list(people, person), topic: topic => typeof topic === "object" ? optional(topic, topicOfChat) : topic, entries: entries => list(entries, entry),
	message, boards: boards => list(boards, board), devices: devices => list(devices, device), text, name: text,
	invitations: invitations => list(invitations, invitation), chat, line: chatLine, happening,
});

const details = value => ({ ...value, client: text(value.client), onlineSince: optional(value.onlineSince, date), activeSince: optional(value.activeSince, date), address: text(value.address), host: text(value.host) });
const ban = value => ({ ...value, date: date(value.date), end: optional(value.end, date), nick: text(value.nick), login: text(value.login), byNick: text(value.byNick), byLogin: text(value.byLogin), reason: text(value.reason), address: text(value.address) });
const application = value => ({ ...value, login: text(value.login), date: date(value.date), text: text(value.text), address: text(value.address) });
const page = value => ({ ...value, date: date(value.date), nick: text(value.nick), login: text(value.login), text: text(value.text) });
const account = value => ({
	...value, name: text(value.name), group: text(value.group), privileges: value.privileges ?? {}, limits: value.limits ?? {},
	mayGive: { privileges: words(value.mayGive?.privileges), rights: words(value.mayGive?.rights), limits: Boolean(value.mayGive?.limits) },
});

/// Of `history` and `replies`, of `topics`, of `devices`, and of the admin tasks. The groups of users are an object by their names.
export const readAnswer = body => present(body, {
	people: people => list(people, details), bans: bans => list(bans, ban), applications: applications => list(applications, application), pages: pages => list(pages, page), account,
	users: words, groups: groups => Array.isArray(groups) ? words(groups) : groups,
	entries: entries => list(entries, entry), topics: topics => list(topics, topic => ({ ...topic, title: text(topic.title), first: entry(topic.first ?? {}) })), devices: devices => list(devices, device),
});
