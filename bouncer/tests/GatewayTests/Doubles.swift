import Core
import Crypto
import Foundation
import Testing

@testable import Gateway

/// A server that only exists in the test. It does what is asked and writes down what it was.
final class MadeUpSession: ServerSession, @unchecked Sendable {
	static let connection = UUID()
	static let user = Person(id: .init(connection: connection, number: 1), nick: "Me", login: "me", status: "", isMember: true, isIdle: false, isAdmin: false, icon: nil)

	let events: AsyncStream<SessionEvent>
	let calls = Locked<[String]>([])
	/// What is thrown in place of an answer.
	let failure = Locked<SessionError?>(nil)
	let entries = Locked<[Entry]>([])
	/// The one with the latest entry first.
	let topics = Locked<[BoardTopic]>([])
	/// How long everything takes.
	let delay = Locked(Duration.zero)
	/// What has begun, and is in `calls` when it is done.
	let begun = Locked<[String]>([])
	let contents = Locked<[Picture.ID: Data]>([:])
	let loads = Locked((now: 0, most: 0))
	/// What `accounts`, `applications` and `pages` return, and what an account was changed to.
	let accountNames = Locked<[AccountID]>([])
	let applicants = Locked<[Application]>([])
	let sysopPages = Locked<[SysopPage]>([])
	let changes = Locked<[AccountChanges]>([])
	/// With whom there can be private messages.
	private let people = Locked<[Person]>([])
	private let conversations = Locked<[UUID: Person]>([:])
	private let emit: AsyncStream<SessionEvent>.Continuation

	init() {
		(events, emit) = AsyncStream.makeStream()
	}

	func happen(_ event: SessionEvent) {
		switch event {
		case .people(let all): people.withLock { $0 = all }
		case .message(let message): conversations.withLock { $0[message.conversation] = message.person }
		default: break
		}

		emit.yield(event)
	}

	private func note(_ call: String) async throws(SessionError) {
		begun.withLock { $0.append(call) }
		await Task.pause(for: delay.withLock(\.self))
		calls.withLock { $0.append(call) }

		if let failure = failure.withLock(\.self) { throw failure }
	}

	func connect() async { calls.withLock { $0.append("connect") } }

	func close() async {
		calls.withLock { $0.append("close") }
		emit.finish()
	}

	func acceptCertificate(_ fingerprint: String) async throws(SessionError) { try await note("accept \(fingerprint)") }

	func say(_ text: StyledText, isAction: Bool, answering: EntryID?, pictures: [Picture.ID]) async throws(SessionError) -> EntryID? {
		try await note("say \(text.string)")

		return 1_000
	}

	func setTopic(_ text: StyledText) async throws(SessionError) { try await note("topic \(text.string)") }

	func history(before: EntryID?, limit: Int) async throws(SessionError) -> Listing<Entry> {
		await Task.pause(for: delay.withLock(\.self))

		let known = entries.withLock { $0.filter { $0.id! < before ?? .max } }

		return Listing(known.suffix(limit), older: known.count > limit ? known[known.count - limit].id : nil)
	}

	func edit(_ entry: EntryID, text: StyledText, title: String?) async throws(SessionError) { try await note("edit \(entry)") }
	func delete(_ entry: EntryID, withReplies: Bool) async throws(SessionError) { try await note("delete \(entry)") }
	func react(with emoji: String, to entry: EntryID, isAdded: Bool) async throws(SessionError) { try await note("react \(entry)") }
	func markAsRead(_ place: Place, upTo entry: EntryID) async throws(SessionError) { try await note("read \(place) \(entry)") }
	func markAsRead(conversation: UUID) async { calls.withLock { $0.append("read \(conversation)") } }
	func send(_ text: StyledText, to person: Person.ID, pictures: [Picture.ID]) async throws(SessionError) {
		try await note("send \(text.string) to \(person.number)")

		if let person = people.withLock({ $0.first { $0.id == person } }) { happen(.message(.madeUp(text.string, with: person, isOwn: true))) }
	}

	func send(_ text: StyledText, toConversation conversation: UUID, pictures: [Picture.ID]) async throws(SessionError) {
		try await note("send \(text.string) in \(conversation)")

		if let person = conversations.withLock({ $0[conversation] }) { happen(.message(.madeUp(text.string, with: person, in: conversation, isOwn: true))) }
	}

