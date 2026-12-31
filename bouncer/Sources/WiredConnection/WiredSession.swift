import Core
import Foundation

@testable import WiredCore

/// A connection to a server of its own, made with the core of the client. Nobody else uses the session, so all of it is up to this side.
@MainActor
public final class WiredSession: SessionAdapter, ServerSession {
	public struct Account: Sendable {
		var address: String
		var login: String
		var password: String
		var nick: String
		var status: String

		/// Without a login, the user is a guest.
		public init(address: String, login: String = "", password: String = "", nick: String, status: String = "") {
			(self.address, self.login, self.password, self.nick, self.status) = (address, login, password, nick, status)
		}
	}

	public struct WrongAddress: Error {}

	/// The session tries again by itself after this time. It has no growing pauses, so this always comes before it.
	private static let sessionPause = 86_400.0

	private let address: ServerAddress
	private let credentials: Credentials
	private let settings: Settings
	private let certificates: CertificateStore
	private let alerts = AlertQueue()

	/// The new certificate of the server, as long as this is why it is refused.
	private var certificateChange: CertificateChange?
	private var pauses = Pauses()
	private var connected: ContinuousClock.Instant?
	private var work: Task<Void, Never>?
	private var isClosed = false

	/// `name` is that of the folder with the certificate that the server had first.
	public init(_ account: Account, name: String) throws {
		guard let address = ServerAddress(account.address), let defaults = UserDefaults(suiteName: name) else { throw WrongAddress() }

		self.address = address
		credentials = Credentials(login: Credentials.name(for: account.login), password: account.password)
		settings = Settings(defaults: defaults)
		settings.profile = Profile(nick: account.nick, status: account.status)
		// Also tells the session to say whether trying again makes sense.
		settings.reconnectsAutomatically = true
		certificates = CertificateStore(applicationID: name)
		super.init(isShared: false)
		alerts.didFail = { [weak self] failure in
			self?.report(.problem([failure.title, failure.message].filter { !$0.isEmpty }.joined(separator: ": ")))
		}
	}

	// MARK: Connection

	public func connect() {
		guard !isClosed, state != .connecting else { return }

		work?.cancel()

		if let session {
			session.reconnect()
		} else {
			change(to: .connecting)
			work = Task { await logIn() }
		}
	}

	public func close() {
		isClosed = true

		let session = endFollowing()

		// Looking for the last time may have begun another try.
		work?.cancel()
		session?.close()
	}

	override func leave(_ session: Session, because reason: String) -> ConnectionState {
		session.close()

		return super.leave(session, because: reason)
	}

	/// Only the first time. After that, the session does it.
	private func logIn() async {
		do {
			let login = try await Login(to: address, with: credentials, as: settings.profile, certificates: certificates)

			guard !Task.isCancelled else { return login.link.close() }

			let session = Session(login, address: address, credentials: credentials, settings: settings, certificates: certificates, alerts: alerts,
				reservedPaths: ReservedPaths(), reconnectDelay: Self.sessionPause...Self.sessionPause)

			follow(session) { [weak self] in self?.lookAtStatus(of: session, isSettled: $0) }
			// The user can have changed something since the login began.
			session.sendProfile()
		} catch {
			guard !Task.isCancelled else { return }

			// The session gives up after the same ones.
			if case LinkError.certificateChanged(let change) = error {
				refuse(change, because: error.reasonOrTitle)
			} else if error is ServerError {
				change(to: .refused(reason: error.reasonOrTitle))
			} else {
				tryAgainLater(because: error.reasonOrTitle)
			}
		}
	}

	private func refuse(_ change: CertificateChange, because reason: String) {
		certificateChange = change
		self.change(to: .refused(reason: reason, fingerprint: change.newFingerprint))
	}

	public func acceptCertificate(_ fingerprint: String) async throws(SessionError) {
		guard case .refused(_, fingerprint) = state, let change = certificateChange else { throw .notPossible }

		do {
			try await certificates.accept(change)
		} catch {
			throw SessionError(error)
		}

		connect()
	}

	override func change(to state: ConnectionState) {
		if case .connected = state {
			connected = connected ?? .now
		} else if let connected {
			if connected.duration(to: .now) > Pauses.calm { pauses = Pauses() }

			self.connected = nil
		}

		super.change(to: state)
	}

	private func lookAtStatus(of session: Session, isSettled: Bool) {
		let question = alerts.certificateQuestion

		// Without an answer, nothing is accepted.
		if alerts.current != nil, isSettled {
			alerts.dismiss()
		}

		switch (session.status, state) {
		case (.waiting, .connected), (.waiting, .connecting): tryAgainLater(because: session.lossReason)
		case (.reconnecting, _) where state != .connecting: change(to: .connecting)
		// It would be waiting by now if it wanted to try again.
		case (.lost, .connected) where isSettled: change(to: .kicked(reason: session.lossReason))
		case (.lost, .connecting) where isSettled:
			if let question {
				refuse(question.change, because: session.lossReason)
			} else {
				change(to: .refused(reason: session.lossReason))
			}
		default: break
		}
	}

	private func tryAgainLater(because reason: String) {
		let pause = pauses.next()

		change(to: .lost(reason: reason, nextTry: .now + pause / .seconds(1)))
		work = Task {
			// It ends early if somebody connects before.
			guard (try? await Task.sleep(for: pause)) != nil else { return }

			connect()
		}
	}

	// MARK: Profile

	public func setNick(_ nick: String) {
		settings.profile.nick = nick
		session?.sendProfile()
	}

	public func setStatus(_ status: String) {
		settings.profile.status = status
		session?.sendProfile()
	}

	public func setPicture(_ picture: Data?) {
		settings.profile.image = picture.flatMap { Icon($0)?.png }
		session?.sendProfile()
	}
}
