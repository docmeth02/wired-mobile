import Core
import Foundation

// What phones get, as docs/phone.md describes it. Servers decide what is in it, so all of it has a limit.

struct PersonBody: Codable {
	var id: String
	var nick: String
	var login: String
	var status: String
	var isMember: Bool?
	var isIdle: Bool
	var isAdmin: Bool
	var icon: String?
	var conversation: String?

	init(_ person: Person, conversation: String?) {
		(id, nick, login) = (person.id.text, person.nick.clipped(to: Limits.word), person.login.clipped(to: Limits.word))
		(status, icon) = (person.status.clipped(to: Limits.word), person.knownIcon)
		(isMember, isIdle, isAdmin, self.conversation) = (person.isMember, person.isIdle, person.isAdmin, conversation)
	}
}

/// Somebody in a private chat, or who invites to one: as much as is needed to find them among the people of the server, also later. Short,
/// as there can be many.
struct ParticipantBody: Codable, Equatable {
	var id: String
	var nick: String
	var login: String
	var isMember: Bool?
	var conversation: String?
	/// Whether it is the user.
	var isOwn: Bool

	init(_ person: PersonBody, isOwn: Bool = false) {
		(id, nick, login) = (person.id, person.nick.clipped(to: Limits.name), person.login.clipped(to: Limits.name))
		(isMember, conversation, self.isOwn) = (person.isMember, person.conversation, isOwn)
	}
}

/// Also as it is stored, see `MessageBody`.
struct ChatBody: Codable, Equatable {
	struct End: Codable, Equatable {
		var reason: ChatEnd
		var date: Date
	}

	/// Also the `conversation` of its lines.
	var id: UUID
	var server: UUID
	var begun: Date
	/// After its end, those who were in it last.
	var people: [ParticipantBody]
	/// Can be more than are named.
	var count: Int
	var ended: End?
}

enum ChatEnd: String, Codable {
	/// The user has left it.
	case left
	/// The connection to the server has ended, for whatever reason.
	case lost
	/// The bouncer has begun anew.
	case restarted
}

struct InvitationBody: Encodable {
	var id: UUID
	var person: ParticipantBody
	/// When it has come. Servers don't say it.
	var date: Date
}

struct EntryBody: Encodable {
	/// For the app, this is the entry, also if the server has no number for it.
	var key: String
	var id: EntryID?
	var kind: Entry.Kind
	var nick: String
	var login: String
	var icon: String?
	var date: Date
	var text: String
	var style: String?
	var isMember: Bool?
	var isOwn: Bool
	var isForUser: Bool
	var isEdited: Bool
	var answered: EntryID?
	var pictures: [Picture]
	var reactions: [Reaction]

	init(_ entry: Entry, icon: String?) {
		let text = entry.text.clipped(to: Limits.text)

		(key, id, kind) = (entry.id.map(Self.key) ?? UUID().uuidString, entry.id, entry.kind)
		(nick, login, self.icon) = (entry.nick.clipped(to: Limits.word), entry.login.clipped(to: Limits.word), icon)
		(date, self.text, style, isMember, isOwn) = (entry.date, text.string, text.style, entry.isMember, entry.isOwn)
		(isForUser, isEdited, answered) = (entry.isForUser, entry.isEdited, entry.answered)
		pictures = entry.pictures.clipped
		reactions = entry.reactions.prefix(Limits.reactions).map { Reaction(emoji: $0.emoji.clipped(to: Limits.name), count: $0.count, isOwn: $0.isOwn) }
	}

	static func key(of id: EntryID) -> String {
		String(id)
	}
}

/// What has happened with somebody between two lines of the public chat. Servers don't store it.
struct HappeningBody: Encodable {
	enum Kind: String, Encodable {
		case joined, left, renamed
	}

	var key = UUID().uuidString
	var kind: Kind
	var nick: String
	var newNick: String?
	var date = Date.now
	/// The `key` of the line before it. Times would not do, as the clock of a server can be wrong.
	var after: String?

	init(_ kind: Kind, nick: String, newNick: String? = nil, after: String?) {
		(self.kind, self.after) = (kind, after)
		(self.nick, self.newNick) = (nick.clipped(to: Limits.name), newNick?.clipped(to: Limits.name))
	}
}

struct TopicBody: Encodable {
	var board: EntryID
	var title: String
	var first: EntryBody
	var replyCount: Int
	var lastEntry: EntryID
	var unreadCount: Int
}

struct ChatTopicBody: Encodable {
	var text: String
	var style: String?
	var nick: String
	var date: Date?

	init(_ topic: ChatTopic) {
		let text = topic.text.clipped(to: Limits.about)

		(self.text, style, nick, date) = (text.string, text.style, topic.nick.clipped(to: Limits.word), topic.date)
	}
}

/// Also as it is stored until all phones have it. A new field has to be optional, here and in all of its parts, or the file of an older
/// version counts as damaged.
struct MessageBody: Codable {
	var server: UUID
	var id = UUID()
	var mail: Int
	var kind: PrivateMessage.Kind
	var conversation: String
	/// Only missing at the end of a private chat.
	var person: PersonBody?
	var isOwn: Bool
	var date: Date
	var text: String
	var style: String?
	var pictures: [Picture]
	/// Why a private chat has ended.
	var reason: ChatEnd?
}