	func beginChat(with people: [Person.ID]) async throws(SessionError) -> UUID {
		try await note("begin with \(people.map(\.number))")

		let chat = UUID(), all = self.people.withLock(\.self)

		happen(.chat(PrivateChat(id: chat, people: [Self.user] + people.compactMap { id in all.first { $0.id == id } })))

		return chat
	}

	func invite(_ people: [Person.ID], to chat: UUID) async throws(SessionError) { try await note("invite \(people.map(\.number)) to \(chat)") }

	func join(_ invitation: UUID) async throws(SessionError) {
		try await note("join \(invitation)")
		happen(.invitations([]))
		happen(.chat(PrivateChat(id: invitation, people: [Self.user])))
	}

	func decline(_ invitation: UUID) async throws(SessionError) {
		try await note("decline \(invitation)")
		happen(.invitations([]))
	}

	func say(_ text: StyledText, in chat: UUID, isAction: Bool, pictures: [Picture.ID]) async throws(SessionError) {
		try await note("\(isAction ? "act" : "say") \(text.string) in \(chat)")
		happen(.message(.line(text.string, by: Self.user, in: chat, kind: isAction ? .action : .said, isOwn: true)))
	}

	func leave(_ chat: UUID) async throws(SessionError) {
		try await note("leave \(chat)")
		happen(.chatLeft(chat))
	}

	func topics(on board: EntryID, before: EntryID?, limit: Int) async throws(SessionError) -> Listing<BoardTopic> {
		Listing(topics.withLock { Array($0.prefix(limit)) }, older: nil)
	}

	func replies(to topic: EntryID, before: EntryID?, limit: Int) async throws(SessionError) -> Listing<Entry> {
		try await history(before: before, limit: limit)
	}

	func beginTopic(_ title: String, text: StyledText, on board: EntryID, pictures: [Picture.ID]) async throws(SessionError) -> EntryID? { nil }
	func reply(_ text: StyledText, to topic: EntryID, answering: EntryID?, pictures: [Picture.ID]) async throws(SessionError) -> EntryID? { nil }

	func upload(_ picture: Data) async throws(SessionError) -> Picture {
		try await note("upload")
		contents.withLock { $0[77] = picture }

		return Picture(id: 77, format: "png", size: picture.count, name: "", width: 1, height: 1)
	}

	func content(of picture: Picture) async throws(SessionError) -> Data {
		loads.withLock { $0 = ($0.now + 1, max($0.most, $0.now + 1)) }

		defer { loads.withLock { $0.now -= 1 } }

		try await note("content \(picture.id)")

		return contents.withLock { $0[picture.id] } ?? Data()
	}

	func icon(_ icon: String) async throws(SessionError) -> Data { Data(icon.utf8) }
	func profilePicture(of login: String) async throws(SessionError) -> Data? { login == "painter" ? Data("painted".utf8) : nil }
	func setNick(_ nick: String) async { calls.withLock { $0.append("nick \(nick)") } }
	func setStatus(_ status: String) async { calls.withLock { $0.append("status \(status)") } }
	func setPicture(_ picture: Data?) async { calls.withLock { $0.append("picture \(picture?.count ?? 0)") } }

	// MARK: Administration

	func peopleDetails() async throws(SessionError) -> [PersonDetails] {
		people.withLock(\.self).map { PersonDetails(person: $0.id, client: "Client of \($0.nick)", onlineSince: .now, activeSince: nil) }
	}

	func details(of person: Person.ID) async throws(SessionError) -> PersonDetails {
		PersonDetails(person: person, client: "Client", onlineSince: nil, activeSince: nil, address: "10.0.0.1", host: "")
	}

	func kick(_ person: Person.ID, reason: String) async throws(SessionError) { try await note("kick \(person.number) \(reason)") }

	func ban(_ person: Person.ID, reason: String) async throws(SessionError) -> Bool? {
		try await note("ban \(person.number) \(reason)")

		return false
	}

	func bans() async throws(SessionError) -> [Ban] { [] }
	func liftBan(_ ban: EntryID) async throws(SessionError) { try await note("lift \(ban)") }
	func accounts() async throws(SessionError) -> [AccountID] { accountNames.withLock(\.self) }
	func groups(of users: [String]) async throws(SessionError) -> [String: String] { Dictionary(uniqueKeysWithValues: users.map { ($0, "crew") }) }
	func account(_ id: AccountID) async throws(SessionError) -> Account { .madeUp(id) }

	func draft(of account: AccountID, isNew: Bool, with changes: AccountChanges) async throws(SessionError) -> (account: Account, obstacle: AccountObstacle?) {
		self.changes.withLock { $0.append(changes) }

		return (.madeUp(account), .rights(["moderate"]))
	}

