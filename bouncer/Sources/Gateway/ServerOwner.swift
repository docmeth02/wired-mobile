import Core
import Foundation

/// A client that has the servers of the user itself, with their passwords and the open sessions. It tells them with `setServers` and
/// `setSession`, and hears here what a phone wants.
///
/// Each function returns when it is done, or throws why not, with a `reason` for the user. What comes of it is told as always, no matter
/// whether before or after that. After a minute, the phone hears that nobody knows, and the task is cancelled. For the same server, one
/// comes after the other.
public protocol ServerOwner: Sendable {
	/// Adds a server and connects to it, for which this doesn't wait. Returns the `id` that it has in the list. Without a login, the user is
	/// a guest, and without a nick, it is up to the client.
	func addServer(at address: String, login: String, password: String, nick: String) async throws(SessionError) -> UUID
	/// Another address, login or password also needs another session.
	func changeServer(_ server: UUID, to change: ServerChange) async throws(SessionError)
	func removeServer(_ server: UUID) async throws(SessionError)
	/// Opens a session, or lets the one that there is try again. The phone only hears from here why there is none.
	func connect(_ server: UUID) async throws(SessionError)
	/// Closes the session.
	func disconnect(_ server: UUID) async throws(SessionError)
	/// This and the status may count for one server or for all, as the client has it.
	func setNick(_ nick: String, on server: UUID) async throws(SessionError)
	func setStatus(_ status: String, on server: UUID) async throws(SessionError)
	/// The avatar of the user on all servers, as PNG or JPEG. `nil` removes it.
	func setPicture(_ picture: Data?) async throws(SessionError)
}

/// What shall be different. The rest is `nil`.
public struct ServerChange: Decodable, Sendable {
	public var address: String?
	public var login: String?
	public var password: String?
	public var nick: String?
}

/// A server in the list of a client.
public struct ClientServer: Sendable {
	/// Stays the same for as long as the user has the server, also after a new start. All that phones know of the server belongs to it.
	public var id: UUID
	/// As the client shows it. If it is empty, phones show the address.
	public var name: String
	public var address: String
	public var login: String
	public var nick: String

	public init(id: UUID, name: String, address: String, login: String, nick: String) {
		(self.id, self.name, self.address, self.login, self.nick) = (id, name, address, login, nick)
	}
}

private extension ServerAccount {
	/// Without a password, which only the client has. It is off, as this side never connects to it.
	init(_ server: ClientServer) {
		self.init(id: server.id, address: server.address.clipped(to: Limits.address), login: server.login.clipped(to: Limits.word), password: "",
			nick: server.nick.clipped(to: Limits.word), status: "", name: server.name.isEmpty ? nil : server.name.clipped(to: Limits.word), isOff: true)
	}
}

/// For a client that has the list of servers.
extension Gateway {
	// MARK: What the client tells

	/// All servers of the client in its order, at the start and after each change. Call this and `setSession` one after the other, and this
	/// one first.
	///
	/// A server that is missing was removed by the user, and phones lose all of it. So the first call has to wait until the client has read
	/// its list. Until then, phones see that of the last time. A server with another address begins anew, without a session.
	public func setServers(_ all: [ClientServer]) async {
		guard !isClosed else { return }

		var accounts: [ServerAccount] = []

		for server in all where !accounts.contains(where: { $0.id == server.id }) { accounts.append(ServerAccount(server)) }

		if accounts.count > Limits.serversOfClient {
			logRarely("There are more than \(Limits.serversOfClient) servers, so phones don't have the last ones")
			accounts.removeLast(accounts.count - Limits.serversOfClient)
		}

		let old = servers

		guard isListBehind || accounts != old.map(\.account) else { return }

		do {
			try save(accounts, as: .servers)
			isListBehind = false
		} catch {
			// The client has it all the same. The next change tries it again.
			isListBehind = true
			logRarely("The list of servers could not be stored: \(error)")
		}

		var ended: [any ServerSession] = []

		for id in old.map(\.account.id) where !accounts.contains(where: { $0.id == id }) {
			if let session = drop(id) { ended.append(session) }
		}

		servers = accounts.map { account in
			guard var server = servers.first(where: { $0.account.id == account.id }) else { return Server(account: account, marker: markers[account.id] ?? Marker()) }

			server.account = account

			return server
		}

		for account in accounts {
			let known = old.first { $0.account.id == account.id }?.account

			if let known, known.address != account.address {
				if let session = endSession(of: account.id) { ended.append(session) }

				beginAnew(account.id)
			}

			if known == nil || known?.name != account.name || known?.address != account.address || known?.login != account.login { postServer(account.id) }

			arrivals[account.id]?.finish()
		}

		for session in ended { await session.close() }
	}

