import Core
import Foundation

/// Something that has happened, for all phones.
enum Event {
	case server(ServerBody)
	case serverRemoved
	case people([PersonBody])
	case joined(PersonBody)
	case personChanged(PersonBody)
	case left(String)
	case happened(HappeningBody)
	case topic(ChatTopicBody?)
	case said([EntryBody])
	case edited([EntryBody])
	case removed([String])
	case unread(UnreadBody)
	case message(MessageBody)
	case messagesRead(conversation: String, upTo: Int)
	case invitations([InvitationBody])
	case chat(ChatBody)
	/// Not as `message`, which an app that doesn't know private chats would show as one of this person.
	case chatLine(MessageBody)
	case boards([Board])
	case posted(PostNotice)
	/// Whoever shows it asks for it again.
	case listChanged(AdminTask.List)
	case problem(String)
	case bouncer(name: String)
	case devices([DeviceBody])

	/// If it is too large for one message: several that say the same together. None if it can't be divided.
	var parts: [Event] {
		func halves<Element>(of all: [Element]) -> [[Element]] {
			all.count < 2 ? [] : [Array(all.prefix(all.count / 2)), Array(all.dropFirst(all.count / 2))]
		}

		return switch self {
		case .said(let entries): halves(of: entries).map(Event.said)
		case .edited(let entries): halves(of: entries).map(Event.edited)
		case .removed(let keys): halves(of: keys).map(Event.removed)
		// The list takes the place of the one before, so the rest of it comes one by one.
		case .people(let people): halves(of: people).first.map { [.people($0)] + people.dropFirst($0.count).map(Event.joined) } ?? []
		default: []
		}
	}
}

/// An event as phones get it.
struct EventBody: Encodable {
	private enum Key: String, CodingKey {
		case event, server, people, person, topic, entries, keys, count, first, message, conversation, upTo, invitations, chat, line, happening,
			boards, board, entry, summary, text, name, devices, list
	}

	let event: Event
	/// Which server it belongs to, if any.
	let server: UUID?

	func encode(to encoder: any Encoder) throws {
		var body = encoder.container(keyedBy: Key.self)

		func name(_ name: String) throws { try body.encode(name, forKey: .event) }

		try body.encodeIfPresent(server, forKey: .server)

		switch event {
		case .server(let server):
			try name("server")
			try body.encode(server, forKey: .server)
		case .serverRemoved:
			try name("serverRemoved")
		case .people(let people):
			try name("people")
			try body.encode(people, forKey: .people)
		case .joined(let person):
			try name("joined")
			try body.encode(person, forKey: .person)
		case .personChanged(let person):
			try name("personChanged")
			try body.encode(person, forKey: .person)
		case .left(let person):
			try name("left")
			try body.encode(person, forKey: .person)
		case .happened(let happening):
			try name("happened")
			try body.encode(happening, forKey: .happening)
		case .topic(let topic):
			try name("topic")
			// Also if there is none.
			try body.encode(topic, forKey: .topic)
		case .said(let entries):
			try name("said")
			try body.encode(entries, forKey: .entries)
		case .edited(let entries):
			try name("edited")
			try body.encode(entries, forKey: .entries)
		case .removed(let keys):
			try name("removed")
			try body.encode(keys, forKey: .keys)
		case .unread(let unread):
			try name("unread")
			try body.encode(unread.count, forKey: .count)
			try body.encodeIfPresent(unread.first, forKey: .first)
		case .message(let message):
			try name("message")
			try body.encode(message, forKey: .message)
		case .messagesRead(let conversation, let upTo):
			try name("messagesRead")
			try body.encode(conversation, forKey: .conversation)
			try body.encode(upTo, forKey: .upTo)
		case .invitations(let invitations):
			try name("invitations")
			try body.encode(invitations, forKey: .invitations)
		case .chat(let chat):
			try name("chat")
			try body.encode(chat, forKey: .chat)
		case .chatLine(let line):
			try name("chatLine")
			try body.encode(line, forKey: .line)
		case .boards(let boards):
			try name("boards")
			try body.encode(boards, forKey: .boards)
		case .posted(let notice):
			try name("posted")
			try body.encode(notice.board, forKey: .board)
			try body.encodeIfPresent(notice.topic, forKey: .topic)
			try body.encode(notice.entry, forKey: .entry)
			try body.encode(notice.summary.clipped(to: Limits.word), forKey: .summary)
		case .listChanged(let list):
			try name("listChanged")
			try body.encode(list.rawValue, forKey: .list)
		case .problem(let text):
			try name("problem")
			try body.encode(text.clipped(to: Limits.word), forKey: .text)
		case .bouncer(let newName):
			try name("bouncer")
			try body.encode(newName, forKey: .name)
		case .devices(let devices):
			try name("devices")
			try body.encode(devices, forKey: .devices)
		}
	}
}
