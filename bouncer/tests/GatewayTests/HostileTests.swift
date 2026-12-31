import Core
import Crypto
import Foundation
import Testing
#if os(Windows)
import WinSDK
#endif

@testable import Gateway

#if os(Windows)
/// WinSDK has one as well.
private typealias UUID = Foundation.UUID
#endif

/// What a phone or whoever stands between can do to harm others.
struct HostileTests {
	typealias Object = MadeUpPhone.Object

	/// A phone with its encryption, whose messages go directly to the gateway.
	private struct Caller {
		private let own = P256.KeyAgreement.PrivateKey()
		private let fixed: SymmetricKey
		private let token: Data
		let hello: Data
		let sent = Locked<[Data]>([])
		let incoming = Backlog<Data>.forStranger()

		init(_ phone: MadeUpPhone, at gateway: Gateway) async throws {
			let sender = own.publicKey.x963Representation, device = await gateway.devices.first { $0.id == phone.device }!

			token = device.token.data
			fixed = try await own.sharedSecretFromKeyAgreement(with: gateway.identity.agreementKey().publicKey).material
			hello = try sender + AES.GCM.seal(Data(#"{"device": "\#(Base64URL(device.tokenHash).text)", "versions": [1]}"#.utf8),
				using: Derivation.key(from: fixed, salt: sender, for: "hello")).combined!
		}

		var wire: Wire {
			Wire(name: WayIn.relay.rawValue, incoming: incoming, send: { [sent] message in sent.withLock { $0.append(message) } }, close: { [incoming] in incoming.finish() })
		}

		/// What encrypts the messages of the phone, from the answer of the gateway.
		func cipher() throws -> LineCipher {
			let answer = sent.withLock { $0[0] }, fresh = try own.sharedSecretFromKeyAgreement(with: .init(x963Representation: answer)).material

			return LineCipher(key: Derivation.key(from: SymmetricKey(data: fresh.bytes + fixed.bytes + token), salt: own.publicKey.x963Representation + answer, for: "up"))
		}
	}

	private let world: World

	init() throws {
		world = try World()
	}

	private func wait(_ what: String, until isTrue: () async -> Bool) async throws {
		for _ in 0..<500 where await !isTrue() { await Task.pause(for: .milliseconds(10)) }

		try #require(await isTrue(), "\(what)")
	}

	private func snapshots(for phone: MadeUpPhone) -> Int { phone.messages.count { $0["kind"] as? String == "snapshot" } }

	// MARK: Memory

	@Test func aPhoneHasOneRoomForAllItsLines() {
		var phone: Phone? = Phone(after: .init(messages: 0, chatLines: 0))
		let lines = (0..<4).map { _ in Line(device: UUID()) }, size = Limits.waiting - 1

		lines.forEach { phone?.open($0) }

		for (index, line) in lines.enumerated() {
			line.send(Data(count: size))
			#expect(line.messages.isFull == (index >= Limits.waitingForPhone / Limits.waiting), "\(index)")
		}

		let room = phone!.outgoing

		phone = nil
		#expect(!room.enter(Limits.waiting))
	}

	@Test func whatNobodyTakesGoesWithItsLine() async {
		let whole = Room(limit: 10)
		var outbox: Outbox? = Outbox(limit: 8), backlog: Backlog<Data>? = Backlog(limit: 1)

		outbox?.count(in: whole)
		backlog?.raiseLimit(to: 8, in: whole)
		outbox?.add(Data(count: 5), urgency: .usual)
		backlog?.add(Data(count: 5))
		#expect(!whole.enter(1))
		#expect(await outbox?.first { _ in true }?.count == 5)
		#expect(whole.enter(5))
		whole.leave(5)
		backlog?.add(Data(count: 6))
		#expect(backlog?.isFull == true)
		(outbox, backlog) = (nil, nil)
		#expect(whole.enter(10))
	}

	@Test func whatComesAfterTheEndOfALineIsNotKept() async {
		let whole = Room(limit: 10), backlog = Backlog<Data>(limit: 1)

		backlog.raiseLimit(to: 8, in: whole)
		backlog.add(Data(count: 5))
		await backlog.clear()
		#expect(whole.enter(10))
		whole.leave(10)

		for _ in 0..<5 { backlog.add(Data(count: 7)) }

		#expect(whole.enter(10))
	}

