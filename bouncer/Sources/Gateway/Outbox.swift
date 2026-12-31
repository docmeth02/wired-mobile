import Foundation

/// What waits to be sent on a line, for one reader. Not in the order in which it came: a phone takes a way for dead when a `pong` is
/// missing, and a picture must not hold up the chat. It ends when too much waits, here or for the phone altogether.
final class Outbox: AsyncSequence, Sendable {
	enum Urgency: Int, CaseIterable {
		case first, usual, last
	}

	private struct State {
		var messages = Urgency.allCases.map { _ in [Data]() }
		var isFull = false
		var isFinished = false
	}

	private let room: Room
	private let state = Locked(State())
	/// Tells the reader that there is something new.
	private let signals: AsyncStream<Void>
	private let signal: AsyncStream<Void>.Continuation
	/// Ends when it is full.
	private let filling: AsyncStream<Void>
	private let filled: AsyncStream<Void>.Continuation

	init(limit: Int = Limits.waiting) {
		room = Room(limit: limit)
		(signals, signal) = AsyncStream.makeStream(bufferingPolicy: .bufferingNewest(1))
		(filling, filled) = AsyncStream.makeStream()
	}

	/// What waits here also counts for the phone.
	func count(in whole: Room) {
		room.enlarge(to: room.limit, in: whole)
	}

	/// Returns when it is full, or when the task is cancelled.
	func fill() async {
		for await _ in filling {}
	}

	/// Whether it has ended because too much was waiting.
	var isFull: Bool { state.withLock(\.isFull) }

	func add(_ message: Data, urgency: Urgency) {
		let fits = state.withLock { state in
			guard !state.isFinished else { return true }

			let count = state.messages.reduce(0) { $0 + $1.count }

			state.isFull = count >= Limits.waitingMessages || !room.enter(message.count)

			if !state.isFull { state.messages[urgency.rawValue].append(message) }

			return !state.isFull
		}

		if fits {
			signal.yield()
		} else {
			finish()
			filled.finish()
		}
	}

	/// What was added before is still sent.
	func finish() {
		state.withLock { $0.isFinished = true }
		signal.finish()
	}

	private func take() -> Data? {
		state.withLock { state in
			guard let index = state.messages.firstIndex(where: { !$0.isEmpty }) else { return nil }

			let message = state.messages[index].removeFirst()

			room.leave(message.count)

			return message
		}
	}

	struct AsyncIterator: AsyncIteratorProtocol {
		fileprivate let outbox: Outbox
		fileprivate var signals: AsyncStream<Void>.Iterator

		mutating func next() async -> Data? {
			while !Task.isCancelled {
				if let message = outbox.take() { return message }

				// Something may have come since, right before the end.
				if await signals.next() == nil { return outbox.take() }
			}

			return nil
		}
	}

	func makeAsyncIterator() -> AsyncIterator {
		AsyncIterator(outbox: self, signals: signals.makeAsyncIterator())
	}
}
