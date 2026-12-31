import Core
import Crypto
import Foundation
import Testing

@testable import Gateway

/// With a client that has the list of servers and the sessions.
struct OwnerTests {
	typealias Object = MadeUpPhone.Object

	private static let friend = Person.madeUp(5, "friend", isMember: true)

	private let owner = MadeUpOwner()
	private let world: World
	private let one = ClientServer(id: UUID(), name: "One", address: "one.example", login: "me", nick: "Me")
	private let two = ClientServer(id: UUID(), name: "", address: "two.example", login: "", nick: "")

	init() throws {
		world = try World(owner: owner)
	}

	private func wait(_ what: String, until isTrue: () async throws -> Bool) async throws {
		for _ in 0..<500 where try await !isTrue() { await Task.pause(for: .milliseconds(10)) }

		try #require(try await isTrue(), "\(what)")
	}

	private func snapshot(for device: UUID, at gateway: Gateway) async throws -> Object {
		// Otherwise, a phone has to wait for so many.
		world.clock.pass(Limits.snapshotPause)

		let phone = try await MadeUpPhone(device, at: gateway)

		try await phone.use()

		return try await phone.wait { $0["kind"] as? String == "snapshot" }["body"] as! Object
	}

	/// The names of the servers with their states. From then on, the events for this phone go there.
	private func servers(for device: UUID, at gateway: Gateway) async throws -> [String] {
		(try await snapshot(for: device, at: gateway)["servers"] as! [Object]).map { "\($0["name"]!) \(($0["state"] as! Object)["kind"]!)" }
	}

	/// All events of a kind so far. Whatever was sent before comes before an answer.
	private func events(_ name: String, of phone: MadeUpPhone) async throws -> [Object] {
		try await phone.ask("notifications")

		return phone.messages.compactMap { $0["body"] as? Object }.filter { $0["event"] as? String == name }
	}

	private func message(_ text: String, to phone: MadeUpPhone) async throws -> Object {
		try await phone.event("message") { ($0["message"] as? Object)?["text"] as? String == text }["message"] as! Object
	}

	/// The client may be telling one just when it turns Mobile Access off, and keeps the session.
	@Test func aSessionAfterTheEndIsNotFollowed() async throws {
		await world.gateway.setServers([one])
		await world.gateway.close()

		let session = MadeUpSession()

		await world.gateway.setSession(session, of: one.id)
		#expect(session.calls.withLock(\.self) == ["close"])
	}

	/// A phone has asked just before the client has turned it off.
	@Test func nothingIsAskedAfterTheEnd() async throws {
		await world.gateway.setServers([one])

		let phone = try await world.pair()

		try await phone.use()
		await world.gateway.close()
		try await phone.send(["kind": "ask", "id": "late", "body": ["do": "connect", "server": one.id.uuidString]])
		await Task.pause(for: .milliseconds(100))
		#expect(owner.calls.withLock(\.self).isEmpty)
	}

	private func open(_ server: ClientServer, at gateway: Gateway) async throws -> MadeUpSession {
		let session = MadeUpSession()

		await gateway.setSession(session, of: server.id)
		session.happen(.people([MadeUpSession.user, Self.friend]))
		session.happen(.state(.connected(.madeUp([.history]))))
		try await wait("it is connected") { await gateway.isConnected(to: server.id.uuidString) }

		return session
	}

	/// What all files have in them.
	private func contents() throws -> String {
		try FileManager.default.contentsOfDirectory(at: world.folder, includingPropertiesForKeys: nil).map { file in
			let name = Data(file.deletingPathExtension().lastPathComponent.utf8)

			return String(decoding: try AES.GCM.open(.init(combined: Data(contentsOf: file)), using: .init(data: world.key), authenticating: name), as: UTF8.self)
		}.joined()
	}

	// MARK: What the client tells

