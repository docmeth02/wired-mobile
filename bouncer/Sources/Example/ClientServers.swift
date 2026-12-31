import Core
import Foundation
import Gateway
import Observation
import WiredConnection

@testable import WiredCore

/// All that a client needs to give its servers to a gateway: the bookmarks and sessions of its model go there, and what phones want goes
/// to the model, as if the user had done it in the client. Make it after `alerts.didFail` of the model was set, which it adds to.
@MainActor
@Observable
final class ClientServers: ServerOwner {
	private let model: AppModel
	/// The sessions that the gateway has, by the ids of their servers.
	private var told: [UUID: Session] = [:]
	/// What the model has shown last, as phones want to know why there is no session.
	private var lastFailure: String?
	/// Whether a phone is connecting to a server.
	private var isConnecting = false

	init(_ model: AppModel) {
		self.model = model
		model.alerts.didFail = { [weak self, didFail = model.alerts.didFail] failure in
			didFail(failure)
			self?.lastFailure = failure.message
		}
	}

	// MARK: To the phones

	/// The bookmarks, and then the sessions without one. No two have the same id, as phones would take them for one server.
	private var servers: [(server: ClientServer, session: Session?)] {
		let settings = model.settings
		var others = model.sessions
		var servers: [(server: ClientServer, session: Session?)] = settings.bookmarks.map { bookmark in
			// When the user changes the address of a bookmark, an open session is for another server from then on.
			let sessions = others.filter { $0.bookmarkID == bookmark.id && $0.address.key == bookmark.address.key }
			// When the login was changed, there can be one with each.
			let session = sessions.first { $0.credentials.login == bookmark.loginOrGuest } ?? sessions.first

			others.removeAll { $0 === session }

			return (ClientServer(id: bookmark.id, name: bookmark.label, address: Self.text(of: bookmark.address), login: bookmark.login,
				nick: settings.profile(for: bookmark.id).nick), session)
		}

		for session in others {
			// Without its bookmark, it is still the same server for the phones, unless the bookmark is there for another session.
			let id = [session.bookmarkID, session.id].compactMap(\.self).first { id in !servers.contains { $0.server.id == id } }

			guard let id else { continue }

			servers.append((ClientServer(id: id, name: session.name, address: Self.text(of: session.address), login: session.credentials.login,
				nick: settings.profile(for: session.bookmarkID).nick), session))
		}

		return servers
	}

	/// For the gateway, another text is another server.
	private static func text(of address: ServerAddress) -> String { address.displayName.lowercased() }

