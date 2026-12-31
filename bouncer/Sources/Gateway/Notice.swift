import Core
import Foundation

/// What a phone wants to hear of, and how. The user chooses it there.
struct NoticeChoice: Equatable {
	enum Kind: String, Codable {
		case message, broadcast, page, chat, board, privateChat, application
	}

	static let possibleMinutes = 0...60

	var off: Set<Kind> = []
	/// How long more about the same is collected after a notification. With 0, each comes on its own.
	var minutes = 1
}

extension NoticeChoice: Codable {
	/// Kinds that this version doesn't know are left out, as they would make a whole file unreadable.
	init(from decoder: any Decoder) throws {
		let body = try decoder.container(keyedBy: CodingKeys.self)

		off = Set(try body.decode([String].self, forKey: .off).compactMap(Kind.init))
		minutes = try body.decode(Int.self, forKey: .minutes)
	}
}

/// What a notification is about.
enum NoticePlace: Hashable {
	case chat(UUID)
	case conversation(UUID, String, PrivateMessage.Kind)
	/// By its `conversation`.
	case privateChat(UUID, String)
	case invitation(UUID, Invitation.ID)
	case topic(UUID, board: EntryID, topic: EntryID)
	/// All of them, as they are in one list.
	case applications(UUID)

	/// `nil` for what nobody has to hear of at once.
	init?(_ message: MessageBody) {
		switch message.kind {
		case .message, .broadcast, .page: self = .conversation(message.server, message.conversation, message.kind)
		case .said, .action: self = .privateChat(message.server, message.conversation)
		case .joined, .left, .declined, .ended: return nil
		}
	}

	var server: UUID {
		switch self {
		case .chat(let server), .conversation(let server, _, _), .privateChat(let server, _), .invitation(let server, _), .topic(let server, _, _),
			.applications(let server): server
		}
	}

	var kind: NoticeChoice.Kind {
		switch self {
		case .chat: .chat
		case .conversation(_, _, .broadcast): .broadcast
		case .conversation(_, _, .page): .page
		case .conversation: .message
		case .privateChat, .invitation: .privateChat
		case .topic: .board
		case .applications: .application
		}
	}

	/// Where a tap leads within the app.
	var link: String {
		switch self {
		case .chat(let server): "#/\(server.uuidString)/chat"
		case .conversation(let server, let conversation, _): "#/\(server.uuidString)/messages/\(conversation)"
		case .privateChat(let server, let chat): "#/\(server.uuidString)/chats/\(chat)"
		// The chat has the same name when the user joins it.
		case .invitation(let server, let invitation): "#/\(server.uuidString)/chats/\(Conversations.inChat(invitation))"
		case .topic(let server, let board, let topic): "#/\(server.uuidString)/boards/\(board)/\(topic)"
		case .applications(let server): "#/\(server.uuidString)/applications"
		}
	}

	/// Never what was written, as the screen of a locked phone may show it to anybody.
	func text(count: Int, server: String) -> String {
		let what = switch self {
		case .chat: count == 1 ? "For you in the chat" : "\(count) lines for you in the chat"
		case .conversation(_, _, .broadcast): count == 1 ? "Message to everybody" : "\(count) messages to everybody"
		case .conversation(_, _, .page): count == 1 ? "Page to the sysop" : "\(count) pages to the sysop"
		case .conversation: count == 1 ? "Private message" : "\(count) private messages"
		case .privateChat: count == 1 ? "In a private chat" : "\(count) lines in a private chat"
		case .invitation: "Invitation to a private chat"
		case .topic: count == 1 ? "For you on a board" : "\(count) replies for you on a board"
		case .applications: count == 1 ? "Wants an account" : "\(count) want an account"
		}

		return "\(what), \(server)"
	}
}

/// A push. The script of the app shows it, and with `web_push`, iOS 18.4 and later can do it without the script.
struct Notice: Encodable {
	private struct Content: Encodable {
		var title: String
		var body: String
		/// Where a tap leads. The system needs a full address.
		var navigate: String
		/// Of its own for each, as the app closes the older ones. With the same tag, that would close the new one in Chrome.
		var tag: String
		var data: Details
	}

	private struct Details: Encodable {
		var id: UUID
		var url: String
		/// It doesn't take the place of older ones about the same.
		var isAlone: Bool
	}

	private enum CodingKeys: String, CodingKey {
		case version = "web_push", isMutable = "mutable", notification
	}

	/// The number of the RFC marks the declarative format.
	private let version = 8030
	/// Lets the script have it as well, as only the script can tell the bouncer that it has arrived.
	private let isMutable = true
	private let notification: Content

	init(id: UUID, title: String, body: String, link: String, isAlone: Bool, app: URL) {
		notification = Content(title: title, body: body, navigate: app.absoluteString + link, tag: id.uuidString,
			data: Details(id: id, url: link, isAlone: isAlone))
	}
}
