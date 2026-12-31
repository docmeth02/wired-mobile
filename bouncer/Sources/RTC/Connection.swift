import DataChannel
import Foundation
import Gateway

public enum RTCError: Error, CustomStringConvertible {
	case unusable, closed

	public var description: String {
		switch self {
		case .unusable: "the library can't use this"
		case .closed: "the connection is closed"
		}
	}
}

/// A WebSocket or a channel to a browser. The library uses both in the same way.
public final class Connection: Sendable {
	public enum Message: Sendable {
		case bytes(Data)
		case text(String)
	}

	/// The callbacks of the library only get its number, so nothing can be called that is not there any more.
	private static let all = Locked<[Int32: Connection]>([:])
	/// So much may wait to be sent. More would hold up what is urgent.
	private static let maximumBuffer: Int32 = 64 * 1024

	/// What has come. It ends with the connection.
	public let incoming = Backlog<Message>()
	private let id: Int32
	private let delete: @Sendable (Int32) -> Void
	/// Ends when it is open or closed.
	private let opening: AsyncStream<Void>
	private let opened: AsyncStream<Void>.Continuation

	/// `delete` is what the library has for this kind.
	init(id: Int32, delete: @escaping @Sendable (Int32) -> Void) {
		(self.id, self.delete) = (id, delete)
		(opening, opened) = AsyncStream.makeStream()
		Self.all.withLock { $0[id] = self }

		rtcSetOpenCallback(id) { id, _ in Connection.of(id)?.opened.finish() }
		rtcSetClosedCallback(id) { id, _ in Connection.of(id)?.end() }
		rtcSetErrorCallback(id) { id, _, _ in Connection.of(id)?.end() }
		rtcSetMessageCallback(id) { id, message, size, _ in
			guard let message, let connection = Connection.of(id) else { return }

			// The size of a text is negative and has the zero at its end.
			if size < 0 {
				connection.incoming.add(.text(String(cString: message)), bytes: Int(-size))
			} else {
				connection.incoming.add(.bytes(Data(bytes: message, count: Int(size))), bytes: Int(size))
			}
		}

		// This may have happened before there was a callback for it.
		if rtcIsOpen(id) { opened.finish() }
		if rtcIsClosed(id) { end() }
	}

	private static func of(_ id: Int32) -> Connection? {
		all.withLock { $0[id] }
	}

	private func end() {
		opened.finish()
		incoming.finish()
	}

	/// Returns whether it is open now.
	public func open() async -> Bool {
		for await _ in opening {}

		return rtcIsOpen(id)
	}

	/// Waits until most of what was sent before is on its way.
	public func send(_ data: Data) async throws {
		while rtcGetBufferedAmount(id) > Self.maximumBuffer {
			// What waits stays there for ever if the other side has disappeared.
			guard rtcIsOpen(id) else { throw RTCError.closed }

			try await Task.sleep(for: .milliseconds(5))
		}

		let result = data.withUnsafeBytes { rtcSendMessage(id, $0.bindMemory(to: CChar.self).baseAddress, Int32($0.count)) }

		guard result >= 0 else { throw RTCError.closed }
	}

	/// Sends it at once, before anything that is sent later. Returns whether the connection was open for it.
	@discardableResult
	public func send(text: String) -> Bool {
		rtcSendMessage(id, text, -1) >= 0
	}

	public func close() {
		rtcClose(id)
		end()
	}

	/// The library keeps everything until then.
	public func remove() {
		close()
		_ = Self.all.withLock { $0.removeValue(forKey: id) }
		delete(id)
	}
}
