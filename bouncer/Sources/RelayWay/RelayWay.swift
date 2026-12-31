import Crypto
import Foundation
import Gateway
import RTC

/// Lets phones in through the relay in `relay`, which finds the bouncer by its public key.
public struct RelayWay: Sendable {
	private static let purpose = Data("wired-relay ".utf8)
	private static let pauses = [1, 2, 5, 10, 30, 60].map { Duration.seconds($0) }
	/// After a shorter time, the next pause is longer.
	private static let goodTime = Duration.seconds(60)
	/// What the relay puts around a message is small.
	private static let maximumMessage = Limits.message + 64 * 1024

	private let relay: URL
	private let gateway: Gateway
	/// What there is right now, the connection or the pause before the next one, and whether it shall end for a new connection.
	private let present = Locked<(isUnwanted: Bool, end: (@Sendable () -> Void)?)>((false, nil))

	public init(relay: URL, gateway: Gateway) {
		(self.relay, self.gateway) = (relay, gateway)
	}

	/// Connects anew at once. For a computer that has slept or is in another network, as it can take a minute until a connection that has
	/// gone is noticed.
	public func connectAgain() {
		let end = present.withLock {
			$0.isUnwanted = true

			return $0.end
		}

		end?()
	}

	private var isUnwanted: Bool { present.withLock(\.isUnwanted) }

	/// It may be unwanted already.
	private func begin(endingWith end: @escaping @Sendable () -> Void) {
		let isUnwanted = present.withLock {
			$0.end = end

			return $0.isUnwanted
		}

		if isUnwanted { end() }
	}

	/// Keeps this way open until the task is cancelled. Calls `opened` each time the relay has taken the bouncer.
	public func run(opened: @escaping @Sendable () async -> Void) async {
		var failures = 0
		var isMissed = false

		await gateway.note(.opening, of: .relay)

		while !Task.isCancelled {
			let start = ContinuousClock.now

			// It may have been wanted right after a pause.
			if isUnwanted { failures = 0 }

			present.withLock { $0 = (false, nil) }

			let wasOpen = await connect {
				if isMissed { gateway.log("The relay lets phones in again.") }

				isMissed = false
				await gateway.note(.open, of: .relay)
				await opened()
			}

			await gateway.note(.lost(wasOpen ? .ended : .unreachable), of: .relay)

			if start.duration(to: .now) > Self.goodTime { failures = 0 }

			guard !isUnwanted else {
				failures = 0

				continue
			}

			// Not each time, as this can go on for days.
			if !isMissed, !Task.isCancelled {
				gateway.log(wasOpen ? "The relay has ended the connection. It is tried again." : "There is no connection to the relay. It is tried again.")
				isMissed = true
			}

			await pause(for: Self.pauses[min(failures, Self.pauses.count - 1)])
			failures = isUnwanted ? 0 : failures + 1
		}

		await gateway.note(nil, of: .relay)
	}

	private func pause(for time: Duration) async {
		let pause = Task { await Task<Never, Never>.pause(for: time) }

		begin { pause.cancel() }

		await withTaskCancellationHandler {
			await pause.value
		} onCancel: {
			pause.cancel()
		}

		present.withLock { $0.end = nil }
	}

	/// Returns after the end of the connection whether the relay had taken the bouncer.
	private func connect(opened: () async -> Void) async -> Bool {
		do {
			let key = try await gateway.relayKey()
			let name = Base64URL(key.publicKey.x963Representation).text
			let socket = try Connection.webSocket(to: relay.appending(path: "bouncer/\(name)"), maximumMessage: Self.maximumMessage)

			defer {
				present.withLock { $0.end = nil }
				socket.remove()
			}

			begin { socket.close() }

			return try await withTaskCancellationHandler {
				var messages = socket.incoming.elements.makeAsyncIterator()

				guard case .bytes(let challenge) = await messages.next() else { return false }

				try await socket.send(key.signature(for: Self.purpose + challenge).rawRepresentation)

				guard case .text("ready") = await messages.next() else { return false }

				// If the relay has gone, it gets all of them with the next connection.
				await gateway.openRelay { socket.send(text: Self.text(of: $0)) }
				await opened()
				await RelayTraffic(socket: socket, gateway: gateway).run(&messages)

				return true
			} onCancel: {
				socket.close()
			}
		} catch {
			gateway.log("The relay can't be used: \(error)")

			return false
		}
	}

	private static func text(of passes: [String]) -> String {
		// They are Base64URL, so nothing in them needs care.
		#"{"passes":[\#(passes.map { "\"\($0)\"" }.joined(separator: ","))]}"#
	}
}
