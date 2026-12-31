import Foundation
import WiredConnection

@testable import WiredCore

/// Behaves like a client with a window: it has the session, its settings and its questions, and does what a user would do there.
@MainActor
final class Window {
	enum Mistake: Error {
		case wrongAddress, unknownOrder, unknownPerson, missingChat
	}

	/// What can be seen in it.
	struct Contents: Encodable {
		struct Talk: Encodable {
			var nick: String
			var unread: Int
			var texts: [String]
		}

		struct Room: Encodable {
			var people: [String]
			var unread: Int
			var hasEnded: Bool
			var texts: [String]
		}

		var status: String
		var nick: String
		/// The page and the conversation that the user has chosen, and the pages that came by themselves since the last look.
		var isShowingMessages: Bool
		var selection: String?
		var opened: [String]
		var lines: [String]
		var unread: Int
		var talks: [Talk]
		var rooms: [Room]
		var invitations: [String]
		var inspected: String?
		var question: String?
		/// What the session has reported, and what a phone has wanted from the client, since the last look.
		var reports: [String]
		var wishes: [String]
	}

	private let settings: Settings
	private let alerts = AlertQueue()
	private let session: Session
	private var reports: [String] = []
	private var wishes: [String] = []
	private var opened: [String] = []

	init(address: String, login: String, password: String, nick: String) async throws {
		guard let address = ServerAddress(address), let defaults = UserDefaults(suiteName: "window") else { throw Mistake.wrongAddress }

		let credentials = Credentials(login: Credentials.name(for: login), password: password), certificates = CertificateStore(applicationID: "window")

		settings = Settings(defaults: defaults)
		settings.profile = Profile(nick: nick, status: "")
		session = Session(try await Login(to: address, with: credentials, as: settings.profile, certificates: certificates), address: address, credentials: credentials,
			settings: settings, certificates: certificates, alerts: alerts, reservedPaths: ReservedPaths(), reconnectDelay: 1...2)
		session.report = { [weak self] kind, text, _ in self?.reports.append("\(kind) \(text)") }
		session.show = { [weak self] page, _ in self?.opened.append("\(page)") }
	}

	func follow() -> FollowedSession {
		FollowedSession(session, wishes: .init(
			reconnect: { [weak self] in
				self?.wishes.append("reconnect")
				self?.session.reconnect()
			},
			setNick: { [weak self] nick in
				self?.wishes.append("nick \(nick)")
				self?.settings.profile.nick = nick
				self?.session.sendProfile()
			},
			setStatus: { [weak self] in self?.wishes.append("status \($0)") },
			setPicture: { [weak self] in self?.wishes.append("picture \($0?.prefix(4).map { String(format: "%02x", $0) }.joined() ?? "")") }))
	}

	func close() {
		session.close()
	}

	/// Such as "!write member Hello".
	func run(_ line: String) throws {
		let words = line.split(separator: " ").map(String.init), word = words.count > 1 ? words[1] : ""
		let text = { (index: Int) in FormattedText(words.dropFirst(index).joined(separator: " ")) }

		switch words[0] {
		case "!say": session.submit(text(1), in: session.publicChat)
		case "!clear": session.publicChat.clear()
		case "!back": session.archive.find(EntryID(word) ?? 0)
		case "!write": session.reply(text(2), to: session.conversation(with: try person(word)))
		case "!page":
			session.shownPage = switch word {
			case "chat": .chat
			case "messages": .messages
			case "private": .privateChat(try room().id)
			default: nil
			}
		case "!open": session.messages.selection = session.conversation(with: try person(word)).id
		case "!private": session.startPrivateChat(with: try person(word))
		case "!join":
			guard let invitation = session.invitations.first else { throw Mistake.missingChat }

			session.accept(invitation)
		case "!in": session.submit(text(1), in: try room())
		case "!inspect": session.inspect(try person(word))
		case "!ask": alerts.show(.failure(.init(title: text(1).string, message: "")))
		case "!automatic": settings.reconnectsAutomatically = word == "yes"
		case "!reconnect": session.reconnect()
		default: throw Mistake.unknownOrder
		}
	}

	private func person(_ nick: String) throws -> Person {
		guard let person = session.publicChat.people.first(where: { $0.nick == nick }) else { throw Mistake.unknownPerson }

		return person
	}

	private func room() throws -> Chat {
		guard let chat = session.privateChats.last else { throw Mistake.missingChat }

		return chat
	}

	func look() -> Contents {
		defer { (reports, wishes, opened) = ([], [], []) }

		return Contents(status: "\(session.status)", nick: session.ownPerson?.nick ?? "", isShowingMessages: session.messages.isShown,
			selection: session.messages.selectedConversation?.person.nick, opened: opened, lines: session.publicChat.transcript.entries.map(\.content.text.string),
			unread: session.publicChat.unreadCount,
			talks: session.messages.conversations.map { .init(nick: $0.person.nick, unread: $0.unreadCount, texts: $0.messages.map(\.text.string)) },
			rooms: session.privateChats.map { chat in
				.init(people: chat.people.map(\.nick), unread: chat.unreadCount, hasEnded: chat.hasEnded, texts: chat.transcript.entries.map(\.content.text.string))
			},
			invitations: session.invitations.map(\.person.nick), inspected: session.inspectedPerson?.nick, question: alerts.failure?.title,
			reports: reports, wishes: wishes)
	}
}
