import Foundation

/// A code that lets in one phone. It is only in memory, so a new start of the bouncer makes it worthless.
struct PairingCode {
	enum Verdict {
		case right, wrong, spent
	}

	static let lifetime: TimeInterval = 10 * 60
	/// Many, as whoever knows the key of the bouncer could use them all up. Of more than 10^15 codes, they still find none.
	private static let maximumTries = 10_000
	/// Without those that look like others.
	private static let letters = Array("ABCDEFGHJKLMNPQRSTUVWXYZ23456789")
	private static let length = 10

	let secret = String((0..<length).map { _ in letters.randomElement()! })
	let expiry = Date.now.addingTimeInterval(lifetime)
	private var tries = 0

	init() {}

	var hasExpired: Bool { expiry <= .now }
	var isSpent: Bool { hasExpired || tries >= Self.maximumTries }

	func matches(_ typed: String) -> Bool {
		typed.uppercased().filter { !$0.isWhitespace } == secret
	}

	/// Counts the try.
	mutating func check(_ typed: String) -> Verdict {
		guard !isSpent else { return .spent }

		tries += 1

		return matches(typed) ? .right : .wrong
	}
}

/// A code that has let in a phone. If the answer gets lost, the phone comes once more with both, and is still the same one.
struct UsedCode {
	static let attemptLength = 16

	let code: PairingCode
	/// What the phone has made for this code.
	let attempt: Data
	let device: Device.ID
}
