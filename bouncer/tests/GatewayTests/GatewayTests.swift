import Core
import Crypto
import Foundation
import Testing

@testable import Gateway

/// The whole, between made up servers and phones.
struct GatewayTests {
	typealias Object = MadeUpPhone.Object

	private let world: World

	init() throws {
		world = try World()
	}

	private func wait(_ what: String, until isTrue: () async -> Bool) async throws {
		for _ in 0..<500 where await !isTrue() { await Task.pause(for: .milliseconds(10)) }

		try #require(await isTrue(), "\(what)")
	}

	// MARK: Pairing

	@Test func codeLetsInOnePhone() async throws {
		let secret = String(try await world.gateway.makeCode().link.split(separator: "~")[1])

		await #expect(throws: Refusal.wrongCode) { try await world.gateway.pair(secret: "WRONG", name: "") }
		_ = try await world.gateway.pair(secret: secret.lowercased(), name: "First")
		await #expect(throws: Refusal.spentCode) { try await world.gateway.pair(secret: secret, name: "Second") }
	}

	@Test func strangersCantSpendTheCode() async throws {
		let secret = String(try await world.gateway.makeCode().link.split(separator: "~")[1])

		for _ in 0..<1_000 { await #expect(throws: Refusal.wrongCode) { try await world.gateway.pair(secret: "WRONG", name: "") } }

		#expect(await world.gateway.hasCode)
		_ = try await world.gateway.pair(secret: secret, name: "")
		#expect(await !world.gateway.hasCode)

		var code = PairingCode()

		for _ in 0..<10_000 { #expect(code.check("WRONG") == .wrong) }

		#expect(code.check(code.secret) == .spent)
	}

	@Test func theSameAttemptGetsTheSameAnswer() async throws {
		let secret = String(try await world.gateway.makeCode().link.split(separator: "~")[1])
		let attempt = Base64URL(randomBytes(16)).text, other = Base64URL(randomBytes(16)).text

		func pair(_ attempt: String?) async throws -> Object {
			var body: Object = ["kind": "pair", "secret": secret, "name": "Phone"]

			body["attempt"] = attempt

			return try await world.request(body)
		}

		#expect(try await pair("AAAA")["refusal"] as? String == "failed")
		#expect(try await pair("?")["refusal"] as? String == "unknown")

		let first = try await pair(attempt)

		#expect(first["token"] != nil)
		// Also when there is a code for the next phone.
		_ = try await world.gateway.makeCode()

		let second = try await pair(attempt)

		#expect(second["token"] as? String == first["token"] as? String)
		#expect(second["pass"] as? String == first["pass"] as? String)
		#expect(try await pair(other)["refusal"] as? String == "wrongCode")
		#expect(try await pair(nil)["refusal"] as? String == "wrongCode")
		#expect(await world.gateway.devices.count == 1)
		// A phone that was removed doesn't come back by this.
		try await world.gateway.removePhone(world.gateway.devices[0].id)
		#expect(try await pair(attempt)["refusal"] as? String == "wrongCode")
	}

	@Test func aPhoneMakesOnlySomeConnectionsAtOnce() async throws {
		let phone = try await world.pair()
		let token = await world.gateway.devices[0].token.text
		let places = Places(), gone = Locked(0)
		let (ends, end) = AsyncStream<Void>.makeStream()

		await world.gateway.openWebRTC(server: "stun:stun.example", places: places) { _, phone in
			for await _ in ends {}

			_ = places.take(for: phone) { gone.withLock { $0 += 1 } }

			return "an answer"
		}

		func connect() async throws -> Object { try await world.request(["kind": "connect", "token": token, "offer": "an offer"]) }

		async let first = connect(), second = connect()

		try await wait("both are being made") { await world.gateway.connecting[phone.device] == 2 }
		#expect(try await connect()["refusal"] as? String == "failed")
		// It is removed before they have a place.
		try await world.gateway.removePhone(phone.device)
		end.finish()
		#expect(try await [first, second].map { $0["refusal"] as? String } == ["unknownDevice", "unknownDevice"])
		#expect(gone.withLock(\.self) == 2)
		#expect(await world.gateway.connecting.isEmpty)
	}

	/// Otherwise it would be back after a crash, while the user believes that it is gone.
	@Test func removingAPhoneAgainIsHonestIfItCouldNotBeStored() async throws {
		let phone = try await world.pair(), other = try await world.pair()
		let obstacle = world.folder.appendingPathComponent("devices.sealed.new")

		try FileManager.default.createDirectory(at: obstacle, withIntermediateDirectories: false)
		await #expect(throws: (any Error).self) { try await world.gateway.removePhone(phone.device) }
		// It is locked out all the same.
		#expect(await world.gateway.pairedPhones.map(\.id) == [other.device])
		#expect(try world.storedDevices().count == 2)
		await #expect(throws: (any Error).self) { try await world.gateway.removePhone(phone.device) }
		#expect(try world.storedDevices().count == 2)
		#expect(await Array(world.gateway.unstoredRemovals.keys) == [phone.device])
		try FileManager.default.removeItem(at: obstacle)
		#expect(try await world.gateway.removePhone(phone.device))
		#expect(try world.storedDevices().map(\.id) == [other.device])
		#expect(await world.gateway.unstoredRemovals.isEmpty)
		#expect(try await !world.gateway.removePhone(phone.device))
	}

	@Test func relayHearsOfAPhoneBeforeTheAnswer() async throws {
		let passes = Locked<[[String]]>([])

		await world.gateway.openRelay { new in passes.withLock { $0.append(new) } }
		#expect(passes.withLock(\.self) == [[]])

		let phone = try await world.pair()

		#expect(passes.withLock { $0.last?.count } == 1)
		try await world.gateway.removePhone(phone.device)
		try await wait("the pass is gone") { passes.withLock { $0.last?.isEmpty == true } }
		try await wait("the line ends") { phone.hasEnded }
	}

	@Test func pairingAndNameSurviveARestart() async throws {
		let phone = try await world.pair()
		let id = try await world.addServer(by: phone).id
		let epoch = try await phone.wait { $0["kind"] as? String == "welcome" }["epoch"] as! String

		try await phone.ask("rename", ["name": "At home"])
		await world.gateway.close()

		let gateway = try world.restart()

		await gateway.start()

		let again = try await MadeUpPhone(phone.device, at: gateway)

		try await again.use(epoch, 3)

		let welcome = try await again.wait { $0["kind"] as? String == "welcome" }
		let snapshot = try await again.wait { $0["kind"] as? String == "snapshot" }["body"] as! Object

		#expect(welcome["epoch"] as? String != epoch)
		#expect((welcome["bouncer"] as? Object)?["name"] as? String == "At home")
		#expect((snapshot["servers"] as? [Object])?.first?["id"] as? String == id)
		#expect((snapshot["servers"] as? [Object])?.first?["name"] as? String == "Made Up")
	}

	@Test func removedPhoneIsLockedOut() async throws {
		let (first, second) = (try await world.pair("First"), try await world.pair("Second"))

		#expect((try await first.ask("devices")["devices"] as? [Object])?.map { $0["isThis"] as? Bool } == [true, false])
		#expect(try await first.ask("removeDevice", ["id": second.device.uuidString]).isEmpty)
		try await wait("its line ends") { second.hasEnded }
		#expect(try await world.gateway.open(Line(device: second.device), versions: [1]) == false)
		// One that removes itself still hears that it has worked.
		#expect(try await first.ask("removeDevice", ["id": first.device.uuidString]).isEmpty)
		#expect(await !world.gateway.hasPhones)
	}

	@Test func removedPhoneGetsNoAnswerAnyMore() async throws {
		let phone = try await world.pair(), (server, session) = try await world.addServer(by: phone)

		session.delay.withLock { $0 = .milliseconds(100) }
		try await phone.send(["kind": "ask", "id": "late", "body": ["do": "say", "server": server, "text": "Hello"]])
		try await wait("it is on its way") { session.begun.withLock(\.self).contains("say Hello") }
		try await world.gateway.removePhone(phone.device)
		try await wait("the server has it") { session.calls.withLock(\.self).contains("say Hello") }
		try await wait("its line ends") { phone.hasEnded }
		#expect(!phone.messages.contains { $0["id"] as? String == "late" })
	}

	// MARK: Lines

	@Test func otherVersionsAreToldWhichThereAre() async throws {
		let phone = try await world.pair()

		try await phone.open(versions: [7, 8])

		let welcome = try await phone.wait { $0["versions"] != nil }

		#expect(welcome["versions"] as? [Int] == [1])
		#expect(welcome["epoch"] == nil)
		try await wait("the line ends") { phone.hasEnded }
	}

	@Test func eventsHaveNoGapsOverChangingLines() async throws {
		let phone = try await world.pair()
		let epoch = try await phone.wait { $0["kind"] as? String == "welcome" }["epoch"] as! String

		try await phone.use()

		let session = try await world.addServer(by: phone).session
		var last = 0

		for round in 1...20 {
			for number in 0..<10 { session.happen(.said([.madeUp(EntryID(round * 100 + number), "\(round) \(number)")])) }

			try await phone.open()
			last = phone.messages.compactMap { $0["number"] as? Int }.max()!
			try await phone.use(epoch, last)
		}

		_ = try await phone.event("said") { ($0["entries"] as? [Object])?.first?["text"] as? String == "20 9" }

		let numbers = phone.messages.filter { $0["kind"] as? String == "event" }.map { $0["number"] as! Int }

		// The snapshot has everything up to the pairing, which was the first event.
		#expect(Set(numbers) == Set(2...numbers.max()!))
		#expect(phone.messages.count { $0["kind"] as? String == "snapshot" } == 1)
	}

	@Test func aPingWithANumberMovesTheUse() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let session = try await world.addServer(by: phone).session
		let old = phone.line

		try await phone.open()
		session.happen(.problem("one"))
		_ = try await phone.event("problem")

		let epoch = try await phone.wait { $0["kind"] as? String == "welcome" }["epoch"] as! String
		let number = phone.messages.compactMap { $0["number"] as? Int }.max()!

		try await phone.use(epoch, number)
		// An older line gets nothing by a ping without a number.
		try await world.gateway.receive(Data(#"{"kind":"ping"}"#.utf8), by: old)
		session.happen(.problem("two"))
		_ = try await phone.event("problem") { $0["text"] as? String == "two" }
		#expect(phone.messages.contains { $0["kind"] as? String == "pong" })
	}

	@Test(arguments: [
		"", "null", "[]", "{", #"{"kind": 5}"#, #"{"kind": "use", "epoch": 5}"#, String(repeating: "[", count: 100_000), #"{"kind": "ask", "id": ["#,
	])
	func unreadableMessagesEndOnlyTheLine(message: String) async throws {
		let phone = try await world.pair()

		await #expect(throws: Line.Failure.self) { try await world.gateway.receive(Data(message.utf8), by: phone.line) }
		#expect((try await phone.ask("devices")["devices"] as? [Object])?.count == 1)
	}

	@Test func strangeQuestionsGetAnError() async throws {
		let phone = try await world.pair()
		let server = try await world.addServer(by: phone).id

		for number in [Int64.max, .min, -1] as [Int64] {
			#expect(try await phone.ask("history", ["server": server, "before": number])["code"] as? String == "failed")
			#expect(try await phone.ask("history", ["server": server, "limit": number])["code"] as? String == "failed")
			#expect(try await phone.ask("picture", ["server": server, "id": 1, "offset": number])["code"] as? String == "failed")
			#expect(try await phone.ask("say", ["server": server, "text": "", "answering": number])["code"] as? String == "failed")
			#expect(try await phone.ask("say", ["server": server, "text": "", "pictures": [number]])["code"] as? String == "failed")
			#expect(try await phone.ask("read", ["server": server, "place": "chat", "upTo": number])["code"] as? String == "failed")
			try await phone.send(["kind": "use", "epoch": "", "number": number])
			try await phone.send(["kind": "ping", "number": number])
		}

		#expect(try await phone.ask("history", ["server": server, "limit": 0])["entries"] != nil)
		#expect(try await phone.ask("dance")["code"] as? String == "unknown")
		#expect(try await phone.ask("connect", ["server": UUID().uuidString])["code"] as? String == "notPossible")
		#expect(try await phone.ask("connect", ["server": 5])["code"] as? String == "failed")
		#expect(try await phone.ask("addServer", ["address": "wrong"])["code"] as? String == "failed")
		#expect(try await phone.ask("say", ["server": server, "text": String(repeating: "a", count: Limits.text + 1)])["code"] as? String == "tooLarge")
		#expect(try await phone.ask("subscribe", ["subscription": ["endpoint": "http://push.example", "p256dh": "", "auth": ""], "key": ""])["code"] as? String == "failed")
	}

	@Test func nobodyIsWithoutAName() async throws {
		let phone = try await world.pair()

		for (login, nick) in [("me", ""), ("me", " Mine "), ("", "")] {
			try await phone.ask("addServer", ["address": "server.example", "login": login, "password": "", "nick": nick])
		}

		#expect(await world.gateway.nicks == ["me", "Mine", "Guest"])
	}

	// MARK: Questions

	@Test func aRepeatedQuestionIsDoneOnce() async throws {
		let phone = try await world.pair()
		let (server, session) = try await world.addServer(by: phone)
		let question: Object = ["kind": "ask", "id": "one", "body": ["do": "say", "server": server, "text": "Once"]]

		session.delay.withLock { $0 = .milliseconds(200) }
		try await phone.send(question)
		// The way is lost, and the phone asks again on the next one while the first is still being worked on.
		await world.gateway.leave(phone.line)
		try await phone.open()
		try await phone.send(question)
		_ = try await phone.wait { $0["id"] as? String == "one" }
		// And once more, when it is done.
		#expect(try await phone.ask("say", ["server": server, "text": "Once"], id: "one")["entry"] as? Int == 1_000)
		#expect(session.calls.withLock { $0.count { $0 == "say Once" } } == 1)
		#expect(phone.messages.count { $0["id"] as? String == "one" } == 2)
	}

	@Test func errorsAreRememberedAsWell() async throws {
		let phone = try await world.pair()
		let (server, session) = try await world.addServer(by: phone)

		session.failure.withLock { $0 = .refused(code: 516, reason: "No", retryAfter: 3) }

		for _ in 0..<2 {
			let error = try await phone.ask("say", ["server": server, "text": "A"], id: "same")

			#expect(error["code"] as? String == "refused")
			#expect(error["number"] as? Int == 516)
			#expect(error["retryAfter"] as? Int == 3)
			session.failure.withLock { $0 = nil }
		}

		#expect(session.calls.withLock { $0.count { $0 == "say A" } } == 1)
	}

	@Test func whatIsSaidStaysInOrder() async throws {
		let phone = try await world.pair()
		let (server, session) = try await world.addServer(by: phone)

		for number in 0..<30 { try await phone.send(["kind": "ask", "id": "\(number)", "body": ["do": "say", "server": server, "text": "\(number)"]]) }

		_ = try await phone.wait { $0["id"] as? String == "29" }
		#expect(session.calls.withLock { $0.filter { $0.hasPrefix("say") } } == (0..<30).map { "say \($0)" })
	}

	@Test func tooManyQuestionsAreRefused() async throws {
		let phone = try await world.pair()
		let (server, session) = try await world.addServer(by: phone)

		session.delay.withLock { $0 = .milliseconds(20) }

		for number in 0...Limits.questions { try await phone.send(["kind": "ask", "id": "\(number)", "body": ["do": "say", "server": server, "text": "a"]]) }

		let last = try await phone.wait { $0["id"] as? String == "\(Limits.questions)" }

		#expect((last["error"] as? Object)?["code"] as? String == "failed")
		_ = try await phone.wait { $0["id"] as? String == "\(Limits.questions - 1)" }
		// It was not remembered, so it can be asked again.
		#expect(try await phone.ask("say", ["server": server, "text": "a"], id: "\(Limits.questions)")["entry"] as? Int == 1_000)
	}

	@Test func nothingMoreIsDoneForARemovedPhone() async throws {
		let phone = try await world.pair()
		let (server, session) = try await world.addServer(by: phone)

		session.delay.withLock { $0 = .milliseconds(200) }

		for text in ["one", "two"] { try await phone.send(["kind": "ask", "id": text, "body": ["do": "say", "server": server, "text": text]]) }

		// The server is doing the first one already.
		await Task.pause(for: .milliseconds(50))
		try await world.gateway.removePhone(phone.device)
		await Task.pause(for: .milliseconds(700))
		#expect(session.calls.withLock { $0.filter { $0.hasPrefix("say") } } == ["say one"])
	}

	// MARK: Servers

	@Test func passwordsNeverComeBack() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let server = try await world.addServer(by: phone).id

		#expect(try await phone.ask("changeServer", ["server": server, "password": "another secret"]).isEmpty)
		#expect(try await phone.ask("say", ["server": server, "text": "private words"])["entry"] != nil)

		let everything = "\(phone.messages) \(world.log.withLock { $0 })"

		for secret in ["secret word", "another secret"] { #expect(!everything.contains(secret)) }

		#expect(!world.log.withLock { "\($0)" }.contains("private words"))
	}

	@Test func anotherAddressIsAnotherServer() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let (server, session) = try await world.addServer(by: phone)
		let picture = Picture(id: 9, format: "png", size: 3, name: "", width: 1, height: 1)

		session.contents.withLock { $0[9] = Data("old".utf8) }
		session.happen(.said([.madeUp(7, pictures: [picture])]))
		session.happen(.message(.madeUp("Hi", with: .madeUp(5, "friend", isMember: true))))
		_ = try await phone.event("message")
		#expect(try await phone.ask("picture", ["server": server, "id": 9])["data"] != nil)
		// One that is still being loaded.
		session.delay.withLock { $0 = .milliseconds(200) }
		session.happen(.said([.madeUp(8, pictures: [Picture(id: 10, format: "png", size: 0, name: "", width: 1, height: 1)])]))
		try await wait("the line is there") { await world.gateway.handled == 8 }
		try await phone.send(["kind": "ask", "id": "late", "body": ["do": "picture", "server": server, "id": 10]])
		#expect(try await phone.ask("changeServer", ["server": server, "address": "another.example", "password": "secret"]).isEmpty)
		_ = try await phone.wait { $0["id"] as? String == "late" }
		#expect(await world.gateway.handled == nil)
		#expect(await world.gateway.markers.isEmpty)

		for id in [9, 10] { #expect(try await phone.ask("picture", ["server": server, "id": id])["code"] as? String == "notPossible") }

		#expect(await world.gateway.cachedPictures == [false, false])
		#expect(await world.gateway.mailbox.messages(after: 0).count == 1)
	}

	/// Otherwise, a phone could have it sent to a server of its own.
	@Test func aStoredPasswordStaysWithItsAddress() async throws {
		let phone = try await world.pair()
		try await phone.use()

		func change(_ server: String, _ body: Object) async throws -> String? { try await phone.ask("changeServer", body.merging(["server": server]) { $1 })["code"] as? String }

		let member = try #require(try await phone.ask("addServer", ["address": "one.example", "login": "me", "password": "secret"])["server"] as? String)
		let guest = try #require(try await phone.ask("addServer", ["address": "two.example"])["server"] as? String)

		#expect(try await change(member, ["address": "evil.example"]) == "needsPassword")
		#expect(try await change(member, ["address": "evil.example", "login": "", "nick": "Me"]) == "needsPassword")
		#expect(try await change(member, ["login": ""]) == nil)
		#expect(try await change(member, ["address": "evil.example"]) == "needsPassword")
		#expect(await world.gateway.passwords == ["one.example secret", "two.example "])
		#expect(try await change(member, ["address": "one.example", "login": "me"]) == nil)
		#expect(try await change(member, ["address": "three.example", "password": "another"]) == nil)
		#expect(try await change(guest, ["address": "four.example"]) == nil)
		#expect(await world.gateway.passwords == ["three.example another", "four.example "])
	}

	@Test func nothingOfAnEarlierConnectionCounts() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let (server, session) = try await world.addServer(by: phone)

		try await phone.ask("disconnect", ["server": server])
		session.happen(.problem("too late"))
		_ = try await phone.event("server") { (($0["server"] as? Object)?["state"] as? Object)?["kind"] as? String == "off" }
		#expect(try await phone.ask("say", ["server": server, "text": "a"])["code"] as? String == "notConnected")
		try await phone.ask("connect", ["server": server])
		world.servers.last.happen(.problem("in time"))
		_ = try await phone.event("problem") { $0["text"] as? String == "in time" }
		#expect(!phone.messages.contains { ($0["body"] as? Object)?["text"] as? String == "too late" })
		#expect(world.servers.sessions.withLock(\.count) == 2)
	}

	@Test func anotherCertificateIsAcceptedByTheUser() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let (server, session) = try await world.addServer(by: phone)

		session.happen(.state(.refused(reason: "Another certificate", fingerprint: "ab:cd")))
		_ = try await phone.event("server") { (($0["server"] as? Object)?["state"] as? Object)?["fingerprint"] as? String == "ab:cd" }
		#expect(try await phone.ask("acceptCertificate", ["server": server, "fingerprint": "ab:cd"]).isEmpty)
		#expect(session.calls.withLock { $0.last } == "accept ab:cd")
	}

	@Test func aLargeSnapshotIsMadeSmaller() async throws {
		let phone = try await world.pair()
		let session = try await world.addServer(by: phone).session

		for number in 1...50 { session.happen(.said([.madeUp(EntryID(number), String(repeating: "a", count: Limits.text))])) }

		session.happen(.problem("done"))
		try await wait("all lines are there") { await world.gateway.feed.last > 50 }
		try await phone.use("another", 0)

		let snapshot = try await phone.wait { $0["kind"] as? String == "snapshot" }["body"] as! Object
		let server = (snapshot["servers"] as! [Object])[0]

		#expect((server["lines"] as? [Object])?.count == 10)
		#expect((server["people"] as? [Object])?.count == 1)
	}

	@Test func manyPeopleComeInParts() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let session = try await world.addServer(by: phone).session
		let people = (1...4_000).map { number in
			var person = Person.madeUp(UInt32(number), "p\(number)", isMember: true, icon: String(repeating: "i", count: Limits.name + 1))

			person.status = String(repeating: "s", count: Limits.word * 2)

			return person
		}

		session.happen(.people(people))
		session.happen(.problem("done"))
		_ = try await phone.event("problem")

		let events = phone.messages.compactMap { $0["body"] as? Object }
		let list = events.last { $0["event"] as? String == "people" }!["people"] as! [Object]
		let joined = events.filter { $0["event"] as? String == "joined" }.map { $0["person"] as! Object }

		#expect((list + joined).map { $0["login"] as? String } == people.map(\.login))
		#expect(joined.count == 2_000)
		#expect(!list.contains { $0["icon"] != nil })
	}

