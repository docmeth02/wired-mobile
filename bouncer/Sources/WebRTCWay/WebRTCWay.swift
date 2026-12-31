import Foundation
import Gateway
import RTC

/// Connects phones directly, also through the routers of both sides. They ask for it by another way that is open, so all are paired.
public struct WebRTCWay: Sendable {
	private static let name = WayIn.webRTC.rawValue
	/// What a channel is for. The others are for one request each.
	private static let line = "line"

	private let server: String
	private let gateway: Gateway
	private let places = Places()

	/// `server` tells both sides their addresses, such as "stun:stun.example.org:3478", and learns nothing else.
	public init(server: String, gateway: Gateway) {
		(self.server, self.gateway) = (server, gateway)
	}

	public func open() async {
		await gateway.openWebRTC(server: server, places: places) { try await connect($0, phone: $1) }
		await gateway.note(.open, of: .webRTC)
	}

	private func connect(_ offer: String, phone: UUID) async throws -> String {
		// It may have ended before it has a place. All channels are those of the phone, so more than one line has no use and only needs memory.
		let state = Locked<(guest: Places.Guest?, hasEnded: Bool, hasLine: Bool)>((nil, false, false))
		let (answer, peer) = try await Peer.answer(offer, server: server) { channel, name in
			guard await channel.open() else { return }

			// Whoever repeats the request of a phone never comes so far.
			if let guest = state.withLock(\.guest) { places.prove(guest, is: phone) }

			guard name == Self.line else { return await answerRequest(on: channel) }
			guard state.withLock({ defer { $0.hasLine = true }; return !$0.hasLine }) else { return }

			await gateway.serve(channel.wire(named: Self.name)) { _ in }
			state.withLock { $0.hasLine = false }
		} ended: {
			state.withLock { $0.hasEnded = true }

			if let guest = state.withLock(\.guest) { places.free(guest) }
		}
		let guest = places.take(for: phone) { peer.close() }

		state.withLock { $0.guest = guest }

		if state.withLock(\.hasEnded) { places.free(guest) }

		return answer
	}

	private func answerRequest(on channel: Connection) async {
		do {
			try await gateway.answerOne(on: channel.wire(named: Self.name))
		} catch {
			gateway.log("A request by \(Self.name) was not answered: \(error)")
		}
	}
}
