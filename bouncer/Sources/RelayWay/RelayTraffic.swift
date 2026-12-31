import Foundation
import Gateway
import RTC

/// The phones on one connection to the relay. Each message begins with the number of the phone and that of its request, which is 0 on a
/// line. Only the number of the phone says that it has gone, or sends it away.
struct RelayTraffic {
	private static let name = WayIn.relay.rawValue
	private static let numberLength = 4
	private static let line = Data(count: numberLength)
	/// So many are answered at the same time, and so many more are refused. The phones of any others lose their connection.
	private static let maximumRequests = 32, maximumRefusals = 96

	/// More than the relay lets in. Each stays until the relay says that the phone has gone, so it could invent phones without end.
	private static let maximumLines = 1000

	let socket: Connection
	let gateway: Gateway
	private let places = Places()
	private let requestCount = Locked(0)

	init(socket: Connection, gateway: Gateway) {
		(self.socket, self.gateway) = (socket, gateway)
	}

	/// Returns with the end of the connection.
	func run(_ messages: inout Backlog<Connection.Message>.Elements.AsyncIterator) async {
		var lines: [Data: Backlog<Data>] = [:]

		await withDiscardingTaskGroup { group in
			while let message = await messages.next() {
				guard case .bytes(let bytes) = message else { continue }

				let phone = Data(bytes.prefix(Self.numberLength)), request = Data(bytes.dropFirst(Self.numberLength).prefix(Self.numberLength))
				let content = Data(bytes.dropFirst(Self.numberLength * 2))

				if content.isEmpty {
					lines.removeValue(forKey: phone)?.finish()
				} else if request != Self.line {
					let count = requestCount.withLock { $0 += 1; return $0 }
					let isTooMuch = count > Self.maximumRequests + Self.maximumRefusals || content.count > Limits.request

					// What is not looked at is not kept either.
					group.addTask { [content = isTooMuch ? nil : content] in
						await answer(content, from: phone, request: request, isRefused: count > Self.maximumRequests)
						requestCount.withLock { $0 -= 1 }
					}
				} else if let line = lines[phone] {
					line.add(content)
				} else if lines.count >= Self.maximumLines {
					group.addTask { await sendAway(phone) }
				} else {
					let line = Backlog<Data>.forStranger()

					line.add(content)
					lines[phone] = line
					group.addTask { await serve(line, of: phone) }
				}
			}

			// Those that stay open end only with this.
			lines.values.forEach { $0.finish() }
		}
	}

	private func serve(_ line: Backlog<Data>, of phone: Data) async {
		// It ends when nothing comes any more. The relay hears of it by `close`.
		let guest = places.take { line.finish() }

		await gateway.serve(Wire(name: Self.name, incoming: line, send: { try await socket.send(phone + Self.line + $0) }, close: { await sendAway(phone) })) {
			places.prove(guest, is: $0)
		}
		places.free(guest)
		// The relay may never say that the phone has gone, and what it sends would fill the room of this phone on all ways.
		await line.clear()
	}

	private func answer(_ content: Data?, from phone: Data, request: Data, isRefused: Bool) async {
		do {
			guard let content, let reply = try await isRefused ? gateway.refuse(content) : gateway.answer(content)?.data else { return await sendAway(phone) }

			try await socket.send(phone + request + reply)
		} catch {
			gateway.log("A request by \(Self.name) was not answered: \(error)")
			await sendAway(phone)
		}
	}

	private func sendAway(_ phone: Data) async {
		do {
			try await socket.send(phone)
		} catch {
			// The connection to the relay has ended, and all phones have lost theirs with it.
		}
	}
}
