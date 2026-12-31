import Foundation

/// Who is connected by one way in. Those who have not proven to be a paired phone have few places and little time, and never take one of
/// a phone. Those who only say which one they are have places of their own. Whoever comes last gets a place, and the oldest makes room.
public final class Places: Sendable {
	public typealias Guest = UUID

	private struct Seat {
		let guest: Guest
		/// `nil` for a stranger.
		var phone: UUID?
		var isProven = false
		let leave: @Sendable () -> Void
	}

	/// The oldest first.
	private let seats = Locked<[Seat]>([])
	private let strangerTime: Duration

	public init(strangerTime: Duration = Limits.strangerTime) {
		self.strangerTime = strangerTime
	}

	/// `leave` has to end the connection. Whoever has gone calls `free`. A phone that is named here still has to prove that it is the one.
	public func take(for phone: UUID? = nil, leave: @escaping @Sendable () -> Void) -> Guest {
		let guest = Guest()

		seats.withLock { $0.append(Seat(guest: guest, phone: phone, leave: leave)) }
		makeRoom(for: phone, isProven: false)

		if phone == nil {
			Task { [weak self, strangerTime] in
				await Task.pause(for: strangerTime)
				self?.dismissStranger(guest)
			}
		}

		return guest
	}

	/// It says that it is this phone, or has proven it if that was said before. So it gets one of its places, and becomes the latest of them.
	public func prove(_ guest: Guest, is phone: UUID) {
		let isProven = seats.withLock { seats in
			guard let index = seats.firstIndex(where: { $0.guest == guest }) else { return false }

			var seat = seats.remove(at: index)

			(seat.isProven, seat.phone) = (seat.phone == phone, phone)
			seats.append(seat)

			return seat.isProven
		}

		makeRoom(for: phone, isProven: isProven)
	}

	/// The phone is not paired any more.
	func dismiss(_ phone: UUID) {
		let leaving = seats.withLock { seats in
			let leaving = seats.filter { $0.phone == phone }

			seats.removeAll { $0.phone == phone }

			return leaving
		}

		leaving.forEach { $0.leave() }
	}

	/// Nobody shall be connected any more.
	func dismissAll() {
		let leaving = seats.withLock { seats in
			defer { seats = [] }

			return seats
		}

		leaving.forEach { $0.leave() }
	}

	public func free(_ guest: Guest) {
		seats.withLock { $0.removeAll { $0.guest == guest } }
	}

	private func makeRoom(for phone: UUID?, isProven: Bool) {
		let limit = phone == nil ? Limits.strangers : Limits.connections
		let leaving = seats.withLock { seats in
			let same = seats.filter { $0.phone == phone && $0.isProven == isProven }
			let leaving = same.dropLast(limit)

			seats.removeAll { seat in leaving.contains { $0.guest == seat.guest } }

			return leaving
		}

		leaving.forEach { $0.leave() }
	}

	private func dismissStranger(_ guest: Guest) {
		let seat = seats.withLock { seats in
			seats.firstIndex { $0.guest == guest && $0.phone == nil }.map { seats.remove(at: $0) }
		}

		seat?.leave()
	}
}