	/// Tells the gateway all servers and sessions, now and after each change, until the task is cancelled. Only here, one after the other,
	/// so that an old list never comes after a newer one. The bookmarks have to be read by now.
	func tell(_ gateway: Gateway) async {
		// Another gateway, after it was turned off and on again, knows nothing of them.
		told = [:]

		let (changes, change) = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))

		observeChanges { [weak self] in self?.servers.map(\.server.id) } change: { _ in change.yield() }

		for await _ in changes {
			let servers = servers

			await gateway.setServers(servers.map(\.server))

			for (server, session) in servers where told[server.id] !== session {
				told[server.id] = session
				await gateway.setSession(session.map { FollowedSession($0) }, of: server.id)
			}

			told = told.filter { id, _ in servers.contains { $0.server.id == id } }
		}
	}

	// MARK: What phones want

	func session(of server: UUID) -> Session? {
		servers.first { $0.server.id == server }?.session
	}

	private func bookmark(_ server: UUID) throws(SessionError) -> Bookmark {
		guard let bookmark = model.settings.bookmarks.first(where: { $0.id == server }) else { throw .notPossible }

		return bookmark
	}

	private static func address(_ text: String) throws(SessionError) -> ServerAddress {
		guard let address = ServerAddress(text) else { throw .failed(reason: "There can be no server at this address.") }

		return address
	}

	/// The model has one session for both, so the second would always be off.
	private func checkIsNew(_ bookmark: Bookmark) throws(SessionError) {
		guard !model.settings.bookmarks.contains(where: { $0.id != bookmark.id && $0.passwordOwner == bookmark.passwordOwner }) else {
			throw .failed(reason: "This server is in the list already.")
		}
	}

	/// Nobody is there who could be asked whether the transfers may be stopped.
	private func closableSession(of server: UUID) throws(SessionError) -> Session? {
		guard let session = session(of: server) else { return nil }
		guard session.runningTransferCount == 0 else { throw .failed(reason: "Files are being transferred with this server.") }

		return session
	}

	func addServer(at address: String, login: String, password: String, nick: String) async throws(SessionError) -> UUID {
		var bookmark = Bookmark(name: "", address: try Self.address(address), login: login)

		try checkIsNew(bookmark)

		// The user is there without a bookmark. For the phones, it stays the same server.
		let open = servers.first { _, session in
			session.map { $0.bookmark == nil && $0.address.key == bookmark.address.key && $0.credentials.login == bookmark.loginOrGuest } ?? false
		}

		if let open { bookmark.id = open.server.id }

		bookmark.nick = nick
		model.settings.bookmarks.append(bookmark)
		model.save(password, for: bookmark)
		connectLater(to: bookmark)

		return bookmark.id
	}

	func changeServer(_ server: UUID, to change: ServerChange) async throws(SessionError) {
		var bookmark = try bookmark(server)

		if let address = change.address { bookmark.address = try Self.address(address) }
		if let login = change.login { bookmark.login = login }
		if let nick = change.nick { bookmark.nick = nick }

		try checkIsNew(bookmark)

		// With a new nick alone, the session stays.
		let isNewLogin = change.address != nil || change.login != nil || change.password != nil
		let session = isNewLogin ? try closableSession(of: server) : nil

		model.settings.bookmarks[like: bookmark] = bookmark

		if let password = change.password { model.save(password, for: bookmark) }

		if let session {
			model.close(session)
			connectLater(to: bookmark)
		}
	}

	func removeServer(_ server: UUID) async throws(SessionError) {
		if let session = session(of: server) { model.close(session) }
		if let bookmark = model.settings.bookmarks.first(where: { $0.id == server }) { model.remove(bookmark) }
	}

	func connect(_ server: UUID) async throws(SessionError) {
		if let session = session(of: server) {
			// What comes of it is seen in the session.
			if !session.isConnected { session.reconnect() }
		} else {
			try await connect(to: bookmark(server))
		}
	}

	func disconnect(_ server: UUID) async throws(SessionError) {
		if let session = session(of: server) { model.close(session) }
	}

	/// The model only connects to one server at a time, and there is no session before the login. One comes after the other, so that nobody
	/// gets the reason of somebody else.
	private func connect(to bookmark: Bookmark) async throws(SessionError) {
		await wait { !self.isConnecting && !self.model.isConnecting }

		// The phone has got its answer already.
		guard !Task.isCancelled else { throw .unanswered }

		isConnecting = true

		defer { isConnecting = false }

		lastFailure = nil
		model.connect(to: bookmark)
		await wait { !self.model.isConnecting }

		guard session(of: bookmark.id) == nil else { return }

		throw .failed(reason: model.refusal(of: bookmark) ?? lastFailure ?? "There is no connection. The client on the computer says why.")
	}

	/// Without waiting for it. If it fails, the model shows why.
	private func connectLater(to bookmark: Bookmark) {
		Task { try? await connect(to: bookmark) }
	}

	private func wait(until isTrue: @escaping () -> Bool) async {
		while !isTrue() {
			await withCheckedContinuation { continuation in
				withObservationTracking { _ = isTrue() } onChange: { continuation.resume() }
			}
		}
	}

	// MARK: Profile

	/// The model sends it to the servers by itself.
	func setNick(_ nick: String, on server: UUID) async throws(SessionError) {
		if var bookmark = try? bookmark(server) {
			bookmark.nick = nick
			model.settings.bookmarks[like: bookmark] = bookmark
		} else {
			model.settings.profile.nick = nick
		}
	}

	func setStatus(_ status: String, on server: UUID) async throws(SessionError) {
		if var bookmark = try? bookmark(server) {
			bookmark.status = status
			model.settings.bookmarks[like: bookmark] = bookmark
		} else {
			model.settings.profile.status = status
		}
	}

	func setPicture(_ picture: Data?) async throws(SessionError) {
		let icon = picture.flatMap { Icon($0) }

		guard picture == nil || icon != nil else { throw .failed(reason: "The picture can't be used.") }

		model.settings.profile.image = icon?.image.file(as: .png)
	}
}
