import Core
import Foundation
import Testing

@testable import Gateway

/// Private chats, whose lines only the bouncer keeps.
struct ChatTests {
	typealias Object = MadeUpPhone.Object

	private static let friend = Person.madeUp(5, "friend", isMember: true), guest = Person.madeUp(6, "guest", isMember: false)

	private let world: World

	init() throws {
		world = try World()
	}

	private func wait(_ what: String, until isTrue: () async throws -> Bool) async throws {
		for _ in 0..<800 where try await !isTrue() { await Task.pause(for: .milliseconds(10)) }

		try #require(try await isTrue(), "\(what)")
	}

	private func snapshot(for device: UUID, at gateway: Gateway) async throws -> Object {
		// Otherwise, a phone has to wait for so many.
		world.clock.pass(Limits.snapshotPause)

		let phone = try await MadeUpPhone(device, at: gateway)

		try await phone.use("another", 0)

		return try await phone.wait { $0["kind"] as? String == "snapshot" }["body"] as! Object
	}

	/// Those that a phone gets which knows nothing yet: the texts, or the kinds of those without one.
	private func lines(for device: UUID, at gateway: Gateway) async throws -> [String] {
		Self.texts(of: try await snapshot(for: device, at: gateway)["chatLines"])
	}

	private static func texts(of lines: Any?) -> [String] {
		(lines as! [Object]).map { line in
			let text = line["text"] as! String

			return text.isEmpty ? line["kind"] as! String : text
		}
	}

	private func line(_ text: String, to phone: MadeUpPhone) async throws -> Object {
		try await phone.event("chatLine") { Self.texts(of: [$0["line"] as! Object]) == [text] }["line"] as! Object
	}

	private func hasEnded(_ phone: MadeUpPhone) async throws -> Object {
		try await phone.event("chat") { ($0["chat"] as! Object)["ended"] != nil }["chat"] as! Object
	}

