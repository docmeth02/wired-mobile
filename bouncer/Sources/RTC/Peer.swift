import DataChannel
import Foundation
import Gateway

/// A connection to a browser that has offered it. Both find a way through their routers by themselves.
public final class Peer: Sendable {
	private enum Event {
		case gathered, ended
		case channel(Int32)
	}

	/// See `Connection`.
	private static let all = Locked<[Int32: Peer]>([:])
	/// What was found until then has to do.
	private static let gatheringTime = Duration.seconds(5)
	/// A phone has one for its line, and one for each request.
	private static let maximumChannels = 16
	/// All browsers take messages of this size.
	fileprivate static let messageSize = 16 * 1024
	/// What the library sends without waiting for the other side. Its usual size would hold up what is urgent for seconds on a slow way.
	private static let sendBuffer: Int32 = 256 * 1024

	private let id: Int32
	private let events: AsyncStream<Event>
	private let continuation: AsyncStream<Event>.Continuation

	/// `server` tells both sides under which address the internet sees them, such as "stun:stun.example.org:3478".
	private init(server: String) throws {
		var settings = rtcSctpSettings()

		settings.sendBufferSize = Self.sendBuffer
		rtcSetSctpSettings(&settings)
		(events, continuation) = AsyncStream.makeStream()
		id = server.withCString { server in
			var servers: [UnsafePointer<CChar>?] = [server]

			return servers.withUnsafeMutableBufferPointer { servers in
				var configuration = rtcConfiguration()

				configuration.iceServers = servers.baseAddress
				configuration.iceServersCount = Int32(servers.count)
				configuration.maxMessageSize = Int32(Self.messageSize)

				return rtcCreatePeerConnection(&configuration)
			}
		}

		guard id >= 0 else { throw RTCError.unusable }

		Self.all.withLock { $0[id] = self }
		rtcSetGatheringStateChangeCallback(id) { id, state, _ in
			if state == RTC_GATHERING_COMPLETE { Peer.of(id)?.continuation.yield(.gathered) }
		}
		rtcSetStateChangeCallback(id) { id, state, _ in
			if state == RTC_FAILED || state == RTC_CLOSED { Peer.of(id)?.continuation.yield(.ended) }
		}
		rtcSetDataChannelCallback(id) { id, channel, _ in Peer.of(id)?.continuation.yield(.channel(channel)) }
	}

	private static func of(_ id: Int32) -> Peer? {
		all.withLock { $0[id] }
	}

	/// Answers the offer. `serve` gets each channel that the browser opens, with its name, and `ended` is called once at the end.
	public static func answer(_ offer: String, server: String, serve: @escaping @Sendable (Connection, String) async -> Void,
		ended: @escaping @Sendable () -> Void) async throws -> (answer: String, peer: Peer) {
		let peer = try Peer(server: server)
		let (gathering, gathered) = AsyncStream.makeStream(of: Void.self)

		Task {
			await peer.run(gathered: gathered, serve: serve)
			ended()
		}

		guard rtcSetRemoteDescription(peer.id, offer, "offer") >= 0 else {
			peer.close()

			throw RTCError.unusable
		}

		let limit = Task {
			await Task.pause(for: gatheringTime)
			gathered.finish()
		}

		defer { limit.cancel() }

		for await _ in gathering {}

		guard let answer = read({ rtcGetLocalDescription(peer.id, $0, $1) }) else {
			peer.close()

			throw RTCError.unusable
		}

		return (answer, peer)
	}

	private func run(gathered: AsyncStream<Void>.Continuation, serve: @escaping @Sendable (Connection, String) async -> Void) async {
		let count = Locked(0)

		await withDiscardingTaskGroup { group in
			for await event in events {
				switch event {
				case .gathered: gathered.finish()
				case .ended: continuation.finish()
				case .channel(let id):
					let name = Self.read { rtcGetDataChannelLabel(id, $0, $1) } ?? ""
					let channel = Connection(id: id) { rtcDeleteDataChannel($0) }

					guard count.withLock({ $0 += 1; return $0 }) <= Self.maximumChannels else {
						count.withLock { $0 -= 1 }
						channel.remove()

						continue
					}

					group.addTask {
						await serve(channel, name)
						channel.remove()
						count.withLock { $0 -= 1 }
					}
				}
			}

			gathered.finish()
			// Ends the channels as well, for which the group waits.
			rtcClosePeerConnection(id)
		}

		_ = Self.all.withLock { $0.removeValue(forKey: id) }
		rtcDeletePeerConnection(id)
	}

	public func close() {
		continuation.yield(.ended)
	}

	/// Reads a text of the library, which says first how long it is.
	private static func read(_ get: (UnsafeMutablePointer<CChar>?, Int32) -> Int32) -> String? {
		let size = get(nil, 0)

		guard size > 0 else { return nil }

		var text = [CChar](repeating: 0, count: Int(size))

		guard get(&text, size) >= 0 else { return nil }

		return String(decoding: text.prefix { $0 != 0 }.map(UInt8.init(bitPattern:)), as: UTF8.self)
	}
}

extension Connection {
	/// A channel as a stream of bytes, as its messages must not be large.
	public func wire(named name: String) -> Wire {
		let bytes = incoming.elements.map { message in
			// Nobody sends texts.
			if case .bytes(let data) = message { data } else { Data() }
		}

		return Wire(name: name, stream: bytes, write: { [self] data in
			for start in stride(from: 0, to: data.count, by: Peer.messageSize) {
				try await send(data.dropFirst(start).prefix(Peer.messageSize))
			}
		}, close: { [self] in close() })
	}
}
