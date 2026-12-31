import Core
import Foundation

/// The servers: how they are added and changed, and what happens on them.
extension Gateway {
	func index(of id: UUID) throws(Problem) -> Int {
		guard let index = servers.firstIndex(where: { $0.account.id == id }) else { throw .notPossible }

		return index
	}

	func session(of id: UUID) throws -> any ServerSession {
		guard let session = servers[try index(of: id)].session else { throw SessionError.notConnected }

		return session
	}

	/// Stores all accounts with a change, and then takes it over.
	func change(_ id: UUID, _ work: (inout ServerAccount) -> Void) throws {
		let index = try index(of: id)
		var accounts = servers.map(\.account)

		work(&accounts[index])
		try save(accounts, as: .servers)
		servers[index].account = accounts[index]
	}

	func postServer(_ id: UUID) {
		guard let server = servers.first(where: { $0.account.id == id }) else { return }

		post(.server(server.state.body(of: server.account)))
	}

	// MARK: What the user does

	func add(_ new: Question.NewServer) async throws -> UUID {
		guard servers.count < Limits.servers else { throw Problem.tooManyServers }

		let login = try Self.checked(new.login ?? "", limit: Limits.word)
		let account = ServerAccount(address: try Self.checked(new.address, limit: Limits.address), login: login,
			password: try Self.checked(new.password ?? "", limit: Limits.word), nick: try Self.nick(new.nick, login: login), status: settings.status)
		let session = try await makeSession(for: account)

		try save(servers.map(\.account) + [account], as: .servers)
		servers.append(Server(account: account, marker: Marker()))
		log("The server \(account) was added.")
		await begin(session, for: account.id)
		postServer(account.id)
		await session.connect()

		return account.id
	}

	/// Another address needs the password again, or an empty one. Otherwise, a phone could get to know the one that is stored, by a server of
	/// its own. Only a client knows whether it has one.
	func demandPassword(for change: ServerChange, of id: UUID) throws(Problem) {
		let old = servers[try index(of: id)].account

		guard let address = change.address, address != old.address, change.password == nil, owner != nil || !old.password.isEmpty else { return }

		throw .needsPassword
	}

	func change(_ id: UUID, to change: ServerChange) async throws {
		try demandPassword(for: change, of: id)

		let old = servers[try index(of: id)].account
		var new = old

		if let address = change.address { new.address = try Self.checked(address, limit: Limits.address) }
		if let login = change.login { new.login = try Self.checked(login, limit: Limits.word) }
		if let password = change.password { new.password = try Self.checked(password, limit: Limits.word) }
		if let nick = change.nick { new.nick = try Self.nick(nick, login: new.login) }

		guard (new.address, new.login, new.password) != (old.address, old.login, old.password) else {
			return try await setProfile(of: id) { $0.nick = new.nick }
		}

		if new.address != old.address { new.name = nil }

		// Also tells whether the address can be one.
		let session = try await makeSession(for: new)

		try self.change(id) { $0 = new }
		await disconnect(id)

		if new.address != old.address { beginAnew(id) }

		guard !new.isOff else {
			await session.close()

			return postServer(id)
		}

		await begin(session, for: id)
		postServer(id)
		await session.connect()
	}

	/// It is another server from now on, of which nothing is known. Private messages stay, as they are of people.
	func beginAnew(_ id: UUID) {
		guard let index = servers.firstIndex(where: { $0.account.id == id }) else { return }

		markers[id] = nil
		storeMarkersSoon()
		notices.remove(server: id)
		forgetPictures(of: id)
		servers[index].state = ServerState(server: id, marker: Marker())
	}

	func remove(_ id: UUID) async throws {
		let account = servers[try index(of: id)].account

		try save(servers.map(\.account).filter { $0.id != id }, as: .servers)
		await drop(id)?.close()

		do {
			try await connector?.forget(account)
		} catch {
			log("Something of \(account) could not be removed: \(error)")
		}
	}