struct StateBody: Encodable {
	var kind: String
	var reason: String?
	var nextTry: Date?
	/// That of the new certificate, if the server has another one than before.
	var fingerprint: String?

	/// `nil` for a server that the user has disconnected.
	init(_ state: ConnectionState?) {
		switch state {
		case nil: kind = "off"
		case .connecting: kind = "connecting"
		case .connected: kind = "connected"
		case .lost(let reason, let nextTry): (kind, self.reason, self.nextTry) = ("lost", reason, nextTry)
		case .refused(let reason, let fingerprint): (kind, self.reason, self.fingerprint) = ("refused", reason, fingerprint)
		case .kicked(let reason): (kind, self.reason) = ("kicked", reason)
		}

		reason = reason?.clipped(to: Limits.word)
	}
}

struct LimitsBody: Encodable {
	var textBytes: Int?
	var lines: Int?
	var pictures: Int
	var historySeconds: Int
	var editSeconds: Int
}

struct UnreadBody: Encodable, Equatable {
	var count: Int
	var first: EntryID?
}

struct ServerBody: Encodable {
	var id: UUID
	var name: String
	var address: String
	var login: String
	var state: StateBody
	var about: String?
	var user: String?
	var features: [String]?
	var store: String?
	var limits: LimitsBody?
	/// What the user can do there for others.
	var may: [String]?
	var topic: ChatTopicBody?
	var unread: UnreadBody?
	var invitations: [InvitationBody]?
	// Only in the snapshot.
	var people: [PersonBody]?
	var boards: [Board]?
	var lines: [EntryBody]?
	var happenings: [HappeningBody]?
}

struct SnapshotBody: Encodable {
	var servers: [ServerBody]
	var messages: [MessageBody]
	var chats: [ChatBody]
	var chatLines: [MessageBody]
	var readMessages: [String: Int]
	var admin: AdminBody
}

struct DeviceBody: Encodable {
	var id: UUID
	var name: String
	var paired: Date
	var lastUse: Date
	/// Missing in events, as those are the same for all phones.
	var isThis: Bool?
}

struct ProblemBody: Encodable {
	var code: String
	var text: String?
	var number: Int?
	/// Of the wrong PINs in a row.
	var count: Int?
	var retryAfter: Int?
}

extension Person.ID {
	/// By which phones name a person.
	var text: String { "\(connection.uuidString)-\(number)" }

	init?(_ text: String) {
		let parts = text.split(separator: "-", omittingEmptySubsequences: false)

		guard let number = parts.last.flatMap({ UInt32($0) }), let connection = UUID(uuidString: parts.dropLast().joined(separator: "-")) else { return nil }

		self.init(connection: connection, number: number)
	}
}

extension Person {
	/// The name of the icon, by which phones ask for it. One that is cut would be another one.
	var knownIcon: String? {
		icon.flatMap { $0.utf8.count <= Limits.name ? $0 : nil }
	}
}

// `Core` only writes them.
extension PrivateMessage.Kind: Decodable {}

extension Picture: Decodable {
	private enum Key: String, CodingKey {
		case id, format, size, name, width, height
	}

	public init(from decoder: any Decoder) throws {
		let body = try decoder.container(keyedBy: Key.self)

		self.init(id: try body.decode(EntryID.self, forKey: .id), format: try body.decodeIfPresent(String.self, forKey: .format),
			size: try body.decode(Int.self, forKey: .size), name: try body.decode(String.self, forKey: .name), width: try body.decode(Int.self, forKey: .width),
			height: try body.decode(Int.self, forKey: .height))
	}
}

extension Board {
	var clipped: Board {
		var board = self

		(board.name, board.about) = (name.clipped(to: Limits.word), about.clipped(to: Limits.boardAbout))

		return board
	}
}

extension [Picture] {
	var clipped: [Picture] {
		prefix(Limits.picturesAtOnce).map { picture in
			var picture = picture

			(picture.name, picture.format) = (picture.name.clipped(to: Limits.word), picture.format?.clipped(to: Limits.name))

			return picture
		}
	}
}

extension String {
	/// So many bytes at most, as they are in JSON, and without a part of a character at the end.
	func clipped(to bytes: Int) -> String {
		var left = bytes

		guard var end = utf8.firstIndex(where: { byte in
			let size = switch byte {
			case 0..<0x20: 6
			case UInt8(ascii: "\""), UInt8(ascii: "\\"): 2
			default: 1
			}

			left -= size

			return left < 0
		}) else { return self }

		while end.samePosition(in: self) == nil {
			end = utf8.index(before: end)
		}

		return String(self[..<end])
	}
}

extension StyledText {
	/// The style counts characters, so it doesn't fit a text that was cut.
	func clipped(to bytes: Int) -> StyledText {
		let text = string.clipped(to: bytes)

		return text == string && style?.clipped(to: bytes) == style ? self : StyledText(text)
	}
}
