import Core
import Foundation

/// The number of an entry, a message or an event as a phone gives it. Larger ones are not exact in JavaScript, so none is real, and
/// this side can count on from here.
struct Number: Decodable {
	private static let largest: Int64 = 1 << 53

	let value: Int64

	init(from decoder: any Decoder) throws {
		value = try decoder.singleValueContainer().decode(Int64.self)

		guard 0...Self.largest ~= value else { throw Problem.unreadable }
	}
}

/// What a phone wants, see "Questions" in docs/phone.md.
enum Question {
	struct NewServer: Decodable {
		var address: String
		var login: String?
		var password: String?
		var nick: String?
	}

	/// Something that others can read.
	struct Post: Decodable {
		var text: String
		var style: String?
		var isAction: Bool?
		var answering: Number?
		var pictures: [Number]?
		/// Of a new topic, or of its first entry when that is edited.
		var title: String?
	}

	/// The part of a list that is before an entry, or its end.
	struct Page: Decodable {
		var before: Number?
		var limit: Number?
	}

	struct Upload: Decodable {
		var upload: String
		var offset: Number
		var total: Number
		var data: Data
	}

	struct PicturePart: Decodable {
		var offset: Number?
		var length: Number?
		/// Of the whole picture, for one that the bouncer has not seen.
		var size: Number?
	}

	struct NewSubscription: Decodable {
		struct Address: Decodable {
			var endpoint: URL
			var p256dh: Base64URL
			var auth: Base64URL
		}

		var subscription: Address
		var key: Base64URL
	}

	struct NewProtection: Decodable {
		enum Kind {
			case none
			case passkey(Passkey)
			case pin(PIN)
		}

		private enum Key: String, CodingKey {
			case protection, passkey, pin, proof
		}

		var protection: Kind
		/// Of the one that there is, if there is one.
		var proof: Proof?

		init(from decoder: any Decoder) throws {
			let body = try decoder.container(keyedBy: Key.self)

			protection = switch try body.decode(String.self, forKey: .protection) {
			case "none": .none
			case "passkey": .passkey(try body.decode(Passkey.self, forKey: .passkey))
			case "pin": .pin(try body.decode(PIN.self, forKey: .pin))
			default: throw Problem.unknown
			}
			proof = try body.decodeIfPresent(Proof.self, forKey: .proof)
		}
	}

	enum Receiver {
		case person(Person.ID)
		/// A member can be there several times. `person` is the one that is meant, if they are still there.
		case conversation(String, person: Person.ID?)
		case chat(PrivateChat.ID)
	}

	case addServer(NewServer)
	case changeServer(UUID, ServerChange)
	case removeServer(UUID)
	case connect(UUID)
	case disconnect(UUID)
	case acceptCertificate(UUID, fingerprint: String)
	case say(UUID, Post)
	case setTopic(UUID, Post)
	case history(UUID, Page)
	case edit(UUID, EntryID, Post)
	case delete(UUID, EntryID, withReplies: Bool)
	case react(UUID, EntryID, emoji: String, isAdded: Bool)
	/// Without a number, everything in the chat was read.
	case read(UUID, Place, upTo: EntryID?)
	case send(UUID, Receiver, Post)
	case readMessages(conversation: String, upTo: Int)
	/// An app that knows private chats also confirms their lines.
	case stored(upTo: Int, withChats: Bool)
	case beginChat(UUID, with: [Person.ID])
	case invite(UUID, PrivateChat.ID, [Person.ID])
	case joinChat(UUID, Invitation.ID)
	case declineInvitation(UUID, Invitation.ID)
	case leaveChat(UUID, PrivateChat.ID)
	case topics(UUID, board: EntryID, Page)
	case replies(UUID, topic: EntryID, Page)
	case beginTopic(UUID, board: EntryID, Post)
	case reply(UUID, topic: EntryID, Post)
	case upload(UUID, Upload)
	case picture(UUID, Picture.ID, PicturePart)
	case icon(UUID, String)
	case setNick(UUID, String)
	case setStatus(UUID, String)
	case setIcon(OwnPicture)
	case devices
	case removeDevice(UUID)
	case rename(String)
	case subscribe(NewSubscription)
	case seen([UUID])
	case notifications
	case setNotifications(NoticeChoice)
	case challenge(AdminLock.Purpose)
	case unlock(Proof)
	case lock
	case setProtection(NewProtection)
	/// What it needs is up to the task, see `AdminTask.Need`.
	case admin(UUID, AdminTask)

	/// Whether doing it twice would make a difference, so that its answer has to be remembered.
	var isDoneOnce: Bool {
		switch self {
		case .history, .topics, .replies, .picture, .icon, .devices, .read, .readMessages, .stored, .seen, .subscribe, .notifications, .challenge: false
		case .admin(_, let task): task.need == .openLock
		default: true
		}
	}

	/// Large answers let everything else go first.
	var urgency: Outbox.Urgency {
		switch self {
		case .picture, .icon: .last
		default: .usual
		}
	}

