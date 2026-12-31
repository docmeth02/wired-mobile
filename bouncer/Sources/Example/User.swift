import Foundation
import Gateway
import RelayWay

@testable import WiredCore

/// Does what a user would do in the window of a client.
@MainActor
struct User {
	enum Mistake: Error {
		case unknownOrder, unknownServer, unknownPerson, noSession
	}

	enum Answer: Encodable {
		case nothing
		case text(String)
		case contents(Contents)

		func encode(to encoder: any Encoder) throws {
			var value = encoder.singleValueContainer()

			switch self {
			case .nothing: try value.encode(true)
			case .text(let text): try value.encode(text)
			case .contents(let contents): try value.encode(contents)
			}
		}
	}

	/// What the user can see of a server.
	struct Contents: Encodable {
		var status: String
		var nick: String
		var lines: [String]
		var unreadLines: Int
		var messages: [String]
		var unreadMessages: Int
	}

	let model: AppModel
	let servers: ClientServers
	let gateway: Gateway
	let way: RelayWay

	/// Such as "say <server> Hello".
	func run(_ line: String) async throws -> Answer {
		let words = line.split(separator: " ").map(String.init)

		func word(_ index: Int) -> String { words.indices.contains(index) ? words[index] : "" }
		func text(from index: Int) -> String { words.dropFirst(index).joined(separator: " ") }

		switch word(0) {
		case "pair": return .text(try await gateway.makeCode().link)
		case "allow": for phone in await gateway.pairedPhones { try await gateway.allowAdmin(true, for: phone.id) }
		case "here": await gateway.noteUser(isThere: true)
		case "away":
			model.isWindowActive = false
			await gateway.noteUser(isThere: false)
		// The computer has slept.
		case "wake": way.connectAgain()
		case "bookmark":
			guard let address = ServerAddress(word(1)) else { throw Mistake.unknownServer }

			var bookmark = Bookmark(name: "", address: address, login: word(2))

			bookmark.connectsAtStart = true
			model.settings.bookmarks.append(bookmark)
			model.save(word(3), for: bookmark)

			return .text(bookmark.id.uuidString)
		// Without a bookmark.
		case "visit":
			model.form = .init(address: word(1), login: word(2), password: word(3))
			model.connect()
		case "open": model.open(try bookmark(word(1)))
		case "rename":
			var bookmark = try bookmark(word(1))

			bookmark.name = text(from: 2)
			model.settings.bookmarks[like: bookmark] = bookmark
		case "remove": model.remove(try bookmark(word(1)))
		case "close": model.close(try session(word(1)))
		case "say":
			let session = try session(word(1))

			session.submit(FormattedText(text(from: 2)), in: session.publicChat)
		case "write":
			let session = try session(word(1))

			session.reply(FormattedText(text(from: 3)), to: try conversation(with: word(2), in: session))
		case "show":
			let session = try session(word(1))

			if word(2) == "chat" {
				model.page = .session(session.id, .chat)
			} else {
				session.messages.selection = try conversation(with: word(2), in: session).id
				model.page = .session(session.id, .messages)
			}

			model.isWindowActive = true
		case "look": return .contents(contents(of: try session(word(1))))
		default: throw Mistake.unknownOrder
		}

		return .nothing
	}

	private func bookmark(_ id: String) throws -> Bookmark {
		guard let bookmark = model.settings.bookmarks.first(where: { $0.id.uuidString == id }) else { throw Mistake.unknownServer }

		return bookmark
	}

	private func session(_ id: String) throws -> Session {
		guard let session = UUID(uuidString: id).flatMap(servers.session) else { throw Mistake.noSession }

		return session
	}

	private func conversation(with nick: String, in session: Session) throws -> Conversation {
		guard let person = session.publicChat.people.first(where: { $0.nick == nick }) else { throw Mistake.unknownPerson }

		return session.conversation(with: person)
	}

	private func contents(of session: Session) -> Contents {
		let conversations = session.messages.conversations

		return Contents(status: "\(session.status)", nick: session.ownPerson?.nick ?? "", lines: session.publicChat.transcript.entries.map(\.content.text.string),
			unreadLines: session.publicChat.unreadCount, messages: conversations.flatMap { $0.messages.map(\.text.string) },
			unreadMessages: conversations.reduce(0) { $0 + $1.unreadCount })
	}
}
