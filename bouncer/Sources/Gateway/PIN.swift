import Crypto
import CryptoExtras
import Foundation

/// Four to eight digits. It is never stored or logged.
struct PIN: Decodable {
	private static let lengths = 4...8

	fileprivate let digits: Data

	init(from decoder: any Decoder) throws {
		digits = Data(try decoder.singleValueContainer().decode(String.self).utf8)

		guard Self.lengths ~= digits.count, digits.allSatisfy({ UInt8(ascii: "0")...UInt8(ascii: "9") ~= $0 }) else { throw Problem.unreadable }
	}
}

/// What is known of the PIN of a phone, and how often it was wrong.
struct StoredPIN: Codable, Equatable {
	/// How long nothing is tried after the wrong ones that follow the first four.
	private static let pauses = [5, 15, 30, 60].map { TimeInterval($0 * 60) }
	private static let freeTries = 4
	private static let saltLength = 16, keyLength = 32
	/// 32 MB and about a tenth of a second for each.
	private static let rounds = 1 << 15, blockSize = 8

	private let salt: Base64URL
	private let key: Base64URL
	/// Those that are kept with it can be read when this version makes them otherwise.
	private let rounds: Int
	private(set) var wrongCount = 0
	private var pauseEnd: Date?

	init(_ pin: PIN) async throws {
		salt = Base64URL(randomBytes(Self.saltLength))
		rounds = Self.rounds
		key = Base64URL(try await Self.key(from: pin, salt: salt, rounds: rounds).bytes)
	}

	/// Takes its time, so not on the actor.
	@concurrent
	private static func key(from pin: PIN, salt: Base64URL, rounds: Int) async throws -> SymmetricKey {
		try KDF.Scrypt.deriveKey(from: pin.digits, salt: salt.data, outputByteCount: keyLength, rounds: rounds, blockSize: blockSize, parallelism: 1)
	}

	func matches(_ pin: PIN) async throws -> Bool {
		// Two keys are always compared in the same time.
		try await Self.key(from: pin, salt: salt, rounds: rounds) == SymmetricKey(data: key.data)
	}

	/// That of the last wrong one, whether it is over or not.
	private var pause: TimeInterval? {
		wrongCount > Self.freeTries ? Self.pauses[min(wrongCount - Self.freeTries, Self.pauses.count) - 1] : nil
	}

	/// The seconds until the next one is tried. A clock that was set back doesn't make it longer than it was.
	func pauseLeft(at date: Date) -> Int? {
		guard let pause, let pauseEnd, pauseEnd > date else { return nil }

		return Int(min(pauseEnd.timeIntervalSince(date), pause).rounded(.up))
	}

	mutating func countWrong(at date: Date) {
		wrongCount += 1
		pauseEnd = pause.map { date + $0 }
	}

	mutating func forgetWrong() {
		(wrongCount, pauseEnd) = (0, nil)
	}
}
