import Foundation

/// What strangers can cause without end, or what goes on for long. It is said once, and then at most once an hour, with how often it has happened.
struct RareNews {
	private static let pause: TimeInterval = 60 * 60

	private var said: [String: (time: Date, countSince: Int)] = [:]

	/// Returns the line for the log, if it is time for one. `what` must not have anything in it that a stranger can choose.
	mutating func note(_ what: String) -> String? {
		guard let (time, count) = said[what] else {
			said[what] = (.now, 0)

			return "\(what)."
		}

		guard time.timeIntervalSinceNow < -Self.pause else {
			said[what] = (time, count + 1)

			return nil
		}

		said[what] = (.now, 0)

		return "\(what), \(count + 1) times since it was last said."
	}
}
