import Foundation

/// The number of something that a server has stored. Later ones are higher, in the chat and on all boards together.
public typealias EntryID = Int64

/// Text with its formatting, as the attribute "style" of Wired 1.2 describes it.
public struct StyledText: Equatable, Encodable, Sendable {
	public var string: String
	public var style: String?

	public init(_ string: String, style: String? = nil) {
		(self.string, self.style) = (string, style)
	}
}

/// What entries belong to.
public enum Place: Hashable, Encodable, Sendable {
	case chat
	case board(EntryID)
	/// The replies in a topic, by the entry that began it.
	case topic(EntryID)
}

/// Somebody who is or was on the server.
public struct Person: Equatable, Encodable, Identifiable, Sendable {
	/// Servers give the same numbers to others after a restart, so it only counts together with the connection of this side.
	public struct ID: Hashable, Encodable, Sendable {
		public var connection: UUID
		public var number: UInt32

		public init(connection: UUID, number: UInt32) {
			(self.connection, self.number) = (connection, number)
		}
	}

	public var id: ID
	public var nick: String
	public var login: String
	public var status: String
	/// Whether it is somebody with an account of their own, if the server tells it.
	public var isMember: Bool?
	public var isIdle: Bool
	public var isAdmin: Bool
	/// Another one for each picture, to get it with `icon`, or `nil` if there is none.
	public var icon: String?

	public init(id: ID, nick: String, login: String, status: String, isMember: Bool?, isIdle: Bool, isAdmin: Bool, icon: String?) {
		(self.id, self.nick, self.login, self.status, self.icon) = (id, nick, login, status, icon)
		(self.isMember, self.isIdle, self.isAdmin) = (isMember, isIdle, isAdmin)
	}
}

public struct ChatTopic: Equatable, Encodable, Sendable {
	public var text: StyledText
	public var nick: String
	public var date: Date?

	public init(text: StyledText, nick: String, date: Date?) {
		(self.text, self.nick, self.date) = (text, nick, date)
	}
}

/// A line of the public chat, or what somebody has written on a board.
public struct Entry: Equatable, Encodable, Sendable {
	public enum Kind: String, Encodable, Sendable {
		case said, action
		/// Somebody has set this topic of the chat.
		case topic
		/// On a board.
		case post
		/// It only keeps the place of something that was deleted.
		case deleted
	}

	/// `nil` if the server has not stored it.
	public var id: EntryID?
	public var kind: Kind
	public var nick: String
	public var login: String
	/// Whether it is by somebody with an account of their own, if the server tells it. Only their login belongs to nobody else.
	public var isMember: Bool?
	public var date: Date
	public var text: StyledText
	public var isOwn: Bool
	/// Whether somebody else says the nick of the user or answers an entry of the user, as far as this side knows that entry.
	public var isForUser: Bool
	public var isEdited: Bool
	/// The entry that this one answers.
	public var answered: EntryID?
	public var pictures: [Picture]
	public var reactions: [Reaction]

	public init(id: EntryID?, kind: Kind, nick: String, login: String, isMember: Bool?, date: Date, text: StyledText, isOwn: Bool, isForUser: Bool,
		isEdited: Bool, answered: EntryID?, pictures: [Picture], reactions: [Reaction]) {
		(self.id, self.kind, self.nick, self.login, self.isMember, self.date, self.text) = (id, kind, nick, login, isMember, date, text)
		(self.isOwn, self.isForUser, self.isEdited, self.answered, self.pictures, self.reactions) = (isOwn, isForUser, isEdited, answered, pictures, reactions)
	}
}

public struct Reaction: Equatable, Encodable, Sendable {
	public var emoji: String
	public var count: Int
	public var isOwn: Bool

	public init(emoji: String, count: Int, isOwn: Bool) {
		(self.emoji, self.count, self.isOwn) = (emoji, count, isOwn)
	}
}

public struct Picture: Equatable, Encodable, Identifiable, Sendable {
	public var id: EntryID
	/// Such as "jpeg", or `nil` for a format that this side doesn't know.
	public var format: String?
	/// The bytes of the file.
	public var size: Int
	public var name: String
	/// In pixels, before any rotation that the file asks for, or 0 if it is not known.
	public var width: Int
	public var height: Int

	public init(id: EntryID, format: String?, size: Int, name: String, width: Int, height: Int) {
		(self.id, self.format, self.size, self.name, self.width, self.height) = (id, format, size, name, width, height)
	}
}

