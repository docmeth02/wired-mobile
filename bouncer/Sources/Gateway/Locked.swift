import Foundation

/// A value that only one thread uses at a time. `Mutex` needs macOS 15.
public final class Locked<Value: Sendable>: @unchecked Sendable {
	private let lock = NSLock()
	private var value: Value

	public init(_ value: Value) {
		self.value = value
	}

	public func withLock<Result>(_ work: (inout Value) throws -> Result) rethrows -> Result {
		lock.lock()

		defer { lock.unlock() }

		return try work(&value)
	}
}
