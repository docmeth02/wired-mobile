import Core
import Crypto
import Foundation
import Testing

@testable import Gateway

/// Private messages, which no server has any more.
struct MailTests {
	typealias Object = MadeUpPhone.Object

	private static let friend = Person.madeUp(5, "friend", isMember: true)

	private let world: World

	init() throws {
		world = try World()
	}

	private func wait(_ what: String, until isTrue: () async throws -> Bool) async throws {
		for _ in 0..<800 where try await !isTrue() { await Task.pause(for: .milliseconds(10)) }

		try #require(try await isTrue(), "\(what)")
	}

	/// What a phone gets that knows nothing yet.
	private func snapshot(for device: UUID, at gateway: Gateway) async throws -> Object {
		// Otherwise, a phone has to wait for so many.
		world.clock.pass(Limits.snapshotPause)

		let phone = try await MadeUpPhone(device, at: gateway)

		try await phone.use("another", 0)

		return try await phone.wait { $0["kind"] as? String == "snapshot" }["body"] as! Object
	}

	private func texts(for device: UUID, at gateway: Gateway) async throws -> [String] {
		(try await snapshot(for: device, at: gateway)["messages"] as! [Object]).map { $0["text"] as! String }
	}

	private func message(_ text: String, to phone: MadeUpPhone) async throws -> Object {
		try await phone.event("message") { ($0["message"] as? Object)?["text"] as? String == text }["message"] as! Object
	}

	@Test func eachPhoneGetsWhatItLacksAfterARestart() async throws {
		let first = try await world.pair("First"), second = try await world.pair("Second")
		let session = try await world.addServer(by: first).session
		var picture = PrivateMessage.madeUp("one", with: Self.friend)

		picture.pictures = [Picture(id: 9, format: "png", size: 3, name: "A", width: 1, height: 2), Picture(id: 10, format: nil, size: 3, name: "", width: 0, height: 0)]
		try await first.use()
		session.happen(.message(picture))

		let one = try await message("one", to: first)

		try await first.ask("stored", ["upTo": one["mail"]!])
		try await first.ask("readMessages", ["conversation": one["conversation"]!, "upTo": one["mail"]!])

		let third = try await world.pair("Third")

		session.happen(.message(.madeUp("two", with: Self.friend)))

		let two = try await message("two", to: first)

		await world.gateway.close()

		let gateway = try world.restart()

		#expect(try await texts(for: first.device, at: gateway) == ["two"])
		#expect(try await texts(for: second.device, at: gateway) == ["one", "two"])
		#expect(try await texts(for: third.device, at: gateway) == ["two"])

		let body = try await snapshot(for: second.device, at: gateway)

		// Nothing of it has changed, with its pictures and its time.
		#expect((body["messages"] as! [Object])[0] as NSDictionary == one as NSDictionary)
		#expect(body["readMessages"] as? [String: Int] == [one["conversation"] as! String: one["mail"] as! Int])
		#expect(await gateway.mailbox.last > two["mail"] as! Int)
	}

	@Test func nobodyHearsOfAMessageBeforeItIsStored() async throws {
		let phone = try await world.pair(), other = try await world.pair("Other")

		try await phone.use()

		let (server, session) = try await world.addServer(by: phone)
		let disk = DispatchSemaphore(value: 0)

		session.happen(.people([MadeUpSession.user, Self.friend]))
		await world.gateway.storage.queue.async { disk.wait() }
		session.happen(.message(.madeUp("one", with: Self.friend)))
		// Nothing else waits for the disk, not even what the sender asks next.
		try await phone.send(["kind": "ask", "id": "send", "body": ["do": "send", "server": server, "person": Self.friend.id.text, "text": "two"]])
		#expect(try await phone.ask("say", ["server": server, "text": "Hi"])["entry"] != nil)
		session.happen(.said([.madeUp(1, "in the chat")]))
		_ = try await phone.event("said")
		session.happen(.message(.madeUp("three", with: Self.friend)))
		await Task.pause(for: .milliseconds(200))
		#expect(!phone.messages.contains { ($0["body"] as? Object)?["event"] as? String == "message" || $0["id"] as? String == "send" })
		#expect(try await texts(for: other.device, at: world.gateway).isEmpty)
		#expect(try world.storedMailbox() == nil)
		disk.signal()
		_ = try await message("three", to: phone)
		_ = try await phone.wait { $0["id"] as? String == "send" }

		let events = phone.messages.compactMap { ($0["body"] as? Object)?["message"] as? Object }

		#expect(events.map { $0["text"] as? String } == ["one", "two", "three"])
		#expect(try world.storedMailbox()?.items.map(\.message.text) == ["one", "two", "three"])
	}

