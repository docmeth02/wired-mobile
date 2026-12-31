import Foundation

/// What a way in offers for one connection: whole messages in both directions, in their order.
public struct Wire: Sendable {
	/// The name of the way, for the log.
	let name: String
	let incoming: Backlog<Data>
	let send: @Sendable (Data) async throws -> Void
	let close: @Sendable () async -> Void

	/// `incoming` should be one `forStranger`. `send` waits until there is room for the next message, so that what is urgent can still come before it.
	public init(name: String, incoming: Backlog<Data>, send: @escaping @Sendable (Data) async throws -> Void, close: @escaping @Sendable () async -> Void) {
		(self.name, self.incoming, self.send, self.close) = (name, incoming, send, close)
	}

	/// Makes one of a stream of bytes, on which each message begins with its length. The stream has to end after `close`.
	public init<Stream: AsyncSequence & Sendable>(name: String, stream: Stream, write: @escaping @Sendable (Data) async throws -> Void,
		close: @escaping @Sendable () async -> Void) where Stream.Element == Data {
		let incoming = Backlog<Data>.forStranger()

		self.init(name: name, incoming: incoming, send: { try await write(Framer.frame($0)) }, close: close)

		Task {
			var framer = Framer()

			defer { incoming.finish() }

			do {
				for try await bytes in stream {
					guard incoming.hold(bytes.count), let messages = framer.add(bytes, maximum: min(incoming.limit, Limits.message + LineCipher.tagLength)) else { break }

					for message in messages {
						incoming.release(Framer.lengthSize + message.count)
						incoming.add(message)
					}
				}
			} catch {
				// So a way says that the connection has ended, which whoever reads learns by the end of `incoming`.
			}
		}
	}
}

/// Finds the messages in a stream of bytes.
struct Framer {
	static let lengthSize = 4

	private var buffer = Data()

	static func frame(_ message: Data) -> Data {
		withUnsafeBytes(of: UInt32(message.count).bigEndian) { Data($0) } + message
	}

	/// Returns those that are complete now, or nothing if one is too long.
	mutating func add(_ bytes: Data, maximum: Int) -> [Data]? {
		var messages: [Data] = []

		buffer += bytes

		while buffer.count >= Self.lengthSize {
			let length = Int(buffer.prefix(Self.lengthSize).reduce(UInt32(0)) { $0 << 8 | UInt32($1) })

			guard length <= maximum else { return nil }
			guard buffer.count >= Self.lengthSize + length else { break }

			messages.append(Data(buffer.dropFirst(Self.lengthSize).prefix(length)))
			buffer = Data(buffer.dropFirst(Self.lengthSize + length))
		}

		return messages
	}
}