	func createAccount(_ id: AccountID, with changes: AccountChanges) async throws(SessionError) {
		self.changes.withLock { $0.append(changes) }
		try await note("create \(id.kind) \(id.name)")
	}

	func changeAccount(_ id: AccountID, with changes: AccountChanges) async throws(SessionError) {
		self.changes.withLock { $0.append(changes) }
		try await note("change \(id.kind) \(id.name)")
	}

	func deleteAccount(_ id: AccountID, withEntries: Bool) async throws(SessionError) { try await note("remove \(id.kind) \(id.name) \(withEntries)") }
	func applications() async throws(SessionError) -> [Application] { applicants.withLock(\.self) }
	func decide(on login: String, isAccepted: Bool) async throws(SessionError) { try await note("decide \(login) \(isAccepted)") }
	func pages() async throws(SessionError) -> [SysopPage] { sysopPages.withLock(\.self) }
	func deletePage(_ page: EntryID) async throws(SessionError) { try await note("delete page \(page)") }
}

extension Account {
	static func madeUp(_ id: AccountID) -> Account {
		Account(kind: id.kind, name: id.name, group: "crew", hasPassword: true, inviter: nil, privileges: ["download": true], limits: ["downloads": 2],
			rights: ["react": .init(setting: .automatic, automatic: true)], mayGive: .init(privileges: [], rights: [], limits: false))
	}
}

extension AdminBody {
	static let off = AdminBody(isAllowed: false, protection: "none", isOpen: false)
}

/// Time that only goes on when the test says so.
final class MadeUpClock: Sendable {
	private let passed = Locked(Duration.zero)
	private let start = ContinuousClock.Instant.now
	private let date = Date.now

	func pass(_ time: Duration) { passed.withLock { $0 += time } }

	var clock: Clock {
		Clock(now: { self.start + self.passed.withLock(\.self) }, date: { self.date + self.passed.withLock(\.self) / .seconds(1) }, ownerTime: .seconds(1))
	}
}

final class MadeUpServers: ServerConnector {
	struct WrongAddress: Error {}

	/// It begins like a picture.
	static let undrawable = Data([0xFF, 0xD8, 0xFF, 0])

	let sessions = Locked<[MadeUpSession]>([])

	func session(for account: ServerAccount) async throws -> any ServerSession {
		guard account.address != "wrong" else { throw WrongAddress() }

		let session = MadeUpSession()

		sessions.withLock { $0.append(session) }

		return session
	}

	func forget(_ account: ServerAccount) async throws {}
	func canDraw(_ picture: Data) async -> Bool { picture != Self.undrawable }

	var last: MadeUpSession { sessions.withLock { $0.last! } }
}

/// A client that has the servers. It writes down what it was asked, and tells nothing by itself.
final class MadeUpOwner: ServerOwner {
	let calls = Locked<[String]>([])
	let failure = Locked<SessionError?>(nil)
	/// The servers for which it never answers, as if it waited for its user.
	let silent = Locked<Set<UUID>>([])
	/// The id of the next server that is added, and what happens before the answer.
	let next = Locked(UUID())
	let beforeAnswer = Locked<@Sendable (UUID) async -> Void>({ _ in })

	private func note(_ call: String, on server: UUID? = nil) async throws(SessionError) {
		calls.withLock { $0.append(call) }

		if let server, silent.withLock({ $0.contains(server) }) { await Task.pause(for: .seconds(3600)) }
		if let failure = failure.withLock(\.self) { throw failure }
	}

	func addServer(at address: String, login: String, password: String, nick: String) async throws(SessionError) -> UUID {
		try await note("add \(address) \(login) \(password) \(nick)")

		let id = next.withLock(\.self)

		await beforeAnswer.withLock(\.self)(id)

		return id
	}

	func changeServer(_ server: UUID, to change: ServerChange) async throws(SessionError) {
		try await note("change \([change.address, change.login, change.password, change.nick].map { $0 ?? "-" }.joined(separator: " "))", on: server)
	}

	func removeServer(_ server: UUID) async throws(SessionError) { try await note("remove", on: server) }
	func connect(_ server: UUID) async throws(SessionError) { try await note("connect", on: server) }
	func disconnect(_ server: UUID) async throws(SessionError) { try await note("disconnect", on: server) }
	func setNick(_ nick: String, on server: UUID) async throws(SessionError) { try await note("nick \(nick)", on: server) }
	func setStatus(_ status: String, on server: UUID) async throws(SessionError) { try await note("status \(status)", on: server) }
	func setPicture(_ picture: Data?) async throws(SessionError) { try await note("picture \(picture?.count ?? 0)") }
}