	/// Those with the same lane are done one after the other, see `Lanes`. The rest can overtake each other.
	func lane(of phone: UUID) -> String? {
		switch self {
		case .history, .topics, .replies, .picture, .icon, .devices, .seen, .stored, .readMessages, .notifications, .challenge: nil
		// Each takes memory and time, so only one PIN is looked at, of whatever phone.
		case .unlock, .lock, .setProtection: "protection"
		// An account is read and written back as a whole, so what two phones change must not cross.
		case .admin(let server, let task): task.need == .openLock ? "admin \(server)" : nil
		case .upload(_, let part): "\(phone) \(part.upload)"
		case .say(let server, _), .setTopic(let server, _), .edit(let server, _, _), .delete(let server, _, _), .react(let server, _, _, _),
			.read(let server, _, _), .send(let server, _, _), .beginTopic(let server, _, _), .reply(let server, _, _), .setNick(let server, _),
			.setStatus(let server, _), .beginChat(let server, _), .invite(let server, _, _), .joinChat(let server, _), .declineInvitation(let server, _),
			.leaveChat(let server, _): "\(phone) \(server)"
		// These change what belongs to all phones.
		default: "bouncer"
		}
	}

	/// The lane of what only the client can do that has the servers. That can take a minute, which must not hold up anything else.
	var laneOfOwner: String? {
		switch self {
		case .addServer: "owner"
		case .changeServer(let server, _), .removeServer(let server), .connect(let server), .disconnect(let server), .setNick(let server, _),
			.setStatus(let server, _): "owner \(server)"
		case .setIcon: "owner picture"
		default: nil
		}
	}
}

extension Question: Decodable {
	private enum Key: String, CodingKey {
		case task = "do", server, entry, withReplies, emoji, isAdded, place, id, upTo, person, conversation, board, topic, icon, text, name, ids, fingerprint,
			people, chat, invitation, withChats, purpose, proof
	}

	init(from decoder: any Decoder) throws {
		let body = try decoder.container(keyedBy: Key.self)

		func field<Value: Decodable>(_ key: Key) throws -> Value { try body.decode(Value.self, forKey: key) }
		func number(_ key: Key) throws -> Int64 { (try field(key) as Number).value }
		func server() throws -> UUID { try field(.server) }
		func person(_ text: String) throws -> Person.ID {
			guard let id = Person.ID(text) else { throw Problem.unreadable }

			return id
		}
		func people() throws -> [Person.ID] { try (try field(.people) as [String]).map(person) }

		let task: String = try field(.task)

		switch task {
		case "addServer": self = .addServer(try NewServer(from: decoder))
		case "changeServer": self = .changeServer(try server(), try ServerChange(from: decoder))
		case "removeServer": self = .removeServer(try server())
		case "connect": self = .connect(try server())
		case "disconnect": self = .disconnect(try server())
		case "acceptCertificate": self = .acceptCertificate(try server(), fingerprint: try field(.fingerprint))
		case "say": self = .say(try server(), try Post(from: decoder))
		case "setTopic": self = .setTopic(try server(), try Post(from: decoder))
		case "history": self = .history(try server(), try Page(from: decoder))
		case "edit": self = .edit(try server(), try number(.entry), try Post(from: decoder))
		case "delete": self = .delete(try server(), try number(.entry), withReplies: try body.decodeIfPresent(Bool.self, forKey: .withReplies) ?? false)
		case "react": self = .react(try server(), try number(.entry), emoji: try field(.emoji), isAdded: try field(.isAdded))
		case "read":
			let place: Place = switch try field(.place) as String {
			case "chat": .chat
			case "board": .board(try number(.id))
			case "topic": .topic(try number(.id))
			default: throw Problem.unknown
			}
			let last = try body.decodeIfPresent(Number.self, forKey: .upTo)?.value

			guard last != nil || place == .chat else { throw Problem.unreadable }

			self = .read(try server(), place, upTo: last)
		case "send":
			let person = try body.decodeIfPresent(String.self, forKey: .person).map(person)
			let receiver: Receiver

			if let chat = try body.decodeIfPresent(UUID.self, forKey: .chat) {
				receiver = .chat(chat)
			} else if let person, !body.contains(.conversation) {
				receiver = .person(person)
			} else {
				receiver = .conversation(try field(.conversation), person: person)
			}

			self = .send(try server(), receiver, try Post(from: decoder))
		case "readMessages": self = .readMessages(conversation: try field(.conversation), upTo: Int(try number(.upTo)))
		case "stored": self = .stored(upTo: Int(try number(.upTo)), withChats: try body.decodeIfPresent(Bool.self, forKey: .withChats) ?? false)
		case "beginChat": self = .beginChat(try server(), with: try people())
		case "invite": self = .invite(try server(), try field(.chat), try people())
		case "joinChat": self = .joinChat(try server(), try field(.invitation))
		case "declineInvitation": self = .declineInvitation(try server(), try field(.invitation))
		case "leaveChat": self = .leaveChat(try server(), try field(.chat))
		case "topics": self = .topics(try server(), board: try number(.board), try Page(from: decoder))
		case "replies": self = .replies(try server(), topic: try number(.topic), try Page(from: decoder))
		case "beginTopic": self = .beginTopic(try server(), board: try number(.board), try Post(from: decoder))
		case "reply": self = .reply(try server(), topic: try number(.topic), try Post(from: decoder))
		case "upload": self = .upload(try server(), try Upload(from: decoder))
		case "picture": self = .picture(try server(), try number(.id), try PicturePart(from: decoder))
		case "icon": self = .icon(try server(), try field(.icon))
		case "setNick": self = .setNick(try server(), try field(.text))
		case "setStatus": self = .setStatus(try server(), try field(.text))
		case "setIcon": self = .setIcon(try OwnPicture(from: decoder))
		case "devices": self = .devices
		case "removeDevice": self = .removeDevice(try field(.id))
		case "rename": self = .rename(try field(.name))
		case "subscribe": self = .subscribe(try NewSubscription(from: decoder))
		case "seen": self = .seen(try field(.ids))
		case "notifications": self = .notifications
		case "setNotifications": self = .setNotifications(try NoticeChoice(from: decoder))
		case "challenge": self = .challenge(try field(.purpose))
		case "unlock": self = .unlock(try field(.proof))
		case "lock": self = .lock
		case "setProtection": self = .setProtection(try NewProtection(from: decoder))
		default:
			guard let admin = try AdminTask(task, from: decoder) else { throw Problem.unknown }

			self = .admin(try server(), admin)
		}
	}
}