	/// With all that is known of it, when it is not in the stored list any more. Returns the session, which still has to be closed.
	func drop(_ id: UUID) -> (any ServerSession)? {
		guard let index = servers.firstIndex(where: { $0.account.id == id }) else { return nil }

		var server = servers.remove(at: index)

		markers[id] = nil
		storeMarkersSoon()
		mailbox.removeAll(from: id)
		storeMailbox()
		notices.remove(server: id)
		forgetPictures(of: id)
		log("The server \(server.account) was removed.")
		post(.serverRemoved, of: id)

		return server.end()
	}

	/// Once more, or after the user has disconnected it.
	func connect(_ id: UUID) async throws {
		if servers[try index(of: id)].account.isOff {
			try change(id) { $0.isOff = false }
		}

		if let session = servers[try index(of: id)].session {
			return await session.connect()
		}

		let session = try await makeSession(for: servers[try index(of: id)].account)

		await begin(session, for: id)
		await session.connect()
	}

	/// Until the user connects it again, also after a new start.
	func switchOff(_ id: UUID) async throws {
		try change(id) { $0.isOff = true }
		await disconnect(id)
		postServer(id)
	}

	func disconnect(_ id: UUID) async {
		await endSession(of: id)?.close()
	}

	/// Closes it and takes what it has told before.
	func finishSession(of id: UUID) async {
		guard let server = servers.first(where: { $0.account.id == id }) else { return }

		let reader = server.reader

		await server.session?.close()
		await reader?.value(atMost: Self.longestEnd)
	}

	/// Returns the session, which still has to be closed.
	func endSession(of id: UUID) -> (any ServerSession)? {
		guard let index = servers.firstIndex(where: { $0.account.id == id }) else { return nil }

		defer { noteEnd(of: id) }

		return servers[index].end()
	}

	/// What ends with the connection to a server, which doesn't tell it.
	private func noteEnd(of id: UUID) {
		endChats(mailbox.openChats(on: id), because: .lost)
		notices.keepInvitations([], on: id)
	}

	/// The nick and the status also count for the next connections.
	func setProfile(of id: UUID, _ work: (inout ServerAccount) -> Void) async throws {
		let old = servers[try index(of: id)].account

		try change(id, work)

		let server = servers[try index(of: id)]

		if server.account.nick != old.nick { await server.session?.setNick(server.account.nick) }
		if server.account.status != old.status { await server.session?.setStatus(server.account.status) }
	}

	private func makeSession(for account: ServerAccount) async throws -> any ServerSession {
		// A client opens them itself.
		guard let connector else { throw Problem.notPossible }

		do {
			return try await connector.session(for: account)
		} catch {
			throw Problem.failed("There can be no server at this address.")
		}
	}

	func begin(_ session: any ServerSession, for id: UUID) async {
		guard let index = servers.firstIndex(where: { $0.account.id == id }) else { return }

		servers[index].begin(session) { [weak self] in await self?.take($0, from: id, generation: $1) }

		if let picture { await session.setPicture(picture) }
	}

	/// Nobody shall be there without a name.
	private static func nick(_ given: String?, login: String) throws(Problem) -> String {
		let nick = try checked(given ?? "", limit: Limits.word).trimmingCharacters(in: .whitespacesAndNewlines)

		return if !nick.isEmpty { nick } else if !login.isEmpty { login } else { "Guest" }
	}

	static func checked(_ text: String, limit: Int) throws(Problem) -> String {
		guard text.utf8.count <= limit else { throw .tooLarge }

		return text
	}

	// MARK: What happens there