	/// The user has opened a session with this server, which takes the place of an earlier one, or with `nil` has closed it. Without one,
	/// the server is off for the phones.
	public func setSession(_ session: (any ServerSession)?, of server: UUID) async {
		guard !isClosed, servers.contains(where: { $0.account.id == server }) else {
			if session != nil, !isClosed { log("A session was opened for a server that is not in the list.") }

			await session?.close()

			return
		}

		let old = endSession(of: server)

		// First, as both may follow the same session of the client.
		await old?.close()

		if let session {
			guard !isClosed else { return await session.close() }

			await begin(session, for: server)
		} else if old != nil {
			postServer(server)
		}
	}

	// MARK: What phones want

	/// Lets the client do what is up to it. Returns nothing if the question is about something else, or if there is no such client.
	func askOwner(for question: Question) async throws -> (any Encodable)? {
		guard let owner else { return nil }

		switch question {
		case .addServer(let new):
			guard servers.count < Limits.serversOfClient else { throw Problem.tooManyServers }

			let address = try Self.checked(new.address, limit: Limits.address), login = try Self.checked(new.login ?? "", limit: Limits.word)
			let password = try Self.checked(new.password ?? "", limit: Limits.word), nick = try Self.checked(new.nick ?? "", limit: Limits.word)

			return Added(server: try await waitForOwner { [self] in
				let id = try await owner.addServer(at: address, login: login, password: password, nick: nick)

				// The phone may use it as soon as it has the answer.
				await arrival(of: id)

				return id
			})
		case .changeServer(let server, let change):
			_ = try index(of: server)
			_ = try Self.checked(change.address ?? "", limit: Limits.address)

			for text in [change.login, change.password, change.nick] { _ = try Self.checked(text ?? "", limit: Limits.word) }

			try demandPassword(for: change, of: server)
			try await waitForOwner { try await owner.changeServer(server, to: change) }
		case .removeServer(let server):
			_ = try index(of: server)
			try await waitForOwner { try await owner.removeServer(server) }
		case .connect(let server):
			_ = try index(of: server)
			try await waitForOwner { try await owner.connect(server) }
		case .disconnect(let server):
			_ = try index(of: server)
			try await waitForOwner { try await owner.disconnect(server) }
		case .setNick(let server, let nick):
			_ = try index(of: server)

			let nick = try Self.checked(nick, limit: Limits.word)

			try await waitForOwner { try await owner.setNick(nick, on: server) }
		case .setStatus(let server, let status):
			_ = try index(of: server)

			let status = try Self.checked(status, limit: Limits.word)

			try await waitForOwner { try await owner.setStatus(status, on: server) }
		case .setIcon(let picture):
			try Self.check(picture)
			try await waitForOwner { try await owner.setPicture(picture.data) }
		default: return nil
		}

		return Nothing()
	}

	/// Not longer than its time. The client may never answer, such as when it asks its user.
	private func waitForOwner<Value: Sendable>(_ work: @escaping @Sendable () async throws -> Value) async throws -> Value {
		let result = Locked<Result<Value, any Error>?>(nil)
		let task = Task {
			do {
				let value = try await work()

				result.withLock { $0 = .success(value) }
			} catch {
				result.withLock { $0 = .failure(error) }
			}
		}

		await task.value(atMost: settings.clock.ownerTime)

		guard let result = result.withLock(\.self) else {
			task.cancel()

			throw SessionError.unanswered
		}

		return try result.get()
	}

	/// Returns when the client has told this server, or the task is cancelled.
	private func arrival(of id: UUID) async {
		guard !servers.contains(where: { $0.account.id == id }) else { return }

		let (told, end) = AsyncStream<Void>.makeStream()

		arrivals[id] = end

		for await _ in told {}

		arrivals[id] = nil
	}
}