	@Test func phonesHaveTheListOfTheClient() async throws {
		let phone = try await world.pair(), other = try await world.pair("Other"), gateway = world.gateway

		try await phone.use()
		await gateway.setServers([one, two, one])
		#expect(try await events("server", of: phone).map { ($0["server"] as! Object)["name"] as? String } == ["One", "two.example"])

		let session = try await open(one, at: gateway)

		// What the server calls itself doesn't count.
		#expect(try await servers(for: other.device, at: gateway) == ["One connected", "two.example off"])
		await gateway.setServers([one, two])
		await gateway.setSession(nil, of: two.id)

		let count = try await events("server", of: phone).count
		var renamed = one

		renamed.name = "Uno"
		await gateway.setServers([two, renamed])
		#expect(try await events("server", of: phone).count == count + 1)
		#expect(try await servers(for: other.device, at: gateway) == ["two.example off", "Uno connected"])
		#expect(try await phone.ask("say", ["server": one.id.uuidString, "text": "Hi"])["entry"] != nil)
		#expect(session.calls.withLock(\.self) == ["say Hi"])

		await gateway.setSession(nil, of: one.id)
		#expect(session.calls.withLock(\.self).last == "close")
		#expect(try await phone.ask("say", ["server": one.id.uuidString, "text": "Hi"])["code"] as? String == "notConnected")
		#expect(try await servers(for: other.device, at: gateway) == ["two.example off", "Uno off"])
		#expect(try await events("serverRemoved", of: phone).isEmpty)
	}

	@Test func anotherSessionTakesThePlace() async throws {
		let phone = try await world.pair(), other = try await world.pair("Other"), gateway = world.gateway

		try await phone.use()
		await gateway.setServers([one])

		let first = try await open(one, at: gateway), second = try await open(one, at: gateway)

		first.happen(.problem("too late"))
		second.happen(.problem("in time"))
		_ = try await phone.event("problem") { $0["text"] as? String == "in time" }
		#expect(try await events("problem", of: phone).count == 1)
		#expect(first.calls.withLock(\.self) == ["close"])

		// One for a server that nobody knows is not read.
		let stray = MadeUpSession()

		await gateway.setSession(stray, of: two.id)
		#expect(stray.calls.withLock(\.self) == ["close"])
		// The same server comes back, as when the user has brought back a bookmark.
		await gateway.setServers([])
		await gateway.setServers([one])
		second.happen(.problem("too late"))
		#expect(try await servers(for: other.device, at: gateway) == ["One off"])
		#expect(try await events("problem", of: phone).count == 1)
	}

	@Test func anotherAddressBeginsAnew() async throws {
		let phone = try await world.pair(), gateway = world.gateway

		try await phone.use()
		await gateway.setServers([one])

		let session = try await open(one, at: gateway)

		session.happen(.said([.madeUp(7)]))
		session.happen(.message(.madeUp("Hi", with: Self.friend)))
		_ = try await message("Hi", to: phone)
		#expect(await gateway.markers[one.id]?.handled == 7)

		var moved = one

		moved.address = "another.example"
		await gateway.setServers([moved])
		#expect(session.calls.withLock(\.self).last == "close")
		#expect(await gateway.markers.isEmpty)

		let body = try await snapshot(for: phone.device, at: gateway), server = (body["servers"] as! [Object])[0]

		#expect((server["state"] as! Object)["kind"] as? String == "off")
		#expect((server["lines"] as! [Object]).isEmpty)
		#expect((body["messages"] as! [Object]).count == 1)
	}

	@Test func thereIsALimit() async throws {
		let phone = try await world.pair()
		let many = (0...Limits.serversOfClient).map { ClientServer(id: UUID(), name: "\($0)", address: "\($0).example", login: "", nick: "") }

		try await phone.use()
		await world.gateway.setServers(many)
		#expect(await world.gateway.accounts.count == Limits.serversOfClient)
		#expect(try await phone.ask("addServer", ["address": "one.example"])["text"] as? String == "There are too many servers already.")
		#expect(owner.calls.withLock { $0.isEmpty })
	}

	// MARK: Passwords

