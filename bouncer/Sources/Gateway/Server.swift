import Core
import Foundation

/// One server of the user, with its connection as long as there is one.
struct Server {
	var account: ServerAccount
	var state: ServerState
	private(set) var session: (any ServerSession)?
	/// Another one for each session, so that nothing of an earlier one is taken for one of this.
	private(set) var generation = UUID()
	/// Ends when everything was taken that the session has told until it was closed.
	private(set) var reader: Task<Void, Never>?
	/// The members whose profile was looked at in this connection.
	var knownProfiles: Set<String> = []
	/// How many tasks look for some of them.
	var profileSearches = 0
	/// Finds out whether new entries on boards are for the user, one after the other.
	var postCheck: Task<Void, Never>?
	var waitingPosts = 0

	init(account: ServerAccount, marker: Marker) {
		self.account = account
		state = ServerState(server: account.id, marker: marker)
	}

	/// `take` gets everything that happens, in order. It is read at once, as nothing limits what waits in a session.
	mutating func begin(_ session: any ServerSession, take: @escaping @Sendable (SessionEvent, _ generation: UUID) async -> Void) {
		generation = UUID()
		self.session = session
		(knownProfiles, profileSearches) = ([], 0)
		state.beginConnecting()
		reader = Task { [generation] in
			for await event in session.events {
				await take(event, generation)
			}
		}
	}

	/// Returns the session, which still has to be closed.
	mutating func end() -> (any ServerSession)? {
		defer { session = nil }

		generation = UUID()
		reader?.cancel()
		postCheck?.cancel()
		(reader, postCheck, waitingPosts) = (nil, nil, 0)
		state.disconnect()

		return session
	}
}
