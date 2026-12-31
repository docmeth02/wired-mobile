import Foundation

/// How many bytes may wait in one place. Those of a phone are also counted together, as it can have many of them.
final class Room: Sendable {
	private struct State {
		var limit: Int
		var bytes = 0
		var whole: Room?
	}

	private let state: Locked<State>

	init(limit: Int) {
		state = Locked(State(limit: limit))
	}

	/// What nobody has taken goes with the place where it was.
	deinit {
		state.withLock { $0.whole?.leave($0.bytes) }
	}

	var limit: Int { state.withLock(\.limit) }

	/// Returns whether there was enough room. If not, nothing has changed.
	func enter(_ bytes: Int) -> Bool {
		state.withLock { state in
			guard state.bytes + bytes <= state.limit, state.whole?.enter(bytes) != false else { return false }

			state.bytes += bytes

			return true
		}
	}

	func leave(_ bytes: Int) {
		state.withLock { state in
			state.bytes -= bytes
			state.whole?.leave(bytes)
		}
	}

	/// Now it is known whose it is, so it gets a part of the room of that phone. If nothing of it is left, it stays as it is.
	func enlarge(to limit: Int, in whole: Room) {
		state.withLock { state in
			guard state.whole == nil, whole.enter(state.bytes) else { return }

			(state.limit, state.whole) = (limit, whole)
		}
	}
}