	private func take(_ event: SessionEvent, from id: UUID, generation: UUID) {
		guard let index = servers.firstIndex(where: { $0.account.id == id }), servers[index].generation == generation else { return }

		if case .state(let state) = event { note(state, of: id) }

		let changes = servers[index].state.take(event, account: servers[index].account)

		for change in changes.events {
			if case .server = change { post(change) } else { post(change, of: id) }
		}

		noteMarker(of: index)

		for entry in changes.forUser {
			notify(.chat(id), number: entry.id, by: entry.nick)
		}

		for invitation in changes.newInvitations {
			notify(.invitation(id, invitation.id), number: nil, by: invitation.person.nick)
		}

		switch event {
		case .people(let people): collectIcons(of: people, on: id)
		case .joined(let person), .personChanged(let person): collectIcons(of: [person], on: id)
		case .said(let entries), .edited(let entries):
			remember(entries.flatMap(\.pictures), on: id)
			_ = findProfiles(of: entries, on: id)
		case .unread(let count, let first): noteUnread(count: count, first: first, on: id)
		case .boards(let boards): noteUnread(boards, on: id)
		case .message(let message):
			deliver(message, from: index)

			if message.kind == .page, !message.isOwn { post(.listChanged(.pages), of: id) }
		case .messagesRead(let conversation): noteRead(conversation, on: index)
		case .invitations(let invitations): notices.keepInvitations(invitations.map(\.id), on: id)
		case .chat(let chat): note(chat, from: index)
		case .chatLeft(let chat): endChats([chat], because: .left)
		case .posted(let notice): check(notice, on: id)
		case .applied(let login): noteApplication(of: login, on: id)
		default: break
		}
	}

	private func note(_ state: ConnectionState, of id: UUID) {
		guard let index = servers.firstIndex(where: { $0.account.id == id }) else { return }

		let account = servers[index].account

		if case .connected = state {} else { noteEnd(of: id) }

		switch state {
		case .connecting: servers[index].knownProfiles = []
		case .connected(let description):
			if !servers[index].state.isConnected { log("\(account) is connected.") }

			// A client has names of its own.
			if owner == nil, description.name != account.name {
				do {
					try change(id) { $0.name = description.name.clipped(to: Limits.word) }
				} catch {
					log("The name of \(account) could not be stored: \(error)")
				}
			}

			if let known = servers[index].state.description?.store, known != description.store { forgetPictures(of: id) }

			// Later, all that is new counts from there.
			if description.features.contains(.history), description.store != markers[id]?.store || markers[id]?.handled == nil {
				findStart(of: id)
			}
		// The reasons are texts of the server, which may have names in them.
		case .lost(_, let nextTry): log("\(account) is lost, and is \(nextTry == nil ? "not tried again by itself" : "tried again").")
		case .refused: log("\(account) refuses the connection. It is not tried again by itself.")
		case .kicked: log("\(account) has sent the user away. It is not tried again by itself.")
		}
	}

	/// Where the stored chat ends now. If it is empty, everything is new.
	private func findStart(of id: UUID) {
		guard let index = servers.firstIndex(where: { $0.account.id == id }), let session = servers[index].session else { return }

		Task { [generation = servers[index].generation] in
			do {
				let last = try await session.history(before: nil, limit: 1).elements.last?.id

				guard let index = servers.firstIndex(where: { $0.account.id == id }), servers[index].generation == generation else { return }

				servers[index].state.setStart(last ?? 0)
				noteMarker(of: index)
			} catch {
				// The first line that is said takes its place.
				log("The end of the chat of a server could not be found: \(ProblemBody(error).code)")
			}
		}
	}

	// MARK: Markers

	func noteMarker(of index: Int) {
		let id = servers[index].account.id

		if servers[index].state.marker != markers[id] {
			markers[id] = servers[index].state.marker
			storeMarkersSoon()
		}
	}

	/// A busy chat would write them all the time, so they are stored a little later. What a crash costs is only a second notification.
	func storeMarkersSoon() {
		guard markerWork == nil else { return }

		markerWork = Task {
			await Task.pause(for: .seconds(5))

			guard !Task.isCancelled else { return }

			markerWork = nil
			storeMarkers()
		}
	}

	func storeMarkers() {
		do {
			try save(markers, as: .markers)
		} catch {
			logRarely("What was read could not be stored: \(error)")
		}
	}
}
