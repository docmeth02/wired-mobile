import Foundation
import Gateway
import IrohLib

/// Lets phones in through the network of iroh, where the bouncer is found by its key.
public struct IrohWay: Sendable {
	private static let name = WayIn.iroh.rawValue
	/// The app connects with the same names, see `web/iroh/src/lib.rs`.
	private static let requests = Data("wired-mobile/1".utf8), line = Data("wired-mobile/line/1".utf8)
	/// The public relays of iroh. It has them with a dot at the end of the name, for which Safari doesn't accept the certificate.
	private static let publicRelays = ["use1-1", "usw1-1", "euc1-1", "aps1-1"].map { URL(string: "https://\($0).relay.n0.iroh.link/")! }
	/// Everybody who knows the name of the bouncer can knock, so only so many get an answer at once.
	private static let maximumHandshakes = 8
	/// How many requests one connection can make at the same time.
	private static let maximumStreams = 8
	/// For a request with its answer. A phone needs some seconds, also in a bad network.
	private static let requestTime = Duration.seconds(120)
	private static let pause = Duration.seconds(30)
	/// Usually, it takes a second. iroh goes on trying after that.
	private static let openingTime = Duration.seconds(15)

	private let relays: [URL]
	private let gateway: Gateway
	private let places = Places()
	private let handshakes = Locked(0)

	/// Without relays, it uses the public ones.
	public init(relays: [URL], gateway: Gateway) {
		(self.relays, self.gateway) = (relays.isEmpty ? Self.publicRelays : relays, gateway)
	}

	/// Keeps this way open until the task is cancelled.
	public func run() async {
		var isMissed = false

		await gateway.note(.opening, of: .iroh)

		while !Task.isCancelled {
			do {
				try await open()
			} catch {
				// Not each time, as this can go on for days.
				if !isMissed, !Task.isCancelled { gateway.log("iroh can't be used: \(error.localizedDescription) It is tried again.") }

				isMissed = true
			}

			await gateway.note(.lost(.unreachable), of: .iroh)
			await Task.pause(for: Self.pause)
		}

		await gateway.note(nil, of: .iroh)
	}

	private func open() async throws {
		let mode = RelayMode.custom(map: try RelayMap.fromUrls(urls: relays.map(\.absoluteString)))
		let endpoint = try await Endpoint.bind(options: EndpointOptions(preset: presetN0(), secretKey: await gateway.irohKey,
			alpns: [Self.requests, Self.line], relayMode: mode))

		// iroh doesn't notice when a task is cancelled, but everything that waits ends with the endpoint.
		await withTaskCancellationHandler {
			let limit = Task {
				await Task<Never, Never>.pause(for: Self.openingTime)

				if !Task.isCancelled { await gateway.note(.lost(.unreachable), of: .iroh) }
			}

			await endpoint.online()
			limit.cancel()
			await limit.value

			guard !Task.isCancelled else { return }

			await gateway.openIroh(name: endpoint.id().description, relays: relays, places: places)
			await gateway.note(.open, of: .iroh)
			gateway.log("Phones can come in by iroh.")

			let (states, state) = AsyncStream<WayIn.State>.makeStream(bufferingPolicy: .bufferingNewest(1))
			let watch = endpoint.watchHomeRelay(callback: RelayWatcher(state))
			// Only here, so that nothing comes late, after the end of this endpoint.
			let notes = Task { for await state in states { await gateway.note(state, of: .iroh) } }

			await accept(from: endpoint)
			await watch.stop()
			state.finish()
			await notes.value
		} onCancel: {
			Task {
				do {
					try await endpoint.close()
				} catch {
					gateway.log("iroh did not close: \(error.localizedDescription)")
				}
			}
		}
	}

	/// Without its relay, nobody finds the bouncer. iroh connects with it again by itself.
	private final class RelayWatcher: HomeRelayCallback {
		private let state: AsyncStream<WayIn.State>.Continuation

		init(_ state: AsyncStream<WayIn.State>.Continuation) {
			self.state = state
		}

		func onChange(statuses: [RelayStatus]) async {
			// It may not have chosen one yet.
			guard !statuses.isEmpty else { return }

			state.yield(statuses.contains(where: \.isConnected) ? .open : .lost(.ended))
		}
	}

	private func accept(from endpoint: Endpoint) async {
		await withDiscardingTaskGroup { group in
			while let incoming = await endpoint.acceptNext() {
				group.addTask {
					if let connection = await shakeHands(incoming) { await serve(connection) }
				}
			}
		}
	}

	private func shakeHands(_ incoming: Incoming) async -> Connection? {
		defer { handshakes.withLock { $0 -= 1 } }

		do {
			guard handshakes.withLock({ $0 += 1; return $0 }) <= Self.maximumHandshakes else {
				try await incoming.refuse()

				return nil
			}

			return try await incoming.accept().connect()
		} catch {
			await gateway.logRarely("A connection by iroh has failed before anybody was let in")

			return nil
		}
	}

	private func serve(_ connection: Connection) async {
		let guest = places.take { Self.close(connection) }

		defer { places.free(guest) }

		Self.close(connection, after: { _ = try await connection.acceptUni() })

		do {
			if connection.alpn() == Self.line {
				let stream = try await connection.acceptBi()

				Self.close(connection, after: { _ = try await connection.acceptBi() })

				let bytes = AsyncThrowingStream { () -> Data? in
					let data = try await stream.recv().read(sizeLimit: 64 * 1024)

					return data.isEmpty ? nil : data
				}

				await gateway.serve(Wire(name: Self.name, stream: bytes, write: { try await stream.send().writeAll(buf: $0) }, close: { Self.close(connection) })) {
					places.prove(guest, is: $0)
				}
			} else {
				try await answer(connection) { places.prove(guest, is: $0) }
			}
		} catch {
			// So ends each connection, also when a phone goes away.
		}
	}

	/// Answers one request for each stream, until the connection ends.
	private func answer(_ connection: Connection, proven: @escaping @Sendable (UUID) -> Void) async throws {
		let streamCount = Locked(0)

		try await withThrowingDiscardingTaskGroup { group in
			while true {
				let stream = try await connection.acceptBi()

				guard streamCount.withLock({ $0 += 1; return $0 }) <= Self.maximumStreams else { return Self.close(connection) }

				group.addTask {
					defer { streamCount.withLock { $0 -= 1 } }

					// The stream itself can't be ended while somebody waits for it.
					let watch = Task {
						await Task.pause(for: Self.requestTime)

						if !Task.isCancelled { Self.close(connection) }
					}

					defer { watch.cancel() }

					// An error is that of the connection, on which nothing comes any more.
					let request = try await stream.recv().readToEnd(sizeLimit: UInt32(Limits.request))

					guard let reply = try await gateway.answer(request) else { return Self.close(connection) }

					if let phone = reply.phone { proven(phone) }

					try await stream.send().writeAll(buf: reply.data)
					try await stream.send().finish()
				}
			}
		}
	}

	/// For a stream that the app never opens. Nobody would read it, and what comes on it would stay in memory. iroh lets each connection open
	/// a hundred of them before a limit can be set.
	private static func close(_ connection: Connection, after unwanted: @escaping @Sendable () async throws -> Void) {
		Task {
			do {
				try await unwanted()
				close(connection)
			} catch {
				// The connection has ended without one.
			}
		}
	}

	private static func close(_ connection: Connection) {
		// The only error is that it is closed already.
		try? connection.close(errorCode: 0, reason: Data("done".utf8))
	}
}
