import Foundation

/// A way in, with its name in the log. Users know them as "Direct", "Detour" and "Slow detour".
public enum WayIn: String, Codable, Sendable {
	case webRTC = "WebRTC", relay = "the relay", iroh

	public enum State: Equatable, Sendable {
		/// For the first time since the start.
		case opening
		case open
		/// It is tried again by itself.
		case lost(Loss)
	}

	public enum Loss: Sendable {
		/// It could not be opened, as without a network. The log may say more.
		case unreachable
		/// It was open until now.
		case ended
	}
}

/// What a page about Mobile Access shows.
public struct Overview: Equatable, Sendable {
	public var name: String
	public var phones: [Gateway.PairedPhone]
	/// Those that are in use. The direct one is always open, but a phone only finds it by one of the others.
	public var ways: [WayIn: WayIn.State]
	/// Until when the present code lets in a phone, if there is one.
	public var codeExpiry: Date?
	/// When this gateway was made.
	public var start: Date
	/// Bytes since then, without what the ways in add to them.
	public var sent: Int
	public var received: Int
}

/// Counts what goes over all lines.
struct Traffic {
	var sent = 0, received = 0
}

extension Gateway {
	public var overview: Overview {
		let (sent, received) = traffic.withLock { ($0.sent, $0.received) }

		return Overview(name: name, phones: pairedPhones, ways: wayStates, codeExpiry: hasCode ? code?.expiry : nil, start: start, sent: sent, received: received)
	}

	/// How it is now, and then after each change, until nobody listens any more. It looks once a second, so this is only for as long as
	/// somebody sees it.
	public nonisolated func overviews() -> AsyncStream<Overview> {
		AsyncStream(bufferingPolicy: .bufferingNewest(1)) { continuation in
			let work = Task { [weak self] in
				var last: Overview?

				while !Task.isCancelled, let overview = await self?.overview {
					if overview != last { continuation.yield(overview) }

					last = overview
					await Task<Never, Never>.pause(for: .seconds(1))
				}

				continuation.finish()
			}

			continuation.onTermination = { _ in work.cancel() }
		}
	}

	/// For the ways in themselves. With `nil`, it isn't used any more.
	public func note(_ state: WayIn.State?, of way: WayIn) {
		guard !isClosed else { return }

		wayStates[way] = state
	}
}
