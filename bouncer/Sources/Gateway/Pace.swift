/// How often something may be done: a few times at once, and then once after each pause.
struct Pace {
	let atOnce: Int
	let pause: Duration
	/// When everything is forgotten.
	private var end: ContinuousClock.Instant?

	init(atOnce: Int, pause: Duration) {
		(self.atOnce, self.pause) = (atOnce, pause)
	}

	/// Counts it, or returns how long it has to wait.
	mutating func begin(at now: ContinuousClock.Instant) -> Duration? {
		let start = max(end ?? now, now)
		let wait = now.duration(to: start) - pause * (atOnce - 1)

		guard wait <= .zero else { return wait }

		end = start + pause

		return nil
	}
}