/// A phone below the encryption.
final class MadeUpPhone: @unchecked Sendable {
	typealias Object = [String: Any]

	struct TooLate: Error, CustomStringConvertible {
		var description: String
	}

	let device: UUID
	private(set) var line: Line
	private let gateway: Gateway
	private let received = Locked<[Data]>([])
	private let ended = Locked(false)
	private var reader: Task<Void, Never>?

	init(_ device: UUID, at gateway: Gateway, versions: [Int] = [1]) async throws {
		(self.device, self.gateway, line) = (device, gateway, Line(device: device))
		try await open(versions: versions)
	}

	/// A new line. What came by the earlier ones stays.
	func open(versions: [Int] = [1]) async throws {
		line = Line(device: device)

		let messages = line.messages

		ended.withLock { $0 = false }
		reader = Task {
			for await message in messages { received.withLock { $0.append(message) } }

			ended.withLock { $0 = true }
		}

		try #require(try await gateway.open(line, versions: versions))
	}

	var messages: [Object] {
		received.withLock { $0 }.map { try! JSONSerialization.jsonObject(with: $0) as! Object }
	}

	var hasEnded: Bool { ended.withLock(\.self) }

	func send(_ message: Object) async throws {
		try await gateway.receive(JSONSerialization.data(withJSONObject: message), by: line)
	}

	func use(_ epoch: String = "", _ number: Int = 0) async throws {
		try await send(["kind": "use", "epoch": epoch, "number": number])
	}

	func wait(for what: String = "a message", where matches: (Object) -> Bool) async throws -> Object {
		for _ in 0..<500 {
			if let message = messages.first(where: matches) { return message }

			await Task.pause(for: .milliseconds(10))
		}

		throw TooLate(description: "\(what) has not come, but \(messages.map { "\($0["kind"] ?? "") \(($0["body"] as? Object)?["event"] ?? "")" })")
	}

	func event(_ name: String, where matches: (Object) -> Bool = { _ in true }) async throws -> Object {
		try await wait(for: name) { ($0["body"] as? Object).map { $0["event"] as? String == name && matches($0) } == true }["body"] as! Object
	}

	/// The answer, or the error of it.
	@discardableResult
	func ask(_ task: String, _ body: Object = [:], id: String = UUID().uuidString) async throws -> Object {
		let count = messages.count

		try await send(["kind": "ask", "id": id, "body": body.merging(["do": task]) { $1 }])

		for _ in 0..<500 {
			if let answer = messages.dropFirst(count).first(where: { $0["id"] as? String == id }) { return answer["body"] as? Object ?? answer["error"] as! Object }

			await Task.pause(for: .milliseconds(10))
		}

		throw TooLate(description: "no answer to \(task)")
	}
}

/// A gateway with a folder of its own.
struct World {
	let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
	let key = Data(repeating: 7, count: 32)
	let servers = MadeUpServers()
	/// If it is there, it has the servers.
	let owner: MadeUpOwner?
	let log = Locked<[String]>([])
	let clock = MadeUpClock()
	let gateway: Gateway

	init(owner: MadeUpOwner? = nil) throws {
		self.owner = owner
		try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
		gateway = try Self.start(folder, key, servers, owner, log, clock)
	}

	static func start(_ folder: URL, _ key: Data, _ servers: MadeUpServers, _ owner: MadeUpOwner?, _ log: Locked<[String]>, _ clock: MadeUpClock) throws -> Gateway {
		var settings = Gateway.Settings(app: URL(string: "https://app.example/")!, relay: URL(string: "wss://relay.example/")!)

		settings.clock = clock.clock

		let storage = Storage(folder: folder, key: .init(data: key)), write: @Sendable (String) -> Void = { line in log.withLock { $0.append(line) } }

		guard let owner else { return try Gateway(settings: settings, storage: storage, connector: servers, write: write) }

		return try Gateway(settings: settings, storage: storage, owner: owner, write: write)
	}

	/// What is on the disk.
	func storedDevices() throws -> [Device] { try Storage(folder: folder, key: .init(data: key)).read(.devices) ?? [] }
	func storedMailbox() throws -> Mailbox.Content? { try Storage(folder: folder, key: .init(data: key)).read(.mailbox) }

