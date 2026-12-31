extension Task<Never, Never> {
	/// Ends early if the task is cancelled, which is no error for those who only wait.
	public static func pause(for time: Duration) async {
		try? await sleep(for: time)
	}
}

extension Task<Void, Never> {
	/// Waits for its end, but not longer than that. The task goes on.
	func value(atMost time: Duration) async {
		let (ends, end) = AsyncStream<Void>.makeStream()
		let waiting = [Task { await value; end.finish() }, Task { await Task<Never, Never>.pause(for: time); end.finish() }]

		for await _ in ends {}

		waiting.forEach { $0.cancel() }
	}
}
