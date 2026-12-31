import DataChannel
import Foundation

extension Connection {
	private static let pingInterval: Int32 = 20_000, openingTime: Int32 = 30_000

	/// A WebSocket to a server, whose certificate has to be a good one. Whoever uses it has to `remove` it.
	public static func webSocket(to url: URL, maximumMessage: Int) throws -> Connection {
		var configuration = rtcWsConfiguration()

		configuration.connectionTimeoutMs = openingTime
		configuration.pingIntervalMs = pingInterval
		configuration.maxOutstandingPings = 2
		configuration.maxMessageSize = Int32(maximumMessage)

		let id = rtcCreateWebSocketEx(url.absoluteString, &configuration)

		guard id >= 0 else { throw RTCError.unusable }

		return Connection(id: id) { rtcDeleteWebSocket($0) }
	}
}
