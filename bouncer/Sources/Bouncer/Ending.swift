import Foundation

/// Waits until the program is asked to end.
struct Ending {
	/// Docker kills it after 10 seconds, so it is better to go before.
	private static let longestEnd = DispatchTimeInterval.seconds(8)

	private let signals: AsyncStream<Void>
	private let sources: [any DispatchSourceSignal]

	init() {
		let (signals, continuation) = AsyncStream<Void>.makeStream()

		self.signals = signals
		sources = [SIGTERM, SIGINT].map { number in
			let source = DispatchSource.makeSignalSource(signal: number)

			// Otherwise it ends the program at once.
			signal(number, SIG_IGN)
			source.setEventHandler {
				continuation.finish()
				DispatchQueue.global().asyncAfter(deadline: .now() + Self.longestEnd) { exit(0) }
			}
			source.resume()

			return source
		}
	}

	func wait() async {
		for await _ in signals {}

		withExtendedLifetime(sources) {}
	}
}