	func restart() throws -> Gateway { try Self.start(folder, key, servers, owner, log, clock) }

	func pair(_ name: String = "Phone") async throws -> MadeUpPhone {
		let secret = try await gateway.makeCode().link.split(separator: "~")[1]
		let device = try await gateway.pair(secret: String(secret), name: name)

		return try await MadeUpPhone(device.id, at: gateway)
	}

	/// A single request in its envelope, as a phone sends it before it has a line, and the key for the answer.
	func envelope(_ body: MadeUpPhone.Object) async throws -> (bytes: Data, key: SymmetricKey) {
		let sender = P256.KeyAgreement.PrivateKey(), salt = sender.publicKey.x963Representation
		let secret = try await sender.sharedSecretFromKeyAgreement(with: gateway.identity.agreementKey().publicKey).material
		let sealed = try AES.GCM.seal(JSONSerialization.data(withJSONObject: body), using: Derivation.key(from: secret, salt: salt, for: "request")).combined!

		return (salt + sealed, Derivation.key(from: secret, salt: salt, for: "answer"))
	}

	func request(_ body: MadeUpPhone.Object) async throws -> MadeUpPhone.Object {
		let (bytes, key) = try await envelope(body)
		let reply = try #require(try await gateway.answer(bytes))

		return try JSONSerialization.jsonObject(with: AES.GCM.open(.init(combined: reply.data), using: key)) as! MadeUpPhone.Object
	}

	/// With a server that is connected.
	func addServer(by phone: MadeUpPhone, features: Set<ServerDescription.Feature> = [.history]) async throws -> (id: String, session: MadeUpSession) {
		let id = try #require(try await phone.ask("addServer", ["address": "server.example", "login": "me", "password": "secret word"])["server"] as? String)
		let session = servers.last

		session.happen(.people([MadeUpSession.user]))
		session.happen(.state(.connected(.madeUp(features))))

		for _ in 0..<500 where await !gateway.isConnected(to: id) { await Task.pause(for: .milliseconds(10)) }

		try #require(await gateway.isConnected(to: id))

		return (id, session)
	}
}

extension Gateway {
	/// With the addresses that they are for.
	var passwords: [String] { servers.map { "\($0.account.address) \($0.account.password)" } }
	/// Up to which line of the first server everything has come.
	var handled: EntryID? { marker.handled }
	var marker: Marker { servers[0].state.marker }

	/// For a slow computer with all tests at once.
	func takeTimeToEnd() { longestEnd = .seconds(60) }

	func isConnected(to server: String) -> Bool {
		servers.first { $0.account.id.uuidString == server }?.state.isConnected == true
	}
}

extension ServerDescription {
	static func madeUp(_ features: Set<Feature>) -> ServerDescription {
		ServerDescription(name: "Made Up", about: "", protocolVersion: "1.2", user: MadeUpSession.user.id, features: features,
			permissions: [.kick, .ban, .accounts], store: "store", maximumTextBytes: 1_000, maximumLines: 10, maximumPictures: 4, historyDuration: 60, editDuration: 60)
	}
}

extension Entry {
	static func madeUp(_ id: EntryID?, _ text: String = "Hello", by login: String = "other", isForUser: Bool = false, isOwn: Bool = false, pictures: [Picture] = []) -> Entry {
		Entry(id: id, kind: .said, nick: login.capitalized, login: login, isMember: true, date: .now, text: StyledText(text), isOwn: isOwn, isForUser: isForUser,
			isEdited: false, answered: nil, pictures: pictures, reactions: [])
	}
}

extension Person {
	static func madeUp(_ number: UInt32, _ login: String, isMember: Bool, icon: String? = nil) -> Person {
		Person(id: .init(connection: MadeUpSession.connection, number: number), nick: login.capitalized, login: login, status: "", isMember: isMember, isIdle: false,
			isAdmin: false, icon: icon)
	}
}

extension PrivateMessage {
	static func madeUp(_ text: String, with person: Person, in conversation: UUID = UUID(), isOwn: Bool = false) -> PrivateMessage {
		PrivateMessage(kind: .message, conversation: conversation, person: person, isOwn: isOwn, date: .now, text: StyledText(text), pictures: [])
	}

	static func line(_ text: String = "", by person: Person, in chat: UUID, kind: Kind = .said, isOwn: Bool = false) -> PrivateMessage {
		PrivateMessage(kind: kind, conversation: chat, person: person, isOwn: isOwn, date: .now, text: StyledText(text), pictures: [])
	}
}
