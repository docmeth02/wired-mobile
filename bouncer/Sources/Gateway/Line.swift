import Crypto
import Foundation

/// An encrypted connection to a paired phone, on top of a wire. The way in only sees noise.
final class Line: Identifiable, Sendable {
	enum Failure: Error, CustomStringConvertible {
		case silent, unreadable, tooMuch

		var description: String {
			switch self {
			case .silent: "nothing has come for too long"
			case .unreadable: "what has come can't be read"
			case .tooMuch: "too much was waiting"
			}
		}
	}

	/// The versions of docs/phone.md that this bouncer knows.
	static let versions = [1]
	/// The phone asks more often than that whether somebody is there.
	private static let maximumSilence = Duration.seconds(40)

	let id = UUID()
	let device: Device.ID
	/// How the phone has come in, if it is known.
	let way: WayIn?
	private let outbox = Outbox()

	init(device: Device.ID, way: WayIn? = nil) {
		(self.device, self.way) = (device, way)
	}

	/// Sends it after everything of the same urgency. Nobody knows whether it arrives.
	func send(_ message: Data, urgency: Outbox.Urgency = .usual) {
		outbox.add(message, urgency: urgency)
	}

	/// Ends the connection from this side, after what was sent before.
	func close() {
		outbox.finish()
	}

	/// What is sent, for whoever brings it to the phone.
	var messages: Outbox { outbox }

	/// Runs until the phone has gone, says nothing any more, or is sent away.
	func run(on wire: Wire, up: LineCipher, down: LineCipher, drainTime: Duration = Limits.drainTime, received: @escaping @Sendable (Data) async throws -> Void) async throws {
		let silence = Silence(limit: Self.maximumSilence)

		try await withThrowingTaskGroup(of: Void.self) { group in
			group.addTask { try await silence.wait() }
			group.addTask { [self] in
				// A phone that goes on asking, but takes nothing, would keep all of it for ever.
				await outbox.fill()
				await Task.pause(for: drainTime)

				throw Failure.tooMuch
			}
			group.addTask { [self] in
				var cipher = down

				for await message in messages {
					try await wire.send(cipher.seal(message))
				}

				if outbox.isFull { throw Failure.tooMuch }
			}
			group.addTask {
				var cipher = up

				for await bytes in wire.incoming.elements {
					guard let message = try? cipher.open(bytes) else { throw Failure.unreadable }

					await silence.end()
					try await received(message)
				}

				if wire.incoming.isFull { throw Failure.tooMuch }
			}

			let end = await group.nextResult()

			group.cancelAll()
			// Whoever still waits for the wire ends with it.
			await wire.close()
			try end?.get()
		}
	}

	/// Notices when nothing has come for too long.
	private actor Silence {
		private let limit: Duration
		private var last = ContinuousClock.now

		init(limit: Duration) {
			self.limit = limit
		}

		func end() {
			last = .now
		}

		func wait() async throws {
			while last.duration(to: .now) < limit {
				try await Task.sleep(until: last + limit, clock: .continuous)
			}

			throw Failure.silent
		}
	}
}
