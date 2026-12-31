import Core
import Foundation

@testable import WiredCore

/// Follows a session that is open already and belongs to a client with a window. The connection, the questions to the user and the
/// settings are up to the client, so this only asks it for them.
@MainActor
public final class FollowedSession: SessionAdapter, ServerSession {
	/// What the client does when somebody wants it from this session. Each returns at once, and what comes of it is seen in the session. A
	/// gateway never does, but asks its `ServerOwner`, as it also has to when there is no session.
	public struct Wishes {
		/// Connect again now, also after a kick or a refusal.
		public var reconnect: @MainActor () -> Void
		/// These may be settings for all servers, or for this one.
		public var setNick: @MainActor (String) -> Void
		public var setStatus: @MainActor (String) -> Void
		/// As PNG, as the profile of the client has it.
		public var setPicture: @MainActor (Data?) -> Void

		public init(reconnect: @escaping @MainActor () -> Void, setNick: @escaping @MainActor (String) -> Void, setStatus: @escaping @MainActor (String) -> Void,
			setPicture: @escaping @MainActor (Data?) -> Void) {
			(self.reconnect, self.setNick, self.setStatus, self.setPicture) = (reconnect, setNick, setStatus, setPicture)
		}
	}

	/// The session doesn't tell when it tries again, only that it waits no longer than this.
	private static let longestPause = 30.0
	private static let pauseAfterTooMuch = 60.0

	private let wishes: Wishes?
	/// Whether the user was among the people since the connection began, and was taken away before it ended.
	private var wasThere = false
	private var wasRemoved = false
	private var pause: Task<Void, Never>?

	/// Begins at once. Whoever wants to hear the reports of the session has to be set before, and must not be changed until `close()`.
	public init(_ session: Session, wishes: Wishes? = nil) {
		self.wishes = wishes
		super.init(isShared: true)
		begin(session)
	}

	private func begin(_ session: Session) {
		follow(session) { [weak self] in self?.lookAtStatus(of: session, isSettled: $0) }
	}

	/// The client goes on with it, so this comes back after a while.
	override func leave(_ session: Session, because reason: String) -> ConnectionState {
		pause = Task {
			guard (try? await Task.sleep(for: .seconds(Self.pauseAfterTooMuch))) != nil else { return }

			begin(session)
		}

		return .lost(reason: reason, nextTry: .now + Self.pauseAfterTooMuch)
	}

	public func connect() {
		if let session, !session.isConnected { wishes?.reconnect() }
	}

	/// The session stays open.
	public func close() {
		endFollowing()
		// Looking for the last time may have begun one.
		pause?.cancel()
	}

	/// The client asks its user about it.
	public func acceptCertificate(_ fingerprint: String) throws(SessionError) {
		throw .notPossible
	}

	private func lookAtStatus(of session: Session, isSettled: Bool) {
		if session.isConnected {
			// Only a kick or a ban does this before the end of the connection. While the list is being replaced, the user is missing as well.
			wasRemoved = wasThere && session.ownPerson == nil && !session.publicChat.isLoading
			wasThere = wasThere || session.ownPerson != nil

			return
		}

		wasThere = false

		// What comes of the next try has nothing to do with it.
		if session.status == .reconnecting { wasRemoved = false }

		switch (session.status, state) {
		case (.waiting, .lost(_, _?)), (.reconnecting, .connecting): break
		case (.waiting, _): change(to: .lost(reason: session.lossReason, nextTry: .now + Self.longestPause))
		case (.reconnecting, _): change(to: .connecting)
		// It may be about to try again.
		case (.lost, _) where !isSettled: break
		case (.lost, .kicked), (.lost, .refused), (.lost, .lost(_, nil)): break
		case (.lost, _) where wasRemoved: change(to: .kicked(reason: session.lossReason))
		case (.lost, .connecting) where triesAgain(session), (.lost, _) where session.isLoginRefused: change(to: .refused(reason: session.lossReason))
		case (.lost, _): change(to: .lost(reason: session.lossReason, nextTry: nil))
		case (.connected, _): break
		}
	}

	/// Whether the session goes on trying after a failure, as the user has chosen. Then it only stops when the server doesn't want it.
	private func triesAgain(_ session: Session) -> Bool {
		session.settings.reconnectsAutomatically || session.bookmark?.reconnectsAutomatically == true
	}

	// MARK: Profile

	public func setNick(_ nick: String) {
		wishes?.setNick(nick)
	}

	public func setStatus(_ status: String) {
		wishes?.setStatus(status)
	}

	public func setPicture(_ picture: Data?) {
		wishes?.setPicture(picture.flatMap { Icon($0)?.png })
	}
}
