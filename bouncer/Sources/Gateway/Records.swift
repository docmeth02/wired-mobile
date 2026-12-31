import Core
import Crypto
import Foundation

/// The keys by which phones and the relay know this bouncer. Whoever loses them loses all pairings.
struct Identity: Codable {
	var id = UUID()
	/// The name that the user gave it, if any.
	var name: String?
	private var agreement = Base64URL(P256.KeyAgreement.PrivateKey().rawRepresentation)
	private var signing = Base64URL(P256.Signing.PrivateKey().rawRepresentation)
	/// Makes the name by which phones find it in the network of iroh.
	private(set) var iroh = Base64URL(randomBytes(32))

	func agreementKey() throws -> P256.KeyAgreement.PrivateKey { try .init(rawRepresentation: agreement.data) }
	func signingKey() throws -> P256.Signing.PrivateKey { try .init(rawRepresentation: signing.data) }
}

/// A paired phone.
struct Device: Codable, Identifiable {
	private static let tokenLength = 32
	private static let passLength = 16

	var id = UUID()
	var name: String
	/// Proves that a phone is this one.
	var token = Base64URL(randomBytes(tokenLength))
	/// Opens the door of the relay, and nothing else.
	var pass = Base64URL(randomBytes(passLength)).text
	var paired = Date.now
	var lastUse = Date.now
	var subscription: Subscription?
	/// Older files don't have it, and neither the next two.
	var notices: NoticeChoice?
	/// Whether it may do admin tasks. Only somebody at the bouncer can allow it.
	var isAdmin: Bool?
	var protection: Protection?

	init(name: String) {
		self.name = name
	}

	var choice: NoticeChoice { notices ?? NoticeChoice() }

	func wants(_ kind: NoticeChoice.Kind) -> Bool {
		subscription != nil && !choice.off.contains(kind) && (kind != .application || isAdmin == true)
	}

	/// By which a phone names itself when it opens a line.
	var tokenHash: Data { Data(SHA256.hash(data: token.data)) }
	/// By which the relay knows the pass.
	var passHash: String { Base64URL(Data(SHA256.hash(data: Data(pass.utf8)))).text }
}

/// A server that the user has added. Whoever makes a session for it gets this.
public struct ServerAccount: Codable, Equatable, Identifiable, Sendable {
	public internal(set) var id = UUID()
	public internal(set) var address: String
	public internal(set) var login: String
	/// Empty if a client has the servers, which keeps it to itself.
	public internal(set) var password: String
	public internal(set) var nick: String
	public internal(set) var status: String
	/// What the server has said last, or how the client calls it.
	var name: String?
	/// The user has disconnected it.
	var isOff = false
}

extension ServerAccount: CustomStringConvertible {
	/// Without the password, wherever it is written.
	public var description: String { address }
}

/// What is known of the public chat of a server over a new start.
struct Marker: Codable, Equatable {
	/// The numbers mean something else when the server has another store.
	var store: String?
	/// Up to here, everything has come before, so nobody hears of it again.
	var handled: EntryID?
	/// Up to here, the user has read it. Servers only remember that for members.
	var read: EntryID?
}