	@Test func allBoardsFit() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let session = try await world.addServer(by: phone).session
		let text = String(repeating: "\"", count: 10_000)

		session.happen(.boards((1...Limits.boards).map { Board(id: .max - EntryID($0), name: text, about: text, isClosed: false, isPublic: false, canBeginTopics: false,
			canReply: false, topicCount: .max, lastEntry: .max, unreadCount: .max) }))
		#expect((try await phone.event("boards")["boards"] as? [Object])?.count == Limits.boards)
		try await phone.use("another", 0)

		let snapshot = try await phone.wait { $0["kind"] as? String == "snapshot" && ($0["number"] as? Int ?? 0) > 1 }["body"] as! Object

		#expect(((snapshot["servers"] as? [Object])?.first?["boards"] as? [Object])?.count == Limits.boards)
	}

	/// Whatever they say about themselves.
	@Test func aSnapshotWithAllServersFits() throws {
		let text = String(repeating: "\u{1}", count: 100_000)
		let account = ServerAccount(address: String(repeating: "a", count: Limits.address), login: text.clipped(to: Limits.word), password: "", nick: "", status: "")
		var state = ServerState(server: account.id, marker: Marker()), description = ServerDescription.madeUp([.history])

		(description.about, description.store) = (text, text)
		_ = state.take(.state(.connected(description)), account: account)
		_ = state.take(.topic(ChatTopic(text: StyledText(String(repeating: "a", count: Limits.about), style: String(repeating: "a", count: Limits.about)), nick: text, date: .now)),
			account: account)

		_ = state.take(.invitations((1...20).map { _ in Invitation(id: UUID(), person: .madeUp(1, text, isMember: true)) }), account: account)
		#expect(state.body(of: account).invitations?.count == Limits.invitations)

		var bodies = (1...Limits.servers).map { _ in state.wholeBody(of: account, detail: ServerState.Detail.all.last!) }

		#expect(bodies[0].topic?.style?.count == Limits.about)

		// A client can have more, but nobody is connected to so many at once.
		let named = ServerAccount(address: account.address, login: account.login, password: "", nick: "", status: "", name: text.clipped(to: Limits.word))

		bodies += (Limits.servers..<Limits.serversOfClient).map { _ in ServerState(server: named.id, marker: Marker()).wholeBody(of: named, detail: ServerState.Detail.all.last!) }

		let read = Dictionary(uniqueKeysWithValues: (0..<Limits.conversations).map { _ in (Conversations.of(.broadcast, on: UUID()), 1 << 53) })
		let snapshot = try Coding.encode(SnapshotBody(servers: bodies, messages: [], chats: [], chatLines: [], readMessages: read, admin: .off)).count
		// Between the messages.
		let commas = 10_000

		#expect(snapshot + Limits.messageBytes + commas < Limits.message - Coding.overhead)
	}

	@Test func whatServersSayIsCut() throws {
		let text = String(repeating: "x", count: 100_000)
		var entry = Entry.madeUp(1, pictures: (1...20).map { Picture(id: $0, format: text, size: 1, name: text, width: 1, height: 1) })

		entry.reactions = (1...200).map { Reaction(emoji: text, count: $0, isOwn: false) }

		let body = EntryBody(entry, icon: nil)

		#expect(body.pictures.count == Limits.picturesAtOnce)
		#expect(body.reactions.count == Limits.reactions)
		#expect(try Coding.encode(body).count < 50_000)
	}

	/// They must not end the program.
	@Test func strangeNumbersFromServers() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let session = try await world.addServer(by: phone, features: [.history, .boards]).session
		var answer = Entry.madeUp(5)

		answer.answered = .max
		session.entries.withLock { $0 = [answer] }
		#expect(try await phone.ask("subscribe", ["subscription": ["endpoint": "https://push.example/1", "auth": "BTBZMqHH6r4Tts7J_aSIgg",
			"p256dh": "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"], "key": Base64URL(P256.Signing.PrivateKey().rawRepresentation).text]).isEmpty)

		for number in [EntryID.max, .min, 0, 5] {
			session.happen(.unread(count: .max, first: number))
			session.happen(.posted(PostNotice(board: number, topic: 2, entry: number, summary: "")))
			session.happen(.posted(PostNotice(board: number, topic: number, entry: number, summary: "")))
			session.happen(.boards([Board(id: number, name: "", about: "", isClosed: nil, isPublic: nil, canBeginTopics: true, canReply: true, topicCount: .min,
				lastEntry: number, unreadCount: .min)]))
			session.happen(.said([.madeUp(number)]))
			session.happen(.removed([number]))
			session.happen(.people([.madeUp(.max, "last", isMember: true)]))
		}

		session.happen(.problem("done"))
		_ = try await phone.event("problem")
		try await wait("all entries were checked") { await world.gateway.waitingPosts == 0 }
		#expect((try await phone.ask("devices")["devices"] as? [Object])?.count == 1)
	}

	@Test func aLargeListIsCut() async throws {
		let phone = try await world.pair()
		let (server, session) = try await world.addServer(by: phone)

		session.entries.withLock { $0 = (1...100).map { .madeUp(EntryID($0), String(repeating: "a", count: Limits.text)) } }

		let answer = try await phone.ask("history", ["server": server, "limit": 100])
		let entries = try #require(answer["entries"] as? [Object])

		#expect(entries.last?["id"] as? Int == 100)
		#expect(entries.count < 32)
		#expect(answer["older"] as? Int == entries.first?["id"] as? Int)
	}

	// MARK: Private messages

	@Test func messagesStayUntilAllPhonesHaveThem() async throws {
		let (first, second) = (try await world.pair("First"), try await world.pair("Second"))
		let session = try await world.addServer(by: first).session

		func kept() async throws -> [String] {
			let phone = try await MadeUpPhone(second.device, at: world.gateway)

			try await phone.use("another", 0)

			let snapshot = try await phone.wait { $0["kind"] as? String == "snapshot" }["body"] as! Object

			return (snapshot["messages"] as! [Object]).map { $0["text"] as! String }
		}

		try await first.use()

		for text in ["one", "two"] { session.happen(.message(.madeUp(text, with: .madeUp(5, "friend", isMember: true)))) }

		let two = try await first.event("message") { ($0["message"] as? Object)?["text"] as? String == "two" }["message"] as! Object
		let mail = two["mail"] as! Int

		try await first.ask("stored", ["upTo": mail])
		#expect(try await kept() == ["one", "two"])
		try await second.ask("stored", ["upTo": mail - 1])
		#expect(try await kept() == ["two"])
		#expect(await world.gateway.mailbox.messages(after: 0).count == 1)
		// More than there is.
		try await second.ask("stored", ["upTo": mail + 1])
		#expect(await world.gateway.mailbox.messages(after: 0).count == 1)
		try await second.ask("stored", ["upTo": mail])
		#expect(await world.gateway.mailbox.messages(after: 0).isEmpty)
	}

	@Test func oldNumbersNeverMeanNewMessages() async throws {
		let phone = try await world.pair()
		let session = try await world.addServer(by: phone).session

		func next(_ text: String, by phone: MadeUpPhone, from session: MadeUpSession) async throws -> (mail: Int, conversation: String) {
			session.happen(.message(.madeUp(text, with: .madeUp(5, "friend", isMember: true))))

			let message = try await phone.event("message") { ($0["message"] as? Object)?["text"] as? String == text }["message"] as! Object

			return (message["mail"] as! Int, message["conversation"] as! String)
		}

		try await phone.use()
		_ = try await next("before 1", by: phone, from: session)

		let old = try await next("before 2", by: phone, from: session)

		await world.gateway.close()

		let gateway = try world.restart()

		await gateway.start()

		let again = try await MadeUpPhone(phone.device, at: gateway)

		try await again.use("another", 0)

		let new = try await next("after", by: again, from: world.servers.last)

		#expect(new.mail > old.mail)
		#expect(new.conversation == old.conversation)
		// The phone has waited with these until it had a way again.
		try await again.ask("stored", ["upTo": old.mail])
		try await again.ask("readMessages", ["conversation": old.conversation, "upTo": old.mail])
		#expect(await gateway.mailbox.messages(after: 0).count == 1)
		#expect(await gateway.mailbox.read[new.conversation] ?? 0 < new.mail)
	}

	@Test func aNewPhoneGetsNoOlderMessages() async throws {
		let first = try await world.pair("First")
		let session = try await world.addServer(by: first).session

		try await first.use()
		session.happen(.message(.madeUp("before", with: .madeUp(5, "friend", isMember: true))))
		_ = try await first.event("message")

		let second = try await world.pair("Second")

		try await second.use()

		let snapshot = try await second.wait { $0["kind"] as? String == "snapshot" }["body"] as! Object

		#expect((snapshot["messages"] as? [Object])?.isEmpty == true)
	}

	@Test func conversationsHaveTheRightNames() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let (server, session) = try await world.addServer(by: phone)
		let member = Person.madeUp(5, "friend", isMember: true), guest = Person.madeUp(6, "guest", isMember: false), conversation = UUID()

		session.happen(.people([MadeUpSession.user, member, guest]))

		let people = try await phone.event("people") { ($0["people"] as? [Object])?.count == 3 }["people"] as! [Object]

		#expect(people[1]["conversation"] as? String == Conversations.withMember("friend", on: UUID(uuidString: server)!))
		#expect(people[2]["conversation"] == nil)
		session.happen(.message(.madeUp("Hi", with: guest, in: conversation)))

		let name = try #require((try await phone.event("personChanged")["person"] as? Object)?["conversation"] as? String)

		#expect((try await phone.event("message")["message"] as? Object)?["conversation"] as? String == name)
		#expect(try await phone.ask("send", ["server": server, "conversation": name, "text": "A"]).isEmpty)
		#expect(try await phone.ask("send", ["server": server, "conversation": people[1]["conversation"]!, "text": "B"]).isEmpty)
		#expect(try await phone.ask("send", ["server": server, "person": people[2]["id"]!, "text": "C"]).isEmpty)
		#expect(session.calls.withLock { $0.suffix(3) } == ["send A in \(conversation)", "send B to 5", "send C to 6"])
		session.happen(.left(member.id))
		_ = try await phone.event("left")
		#expect(try await phone.ask("send", ["server": server, "conversation": people[1]["conversation"]!, "text": "D"])["code"] as? String == "personIsGone")
	}

	@Test func aMemberWhoIsThereSeveralTimesGetsItWhereItWasMeant() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let (server, session) = try await world.addServer(by: phone)
		var idle = Person.madeUp(5, "friend", isMember: true)
		let present = Person.madeUp(6, "friend", isMember: true), other = Person.madeUp(7, "friend", isMember: true), own = Person.madeUp(8, "me", isMember: true)

		idle.isIdle = true
		session.happen(.people([MadeUpSession.user, idle, present, other, own]))

		let people = try await phone.event("people") { ($0["people"] as? [Object])?.count == 5 }["people"] as! [Object]
		let friend = people[1]["conversation"]!, me = people[0]["conversation"]!

		func send(_ text: String, to conversation: Any, person: Any? = nil) async throws -> Object {
			try await phone.ask("send", ["server": server, "conversation": conversation, "text": text].merging(person.map { ["person": $0] } ?? [:]) { $1 })
		}

		for (text, person) in [("A", people[3]["id"]!), ("B", people[1]["id"]!)] {
			#expect(try await send(text, to: friend, person: person).isEmpty)
		}

		#expect(try await send("C", to: friend).isEmpty)
		// Somebody else is not in this conversation.
		#expect(try await send("D", to: friend, person: people[4]["id"]!).isEmpty)
		#expect(try await send("E", to: me).isEmpty)
		session.happen(.left(other.id))
		_ = try await phone.event("left")
		#expect(try await send("F", to: friend, person: people[3]["id"]!).isEmpty)
		#expect(session.calls.withLock { $0.suffix(6) } == ["send A to 7", "send B to 5", "send C to 6", "send D to 6", "send E to 8", "send F to 6"])
		session.happen(.left(own.id))
		_ = try await phone.event("left")
		#expect(try await send("G", to: me)["code"] as? String == "personIsGone")

		// Now nobody knows who is there.
		session.happen(.state(.lost(reason: "", nextTry: nil)))
		_ = try await phone.event("server") { (($0["server"] as? Object)?["state"] as? Object)?["kind"] as? String == "lost" }
		#expect(try await send("H", to: friend)["code"] as? String == "notConnected")
		#expect(try await phone.ask("send", ["server": server, "person": people[1]["id"]!, "text": "I"])["code"] as? String == "notConnected")
	}

	@Test func readMessagesOnlyCountWithinTheirConversation() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let session = try await world.addServer(by: phone).session

		session.happen(.message(.madeUp("Hi", with: .madeUp(5, "friend", isMember: true))))

		let message = try await phone.event("message")["message"] as! Object
		let name = message["conversation"] as! String, mail = message["mail"] as! Int

		// What is still to come.
		try await phone.ask("readMessages", ["conversation": name, "upTo": mail + 1])
		#expect(await world.gateway.mailbox.read.isEmpty)
		try await phone.ask("readMessages", ["conversation": name, "upTo": mail])
		#expect(try await phone.event("messagesRead")["upTo"] as? Int == mail)
	}

	// MARK: The chat

	@Test func unreadLinesAreCountedWhereTheServerDoesNot() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let (server, session) = try await world.addServer(by: phone, features: [])

		session.happen(.said([.madeUp(nil, "one"), .madeUp(nil, "two"), .madeUp(nil, "mine", isOwn: true)]))
		_ = try await phone.event("unread") { $0["count"] as? Int == 2 }
		#expect(try await phone.ask("read", ["server": server, "place": "chat"]).isEmpty)
		_ = try await phone.event("unread") { $0["count"] as? Int == 0 }

		let keys = (try await phone.event("said")["entries"] as! [Object]).map { $0["key"] as! String }

		#expect(Set(keys).count == 3)
		#expect(session.calls.withLock { !$0.contains { $0.hasPrefix("read") } })
	}

	/// The answer about the end of the chat has the line already, comes after it, or comes before it without it.
	@Test(arguments: [(6, 0), (6, 300), (5, 0)])
	func theFirstLineAfterTheLoginIsNew(last: EntryID, delay: Int) async throws {
		let phone = try await world.pair()

		try await phone.use()

		let server = try #require(try await phone.ask("addServer", ["address": "server.example", "login": "me", "password": ""])["server"] as? String)
		let session = world.servers.last, stored = (1...5).map { Entry.madeUp($0, isForUser: true) }, line = Entry.madeUp(6, isForUser: true)
		var user = MadeUpSession.user

		// For guests, the bouncer counts.
		user.isMember = false
		session.entries.withLock { $0 = (stored + [line]).filter { $0.id! <= last } }
		session.delay.withLock { $0 = .milliseconds(delay) }
		session.happen(.people([user]))
		session.happen(.state(.connected(.madeUp([.history]))))

		if delay == 0 { try await wait("the end of the chat is known") { await world.gateway.handled == last } }

		session.happen(.firstLine(6))
		session.happen(.said([line]))
		session.happen(.said(stored))
		_ = try await phone.event("said") { ($0["entries"] as? [Object])?.count == 5 }
		await Task.pause(for: .milliseconds(delay * 2))

		let unread = try await phone.event("unread")

		#expect(unread["count"] as? Int == 1)
		#expect(unread["first"] as? Int == 6)
		#expect(await world.gateway.marker == Marker(store: "store", handled: 6, read: 5))
		_ = try await phone.ask("read", ["server": server, "place": "chat"])
		_ = try await phone.event("unread") { $0["count"] as? Int == 0 }
	}

	@Test func theUserHearsOfTheFirstLineAfterTheLogin() {
		var state = ServerState(server: UUID(), marker: Marker())
		let account = ServerAccount(address: "", login: "", password: "", nick: "", status: "")

		_ = state.take(.state(.connected(.madeUp([.history]))), account: account)
		_ = state.take(.firstLine(6), account: account)
		#expect(state.take(.said([.madeUp(6, isForUser: true)]), account: account).forUser.map(\.id) == [6])
		// What was there before is still nothing new, and later lines are.
		#expect(state.take(.said([.madeUp(5, isForUser: true)]), account: account).forUser.isEmpty)
		#expect(state.take(.said([.madeUp(7, isForUser: true)]), account: account).forUser.map(\.id) == [7])
	}

	@Test func readingGoesToTheServerOfAMember() async throws {
		let phone = try await world.pair()
		let (server, session) = try await world.addServer(by: phone)

		session.happen(.said([.madeUp(7)]))
		try await wait("the line is there") { await world.gateway.handled == 7 }
		#expect(try await phone.ask("read", ["server": server, "place": "chat", "upTo": 7]).isEmpty)
		#expect(session.calls.withLock { $0.last } == "read chat 7")
		#expect(try await phone.ask("read", ["server": server, "place": "board", "id": 2, "upTo": 9]).isEmpty)
		#expect(session.calls.withLock { $0.last } == "read board(2) 9")
	}

	// MARK: Pictures and icons

	@Test func picturesComeInParts() async throws {
		let phone = try await world.pair()
		let (server, session) = try await world.addServer(by: phone)
		let content = randomBytes(Limits.part * 2 + 100)

		#expect(try await phone.ask("picture", ["server": server, "id": 9])["code"] as? String == "notPossible")
		session.contents.withLock { $0[9] = content }
		session.happen(.said([.madeUp(1, pictures: [Picture(id: 9, format: "jpeg", size: content.count, name: "", width: 1, height: 1),
			Picture(id: 10, format: "jpeg", size: Limits.picture + 1, name: "", width: 1, height: 1)])]))
		try await wait("the line is there") { await world.gateway.handled == 1 }

		var loaded = Data()

		repeat {
			let part = try await phone.ask("picture", ["server": server, "id": 9, "offset": loaded.count])

			#expect(part["total"] as? Int == content.count)
			loaded += Data(base64Encoded: part["data"] as! String)!
		} while loaded.count < content.count

		#expect(loaded == content)
		#expect(session.calls.withLock { $0.count { $0 == "content 9" } } == 1)
		#expect(try await phone.ask("picture", ["server": server, "id": 9, "offset": content.count])["code"] as? String == "failed")
		#expect(try await phone.ask("picture", ["server": server, "id": 10])["code"] as? String == "tooLarge")
	}

	@Test func aPictureFromBeforeTheStartIsLoadedByItsSize() async throws {
		let phone = try await world.pair()
		let (server, session) = try await world.addServer(by: phone)
		let content = Data("RIFF....WEBPVP8 ".utf8)

		session.contents.withLock { $0[9] = content }
		#expect(try await phone.ask("picture", ["server": server, "id": 9, "size": Limits.picture + 1])["code"] as? String == "tooLarge")
		#expect(try await phone.ask("picture", ["server": server, "id": 9, "size": -1])["code"] as? String == "failed")

		for offset in [0, 4] {
			let part = try await phone.ask("picture", ["server": server, "id": 9, "size": content.count, "offset": offset])

			#expect(Data(base64Encoded: part["data"] as! String) == content.dropFirst(offset))
			#expect(part["format"] as? String == "webp")
		}

		#expect(session.calls.withLock { $0.count { $0 == "content 9" } } == 1)
	}

	@Test func uploadsCountUntilTheServerHasThem() async throws {
		let phone = try await world.pair()
		let (server, session) = try await world.addServer(by: phone)

		session.delay.withLock { $0 = .milliseconds(200) }
		try await phone.send(["kind": "ask", "id": "a", "body": ["do": "upload", "server": server, "upload": "a", "offset": 0, "total": 5, "data": Data(count: 5).base64EncodedString()]])
		await Task.pause(for: .milliseconds(50))
		#expect(await world.gateway.phones[phone.device]?.uploads.bytes == 5)
		#expect((try await phone.wait { $0["id"] as? String == "a" }["body"] as? Object)?["picture"] != nil)
		#expect(await world.gateway.phones[phone.device]?.uploads.bytes == 0)
	}

	@Test func onlySomePicturesAreLoadedAtOnce() async throws {
		let phone = try await world.pair()
		let (server, session) = try await world.addServer(by: phone)

		session.delay.withLock { $0 = .milliseconds(20) }
		session.happen(.said([.madeUp(1, pictures: (1...12).map { Picture(id: $0, format: nil, size: Limits.loading / 3, name: "", width: 0, height: 0) })]))
		try await wait("the line is there") { await world.gateway.handled == 1 }

		for number in 1...12 { try await phone.send(["kind": "ask", "id": "\(number)", "body": ["do": "picture", "server": server, "id": number]]) }

		for number in 1...12 { _ = try await phone.wait { $0["id"] as? String == "\(number)" } }

		#expect(session.loads.withLock(\.most) == 3)
	}

	@Test func iconsStayWhenSomebodyHasLeft() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let (server, session) = try await world.addServer(by: phone)

		session.happen(.joined(.madeUp(5, "friend", isMember: true, icon: "face")))
		session.happen(.left(.init(connection: MadeUpSession.connection, number: 5)))
		session.happen(.said([.madeUp(1, by: "friend"), .madeUp(2, by: "painter")]))

		let entries = try await phone.event("said")["entries"] as! [Object]

		#expect(entries.map { $0["icon"] as? String } == ["face", nil])
		// That of somebody who is not there comes a little later.
		let changed = try await phone.event("edited")["entries"] as! [Object]
		let icon = try #require(changed.first?["icon"] as? String)

		#expect(Data(base64Encoded: try await phone.ask("icon", ["server": server, "icon": icon])["data"] as! String) == Data("painted".utf8))
	}

	// MARK: The avatar of the user

	private static let picture = Data([0xFF, 0xD8, 0xFF, 1]), otherPicture = Data([0xFF, 0xD8, 0xFF, 2, 2])

	private func setIcon(_ picture: Data?, by phone: MadeUpPhone) async throws -> Object {
		try await phone.ask("setIcon", picture.map { ["data": $0.base64EncodedString()] } ?? [:])
	}

	private func pictures(of session: MadeUpSession) -> [String] { session.calls.withLock { $0.filter { $0.hasPrefix("picture") } } }

	@Test func allServersGetTheAvatar() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let sessions = [try await world.addServer(by: phone).session, try await world.addServer(by: phone).session]

		for picture in [Self.picture, Self.otherPicture, nil] { #expect(try await setIcon(picture, by: phone).isEmpty) }
		for session in sessions { #expect(pictures(of: session) == ["picture 4", "picture 5", "picture 0"]) }
	}

	@Test func theAvatarIsThereBeforeEachLogin() async throws {
		let phone = try await world.pair()

		try await phone.use()
		#expect(try await setIcon(Self.picture, by: phone).isEmpty)

		let session = try await world.addServer(by: phone).session

		#expect(session.calls.withLock { $0 } == ["picture 4", "connect"])

		let gateway = try world.restart()

		await gateway.start()
		#expect(world.servers.last !== session)
		#expect(world.servers.last.calls.withLock { $0 } == ["picture 4", "connect"])
	}

	@Test func whatIsNoPictureChangesNothing() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let session = try await world.addServer(by: phone).session

		_ = try await setIcon(Self.picture, by: phone)

		for (data, code) in [(Data("GIF89a".utf8), "failed"), (Self.picture + Data(count: Limits.ownPicture), "tooLarge"), (MadeUpServers.undrawable, "failed")] {
			#expect(try await setIcon(data, by: phone)["code"] as? String == code)
		}

		#expect(await world.gateway.picture == Self.picture)
		#expect(pictures(of: session) == ["picture 4"])
	}

	// MARK: Notifications

	@Test func topicsInQuickSuccessionAreAllFound() async throws {
		let session = MadeUpSession()

		session.topics.withLock { $0 = [8, 7, 6].map { BoardTopic(board: 1, title: "", first: .madeUp($0, isForUser: $0 != 7), replyCount: 0, lastEntry: $0, unreadCount: 0) } }

		for id in [6, 7, 8] as [EntryID] {
			let entry = try await Gateway.entryForUser(PostNotice(board: 1, topic: id, entry: id, summary: ""), in: id, session)

			#expect(entry?.id == (id == 7 ? nil : id))
		}
	}

	private static let chat = NoticePlace.chat(UUID())

	/// The round that an item begins.
	private func round(_ way: Notices.Way?) throws -> Notices.Round {
		guard case .together(let round) = way else { throw MadeUpPhone.TooLate(description: "no round, but \(String(describing: way))") }

		return round
	}

	@Test func noticesAreCountedUntilTheyAreRead() throws {
		var notices = Notices()
		let phone = UUID()

		func add(_ number: Int64, by name: String) -> Notices.Way? {
			notices.begin(notices.add(Self.chat, number: number, by: name), at: Self.chat, for: phone, isGrouped: true)
		}

		let first = try round(add(1, by: "A"))

		#expect(add(2, by: "B") == nil)
		#expect(add(3, by: "B") == nil)
		notices.read(upTo: 1) { $0 == Self.chat }

		let news = notices.take(first)

		#expect(news?.count == 2)
		#expect(news?.names == ["B"])
		// Until the round is over, another one only waits. Then all that is unread counts.
		#expect(add(4, by: "A") == nil)
		#expect(notices.take(first)?.count == 3)
		#expect(notices.take(first) == nil, "nothing is new")

		let second = try round(add(5, by: "A"))

		notices.read(upTo: 5) { $0 == Self.chat }
		#expect(notices.take(second) == nil)
		// What the phone knows already is no reason for another notification.
		_ = notices.take(try round(add(6, by: "A")))
		notices.forget(phone)

		let third = try round(add(7, by: "A"))

		notices.read(upTo: nil) { $0 == Self.chat }
		#expect(notices.take(third) == nil)
	}

	@Test func eachPhoneHearsInItsOwnWay() throws {
		var notices = Notices()
		let alone = UUID(), grouped = UUID()
		var items: [Int] = []

		for number in 1...3 as ClosedRange<Int64> { items.append(notices.add(Self.chat, number: number, by: "A")) }

		#expect(items.map { notices.begin($0, at: Self.chat, for: alone, isGrouped: false) } == [.alone, .alone, .alone])

		let ways = items.map { notices.begin($0, at: Self.chat, for: grouped, isGrouped: true) }

		#expect(ways.dropFirst().allSatisfy { $0 == nil })
		#expect(notices.take(try round(ways[0]))?.count == 3)
		notices.read(upTo: 2) { $0 == Self.chat }
		#expect(items.map { notices.isUnread($0, at: Self.chat) } == [false, false, true])
	}

	@Test func nobodyCanFloodAPhone() throws {
		var notices = Notices()
		let phone = UUID(), start = ContinuousClock.now

		func add(at time: Duration, in place: NoticePlace = Self.chat) -> Notices.Way? {
			notices.begin(notices.add(place, number: nil, by: "A"), at: place, for: phone, isGrouped: false, now: start + time)
		}

		for _ in 0..<10 { #expect(add(at: .zero) == .alone) }

		let round = try round(add(at: .seconds(1)))

		#expect(notices.take(round)?.count == 11)
		// Under many names, there is an end as well.
		#expect((0..<100).filter { _ in add(at: .seconds(2), in: .chat(UUID())) != nil }.count == 39)
		#expect(add(at: .seconds(70)) == nil, "the round goes on")
		#expect(notices.take(round)?.count == 12)
		#expect(notices.take(round) == nil)
		#expect(add(at: .seconds(71)) == .alone)
	}

	@Test func phonesHearWhatIsLeftWhenTheUserLeaves() throws {
		var notices = Notices()
		let phone = UUID(), other = NoticePlace.chat(UUID()), told = notices.add(Self.chat, number: 1, by: "A")
		let before = try round(notices.begin(told, at: Self.chat, for: phone, isGrouped: true))

		#expect(notices.take(before)?.count == 1)

		// It would have been told at the end of the round.
		let late = notices.add(Self.chat, number: 2, by: "B")

		notices.userComes()
		#expect(notices.take(before) == nil, "the round is over")

		for (place, number) in [(other, 3), (Self.chat, 4), (other, 5)] as [(NoticePlace, Int64)] { notices.hold(notices.add(place, number: number, by: "C"), at: place) }

		notices.read(upTo: 3) { $0 == other }

		let left = notices.userLeaves()

		#expect(left.map(\.place) == [Self.chat, other])
		#expect(left.map(\.item) == [late, late + 3])
		#expect(notices.take(try round(notices.begin(late, at: Self.chat, for: phone, isGrouped: true)))?.count == 3)
		// Nothing has come since.
		notices.userComes()
		#expect(notices.userLeaves().isEmpty)
	}

	@Test func nobodyIsNotifiedAtTheComputer() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let session = try await world.addServer(by: phone).session

		// Nobody is at this address, which the log says for each try.
		#expect(try await phone.ask("subscribe", ["subscription": ["endpoint": "https://push.example/1", "auth": "BTBZMqHH6r4Tts7J_aSIgg",
			"p256dh": "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"], "key": Base64URL(P256.Signing.PrivateKey().rawRepresentation).text]).isEmpty)

		func tries() -> Int { world.log.withLock(\.self).count { $0.contains("push service") } }

		await world.gateway.noteUser(isThere: true)
		session.happen(.message(.madeUp("Hello", with: .madeUp(5, "friend", isMember: true), in: UUID())))
		_ = try await phone.event("message")
		await Task.pause(for: .milliseconds(1_500))
		#expect(tries() == 0)
		await world.gateway.noteUser(isThere: false)
		// As before the computer sleeps.
		await world.gateway.finishNotices(within: .seconds(60))
		#expect(tries() == 1)
		// Now there is nothing to wait for.
		#expect(await ContinuousClock().measure { await world.gateway.finishNotices(within: .seconds(60)) } < .seconds(10))
	}

	@Test func aPageHearsOfEachChange() async throws {
		var seen = world.gateway.overviews().makeAsyncIterator()
		let empty = try #require(await seen.next())

		#expect((empty.phones.count, empty.ways.count, empty.codeExpiry) == (0, 0, nil))
		_ = try await world.gateway.makeCode()
		#expect(try #require(await seen.next()?.codeExpiry) > .now)

		let phone = try await world.pair("iPhone")

		await world.gateway.note(.open, of: .relay)

		let paired = try #require(await seen.next())

		#expect((paired.phones.map(\.name), paired.ways, paired.codeExpiry) == (["iPhone"], [.relay: .open], nil))
		try await phone.use()
		#expect(await world.gateway.overview.phones[0].isConnected)
		#expect(paired.start <= .now && paired.start == empty.start)
		await world.gateway.note(.lost(.ended), of: .relay)
		#expect(await world.gateway.overview.ways == [.relay: .lost(.ended)])
		await world.gateway.note(nil, of: .relay)
		#expect(await world.gateway.overview.ways.isEmpty)
	}

	/// A client goes on after it has turned Mobile Access off.
	@Test func aClosedGatewayLetsNobodyIn() async throws {
		let phone = try await world.pair(), places = Places(), left = Locked(0)
		let token = try #require(try world.storedDevices().first).token

		await world.gateway.openWebRTC(server: "stun:stun.example", places: places) { _, _ in "answer" }
		await world.gateway.note(.open, of: .webRTC)
		_ = places.take(for: phone.device) { left.withLock { $0 += 1 } }
		#expect(try await world.request(["kind": "connect", "token": token.text, "offer": "offer"])["answer"] as? String == "answer")
		_ = try await world.gateway.makeCode()

		async let first: Void = world.gateway.close(), second: Void = world.gateway.close()

		_ = await (first, second)
		#expect(await world.gateway.isFinished)
		#expect(await !world.gateway.hasCode)
		await #expect(throws: (any Error).self) { try await world.gateway.makeCode() }
		#expect(left.withLock(\.self) == 1)
		#expect(try await world.gateway.open(Line(device: phone.device), versions: [1]) == false)
		#expect(try await world.gateway.answer(world.envelope(["kind": "ways", "token": token.text]).bytes) == nil)
		await world.gateway.openWebRTC(server: "stun:stun.example", places: places) { _, _ in "answer" }
		await world.gateway.note(.open, of: .webRTC)
		#expect(await world.gateway.ways.webRTC == nil)
		// The files may belong to the next one by now.
		await #expect(throws: (any Error).self) { try await world.gateway.rename("Late") }
		await #expect(throws: (any Error).self) { try await world.gateway.removePhone(phone.device) }
		#expect(try world.storedDevices().count == 1)
		#expect(await (try world.restart()).pairedPhones.count == 1)
		#expect(await world.gateway.overview.ways.isEmpty)
	}

	@Test func anEndedCodeLetsNobodyIn() async throws {
		let secret = String(try await world.gateway.makeCode().link.split(separator: "~")[1])

		await world.gateway.endCode()
		#expect(await !world.gateway.hasCode)
		await #expect(throws: Refusal.spentCode) { try await world.gateway.pair(secret: secret, name: "Phone") }
	}

	@Test func eachPhoneKeepsItsChoice() async throws {
		let phone = try await world.pair(), other = try await world.pair()

		try await phone.use()
		try await other.use()

		func choice(of phone: MadeUpPhone) async throws -> String {
			let answer = try await phone.ask("notifications")

			return "\((answer["off"] as? [String] ?? ["?"]).sorted()) \(answer["minutes"] ?? "?")"
		}

		#expect(try await choice(of: phone) == "[] 1")
		// A newer app can know more.
		#expect(try await phone.ask("setNotifications", ["off": ["chat", "board", "weather"], "minutes": 0]).isEmpty)

		for wrong in [["off": [], "minutes": 61], ["off": [], "minutes": -1], ["minutes": 5]] as [Object] {
			#expect(try await phone.ask("setNotifications", wrong)["code"] as? String == "failed")
		}

		#expect(try await choice(of: phone) == #"["board", "chat"] 0"#)
		#expect(try await choice(of: other) == "[] 1")

		let gateway = try world.restart(), again = try await MadeUpPhone(phone.device, at: gateway)

		try await again.use()
		#expect(try await choice(of: again) == #"["board", "chat"] 0"#)
	}
}

private extension Gateway {
	var waitingPosts: Int { servers[0].waitingPosts }
	var nicks: [String] { servers.map(\.account.nick) }
	/// Whether anything is left of the pictures 9 and 10 of the first server.
	var cachedPictures: [Bool] { [9, 10].map { pictures.contains(PictureKey(server: servers[0].account.id, picture: $0)) } }
}