	@Test func manySmallMessagesAreTooMuchAsWell() {
		let outbox = Outbox()

		for _ in 0..<Limits.waitingMessages { outbox.add(Data("pong".utf8), urgency: .first) }

		#expect(!outbox.isFull)
		outbox.add(Data("pong".utf8), urgency: .first)
		#expect(outbox.isFull)
	}

	/// It says that it is there, but takes nothing.
	@Test func aPhoneThatTakesNothingIsSentAway() async throws {
		let line = Line(device: UUID()), key = SymmetricKey(size: .bits256)
		let (closing, closed) = AsyncStream<Void>.makeStream()
		let wire = Wire(name: "a test", incoming: Backlog(), send: { _ in for await _ in closing {} }, close: { closed.finish() })

		for _ in 0..<4 { line.send(Data(count: Limits.waiting / 3)) }

		#expect(line.messages.isFull)
		await #expect(throws: Line.Failure.tooMuch) {
			try await line.run(on: wire, up: LineCipher(key: key), down: LineCipher(key: key), drainTime: .milliseconds(100)) { _ in }
		}
	}

	@Test func aMessageThatIsNotCompleteCounts() async throws {
		let whole = Room(limit: Limits.message)
		let wires = (0..<2).map { _ in
			let (stream, bytes) = AsyncStream<Data>.makeStream()

			return (Wire(name: "a test", stream: stream, write: { _ in }, close: {}), bytes)
		}
		// All but the last byte.
		let part = Framer.frame(Data(count: Limits.message * 2 / 3)).dropLast()

		for (wire, bytes) in wires {
			wire.incoming.raiseLimit(to: Limits.waiting, in: whole)
			bytes.yield(Data(part))
		}

		try await wait("one of them is too much") { wires.contains { $0.0.incoming.isFull } }
		#expect(wires.count { $0.0.incoming.isFull } == 1)

		// Nor may it say that a larger one comes.
		let (stream, bytes) = AsyncStream<Data>.makeStream(), wire = Wire(name: "a test", stream: stream, write: { _ in }, close: {})

		wire.incoming.raiseLimit(to: Limits.waiting, in: Room(limit: Limits.waiting))
		bytes.yield(Data(Framer.frame(Data(count: Limits.message + LineCipher.tagLength)).prefix(4)))
		bytes.yield(Data(count: Limits.message + LineCipher.tagLength))
		bytes.yield(Data([0, 0x40, 0, 0x11]))

		var sizes: [Int] = []

		for await message in wire.incoming.elements { sizes.append(message.count) }

		#expect(sizes == [Limits.message + LineCipher.tagLength])
	}

	@Test func tooManyRequestsAreRefused() async throws {
		let (bytes, key) = try await world.envelope(["kind": "ways"])
		let answer = try #require(try await world.gateway.refuse(bytes))

		#expect(try AES.GCM.open(.init(combined: answer), using: key) == Data(#"{"refusal":"failed"}"#.utf8))
		#expect(try await world.gateway.refuse(Data(count: 100)) == nil)
	}

	// MARK: Snapshots

	@Test func snapshotsHaveAPace() async throws {
		let phone = try await world.pair()

		for _ in 0..<Limits.snapshots + 5 { try await phone.use("another") }

		try await wait("the first ones") { snapshots(for: phone) == Limits.snapshots }

		// Without a snapshot, nothing else of this time has a meaning for the phone.
		let count = phone.messages.count

		try await world.gateway.rename("Another name")
		try await phone.send(["kind": "ping", "number": 0])
		_ = try await phone.wait { $0["kind"] as? String == "pong" }
		#expect(phone.messages.count == count + 1)
		world.clock.pass(Limits.snapshotPause)
		try await wait("one more, with what has happened") { snapshots(for: phone) == Limits.snapshots + 1 }
		try await world.gateway.rename("A third name")
		_ = try await phone.event("bouncer") { $0["name"] as? String == "A third name" }
		await Task.pause(for: Limits.snapshotPause + .milliseconds(500))
		#expect(snapshots(for: phone) == Limits.snapshots + 1, "only the last one was waiting")
	}

	/// On all ways, and because one of them ends again and again.
	@Test func aPhoneThatComesBackDoesNotWait() async throws {
		let phone = try await world.pair()

		for number in 1...8 {
			try await phone.open()
			try await phone.use("another")
			try await wait("the snapshot") { snapshots(for: phone) == number }
		}
	}

