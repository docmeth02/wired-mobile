import Core
import Foundation

/// Makes the connections to servers, which the bouncer gets from outside.
public protocol ServerConnector: Sendable {
	/// Throws if there can be no server with this address.
	func session(for account: ServerAccount) async throws -> any ServerSession
	/// The user has removed the server, so nothing of it has to stay.
	func forget(_ account: ServerAccount) async throws
	/// Whether the sessions can use it as the avatar of the user.
	func canDraw(_ picture: Data) async -> Bool
}

/// Tests have one of their own, as nobody wants to wait there.
struct Clock: Sendable {
	/// Goes on by itself, whatever the time of the system is set to.
	var now: @Sendable () -> ContinuousClock.Instant = { .now }
	/// For what counts over a new start.
	var date: @Sendable () -> Date = { .now }
	/// How long a phone waits for the client that has the servers.
	var ownerTime = Duration.seconds(60)
}

/// Everything between the servers and the phones of one person: who is paired, what the phones get, and what they want done.
///
/// All of it is in one actor, as the number of an event and the state for a snapshot must never contradict each other.
public actor Gateway {
	public struct Settings: Sendable {
		/// Where the web app is.
		public var app: URL
		public var relay: URL
		/// As long as the user has given no other name.
		public var name: String
		/// On servers, until the user sets another one.
		public var status: String
		/// Phones get notifications by push services in the internet. Those on these hosts are accepted as well, wherever they are. Only for tests.
		public var pushHosts: Set<String> = []
		var clock = Clock()

		public init(app: URL, relay: URL, name: String = "Mobile Access", status: String = "mobile") {
			(self.app, self.relay, self.name, self.status) = (app, relay, name, status)
		}
	}

	let settings: Settings
	let storage: Storage
	/// One of these two is there: what makes the connections to the servers in the list of this gateway, or the client that has the list.
	let connector: (any ServerConnector)?
	let owner: (any ServerOwner)?
	private let write: @Sendable (String) -> Void

	var identity: Identity
	var devices: [Device]
	/// The names of phones that were removed, while the list on the disk still has them.
	public internal(set) var unstoredRemovals: [UUID: String] = [:]
	var removalWork: Task<Void, Never>?
	var phones: [Device.ID: Phone] = [:]
	var code: PairingCode?
	var usedCodes: [UsedCode] = []
	/// For good. A client that turns it on again makes another gateway.
	private(set) var isClosed = false
	/// What a session has told waits in the memory, so this is only for a computer that is very busy. A client shall not hang when it ends,
	/// and Docker only waits for 10 seconds.
	static let longestEnd = Duration.seconds(5)
	/// Everything is stored. From then on, the files may belong to the next gateway.
	private(set) var isFinished = false
	private var closing: Task<Void, Never>?
	var ways = Ways()
	var wayStates: [WayIn: WayIn.State] = [:]
	let start = Date.now
	let traffic = Locked(Traffic())
	/// How many connections each phone is making right now.
	var connecting: [Device.ID: Int] = [:]
	private var rareNews = RareNews()
	/// When the times of the last use were stored.
	var lastUseStored = Date.now

	/// In the order in which they were added, or in that of the client.
	var servers: [Server] = []
	/// Whether the client has told another list than the one on the disk.
	var isListBehind = false
	/// Ends the waiting for servers that the client has added for a phone, and not told yet.
	var arrivals: [UUID: AsyncStream<Void>.Continuation] = [:]
	/// That of the user on all of them.
	var picture: Data?
	var markers: [UUID: Marker]
	var markerWork: Task<Void, Never>?

	var feed = Feed()
	var mailbox: Mailbox
	var delivery = Delivery()
	var notices = Notices()
	/// How many notifications are about to be sent, and who waits until there are none.
	var dueNotices = 0
	var noticeWaiters: [CheckedContinuation<Void, Never>] = []
	var lanes = Lanes()

	var knownPictures = Recent<PictureKey, Picture>(limit: Limits.knownPictures)
	var pictures = Recent<PictureKey, Data>(limit: Limits.pictureCache)
	var pictureLoads: [PictureKey: PictureLoad] = [:]
	var loading = Budget(limitForPhone: Limits.loading, limit: Limits.allLoading)
	var icons = Recent<IconKey, Data>(limit: Limits.iconCache)
	var uploadWork: Task<Void, Never>?

	/// With a list of servers of its own. Throws if a file can't be read. `write` gets the log, which never has anything secret in it.
	public init(settings: Settings, storage: Storage, connector: any ServerConnector, write: @escaping @Sendable (String) -> Void) throws {
		try self.init(settings: settings, storage: storage, connector: connector, owner: nil, write: write)
	}

	/// The same for a client, which has the servers itself. It is kept until this gateway is gone.
	public init(settings: Settings, storage: Storage, owner: any ServerOwner, write: @escaping @Sendable (String) -> Void) throws {
		try self.init(settings: settings, storage: storage, connector: nil, owner: owner, write: write)
	}

	private init(settings: Settings, storage: Storage, connector: (any ServerConnector)?, owner: (any ServerOwner)?, write: @escaping @Sendable (String) -> Void) throws {
		(self.settings, self.storage, self.connector, self.owner, self.write) = (settings, storage, connector, owner, write)

		identity = try storage.readIdentity()
		devices = try storage.read(.devices) ?? []

		let markers: [UUID: Marker] = try storage.read(.markers) ?? [:]
		let accounts: [ServerAccount] = try storage.read(.servers) ?? []
		let messages: Mailbox.Content? = try storage.read(.mailbox)

		// A client has that of the user itself.
		picture = owner == nil ? try storage.read(.picture, as: OwnPicture.self)?.data : nil
		self.markers = markers
		servers = accounts.map { Server(account: $0, marker: markers[$0.id] ?? Marker()) }

		var mailbox = Mailbox(messages, servers: Set(accounts.map(\.id)))

		for device in devices {
			// One that was paired after the last message is not among them.
			phones[device.id] = Phone(after: .init(messages: messages?.confirmed[device.id] ?? mailbox.last,
				chatLines: messages?.confirmedChatLines?[device.id] ?? mailbox.last))
		}

		mailbox.release(confirmed: phones.values.map(\.confirmed))

		// After a crash, nobody has ended them.
		for chat in mailbox.openChats() {
			guard let end = mailbox.endChat(chat, because: .restarted) else { continue }

			_ = mailbox.keep(end, bytes: try Coding.encode(end).count)
			delivery.waiting.append(end)
		}

		self.mailbox = mailbox

		// A crash can also come between the end of a phone or server and that of its messages.
		if let messages {
			let lacksSome = mailbox.lacksSome(of: messages, phones: Set(phones.keys))

			delivery.isBehind = !delivery.waiting.isEmpty || lacksSome
		}
	}

	/// Connects to all servers that the user has not disconnected. A client does that itself.
	public func start() async {
		guard !isClosed else { return }

		if delivery.isBehind { storeMailbox() }

		watchAge()

		for server in servers where !server.account.isOff {
			do {
				try await connect(server.account.id)
			} catch {
				log("\(server.account) can't be connected: \(ProblemBody(error).text ?? "")")
			}
		}
	}

	/// Stores what has not been stored yet, leaves all servers, and lets nobody in any more. The sessions of a client stay open.
	public func close() async {
		isClosed = true

		// Whoever calls it a second time waits as well.
		let work = closing ?? Task { await finish() }

		closing = work
		await work.value
	}

	private func finish() async {
		code = nil
		markerWork?.cancel()
		uploadWork?.cancel()
		storeMarkers()
		removalWork?.cancel()
		storeLastUse()
		phones.values.flatMap(\.openLines).forEach { $0.close() }
		ways.dismissAll()
		(ways, wayStates) = (Ways(), [:])

		// A message that has just come is not lost, as the server doesn't have it any more.
		let ends = servers.map(\.account.id).map { id in Task { await finishSession(of: id) } }

		for end in ends { await end.value }

		// There may have been new lines as well.
		markerWork?.cancel()
		storeMarkers()

		endChats(mailbox.openChats(), because: .restarted)

		for server in servers {
			await disconnect(server.account.id)
		}

		await finishDelivery()

		// There may be space on the disk by now.
		if !unstoredRemovals.isEmpty { storeLastUse() }

		for name in unstoredRemovals.values { log("\(name) was removed, but this could not be stored. It is back after the next start.") }

		isFinished = true
	}

	/// For all files but that of the messages.
	func save(_ value: some Encodable, as name: Storage.Name) throws {
		guard !isFinished else { throw Problem.turnedOff }

		try storage.write(value, as: name)
	}

	public var name: String { identity.name ?? settings.name }

	/// Names come from others, so nothing in them may control a terminal or begin a line.
	public nonisolated func log(_ text: String) {
		write(String(text.map { $0.isNewline || $0.unicodeScalars.contains { $0.properties.generalCategory == .control } ? " " : $0 }))
	}

	/// For what strangers can cause as often as they want, and what would be said again and again.
	public func logRarely(_ what: String) {
		if let line = rareNews.note(what) { log(line) }
	}

	// MARK: Events

	/// Tells all phones.
	func post(_ event: Event, of server: UUID? = nil) {
		do {
			let body = try Coding.encode(EventBody(event: event, server: server))

			guard body.count < Limits.message - Coding.overhead else {
				let parts = event.parts

				if parts.isEmpty { log("Something from a server was too large for the phones.") }

				return parts.forEach { post($0, of: server) }
			}

			let message = feed.add(body)

			for id in phones.keys {
				phones[id]?.send(message, number: feed.last)
			}
		} catch {
			log("An event could not be written: \(error)")
		}
	}

	func snapshot(for id: Device.ID, _ phone: Phone) throws -> Data {
		let admin = try adminBody(for: id)
		var body = Data()

		for detail in ServerState.Detail.all {
			body = try Coding.encode(SnapshotBody(servers: servers.map { $0.state.wholeBody(of: $0.account, detail: detail) },
				messages: mailbox.messages(after: phone.confirmed.messages), chats: mailbox.chats(after: phone.confirmed.chatLines),
				chatLines: mailbox.chatLines(after: phone.confirmed.chatLines), readMessages: mailbox.read, admin: admin))

			if body.count < Limits.message - Coding.overhead { break }
		}

		return Coding.message("snapshot", number: feed.last, body: body)
	}
}
