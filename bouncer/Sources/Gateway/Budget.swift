import Foundation

/// How many bytes are loaded at the same time, for each phone and altogether. Whoever comes too early waits.
struct Budget {
	private struct Load {
		let phone: UUID
		let bytes: Int
		let begin: CheckedContinuation<Void, Never>
	}

	let limitForPhone: Int
	let limit: Int
	private var used: [UUID: Int] = [:]
	private var waiting: [Load] = []

	init(limitForPhone: Int, limit: Int) {
		(self.limitForPhone, self.limit) = (limitForPhone, limit)
	}

	/// `begin` is resumed when there is room. A single one must not be larger than both limits, or it waits for ever.
	mutating func enter(_ bytes: Int, for phone: UUID, begin: CheckedContinuation<Void, Never>) {
		waiting.append(Load(phone: phone, bytes: bytes, begin: begin))
		beginThoseThatFit()
	}

	mutating func leave(_ bytes: Int, for phone: UUID) {
		let left = (used[phone] ?? 0) - bytes

		used[phone] = left > 0 ? left : nil
		beginThoseThatFit()
	}

	private mutating func beginThoseThatFit() {
		var still: [Load] = []

		for load in waiting {
			let ofPhone = (used[load.phone] ?? 0) + load.bytes

			if ofPhone <= limitForPhone, used.values.reduce(load.bytes, +) <= limit {
				used[load.phone] = ofPhone
				load.begin.resume()
			} else {
				still.append(load)
			}
		}

		waiting = still
	}
}