	@Test func noPasswordComesIn() async throws {
		let phone = try await world.pair(), gateway = world.gateway

		try await phone.use()
		try await gateway.allowAdmin(true, for: phone.device)
		owner.next.withLock { $0 = one.id }
		await gateway.setServers([one])

		let server = one.id.uuidString

		#expect(try await phone.ask("addServer", ["address": "one.example", "login": "me", "password": "first secret"])["server"] as? String == server)
		#expect(try await phone.ask("changeServer", ["server": server, "password": "second secret"]).isEmpty)

		let session = try await open(one, at: gateway)

		#expect(try await phone.ask("changeAccount", ["server": server, "kind": "user", "name": "me", "changes": ["password": "third secret"]]).isEmpty)
		#expect(session.changes.withLock { $0.last?.password } == "third secret")
		session.happen(.message(.madeUp("Hi", with: Self.friend)))
		_ = try await message("Hi", to: phone)
		#expect(owner.calls.withLock(\.self) == ["add one.example me first secret ", "change - - second secret -"])
		owner.failure.withLock { $0 = .failed(reason: "No") }
		try await phone.ask("changeServer", ["server": server, "password": "fourth secret"])
		await gateway.close()

		let everything = try contents()

		#expect(everything.contains("one.example") && everything.contains("Hi"))

		for text in [everything, "\(world.log.withLock(\.self))", "\(phone.messages)"] { #expect(!text.contains("secret")) }

		#expect(await gateway.accounts.allSatisfy(\.password.isEmpty))
	}

	// MARK: What phones want

	/// The client tells the list before or after its answer.
	@Test(arguments: [true, false]) func aServerIsThereWithTheAnswer(isListFirst: Bool) async throws {
		let phone = try await world.pair(), gateway = world.gateway, new = two

		try await phone.use()
		await gateway.setServers([one])
		owner.next.withLock { $0 = new.id }

		if isListFirst { owner.beforeAnswer.withLock { $0 = { [one] _ in await gateway.setServers([one, new]) } } }

		try await phone.send(["kind": "ask", "id": "add", "body": ["do": "addServer", "address": "two.example", "nick": "Two"]])

		if !isListFirst {
			try await wait("the client is asked") { owner.calls.withLock { !$0.isEmpty } }
			await Task.pause(for: .milliseconds(100))
			#expect(!phone.messages.contains { $0["id"] as? String == "add" })
			await gateway.setServers([one, new])
		}

		let answer = try await phone.wait { $0["id"] as? String == "add" }

		#expect((answer["body"] as? Object)?["server"] as? String == new.id.uuidString)
		#expect(try await phone.ask("connect", ["server": new.id.uuidString]).isEmpty)
		#expect(owner.calls.withLock(\.self) == ["add two.example   Two", "connect"])

		// The phone knows the server before the answer.
		let order = phone.messages.compactMap { $0["id"] as? String ?? ($0["body"] as? Object)?["event"] as? String }

		#expect(order.lastIndex(of: "server")! < order.firstIndex(of: "add")!)
	}

	@Test func theClientDoesWhatIsUpToIt() async throws {
		let phone = try await world.pair(), server = one.id.uuidString

		try await phone.use()
		await world.gateway.setServers([one])

		let session = try await open(one, at: world.gateway)
		let picture = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
		let questions: [(String, Object)] = [("changeServer", ["address": "new.example", "password": "new secret", "nick": "New"]), ("connect", [:]), ("disconnect", [:]), ("setNick", ["text": "Nick"]),
			("setStatus", ["text": "away"]), ("setIcon", ["data": picture.base64EncodedString()]), ("setIcon", [:]), ("removeServer", [:])]

		for (task, body) in questions { #expect(try await phone.ask(task, body.merging(["server": server]) { $1 }).isEmpty) }

		#expect(owner.calls.withLock(\.self) == ["change new.example - new secret New", "connect", "disconnect", "nick Nick", "status away", "picture 8", "picture 0", "remove"])
		// It has told nothing yet, so nothing has changed.
		#expect(session.calls.withLock(\.self).isEmpty)
		#expect(try await servers(for: phone.device, at: world.gateway) == ["One connected"])
		#expect(await world.gateway.picture == nil)
		// The client would send the password that it has to the other address.
		#expect(try await phone.ask("changeServer", ["server": server, "address": "elsewhere.example"])["code"] as? String == "needsPassword")
		#expect(owner.calls.withLock(\.count) == 8)

		owner.failure.withLock { $0 = .failed(reason: "The password is wrong.") }

		for (task, body) in questions {
			let error = try await phone.ask(task, body.merging(["server": server]) { $1 })

			#expect(error["code"] as? String == "failed" && error["text"] as? String == "The password is wrong.")
		}

		#expect(try await phone.ask("addServer", ["address": "x"])["text"] as? String == "The password is wrong.")

		let count = owner.calls.withLock { $0.count }

		// What makes no sense doesn't get there.
		#expect(try await phone.ask("connect", ["server": two.id.uuidString])["code"] as? String == "notPossible")
		#expect(try await phone.ask("setIcon", ["data": Data("GIF89a".utf8).base64EncodedString()])["code"] as? String == "failed")
		#expect(try await phone.ask("setNick", ["server": server, "text": String(repeating: "x", count: Limits.word + 1)])["code"] as? String == "tooLarge")
		#expect(owner.calls.withLock { $0.count } == count)
	}

	@Test func aSilentClientHoldsUpNothing() async throws {
		let phone = try await world.pair(), other = try await world.pair("Other")

		try await phone.use()
		await world.gateway.setServers([one, two])
		owner.silent.withLock { $0 = [one.id] }
		try await phone.send(["kind": "ask", "id": "silent", "body": ["do": "connect", "server": one.id.uuidString]])
		try await wait("the client is asked") { owner.calls.withLock { !$0.isEmpty } }
		#expect(try await phone.ask("connect", ["server": two.id.uuidString]).isEmpty)
		#expect(try await phone.ask("removeDevice", ["id": other.device.uuidString]).isEmpty)
		#expect(!phone.messages.contains { $0["id"] as? String == "silent" })

		let error = try await phone.wait { $0["id"] as? String == "silent" }["error"] as? Object

		#expect(error?["code"] as? String == "unanswered")
		// One that was added, but is never told.
		#expect(try await phone.ask("addServer", ["address": "three.example"])["code"] as? String == "unanswered")
		try await wait("nobody waits for it") { await world.gateway.arrivals.isEmpty }
		owner.silent.withLock { $0 = [] }
		#expect(try await phone.ask("connect", ["server": one.id.uuidString]).isEmpty)
	}

	// MARK: A new start

	@Test func aNewStartKeepsWhatBelongsToTheServers() async throws {
		let phone = try await world.pair()

		try await phone.use()
		await world.gateway.setServers([one, two])

		let session = try await open(one, at: world.gateway), conversation = UUID()

		session.happen(.said([.madeUp(7)]))
		session.happen(.message(.madeUp("Hi", with: Self.friend, in: conversation)))

		let first = try await message("Hi", to: phone)

		session.happen(.messagesRead(conversation))
		_ = try await phone.event("messagesRead")
		await world.gateway.close()

		let gateway = try world.restart()

		await gateway.start()

		// Phones come before the client knows its list, and see that of before.
		let again = try await MadeUpPhone(phone.device, at: gateway)

		try await again.use()

		let body = try await again.wait { $0["kind"] as? String == "snapshot" }["body"] as! Object, name = first["conversation"] as! String

		#expect((body["servers"] as! [Object]).map { ($0["state"] as! Object)["kind"] as! String } == ["off", "off"])
		#expect((body["messages"] as! [Object]).map { $0["id"] as? String } == [first["id"] as? String])
		#expect(body["readMessages"] as? [String: Int] == [name: first["mail"] as! Int])
		// Nothing was changed, so nobody hears of anything.
		await gateway.setServers([one, two])
		#expect(try await events("server", of: again).isEmpty)

		let next = try await open(one, at: gateway)

		#expect(await gateway.markers[one.id]?.handled == 7)
		next.happen(.message(.madeUp("Again", with: Self.friend)))

		let second = try await message("Again", to: again)

		#expect(second["conversation"] as? String == name)
		#expect(second["mail"] as! Int > first["mail"] as! Int)
		#expect(try await events("message", of: again).count == 1)

		// Only the list of the client says that one is gone.
		await gateway.setServers([two])
		#expect(try await events("serverRemoved", of: again).map { $0["server"] as? String } == [one.id.uuidString])
		#expect(next.calls.withLock(\.self) == ["close"])
		#expect(await gateway.markers[one.id] == nil)
		try await wait("its messages are gone") { try world.storedMailbox()?.items.isEmpty == true }
		await gateway.close()
		#expect(try await servers(for: phone.device, at: world.restart()) == ["two.example off"])
	}

	@Test func aListThatCouldNotBeStoredIsTriedAgain() async throws {
		let phone = try await world.pair(), obstacle = world.folder.appendingPathComponent("servers.sealed.new/x")

		try FileManager.default.createDirectory(at: obstacle, withIntermediateDirectories: true)
		await world.gateway.setServers([one])
		#expect(try await servers(for: phone.device, at: world.gateway) == ["One off"])
		#expect(try await servers(for: phone.device, at: world.restart()) == [])
		try FileManager.default.removeItem(at: obstacle.deletingLastPathComponent())
		await world.gateway.setServers([one])
		#expect(try await servers(for: phone.device, at: world.restart()) == ["One off"])
	}
}

private extension Gateway {
	var accounts: [ServerAccount] { servers.map(\.account) }
}