/// No server stores these.
public struct PrivateMessage: Equatable, Encodable, Sendable {
	public enum Kind: String, Encodable, Sendable {
		case message
		/// To everybody.
		case broadcast
		/// To those who run the server.
		case page
		/// In a private chat.
		case said, action
		/// Somebody has come into a private chat, has left it, or doesn't want to come. These have no text.
		case joined, left, declined
		/// The end of a private chat for the user. No session tells it like this, see `SessionEvent.chatLeft`.
		case ended

		public var isInChat: Bool {
			switch self {
			case .message, .broadcast, .page: false
			case .said, .action, .joined, .left, .declined, .ended: true
			}
		}
	}

	public var kind: Kind
	/// The same for all messages with somebody, also after either side has connected again, as long as it is certainly the same one.
	/// Broadcasts have one of their own. Nothing of this is kept when the bouncer ends. In a private chat, it is the `id` of that.
	public var conversation: UUID
	/// The other one, also if the message is an own one. In a private chat, whoever has said or done it.
	public var person: Person
	public var isOwn: Bool
	public var date: Date
	public var text: StyledText
	public var pictures: [Picture]

	public init(kind: Kind, conversation: UUID, person: Person, isOwn: Bool, date: Date, text: StyledText, pictures: [Picture]) {
		(self.kind, self.conversation, self.person, self.isOwn) = (kind, conversation, person, isOwn)
		(self.date, self.text, self.pictures) = (date, text, pictures)
	}
}

/// A private chat in which the user is. It ends when the user leaves it, and with the connection.
public struct PrivateChat: Equatable, Encodable, Identifiable, Sendable {
	/// Never used again for another one.
	public var id: UUID
	/// The user is one of them.
	public var people: [Person]

	public init(id: UUID, people: [Person]) {
		(self.id, self.people) = (id, people)
	}
}

/// Somebody wants the user to come into a private chat.
public struct Invitation: Equatable, Encodable, Identifiable, Sendable {
	/// Also that of the chat, if the user joins it.
	public var id: UUID
	public var person: Person

	public init(id: UUID, person: Person) {
		(self.id, self.person) = (id, person)
	}
}

public struct Board: Equatable, Encodable, Identifiable, Sendable {
	public var id: EntryID
	public var name: String
	public var about: String
	/// Whether it is only open to chosen accounts and groups. Servers tell it only to those who may manage boards.
	public var isClosed: Bool?
	/// Whether everybody can read it, if the server tells it.
	public var isPublic: Bool?
	public var canBeginTopics: Bool
	public var canReply: Bool
	public var topicCount: Int
	/// The latest entry in all of its topics.
	public var lastEntry: EntryID?
	public var unreadCount: Int

	public init(id: EntryID, name: String, about: String, isClosed: Bool?, isPublic: Bool?, canBeginTopics: Bool, canReply: Bool, topicCount: Int,
		lastEntry: EntryID?, unreadCount: Int) {
		(self.id, self.name, self.about, self.isClosed, self.isPublic) = (id, name, about, isClosed, isPublic)
		(self.canBeginTopics, self.canReply) = (canBeginTopics, canReply)
		(self.topicCount, self.lastEntry, self.unreadCount) = (topicCount, lastEntry, unreadCount)
	}
}

public struct BoardTopic: Equatable, Encodable, Sendable {
	public var board: EntryID
	public var title: String
	/// What began it. Its number is that of the topic.
	public var first: Entry
	public var replyCount: Int
	public var lastEntry: EntryID
	public var unreadCount: Int

	public init(board: EntryID, title: String, first: Entry, replyCount: Int, lastEntry: EntryID, unreadCount: Int) {
		(self.board, self.title, self.first) = (board, title, first)
		(self.replyCount, self.lastEntry, self.unreadCount) = (replyCount, lastEntry, unreadCount)
	}
}

/// Enough for a notification. The entry itself is among `topics` and `replies`.
public struct PostNotice: Equatable, Encodable, Sendable {
	public var board: EntryID
	/// The same as `entry` if it begins a topic, or `nil` if the topic could not be found.
	public var topic: EntryID?
	public var entry: EntryID
	/// Who has written it, and the title or the text.
	public var summary: String

	public init(board: EntryID, topic: EntryID?, entry: EntryID, summary: String) {
		(self.board, self.topic, self.entry, self.summary) = (board, topic, entry, summary)
	}
}