	/// What the window of a client shows and what a phone shows are the same messages.
	@Test func readingCountsOnBothSides() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let session = try await world.addServer(by: phone).session, conversation = UUID()

		session.happen(.messagesRead(UUID()))
		session.happen(.message(.madeUp("one", with: Self.friend, in: conversation)))

		let one = try await message("one", to: phone)

		session.happen(.messagesRead(conversation))

		let read = try await phone.event("messagesRead")

		#expect(read["conversation"] as? String == one["conversation"] as? String)
		#expect(read["upTo"] as? Int == one["mail"] as? Int)

		session.happen(.message(.madeUp("two", with: Self.friend, in: conversation)))
		session.happen(.message(.madeUp("three", with: Self.friend, in: conversation)))

		let two = try await message("two", to: phone), three = try await message("three", to: phone)

		// The window only knows whether all was read.
		try await phone.ask("readMessages", ["conversation": two["conversation"]!, "upTo": two["mail"]!])
		#expect(!session.calls.withLock(\.self).contains("read \(conversation)"))
		try await phone.ask("readMessages", ["conversation": two["conversation"]!, "upTo": three["mail"]!])
		#expect(session.calls.withLock(\.self).filter { $0 == "read \(conversation)" }.count == 1)
	}

	/// The user can read a message in the window before it is on the disk. Then no phone notifies of it.
	@Test func whatWasReadAtOnceIsNothingNew() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let (id, session) = try await world.addServer(by: phone), first = UUID(), second = UUID(), other = Person.madeUp(6, "other", isMember: true)

		try await phone.ask("subscribe", ["subscription": ["endpoint": "https://push.example/1", "auth": "BTBZMqHH6r4Tts7J_aSIgg",
			"p256dh": "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"], "key": Base64URL(P256.Signing.PrivateKey().rawRepresentation).text])

		let disk = DispatchSemaphore(value: 0)

		await world.gateway.storage.queue.async { disk.wait() }
		session.happen(.message(.madeUp("read", with: Self.friend, in: first)))
		session.happen(.messagesRead(first))
		session.happen(.message(.madeUp("unread", with: other, in: second)))
		session.happen(.said([.madeUp(1)]))
		_ = try await phone.event("said")
		// Nobody knows the message yet.
		#expect(!phone.messages.contains { ($0["body"] as? Object)?["event"] as? String == "messagesRead" })
		disk.signal()

		let read = try await message("read", to: phone)

		#expect(try await phone.event("messagesRead")["upTo"] as? Int == read["mail"] as? Int)
		_ = try await message("unread", to: phone)

		// There is only one item, that of the message which nobody has read.
		let server = UUID(uuidString: id)!, notices = await world.gateway.notices

		#expect(!notices.isUnread(1, at: .conversation(server, read["conversation"] as! String, .message)))
		#expect(notices.isUnread(1, at: .conversation(server, Conversations.withMember("other", on: server), .message)))
	}

	/// What the user has written is still on its way to the disk when they read the conversation.
	@Test func readingCountsForWhatWasThereBeforeAnOwnMessage() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let session = try await world.addServer(by: phone).session, conversation = UUID(), disk = DispatchSemaphore(value: 0)

		session.happen(.message(.madeUp("Hello", with: Self.friend, in: conversation)))

		let hello = try await message("Hello", to: phone)

		await world.gateway.storage.queue.async { disk.wait() }
		session.happen(.message(PrivateMessage(kind: .message, conversation: conversation, person: Self.friend, isOwn: true, date: .now, text: StyledText("Hi"), pictures: [])))
		session.happen(.messagesRead(conversation))
		session.happen(.said([.madeUp(1)]))
		_ = try await phone.event("said")
		disk.signal()

		let read = try await phone.event("messagesRead") { $0["conversation"] as? String == hello["conversation"] as? String }

		#expect(read["upTo"] as! Int > hello["mail"] as! Int)
	}

	/// The user of a client can choose that it doesn't connect again by itself.
	@Test func aLostServerCanWaitForTheUser() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let session = try await world.addServer(by: phone).session

		for (next, isTried) in [(Date.now, true), (nil, false)] {
			session.happen(.state(.lost(reason: "gone", nextTry: next)))

			_ = try await phone.event("server") {
				let state = ($0["server"] as? Object)?["state"] as? Object

				return state?["kind"] as? String == "lost" && (state?["nextTry"] != nil) == isTried
			}
			session.happen(.state(.connected(.madeUp([.history]))))
		}
	}

	@Test func theSenderHearsAlsoWhenTheServerIsRemoved() async throws {
		let phone = try await world.pair()
		let (server, session) = try await world.addServer(by: phone)
		let disk = DispatchSemaphore(value: 0)

		session.happen(.people([MadeUpSession.user, Self.friend]))
		await world.gateway.storage.queue.async { disk.wait() }
		try await phone.send(["kind": "ask", "id": "send", "body": ["do": "send", "server": server, "person": Self.friend.id.text, "text": "one"]])
		try await wait("it has come") { await world.gateway.mailbox.content(confirmed: [:]).items.count == 1 }
		try await phone.ask("removeServer", ["server": server])
		disk.signal()
		// It would otherwise wait for longer than this does.
		_ = try await phone.wait { $0["id"] as? String == "send" }
		#expect(!phone.messages.contains { ($0["body"] as? Object)?["event"] as? String == "message" })
	}

	@Test func aFullDiskHoldsUpNothing() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let session = try await world.addServer(by: phone).session
		// As good as a full disk: nothing can be written there.
		let obstacle = world.folder.appendingPathComponent("mailbox.sealed.new/x")

		try FileManager.default.createDirectory(at: obstacle, withIntermediateDirectories: true)

		for text in ["one", "two", "three"] {
			session.happen(.message(.madeUp(text, with: Self.friend)))
			_ = try await message(text, to: phone)
		}

		#expect(world.log.withLock { $0.count { $0.contains("can't be stored") } } == 1)
		#expect(try world.storedMailbox() == nil)
		try FileManager.default.removeItem(at: obstacle.deletingLastPathComponent())
		session.happen(.message(.madeUp("four", with: Self.friend)))
		_ = try await message("four", to: phone)
		#expect(try world.storedMailbox()?.items.count == 4)
		#expect(world.log.withLock { $0.last }?.contains("stored again") == true)
	}

	@Test func nothingStaysOfWhatWasRemoved() async throws {
		let first = try await world.pair("First"), second = try await world.pair("Second")

		try await first.use()

		let one = try await world.addServer(by: first), two = try await world.addServer(by: first)

		one.session.happen(.message(.madeUp("one", with: Self.friend)))
		_ = try await message("one", to: first)
		two.session.happen(.message(.madeUp("two", with: Self.friend)))

		let last = try await message("two", to: first)

		try await first.ask("removeServer", ["server": one.id])
		try await wait("its messages are gone") { try world.storedMailbox()?.items.map(\.message.text) == ["two"] }
		#expect(try world.storedMailbox()?.conversations.count == 1)
		try await first.ask("stored", ["upTo": last["mail"]!])
		#expect(await world.gateway.mailbox.messages(after: 0).count == 1)
		// Only this one has not had it.
		try await world.gateway.removePhone(second.device)
		try await wait("nobody waits for it") { try world.storedMailbox()?.items.isEmpty == true }
		#expect(try world.storedMailbox()?.confirmed.keys.map(\.self) == [first.device])
	}

	/// The server doesn't have it any more.
	@Test func whatComesRightBeforeTheEndIsKept() async throws {
		let phone = try await world.pair()
		let session = try await world.addServer(by: phone).session
		let texts = (1...20).map { "number \($0)" }

		await world.gateway.takeTimeToEnd()
		texts.forEach { session.happen(.message(.madeUp($0, with: Self.friend))) }
		await world.gateway.close()

		let gateway = try world.restart()

		#expect(try await self.texts(for: phone.device, at: gateway) == texts)
	}

	/// As after a crash before the mailbox was written.
	@Test func theStartRemovesWhatIsLeft() async throws {
		let first = try await world.pair("First"), second = try await world.pair("Second")

		try await first.use()

		let one = try await world.addServer(by: first), two = try await world.addServer(by: first)

		one.session.happen(.message(.madeUp("one", with: Self.friend)))
		_ = try await message("one", to: first)
		two.session.happen(.message(.madeUp("two", with: Self.friend)))
		_ = try await message("two", to: first)
		await world.gateway.close()

		let old = try #require(try world.storedMailbox())
		let storage = await world.gateway.storage
		let servers: [ServerAccount] = try #require(try storage.read(.servers)), devices: [Device] = try #require(try storage.read(.devices))
		let aged = Mailbox.Item(message: old.items[1].message, received: .now.addingTimeInterval(-Limits.messageAge - 60), bytes: 1)

		func start(_ content: Mailbox.Content, _ servers: [ServerAccount], _ devices: [Device]) async throws -> Mailbox.Content {
			try storage.write(content, as: .mailbox)
			try storage.write(servers, as: .servers)
			try storage.write(devices, as: .devices)

			let gateway = try world.restart()

			// Before any phone can come.
			#expect(await !gateway.mailbox.messages(after: 0).contains { $0.text == "one" && servers.count == 1 })
			await gateway.start()
			await gateway.delivery.work?.value

			let new = try #require(try world.storedMailbox())

			await gateway.close()

			return new
		}

		#expect(try await start(old, [servers[1]], devices).items.map(\.message.text) == ["two"])
		#expect(try await start(old, servers, [devices[0]]).confirmed.keys.map(\.self) == [first.device])

		var withAged = old

		withAged.items[1] = aged
		#expect(try await start(withAged, servers, devices).items.map(\.message.text) == ["one"])
		// Nothing is left out, so nothing is written.
		#expect(try await start(old, servers, devices).last == old.last)
		withExtendedLifetime(second) {}
	}

	/// Written by the first version that had it.
	@Test func theFirstVersionOfTheFileIsRead() throws {
		let server = "6F9619FF-8B86-D011-B42D-00C04FC964FF", phone = "7F9619FF-8B86-D011-B42D-00C04FC964FF"
		let content = try JSONDecoder().decode(Mailbox.Content.self, from: Data("""
			{"last": 5, "confirmed": ["\(phone)", 4], "conversations": {"a": {"server": "\(server)", "latest": 5, "read": 4}, "b": {"server": "\(server)", "latest": 3}},
			"items": [{"received": 820000000.5, "bytes": 400, "message": {"server": "\(server)", "id": "\(phone)", "mail": 5, "kind": "message", "conversation": "a",
			"person": {"id": "\(server)-7", "nick": "Friend", "login": "friend", "status": "", "isIdle": false, "isAdmin": false}, "isOwn": false, "date": 820000000,
			"text": "Hi", "pictures": [{"id": 9, "size": 3, "name": "", "width": 1, "height": 2}]}}]}
			""".utf8))

		#expect(content.items.first?.message.pictures == [Picture(id: 9, format: nil, size: 3, name: "", width: 1, height: 2)])
		#expect(content.confirmed == [UUID(uuidString: phone)!: 4])
		#expect(content.conversations["a"]?.read == 4)
	}

	@Test func nothingIsStoredWithoutAPhone() async throws {
		let phone = try await world.pair()
		let session = try await world.addServer(by: phone).session

		try await world.gateway.removePhone(phone.device)
		session.happen(.message(.madeUp("nobody", with: Self.friend)))
		session.happen(.said([.madeUp(1)]))
		try await wait("the line is there") { await world.gateway.handled == 1 }
		await world.gateway.close()
		#expect(try world.storedMailbox()?.items.isEmpty == true)

		let gateway = try world.restart()
		let secret = String(try await gateway.makeCode().link.split(separator: "~")[1])
		let device = try await gateway.pair(secret: secret, name: "New")

		#expect(try await texts(for: device.id, at: gateway).isEmpty)
	}

	@Test func aDamagedMailboxStopsTheStart() async throws {
		let phone = try await world.pair()
		let session = try await world.addServer(by: phone).session

		try await phone.use()
		session.happen(.message(.madeUp("one", with: Self.friend)))
		_ = try await message("one", to: phone)
		await world.gateway.close()

		let file = world.folder.appendingPathComponent("mailbox.sealed"), whole = try Data(contentsOf: file)

		for damaged in [Data(), whole.dropLast(), Data(whole.reversed())] {
			try damaged.write(to: file)
			#expect(throws: Storage.Failure.self) { try world.restart() }
			#expect(try Data(contentsOf: file) == damaged)
		}

		// From an older version.
		try FileManager.default.removeItem(at: file)
		#expect(try await texts(for: phone.device, at: world.restart()).isEmpty)
	}

	@Test func tooManyMessagesAreSaidOnce() async throws {
		let phone = try await world.pair()
		let session = try await world.addServer(by: phone).session
		let text = String(repeating: "private words ", count: 8_000)
		let few = Person.madeUp(6, "few", isMember: true)

		session.happen(.message(.madeUp("a single one", with: few)))

		for _ in 0..<40 { session.happen(.message(.madeUp(text, with: Self.friend))) }

		session.happen(.message(.madeUp("the last", with: Self.friend)))
		try await wait("all have come") { await world.gateway.mailbox.messages(after: 0).last?.text == "the last" }

		let kept = await world.gateway.mailbox.messages(after: 0)

		// Nobody drives out the messages of others.
		#expect(kept.first?.text == "a single one")
		#expect(kept.count > 20 && kept.count < 30)
		#expect(world.log.withLock { $0.count { $0.contains("had to go") } } == 1)
		#expect(!world.log.withLock { "\($0)" }.contains("private words"))

		let snapshot = try await snapshot(for: phone.device, at: world.gateway)

		#expect((snapshot["messages"] as? [Object])?.count == kept.count)
	}

	// MARK: Time

	private func body(_ mail: Int, on server: UUID) -> MessageBody {
		MessageBody(server: server, mail: mail, kind: .message, conversation: "a", person: PersonBody(Self.friend, conversation: "a"), isOwn: false, date: .now, text: "",
			style: nil, pictures: [])
	}

	@Test func numbersRiseWhenTheClockGoesBack() {
		let server = UUID(), now = Date.now
		var mailbox = Mailbox(now: now)
		let first = mailbox.nextNumber()

		_ = mailbox.keep(body(first, on: server), bytes: 1)

		let content = mailbox.content(confirmed: [:])

		for time in [now, now.addingTimeInterval(-1_000_000), Date(timeIntervalSince1970: 0)] {
			var next = Mailbox(content, servers: [server], now: time)

			#expect(next.nextNumber() > first)
			#expect(next.messages(after: 0).map(\.mail) == [first])
		}

		#expect(Mailbox(content, servers: [server], now: now.addingTimeInterval(60)).last > first + 1_000)
	}

	@Test func messagesGoAfterThirtyDays() {
		let server = UUID(), now = Date.now, day = 24.0 * 60 * 60
		var mailbox = Mailbox(now: now)

		_ = mailbox.keep(body(mailbox.nextNumber(), on: server), bytes: 1, now: now)
		_ = mailbox.keep(body(mailbox.nextNumber(), on: server), bytes: 1, now: now.addingTimeInterval(2 * day))

		// Also over a new start.
		var next = Mailbox(mailbox.content(confirmed: [:]), servers: [server], now: now.addingTimeInterval(29 * day))

		for (days, count) in [(29, 2), (31, 1), (33, 0)] {
			next.release(confirmed: [.init(messages: 0, chatLines: 0)], now: now.addingTimeInterval(Double(days) * day))
			#expect(next.messages(after: 0).count == count)
		}
	}
}
