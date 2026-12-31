import Core
import Crypto
import Foundation

/// The names of conversations. They go into links, so they only have letters, digits and hyphens.
enum Conversations {
	private static let nameLength = 22

	/// Stays the same for ever, as nobody else can have this login.
	static func withMember(_ login: String, on server: UUID) -> String {
		let hash = Data(SHA256.hash(data: Data("\(server.uuidString) \(login)".utf8)))

		return String(Base64URL(hash).text.prefix(nameLength))
	}

	/// Anybody could take the name of a guest, so it is only good for this one.
	static func withGuest(_ conversation: UUID) -> String {
		conversation.uuidString
	}

	/// The one that `withGuest` has made this name of.
	static func guest(in name: String) -> UUID? {
		UUID(uuidString: name)
	}

	/// A private chat only exists once, also if the same people begin another one.
	static func inChat(_ chat: UUID) -> String {
		chat.uuidString
	}

	/// Of what is not between two people.
	static func of(_ kind: PrivateMessage.Kind, on server: UUID) -> String {
		"\(server.uuidString)-\(kind.rawValue)"
	}
}
