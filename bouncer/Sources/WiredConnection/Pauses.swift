import Foundation

/// How long to wait before each new try to connect: longer each time, and never the same for two bouncers whose server comes back.
struct Pauses {
	private static let longest = 300.0
	/// Whoever was connected for so long begins with a short pause again.
	static let calm = Duration.seconds(60)

	private var pause = 2.0

	mutating func next() -> Duration {
		defer { pause = min(pause * 2, Self.longest) }

		return .seconds(pause * .random(in: 0.8...1.2))
	}
}
