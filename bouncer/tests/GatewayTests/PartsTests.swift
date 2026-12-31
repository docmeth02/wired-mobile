import Core
import Crypto
import Foundation
import Testing

@testable import Gateway

/// The parts that work without the others.
struct PartsTests {
	// MARK: Encryption

	@Test func envelopeOpensAndAnswers() throws {
		let key = P256.KeyAgreement.PrivateKey(), sender = P256.KeyAgreement.PrivateKey()
		let public_ = sender.publicKey.x963Representation
		let secret = try sender.sharedSecretFromKeyAgreement(with: key.publicKey).material
		let sealed = try AES.GCM.seal(Data("question".utf8), using: Derivation.key(from: secret, salt: public_, for: "request")).combined!
		let envelope = try Envelope(public_ + sealed, key: key)
		let answer = try AES.GCM.open(.init(combined: envelope.seal(Data("answer".utf8))), using: Derivation.key(from: secret, salt: public_, for: "answer"))

		#expect(envelope.request == Data("question".utf8))
		#expect(answer == Data("answer".utf8))
	}

	@Test func nonsenseOpensNothing() {
		let key = P256.KeyAgreement.PrivateKey()

		for count in [0, 1, 64, 65, 66, 77, 93, 94, 5_000] {
			let nonsense = randomBytes(max(count, 1)).prefix(count)

			#expect(throws: (any Error).self) { try Envelope(nonsense, key: key) }
			#expect(throws: (any Error).self) { try LineKeys(nonsense, key: key) }
			// A real key with nonsense after it.
			#expect(throws: (any Error).self) { try Envelope(P256.KeyAgreement.PrivateKey().publicKey.x963Representation + nonsense, key: key) }
			#expect(throws: (any Error).self) { try LineKeys(P256.KeyAgreement.PrivateKey().publicKey.x963Representation + nonsense, key: key) }
		}
	}

	@Test func lineRefusesWhatWasRepeatedOrMoved() throws {
		let key = SymmetricKey(size: .bits256)
		var sender = LineCipher(key: key), receiver = LineCipher(key: key)
		let first = try sender.seal(Data("1".utf8)), second = try sender.seal(Data("2".utf8))

		#expect(try receiver.open(first) == Data("1".utf8))
		#expect(throws: (any Error).self) { try receiver.open(first) }

		var other = LineCipher(key: key)

		#expect(throws: (any Error).self) { try other.open(second) }
		#expect(throws: (any Error).self) { try other.open(Data()) }
	}

	/// The example of RFC 8291, section 5.
	@Test func pushIsEncryptedAsInTheRFC() throws {
		func bytes(_ text: String) throws -> Base64URL { try JSONDecoder().decode(Base64URL.self, from: Data("\"\(text)\"".utf8)) }

		let subscription = try Subscription(JSONDecoder().decode(Question.NewSubscription.self, from: Data("""
			{"subscription": {"endpoint": "https://push.example/1", "p256dh": "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
			"auth": "BTBZMqHH6r4Tts7J_aSIgg"}, "key": "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"}
			""".utf8)))
		let key = try P256.KeyAgreement.PrivateKey(rawRepresentation: bytes("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw").data)
		let sealed = try WebPush.encrypt(Data("When I grow up, I want to be a watermelon".utf8), for: subscription, key: key, salt: bytes("DGv6ra1nlYgDCS1FRnbzlw").data)

		#expect(Base64URL(sealed).text == "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN")
	}

	// MARK: Storage

	@Test func storageNeverReplacesWhatItCantRead() throws {
		struct Value: Codable, Equatable { var text: String }

		let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
		let file = folder.appendingPathComponent("servers.sealed")

		try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)

		let storage = Storage(folder: folder, key: SymmetricKey(size: .bits256))

		#expect(try storage.read(.servers, as: Value.self) == nil)
		try storage.write(Value(text: "a secret"), as: .servers)
		#expect(try storage.read(.servers) == Value(text: "a secret"))
		#expect(try !Data(contentsOf: file).contains(Data("a secret".utf8)))
		#if !os(Windows)
		#expect(try FileManager.default.attributesOfItem(atPath: file.path)[.posixPermissions] as? Int == 0o600)
		#endif
		#expect(try FileManager.default.contentsOfDirectory(atPath: folder.path) == ["servers.sealed"])