	@Test func aPhoneThatKnowsAllAgainDoesNotWait() async throws {
		let phone = try await world.pair(), epoch = await world.gateway.feed.epoch

		for _ in 0..<Limits.snapshots + 1 { try await phone.use("another") }

		try await phone.use(epoch, 0)
		try await world.gateway.rename("Another name")
		_ = try await phone.event("bouncer")
		world.clock.pass(Limits.snapshotPause)
		await Task.pause(for: Limits.snapshotPause + .milliseconds(500))
		#expect(snapshots(for: phone) == Limits.snapshots)
	}

	// MARK: Places

	/// Whoever has seen how a line begins can say the same again, but nothing after it.
	@Test func whoOnlyRepeatsIsNotThePhone() async throws {
		let phone = try await world.pair(), caller = try await Caller(phone, at: world.gateway), gateway = world.gateway
		let proven = Locked<[UUID]>([])
		let before = await gateway.devices[0].lastUse

		await gateway.leave(phone.line)

		let work = Task { await gateway.serve(caller.wire) { phone in proven.withLock { $0.append(phone) } } }

		caller.incoming.add(caller.hello)
		// The answer and the welcome.
		try await wait("the welcome") { caller.sent.withLock(\.count) == 2 }
		#expect(proven.withLock(\.self) == [phone.device])
		#expect(await !gateway.overview.phones[0].isConnected)
		#expect(await gateway.devices[0].lastUse == before)

		var cipher = try caller.cipher()

		caller.incoming.add(try cipher.seal(Data(#"{"kind":"ping"}"#.utf8)))
		try await wait("the pong") { caller.sent.withLock(\.count) == 3 }
		try await wait("it is proven") { proven.withLock(\.self) == [phone.device, phone.device] }
		#expect(await gateway.overview.phones[0].isConnected)
		#expect(await gateway.devices[0].lastUse > before)
		caller.incoming.add(try cipher.seal(Data(#"{"kind":"ping"}"#.utf8)))
		try await wait("the next pong") { caller.sent.withLock(\.count) == 4 }
		#expect(proven.withLock(\.count) == 2)
		caller.incoming.finish()
		await work.value
		#expect(await !gateway.overview.phones[0].isConnected)
	}

	@Test func whoOnlyRepeatsTakesNoPlace() {
		let places = Places(), gone = Locked<[String]>([]), phone = UUID()

		func take(_ name: String, for phone: UUID? = nil) -> Places.Guest {
			places.take(for: phone) { gone.withLock { $0.append(name) } }
		}

		let real = take("real")

		places.prove(real, is: phone)
		places.prove(real, is: phone)

		// By the relay or iroh, and by WebRTC.
		for number in 1...Limits.connections { places.prove(take("repeated \(number)"), is: phone) }

		#expect(gone.withLock(\.self).isEmpty)
		_ = take("offered", for: phone)
		#expect(gone.withLock(\.self) == ["repeated 1"])

		for number in 1...Limits.connections {
			let guest = take("later \(number)", for: phone)

			places.prove(guest, is: phone)
		}

		#expect(gone.withLock { $0.last } == "real")
		places.dismiss(phone)
		#expect(gone.withLock { Set($0).count } == 2 * Limits.connections + 2)
	}

	// MARK: Notifications

	@Test(arguments: [
		"https://web.push.apple.com/QOXiDz", "https://fcm.googleapis.com/fcm/send/abc:def", "https://updates.push.services.mozilla.com/wpush/v2/gAAA",
		"https://wns2-par02p.notify.windows.com/w/?token=BQ%2f%2b", "https://web.push.apple.com:443/a",
	])
	func pushServicesAreUsable(address: String) throws {
		#expect(PushAddress.isUsable(URL(string: address)!, trusted: []))
	}

	@Test(arguments: [
		"http://web.push.apple.com/a", "https://web.push.apple.com:8443/a", "https://user@web.push.apple.com/a", "https://a:b@web.push.apple.com/a",
		"https://web.push.apple.com@10.0.0.1/a", "https:///a", "https://localhost/a", "https://router/a", "https://127.0.0.1/a", "https://127.1/a", "https://2130706433/a",
		"https://0x7f000001/a", "https://0x7f.1/a", "https://0177.0.0.1/a", "https://127.0.0.1./a", "https://192.168.1.1/a", "https://169.254.169.254/latest", "https://8.8.8.8/a",
		"https://[::1]/a", "https://[::ffff:127.0.0.1]/a", "https://[fe80::1%25en0]/a", "https://[fd00::1]/a", "https://[2606:4700::1111]/a", "https://%31%32%37.0.0.1/a",
		"https://\u{2460}27.0.0.1/a", "https://127\u{3002}0\u{3002}0\u{3002}1/a", "https://web.push.apple.com", "file:///etc/passwd",
	])
	func otherAddressesAreNot(address: String) async throws {
		guard let url = URL(string: address) else { return }

		#expect(!PushAddress.isUsable(url, trusted: []))

		let phone = try await world.pair()

		#expect(try await phone.ask("subscribe", Self.subscription(address))["code"] as? String == "failed")
		#expect(await world.gateway.devices[0].subscription == nil)
	}

	@Test func onlyPublicAddressesCount() async throws {
		func isPublic(_ text: String) throws -> Bool {
			var four = in_addr(), six = in6_addr()

			if inet_pton(AF_INET, text, &four) == 1 { return PushAddress.isPublic(withUnsafeBytes(of: four, Array.init)) }

			try #require(inet_pton(AF_INET6, text, &six) == 1)

			return PushAddress.isPublic(withUnsafeBytes(of: six, Array.init))
		}

		for text in ["17.188.143.34", "142.250.185.74", "9.255.255.255", "11.0.0.0", "100.63.255.255", "100.128.0.0", "172.15.255.255", "172.32.0.0", "192.167.255.255", "192.169.0.0",
			"198.17.255.255", "198.20.0.0", "223.255.255.255", "2a00:1450:4001:82a::200a", "2620:149:208:4302::a", "2603:1030::1", "64:ff9b::808:808"] {
			#expect(try isPublic(text), "\(text)")
		}

		for text in ["0.0.0.0", "10.0.0.1", "10.255.255.255", "100.64.0.1", "100.127.255.255", "127.0.0.1", "127.255.255.255", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.0.0.1",
			"192.0.2.1", "192.168.0.1", "198.18.0.1", "198.19.255.255", "198.51.100.1", "203.0.113.1", "224.0.0.1", "239.255.255.255", "240.0.0.1", "255.255.255.255", "::", "::1",
			"::ffff:127.0.0.1", "::ffff:8.8.8.8", "::7f00:1", "fe80::1", "fec0::1", "fc00::1", "fd12::1", "ff02::1", "64:ff9b::a00:1", "64:ff9b:1::1", "100::1", "2001::1", "2001:db8::1",
			"2002:7f00:1::1", "3fff::1", "5f00::1"] {
			#expect(try !isPublic(text), "\(text)")
		}

		#expect(!PushAddress.isPublic([]))

		// What a name leads to. This one never needs a network.
		#expect(try await !PushAddress.isPublic(URL(string: "https://localhost/a")!, trusted: []))
		#expect(try await PushAddress.isPublic(URL(string: "https://localhost/a")!, trusted: ["localhost"]))
	}

	/// As an older version has stored it.
	@Test func nothingIsSentToWhatWasStoredBefore() async throws {
		let phone = try await world.pair()

		#expect(try await phone.ask("subscribe", Self.subscription("https://push.example/a")).isEmpty)

		let stored = try JSONEncoder().encode(await world.gateway.devices[0].subscription)
		let subscription = try JSONDecoder().decode(Subscription.self, from: Data(String(decoding: stored, as: UTF8.self).replacing("push.example", with: "localhost:9").utf8))

		#expect(subscription.endpoint.port == 9)
		#expect(try await WebPush.send(Data(), to: subscription, contact: subscription.endpoint, trusted: []) == .notPublic)
		// There it would really go.
		await #expect(throws: URLError.self) { try await WebPush.send(Data(), to: subscription, contact: subscription.endpoint, trusted: ["localhost"]) }
	}

	private static func subscription(_ address: String) -> Object {
		["subscription": ["endpoint": address, "auth": "BTBZMqHH6r4Tts7J_aSIgg",
			"p256dh": "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"], "key": Base64URL(P256.Signing.PrivateKey().rawRepresentation).text]
	}
}