	/// With a phone that has a chat with both others.
	private func begin(_ phone: MadeUpPhone) async throws -> (server: String, session: MadeUpSession, chat: UUID) {
		try await phone.use()

		let (server, session) = try await world.addServer(by: phone)

		session.happen(.people([MadeUpSession.user, Self.friend, Self.guest]))

		let chat = try #require(try await phone.ask("beginChat", ["server": server, "people": [Self.friend.id.text, Self.guest.id.text]])["chat"] as? String)

		_ = try await phone.event("chat")

		return (server, session, try #require(UUID(uuidString: chat)))
	}

	// MARK: What phones ask and hear

	@Test func aChatFromItsBeginningToItsEnd() async throws {
		let phone = try await world.pair()
		let (server, session, chat) = try await begin(phone)
		let body = try await phone.event("chat")["chat"] as! Object, people = body["people"] as! [Object]

		#expect(body["id"] as? String == chat.uuidString)
		#expect(body["server"] as? String == server)
		#expect(body["count"] as? Int == 3)
		#expect(people.map { $0["nick"] as? String } == ["Me", "Friend", "Guest"])
		#expect(people.map { $0["isOwn"] as? Bool } == [true, false, false])
		// By this, the app finds a member who has come again.
		#expect(people[1]["conversation"] as? String == Conversations.withMember("friend", on: UUID(uuidString: server)!))
		#expect(people[1]["login"] as? String == "friend")

		#expect(try await phone.ask("send", ["server": server, "chat": chat.uuidString, "text": "Hi"]).isEmpty)
		#expect(try world.storedMailbox()?.chatLines?.map(\.message.text) == ["Hi"], "stored before the answer")
		try await phone.ask("send", ["server": server, "chat": chat.uuidString, "text": "waves", "isAction": true])

		let own = try await line("waves", to: phone)

		#expect(own["isOwn"] as? Bool == true)
		#expect(own["kind"] as? String == "action")
		#expect(own["conversation"] as? String == chat.uuidString)

		session.happen(.message(.line(by: Self.guest, in: chat, kind: .left)))
		session.happen(.chat(PrivateChat(id: chat, people: [MadeUpSession.user, Self.friend])))
		#expect(try await (line("left", to: phone)["person"] as? Object)?["nick"] as? String == "Guest")

		let smaller = try await phone.event("chat") { ($0["chat"] as! Object)["count"] as? Int == 2 }["chat"] as! Object

		#expect(smaller["begun"] as? Double == body["begun"] as? Double, "it is still the same chat")

		// The same once more is nothing new, not even when somebody is only idle.
		let count = phone.messages.count
		var idle = Self.friend

		idle.isIdle = true
		session.happen(.chat(PrivateChat(id: chat, people: [MadeUpSession.user, idle])))
		session.happen(.said([.madeUp(1)]))
		_ = try await phone.event("said")
		#expect(!phone.messages.dropFirst(count).contains { ($0["body"] as? Object)?["event"] as? String == "chat" })

		try await phone.ask("invite", ["server": server, "chat": chat.uuidString, "people": [Self.guest.id.text]])
		try await phone.ask("leaveChat", ["server": server, "chat": chat.uuidString])
		#expect(session.calls.withLock { $0.suffix(2) } == ["invite [6] to \(chat)", "leave \(chat)"])

		let ended = try await hasEnded(phone)

		#expect((ended["ended"] as? Object)?["reason"] as? String == "left")
		#expect((ended["people"] as? [Object])?.map { $0["nick"] as? String } == ["Me", "Friend"])

		let last = try await line("ended", to: phone)

		#expect(last["reason"] as? String == "left")
		#expect(last["person"] == nil)
	}

	@Test func invitationsComeAndGo() async throws {
		let phone = try await world.pair(), other = try await world.pair("Other")

		try await phone.use()

		let (server, session) = try await world.addServer(by: phone)
		let invitations = [Self.friend, Self.guest].map { Invitation(id: UUID(), person: $0) }

		func present() async throws -> [String] {
			let servers = try await snapshot(for: other.device, at: world.gateway)["servers"] as! [Object]

			return (servers[0]["invitations"] as? [Object] ?? []).map { ($0["person"] as! Object)["nick"] as! String }
		}

		session.happen(.invitations(invitations))

		let told = try await phone.event("invitations")["invitations"] as! [Object]

		#expect(told.map { $0["id"] as? String } == invitations.map(\.id.uuidString))
		// The time stays when another one comes or goes.
		session.happen(.invitations([invitations[1]]))
		session.happen(.invitations(invitations.reversed()))

		let later = try await phone.event("invitations") { ($0["invitations"] as! [Object]).last?["id"] as? String == invitations[0].id.uuidString }["invitations"] as! [Object]

		#expect(later[0]["date"] as? Double == told[1]["date"] as? Double)
		#expect(later[1]["date"] as? Double != told[0]["date"] as? Double)
		session.happen(.invitations(invitations))
		try await wait("both are there in order") { try await present() == ["Friend", "Guest"] }
		try await phone.ask("declineInvitation", ["server": server, "invitation": invitations[0].id.uuidString])
		_ = try await phone.event("invitations") { ($0["invitations"] as! [Object]).isEmpty }
		#expect(try await present().isEmpty)

		session.happen(.invitations([invitations[1]]))
		try await phone.ask("joinChat", ["server": server, "invitation": invitations[1].id.uuidString])
		// The chat has the name of the invitation.
		_ = try await phone.event("chat") { ($0["chat"] as! Object)["id"] as? String == invitations[1].id.uuidString }

		session.happen(.invitations([invitations[0]]))
		try await wait("it has come") { try await present() == ["Friend"] }
		session.happen(.state(.lost(reason: "", nextTry: .now)))
		_ = try await hasEnded(phone)
		#expect(try await present().isEmpty)
	}

	@Test func whatCanNotBeAsked() async throws {
		let phone = try await world.pair()
		let (server, session, chat) = try await begin(phone)
		let calls = session.calls.withLock(\.count)
		let many = Array(repeating: Self.friend.id.text, count: Limits.peopleInChat + 1)

		#expect(try await phone.ask("beginChat", ["server": server, "people": many])["code"] as? String == "failed")
		#expect(try await phone.ask("invite", ["server": server, "chat": chat.uuidString, "people": ["nobody"]])["code"] as? String == "failed")
		#expect(session.calls.withLock(\.count) == calls)
		session.failure.withLock { $0 = .notPossible }
		#expect(try await phone.ask("send", ["server": server, "chat": UUID().uuidString, "text": "x"])["code"] as? String == "notPossible")
		session.failure.withLock { $0 = nil }

		for _ in 1..<Limits.chats { try await phone.ask("beginChat", ["server": server, "people": [Self.friend.id.text]]) }

		try await wait("all are open") { await world.gateway.mailbox.openChats().count == Limits.chats }
		#expect(try await phone.ask("beginChat", ["server": server, "people": [Self.friend.id.text]])["code"] as? String == "failed")
		#expect(try await phone.ask("joinChat", ["server": server, "invitation": UUID().uuidString])["code"] as? String == "failed")

		// A server can open more by itself. Nothing of these is kept or told.
		let other = UUID()

		session.happen(.chat(PrivateChat(id: other, people: [MadeUpSession.user, Self.friend])))
		session.happen(.message(.line("in one too many", by: Self.friend, in: other)))
		session.happen(.message(.line("in the first", by: Self.friend, in: chat)))
		#expect(try await line("in the first", to: phone)["conversation"] as? String == chat.uuidString)
		#expect(await world.gateway.mailbox.chat(named: other.uuidString) == nil)
		#expect(await !world.gateway.mailbox.messages(after: 0).contains { $0.text == "in one too many" })
	}

	// MARK: What is kept

	@Test func eachPhoneGetsTheLinesThatItLacksAfterARestart() async throws {
		let first = try await world.pair("First"), second = try await world.pair("Second")
		let (_, session, chat) = try await begin(first)

		session.happen(.message(.line("one", by: Self.friend, in: chat)))

		let one = try await line("one", to: first)

		try await first.ask("stored", ["upTo": one["mail"]!, "withChats": true])
		try await first.ask("readMessages", ["conversation": chat.uuidString, "upTo": one["mail"]!])
		session.happen(.message(.line("two", by: Self.friend, in: chat)))
		_ = try await line("two", to: first)
		await world.gateway.close()

		let gateway = try world.restart()

		await gateway.start()
		try await wait("the end is told") { await gateway.delivery.work == nil }
		#expect(try await lines(for: first.device, at: gateway) == ["two", "ended"])
		#expect(try await lines(for: second.device, at: gateway) == ["one", "two", "ended"])

		let body = try await snapshot(for: second.device, at: gateway), chats = body["chats"] as! [Object]

		#expect((body["chatLines"] as! [Object])[0] as NSDictionary == one as NSDictionary)
		#expect(body["readMessages"] as? [String: Int] == [chat.uuidString: one["mail"] as! Int])
		#expect((body["messages"] as! [Object]).isEmpty)
		#expect(chats.map { $0["id"] as? String } == [chat.uuidString])
		#expect((chats[0]["ended"] as? Object)?["reason"] as? String == "restarted")
		#expect((chats[0]["people"] as? [Object])?.count == 3)
		// For a new phone, there is nothing of it.
		let secret = String(try await gateway.makeCode().link.split(separator: "~")[1])
		let new = try await snapshot(for: gateway.pair(secret: secret, name: "New").id, at: gateway)

		#expect((new["chats"] as! [Object]).isEmpty && (new["chatLines"] as! [Object]).isEmpty)

		// When all have everything, nothing of it stays.
		for device in [first.device, second.device] {
			let phone = try await MadeUpPhone(device, at: gateway)

			try await phone.ask("stored", ["upTo": (body["chatLines"] as! [Object]).last!["mail"]!, "withChats": true])
		}

		let empty = try await snapshot(for: second.device, at: gateway)

		#expect((empty["chats"] as! [Object]).isEmpty && (empty["chatLines"] as! [Object]).isEmpty)
	}

	/// As after a crash, when nobody could end the chats.
	@Test func aCrashEndsAllChatsOnce() async throws {
		let phone = try await world.pair()
		let (_, session, chat) = try await begin(phone)

		session.happen(.message(.line("one", by: Self.friend, in: chat)))
		_ = try await line("one", to: phone)
		#expect(try world.storedMailbox()?.chats?[chat]?.body.ended == nil)

		for _ in 0..<2 {
			let gateway = try world.restart()

			await gateway.start()
			await gateway.delivery.work?.value
			#expect(try await lines(for: phone.device, at: gateway) == ["one", "ended"])
			#expect(try world.storedMailbox()?.chats?[chat]?.body.ended?.reason == .restarted)
		}
	}

	@Test func theConnectionEndsAllChatsOfItsServer() async throws {
		let phone = try await world.pair()
		let (server, session, chat) = try await begin(phone)
		let other = try await world.addServer(by: phone)

		_ = other.session
		session.happen(.state(.lost(reason: "gone", nextTry: .now)))

		let ended = try await hasEnded(phone)

		#expect(ended["id"] as? String == chat.uuidString)
		#expect((ended["ended"] as? Object)?["reason"] as? String == "lost")
		// It doesn't come back, whatever is still said about it.
		session.happen(.chat(PrivateChat(id: chat, people: [MadeUpSession.user])))
		session.happen(.state(.connected(.madeUp([]))))
		try await wait("it is there again") { await world.gateway.isConnected(to: server) }
		#expect(await world.gateway.mailbox.openChats().isEmpty)

		let next = UUID()

		session.happen(.chat(PrivateChat(id: next, people: [MadeUpSession.user])))
		try await wait("the next one is there") { await world.gateway.mailbox.openChats() == [next] }
		// The user wants no connection.
		try await phone.ask("disconnect", ["server": server])
		_ = try await phone.event("chat") { ($0["chat"] as! Object)["id"] as? String == next.uuidString && ($0["chat"] as! Object)["ended"] != nil }
		try await phone.ask("removeServer", ["server": server])
		try await wait("nothing stays of it") { try world.storedMailbox()?.chats?.isEmpty == true && world.storedMailbox()?.chatLines?.isEmpty == true }
	}

	// MARK: Older apps and files

	/// It confirms messages, but has never heard of the lines.
	@Test func anOldAppLosesNothing() async throws {
		let phone = try await world.pair()
		let (_, session, chat) = try await begin(phone)

		session.happen(.message(.line("in the chat", by: Self.friend, in: chat)))
		session.happen(.message(.madeUp("to me", with: Self.friend)))

		let last = try await phone.event("message")["message"] as! Object

		#expect(last["text"] as? String == "to me")
		try await phone.ask("stored", ["upTo": last["mail"]!])

		var body = try await snapshot(for: phone.device, at: world.gateway)

		#expect((body["messages"] as! [Object]).isEmpty)
		#expect(Self.texts(of: body["chatLines"]) == ["in the chat"])
		// Now the app is a new one, for which the same number says more.
		try await phone.ask("stored", ["upTo": last["mail"]!, "withChats": true])
		body = try await snapshot(for: phone.device, at: world.gateway)
		#expect((body["chatLines"] as! [Object]).isEmpty)
		#expect((body["chats"] as! [Object]).count == 1, "it is still open")
	}

	@Test func olderVersionsCanReadTheFile() async throws {
		/// What the version before private chats has read of it.
		struct Old: Decodable {
			struct Item: Decodable {
				struct Message: Decodable {
					enum Kind: String, Decodable { case message, broadcast, page }

					var kind: Kind
					var person: PersonBody
				}

				var message: Message
			}

			var last: Int
			var items: [Item]
			var conversations: [String: Mailbox.Conversation]
			var confirmed: [UUID: Int]
		}

		let phone = try await world.pair()
		let (_, session, chat) = try await begin(phone)

		session.happen(.message(.line("in the chat", by: Self.friend, in: chat)))
		session.happen(.message(.madeUp("to me", with: Self.friend)))
		_ = try await phone.event("message")
		await world.gateway.close()

		let old: Old = try #require(try await world.gateway.storage.read(.mailbox))

		#expect(old.items.count == 1)
		#expect(old.confirmed.count == 1)
	}

	@Test func theFileOfAnOlderVersionIsRead() async throws {
		let phone = try await world.pair()
		let (server, _, _) = try await begin(phone)

		await world.gateway.close()

		let content = try JSONDecoder().decode(Mailbox.Content.self, from: Data("""
			{"last": 5, "confirmed": ["\(phone.device)", 4], "conversations": {"a": {"server": "\(server)", "latest": 5, "read": 4}},
			"items": [{"received": \(Date.now.timeIntervalSinceReferenceDate), "bytes": 400, "message": {"server": "\(server)", "id": "\(UUID())", "mail": 5, "kind": "message",
			"conversation": "a", "person": {"id": "\(server)-7", "nick": "Friend", "login": "friend", "status": "", "isIdle": false, "isAdmin": false}, "isOwn": false,
			"date": 820000000, "text": "Hi", "pictures": []}}]}
			""".utf8))

		try await world.gateway.storage.write(content, as: .mailbox)

		let body = try await snapshot(for: phone.device, at: world.restart())

		#expect(Self.texts(of: body["messages"]) == ["Hi"])
		#expect(body["readMessages"] as? [String: Int] == ["a": 4])
		#expect((body["chats"] as! [Object]).isEmpty && (body["chatLines"] as! [Object]).isEmpty)
	}

	// MARK: Limits

	@Test func allChatsFitIntoTheRoomForMessages() throws {
		let server = UUID(), text = String(repeating: "\u{1}", count: 100_000), now = Date.now
		var state = ServerState(server: server, marker: Marker()), mailbox = Mailbox(now: now)
		let account = ServerAccount(address: "", login: "", password: "", nick: "", status: "")
		let people = [MadeUpSession.user] + (10..<200).map { Person.madeUp($0, text, isMember: true) }

		_ = state.take(.state(.connected(.madeUp([]))), account: account)

		func line(_ chat: UUID, _ size: Int) throws -> Bool {
			let body = MessageBody(server: server, mail: mailbox.nextNumber(), kind: .said, conversation: Conversations.inChat(chat), person: nil, isOwn: false, date: now,
				text: String(repeating: "x", count: size), pictures: [])

			return mailbox.keep(body, bytes: try Coding.encode(body).count)
		}

		let chats = (0..<Limits.chats).map { _ in UUID() }

		for chat in chats {
			// The user comes last, but is still named.
			let body = state.body(of: PrivateChat(id: chat, people: people.reversed()))

			#expect(body.people.count == Limits.peopleInChat && body.count == people.count && body.people[0].isOwn)
			#expect(try mailbox.setChat(body)?.isTooMuch == false)
			#expect(try !line(chat, 1))
		}

		var isTooMuch = false

		for _ in 0..<40 { isTooMuch = try line(chats[0], 100_000) || isTooMuch }

		#expect(isTooMuch)
		mailbox.noteTold(mailbox.last)

		let kept = mailbox.chatLines(after: 0), commas = 10_000

		// Only the one with the most has lost something.
		#expect(Set(kept.map(\.conversation)).count == Limits.chats)
		#expect(kept.count > Limits.chats + 10)
		#expect(try Coding.encode(SnapshotBody(servers: [], messages: [], chats: mailbox.chats(after: 0), chatLines: kept, readMessages: [:],
			admin: .off)).count < Limits.messageBytes + commas)
	}

	@Test func aChatMakesRoomForItself() throws {
		let server = UUID(), now = Date.now
		var mailbox = Mailbox(now: now), isTooMuch = false

		while !isTooMuch {
			let body = MessageBody(server: server, mail: mailbox.nextNumber(), kind: .message, conversation: Conversations.of(.broadcast, on: server), person: nil, isOwn: false,
				date: now, text: String(repeating: "x", count: 10_000), pictures: [])

			isTooMuch = mailbox.keep(body, bytes: try Coding.encode(body).count)
		}

		mailbox.noteTold(mailbox.last)

		let count = mailbox.messages(after: 0).count, people = (1...UInt32(Limits.peopleInChat)).map { Person.madeUp($0, "Somebody", isMember: true) }
		let state = ServerState(server: server, marker: Marker()), chats = try (0..<Limits.chats).map { _ in try mailbox.setChat(state.body(of: PrivateChat(id: UUID(), people: people))) }

		#expect(chats.contains { $0?.isTooMuch == true })
		#expect(mailbox.openChats().count == Limits.chats)
		// A server could open more and more.
		#expect(try mailbox.setChat(state.body(of: PrivateChat(id: UUID(), people: people))) == nil)
		#expect(mailbox.openChats().count == Limits.chats)
		#expect(mailbox.messages(after: 0).count < count)
		#expect(try Coding.encode(SnapshotBody(servers: [], messages: mailbox.messages(after: 0), chats: mailbox.chats(after: 0), chatLines: [],
			readMessages: [:], admin: .off)).count < Limits.messageBytes + 10_000)
	}
}
