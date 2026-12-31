/// Does what belongs together one after the other, and everything else at the same time.
struct Lanes {
	private var lanes: [String: (last: Task<Void, Never>, count: Int)] = [:]

	/// Begins the work after everything before it in the same lane. Whoever has done it calls `leave`.
	mutating func enter(_ lane: String, work: @escaping @Sendable () async -> Void) {
		let last = lanes[lane]?.last

		lanes[lane] = (Task {
			await last?.value
			await work()
		}, (lanes[lane]?.count ?? 0) + 1)
	}

	mutating func leave(_ lane: String) {
		guard let (last, count) = lanes[lane] else { return }

		lanes[lane] = count > 1 ? (last, count - 1) : nil
	}
}
