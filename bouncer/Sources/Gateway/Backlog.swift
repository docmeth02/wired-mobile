import Foundation

/// Passes elements from many to one reader, and ends when too much waits for it, as memory is not endless.
public final class Backlog<Element: Sendable>: Sendable {
	public typealias Elements = AsyncMapSequence<AsyncStream<(element: Element, bytes: Int)>, Element>

	private let room: Room
	private let hasOverflown = Locked(false)
	private let stream: AsyncStream<(element: Element, bytes: Int)>
	private let continuation: AsyncStream<(element: Element, bytes: Int)>.Continuation

	public init(limit: Int = Limits.waiting) {
		room = Room(limit: limit)
		(stream, continuation) = AsyncStream.makeStream()
	}

	/// Whether it has ended because too much was waiting. Something is missing at its end then.
	public var isFull: Bool {
		hasOverflown.withLock(\.self)
	}

	/// More may wait from now on, which also counts for the phone.
	func raiseLimit(to limit: Int, in whole: Room) {
		room.enlarge(to: limit, in: whole)
	}

	var limit: Int { room.limit }

	/// For a part of an element that is not complete yet. Whoever adds the element says before that the part has gone.
	func hold(_ bytes: Int) -> Bool {
		let fits = room.enter(bytes)

		if !fits { hasOverflown.withLock { $0 = true } }

		return fits
	}

	func release(_ bytes: Int) { room.leave(bytes) }

	public func add(_ element: Element, bytes: Int) {
		let fits = hasOverflown.withLock { hasOverflown in
			hasOverflown = hasOverflown || !room.enter(bytes)

			return !hasOverflown
		}

		if fits {
			// Nobody takes it any more after the end.
			if case .terminated = continuation.yield((element, bytes)) { room.leave(bytes) }
		} else {
			continuation.finish()
		}
	}

	/// What was added before still comes.
	public func finish() {
		continuation.finish()
	}

	/// For a reader that has gone while others may still add something. Nothing of it is kept.
	public func clear() async {
		finish()

		for await _ in elements {}
	}

	/// For one reader.
	public var elements: Elements {
		stream.map { [room] item in
			room.leave(item.bytes)

			return item.element
		}
	}
}

extension Backlog<Data> {
	/// For a connection of which nobody knows yet who it is. `Gateway.serve` raises the limit.
	public static func forStranger() -> Self {
		Self(limit: Limits.request)
	}

	public func add(_ message: Data) {
		add(message, bytes: message.count)
	}
}