/// Why a question has no answer.
/// Why something was not done. A client has texts of its own for those that it can get.
public enum Problem: Error {
	case unknown, unreadable, tooLarge, tooMany, notPossible
	case tooManyServers, tooManyChats
	/// There can be no server there.
	case wrongAddress
	/// This gateway was closed.
	case turnedOff
	/// Only for phones, in English.
	case failed(String)

	/// The one that is stored is only for the address that it was given for.
	case needsPassword
	/// The bouncer doesn't allow the phone admin tasks.
	case adminOff
	/// It needs a proof first.
	case locked
	case wrongPIN(count: Int, pause: Int?)
	/// Nothing was tried.
	case pause(wrongCount: Int, seconds: Int)
	case proofRefused
}

extension ProblemBody {
	init(_ error: any Error) {
		switch error {
		case Problem.unknown: self.init(code: "unknown")
		case Problem.unreadable, is DecodingError: self.init(code: "failed", text: "The question can't be read.")
		case Problem.tooLarge: self.init(code: "tooLarge")
		case Problem.tooMany: self.init(code: "failed", text: "That is too much at once.")
		case Problem.notPossible, SessionError.notPossible: self.init(code: "notPossible")
		case Problem.tooManyServers: self.init(code: "failed", text: "There are too many servers already.")
		case Problem.tooManyChats: self.init(code: "failed", text: "There are too many private chats already.")
		case Problem.wrongAddress: self.init(code: "failed", text: "There can be no server at this address.")
		case Problem.turnedOff: self.init(code: "failed", text: "Mobile Access is turned off.")
		case Problem.failed(let reason), SessionError.failed(let reason): self.init(code: "failed", text: reason.clipped(to: Limits.word))
		case Problem.needsPassword: self.init(code: "needsPassword")
		case Problem.adminOff: self.init(code: "adminOff")
		case Problem.locked: self.init(code: "locked")
		case Problem.wrongPIN(let count, let pause): self.init(code: "wrongPIN", count: count, retryAfter: pause)
		case Problem.pause(let count, let seconds): self.init(code: "pause", count: count, retryAfter: seconds)
		case Problem.proofRefused: self.init(code: "proofRefused")
		case SessionError.notConnected: self.init(code: "notConnected")
		case SessionError.unanswered: self.init(code: "unanswered")
		case SessionError.personIsGone: self.init(code: "personIsGone")
		case SessionError.refused(let number, let reason, let retryAfter):
			self.init(code: "refused", text: reason.clipped(to: Limits.word), number: number, retryAfter: retryAfter)
		default: self.init(code: "failed", text: "Mobile Access could not do it. Its log says why.")
		}
	}
}

/// A message that a phone has sent on a line.
struct PhoneMessage: Decodable {
	private enum Key: String, CodingKey {
		case kind, epoch, number, id, body
	}

	var kind: String
	var epoch: String?
	/// Nothing if it can't be that of an event.
	var number: Int?
	var id: String?
	/// Only of an `ask`. What is wrong with it is an answer for the phone, and no reason to end the line.
	var question: Result<Question, any Error>?

	init(from decoder: any Decoder) throws {
		let message = try decoder.container(keyedBy: Key.self)

		kind = try message.decode(String.self, forKey: .kind)
		epoch = try message.decodeIfPresent(String.self, forKey: .epoch)
		number = (try? message.decodeIfPresent(Number.self, forKey: .number)).map { Int($0.value) }
		id = try message.decodeIfPresent(String.self, forKey: .id)

		if kind == "ask" {
			question = Result { try message.decode(Question.self, forKey: .body) }
		}
	}
}