		// As a newer version could have written it.
		do {
			_ = try storage.read(.servers, as: [Int].self)
			Issue.record("It was read.")
		} catch Storage.Failure.unknown(let unknown) {
			#expect(unknown.lastPathComponent == file.lastPathComponent)
		}

		do {
			_ = try Storage(folder: folder, key: SymmetricKey(size: .bits256)).read(.servers, as: Value.self)
			Issue.record("It was read.")
		} catch Storage.Failure.damaged {}

		// With another key, under another name, cut, and empty.
		#expect(throws: Storage.Failure.self) { try Storage(folder: folder, key: SymmetricKey(size: .bits256)).read(.servers, as: Value.self) }
		try FileManager.default.copyItem(at: file, to: folder.appendingPathComponent("devices.sealed"))
		#expect(throws: Storage.Failure.self) { try storage.read(.devices, as: Value.self) }
		try Data(contentsOf: file).dropLast().write(to: file)
		#expect(throws: Storage.Failure.self) { try storage.read(.servers, as: Value.self) }
		try Data().write(to: file)
		#expect(throws: Storage.Failure.self) { try storage.read(.servers, as: Value.self) }
	}

	// MARK: Limits

	@Test func framerFindsMessagesInAnyPieces() {
		let messages = [Data(), randomBytes(1), randomBytes(5_000), Data()]
		let stream = messages.reduce(Data()) { $0 + Framer.frame($1) }

		for size in [1, 3, 1_000, stream.count] {
			var framer = Framer()
			var found: [Data] = []

			for start in stride(from: 0, to: stream.count, by: size) { found += framer.add(stream.dropFirst(start).prefix(size), maximum: 5_000) ?? [] }

			#expect(found == messages)
		}

		var framer = Framer()

		#expect(framer.add(Data([0, 0, 19, 137]), maximum: 5_000) == nil)
	}

	@Test func backlogEndsWhenItIsFull() async {
		let backlog = Backlog<Data>(limit: 10)

		for _ in 0..<3 { backlog.add(Data(count: 4)) }

		#expect(backlog.isFull)

		var count = 0

		for await _ in backlog.elements { count += 1 }

		#expect(count == 2)
	}

	@Test func backlogHasRoomAgainAfterReading() async {
		let backlog = Backlog<Data>(limit: 10)
		var elements = backlog.elements.makeAsyncIterator()

		for _ in 0..<20 {
			backlog.add(Data(count: 8))
			#expect(await elements.next()?.count == 8)
		}

		#expect(!backlog.isFull)
	}

	@Test func outboxSendsWhatIsUrgentFirst() async {
		let outbox = Outbox(limit: 100)

		for (text, urgency) in [("picture", .last), ("line 1", .usual), ("pong", .first), ("line 2", .usual)] as [(String, Outbox.Urgency)] {
			outbox.add(Data(text.utf8), urgency: urgency)
		}

		outbox.finish()

		var texts: [String] = []

		for await message in outbox { texts.append(String(decoding: message, as: UTF8.self)) }

		#expect(texts == ["pong", "line 1", "line 2", "picture"])
		#expect(!outbox.isFull)
		outbox.add(Data(count: 101), urgency: .usual)
		#expect(!outbox.isFull)

		let small = Outbox(limit: 5)

		small.add(Data(count: 6), urgency: .first)
		#expect(small.isFull)
	}

	@Test func strangersFillNoLog() {
		var news = RareNews()
		var lines = 0

		for _ in 0..<1_000 where news.note("Somebody has knocked") != nil { lines += 1 }

		#expect(lines == 1)
		#expect(news.note("Something else") == "Something else.")
	}

	@Test func strangersNeverTakeThePlaceOfAPhone() async {
		let places = Places(strangerTime: .milliseconds(200))
		let gone = Locked<[String]>([])
		let phone = UUID()

		func take(_ name: String, for phone: UUID? = nil) -> Places.Guest {
			places.take(for: phone) { gone.withLock { $0.append(name) } }
		}

		let proven = take("proven")

		// First it only says so.
		places.prove(proven, is: phone)
		places.prove(proven, is: phone)

		for number in 1...6 { _ = take("stranger \(number)") }

		#expect(gone.withLock(\.self) == ["stranger 1", "stranger 2"])

		for number in 1...6 { places.prove(take("phone \(number)", for: phone), is: phone) }

		#expect(gone.withLock(\.self) == ["stranger 1", "stranger 2", "proven"])

		// On a busy computer, it can take much longer than their time.
		for _ in 0..<500 where gone.withLock(\.count) < 7 { await Task.pause(for: .milliseconds(10)) }

		await Task.pause(for: .milliseconds(200))
		#expect(gone.withLock(\.count) == 7)
		#expect(gone.withLock { Set($0) } == ["stranger 1", "stranger 2", "stranger 3", "stranger 4", "stranger 5", "stranger 6", "proven"])
	}

	@Test func aRemovedPhoneLosesItsConnections() {
		let places = Places()
		let gone = Locked<[String]>([])
		let phones = [UUID(), UUID()]

		for (number, phone) in [phones[0], phones[1], phones[0], nil].enumerated() {
			_ = places.take(for: phone) { gone.withLock { $0.append("\(number)") } }
		}

		places.dismiss(phones[0])
		places.dismiss(phones[0])
		#expect(gone.withLock(\.self) == ["0", "2"])
	}

	@Test func feedForgetsTheOldest() throws {
		var feed = Feed()

		for _ in 0..<Limits.events + 1_000 { _ = feed.add(Data("{}".utf8)) }

		#expect(feed.last == Limits.events + 1_000)
		#expect(feed.since(feed.last)?.isEmpty == true)
		#expect(feed.since(feed.last - Limits.events)?.count == Limits.events)
		#expect(feed.since(0) == nil)
		#expect(feed.since(feed.last + 1) == nil)

		for _ in 0..<20 { _ = feed.add(Data(count: 3 * 1024 * 1024)) }

		#expect(feed.since(feed.last - 10)?.count == 10)
		#expect(feed.since(feed.last - 20) == nil)
	}

	@Test func budgetLetsOthersWait() async {
		actor Loader {
			var budget = Budget(limitForPhone: 10, limit: 15)
			var now = 0, most = 0, done = 0

			func load(_ bytes: Int, for phone: UUID) async {
				await withCheckedContinuation { budget.enter(bytes, for: phone, begin: $0) }
				now += bytes
				most = max(most, now)
				await Task.pause(for: .milliseconds(5))
				now -= bytes
				done += 1
				budget.leave(bytes, for: phone)
			}
		}

		let loader = Loader(), phones = [UUID(), UUID(), UUID()]

		await withTaskGroup { group in
			for number in 0..<30 { group.addTask { await loader.load(number % 10 + 1, for: phones[number % 3]) } }
		}

		#expect(await loader.done == 30)
		#expect(await loader.most <= 15)
	}

	// MARK: Numbers from phones

	@Test(arguments: ["-1", "9223372036854775807", "-9223372036854775808", "9223372036854775808", "1e300", "1.5", "\"1\"", "null", "9007199254740993"])
	func strangeNumbersAreErrors(number: String) throws {
		let server = UUID()

		for question in [
			#""do": "delete", "entry": \#(number)"#, #""do": "edit", "text": "", "entry": \#(number)"#, #""do": "react", "emoji": "a", "isAdded": true, "entry": \#(number)"#,
			#""do": "topics", "board": \#(number)"#, #""do": "replies", "topic": \#(number)"#, #""do": "picture", "id": \#(number)"#,
			#""do": "read", "place": "board", "id": 1, "upTo": \#(number)"#, #""do": "stored", "upTo": \#(number)"#,
			#""do": "readMessages", "conversation": "a", "upTo": \#(number)"#, #""do": "upload", "upload": "a", "data": "", "offset": \#(number), "total": 5"#,
			#""do": "upload", "upload": "a", "data": "", "offset": 0, "total": \#(number)"#,
		] {
			#expect(throws: (any Error).self, "\(question)") {
				try JSONDecoder().decode(Question.self, from: Data("{\"server\": \"\(server)\", \(question)}".utf8))
			}
		}
	}

	@Test func uploadsRefuseWhatDoesNotFit() throws {
		var uploads = Uploads()

		func add(_ offset: Int, _ total: Int, _ count: Int, name: String = "a") throws -> Data? {
			try uploads.add(JSONDecoder().decode(Question.Upload.self,
				from: Data(#"{"upload": "\#(name)", "offset": \#(offset), "total": \#(total), "data": "\#(Data(repeating: 1, count: count).base64EncodedString())"}"#.utf8)))
		}

		#expect(throws: Problem.self) { try add(3, 10, 3) }
		#expect(try add(0, 10, 6) == nil)
		// Once more, because the answer was lost.
		#expect(try add(0, 10, 6) == nil)
		#expect(throws: Problem.self) { try add(7, 10, 3) }
		#expect(throws: Problem.self) { try add(6, 10, 5) }
		#expect(throws: Problem.self) { try add(6, 12, 4) }
		#expect(throws: Problem.self) { try add(6, 10, 0) }

		let whole = try #require(try add(6, 10, 4))

		#expect(whole.count == 10)
		// Until the server has it.
		#expect(uploads.bytes == 10)
		uploads.end(whole)
		#expect(uploads.bytes == 0)
		#expect(throws: Problem.self) { try add(0, Limits.upload + 1, 5) }
		#expect(throws: Problem.self) { try add(0, 0, 0) }
		#expect(throws: Problem.self) { try add(0, 10, 5, name: String(repeating: "a", count: Limits.name + 1)) }
		#expect(throws: Problem.self) { try add(0, Limits.upload, Limits.part + 1) }

		for name in ["b", "c", "d", "e"] { _ = try add(0, 10, 5, name: name) }

		#expect(uploads.bytes == 5 * Limits.uploadsAtOnce)

		// Those on their way to the server take places as well.
		for name in ["c", "d", "e"] { #expect(try add(5, 10, 5, name: name)?.count == 10) }

		#expect(throws: Problem.self) { try add(0, 10, 5, name: "f") }
		uploads.end(whole)
		#expect(try add(0, 10, 5, name: "f") == nil)
		#expect(uploads.bytes == 25)
		uploads.dropOld()
		#expect(uploads.bytes == 25)
		uploads.dropOld(after: .zero)
		#expect(uploads.bytes == 20)
	}

	// MARK: Texts

	@Test func textsAreCutBetweenCharacters() {
		#expect("Gruß".clipped(to: 4) == "Gru")
		#expect("a👨‍👩‍👧".clipped(to: 10) == "a")
		#expect("abc".clipped(to: 3) == "abc")
		// As they are in JSON.
		#expect("a\"\"b".clipped(to: 4) == "a\"")
		#expect("a\u{1}b".clipped(to: 7) == "a\u{1}")
		#expect(StyledText("abc", style: "x").clipped(to: 3) == StyledText("abc", style: "x"))
		#expect(StyledText("abcd", style: "x").clipped(to: 3) == StyledText("abc"))
		#expect(StyledText("abc", style: "xxxx").clipped(to: 3) == StyledText("abc"))
		#expect(Gateway.cleanName(" My\n\u{1B}[31mphone ") == "My  [31mphone")
		#expect(Gateway.cleanName("\n ") == nil)
	}

	@Test func personIDsAreReadBack() {
		let id = Person.ID(connection: UUID(), number: 4_000_000_000)

		#expect(Person.ID(id.text) == id)

		for text in ["", "-", "1", "\(UUID())", "\(UUID())-", "\(UUID())--1", "\(UUID())-4294967296"] { #expect(Person.ID(text) == nil) }
	}
}
