import Foundation

/// The lasting connections of the phones, and which of them gets the events.
extension Gateway {
	private struct Welcome: Encodable {
		struct Bouncer: Encodable {
			var id: UUID
			var name: String
		}

		var kind = "welcome"
		var epoch: String
		var version: Int
		var bouncer: Bouncer
		var device: UUID
	}

	/// For a phone that this bouncer has no version in common with.
	private struct Farewell: Encodable {
		var kind = "welcome"
		var versions = Line.versions
	}

	private static let maximumHello = 4 * 1024

	/// Serves a connection until it ends. `proven` hears which phone it is: as soon as it says so, and once more when it has proven it, as whoever
	/// has seen how a line begins can repeat that.
	public nonisolated func serve(_ wire: Wire, proven: @escaping @Sendable (UUID) -> Void) async {
		do {
			try await serveOrThrow(wire, proven: proven)
		} catch Line.Failure.silent {
			// So a phone goes to sleep.
		} catch where !(error is CancellationError) {
			log("A connection by \(wire.name) has ended: \(error)")
		} catch {}

		await wire.close()
	}

	/// Strangers are sent away without a word.
	private nonisolated func serveOrThrow(_ wire: Wire, proven: @escaping @Sendable (UUID) -> Void) async throws {
		guard let hello = await wire.incoming.elements.first(where: { _ in true }), hello.count <= Self.maximumHello,
			let keys = try? LineKeys(hello, key: await identity.agreementKey()), let device = await device(withHash: keys.device) else {
			return await logRarely("Somebody who is not paired has tried to connect by \(wire.name)")
		}

		let (answer, up, down) = try keys.agree(token: device.token.data)
		let line = Line(device: device.id, way: WayIn(rawValue: wire.name))

		guard let room = await phones[device.id]?.incoming else { return }

		proven(device.id)
		wire.incoming.raiseLimit(to: Limits.waiting, in: room)
		try await wire.send(answer)

		guard try await open(line, versions: keys.versions) else { return }

		defer { await leave(line) }

		let counted = Wire(name: wire.name, incoming: wire.incoming, send: { [traffic] message in
			traffic.withLock { $0.sent += message.count }
			try await wire.send(message)
		}, close: wire.close)

		try await line.run(on: counted, up: up, down: down) { [traffic] message in
			traffic.withLock { $0.received += message.count }

			if try await self.receive(message, by: line) { proven(device.id) }
		}
	}

	/// Greets the phone. Returns whether it is still paired.
	func open(_ line: Line, versions: [Int]) throws -> Bool {
		guard !isClosed, phones[line.device] != nil else { return false }

		guard let version = Line.versions.filter(versions.contains).max() else {
			line.send(try Coding.encode(Farewell()))
			line.close()

			return true
		}

		phones[line.device]?.open(line)
		line.send(try Coding.encode(Welcome(epoch: feed.epoch, version: version, bouncer: .init(id: identity.id, name: name), device: line.device)))

		return true
	}

	func leave(_ line: Line) {
		let wasUsed = phones[line.device]?.hasSpoken(on: line) == true

		phones[line.device]?.leave(line)

		if wasUsed { noteUse(of: line.device) }
	}

	/// Returns whether it was the first message on this line.
	@discardableResult
	func receive(_ data: Data, by line: Line) throws -> Bool {
		guard data.count <= Limits.message else { throw Line.Failure.tooMuch }

		// It may have left or was removed while this was on the way.
		guard !isClosed, phones[line.device]?.has(line) == true else { return false }

		let isFirst = phones[line.device]?.speak(on: line) == true

		if isFirst { noteUse(of: line.device) }

		// Nothing of it goes into the log, as an error could have what somebody has written in it.
		guard let message = try? JSONDecoder().decode(PhoneMessage.self, from: data) else { throw Line.Failure.unreadable }

		switch message.kind {
		case "ping":
			line.send(Data(#"{"kind":"pong"}"#.utf8), urgency: .first)

			// It has a number if the phone uses this way. The message that said so may have been overtaken by an older one on another way.
			if let number = message.number { continueUse(of: line, number: number) }
		case "use": try use(.init(line: line, epoch: message.epoch, number: message.number ?? 0))
		case "ask":
			if let id = message.id, let question = message.question { ask(id, question, bytes: data.count, on: line) }
		// A newer app may say more than this bouncer knows.
		default: break
		}

		return isFirst
	}

	/// Sends what the phone has missed. The number is that of the last event that it has.
	private func use(_ use: Phone.Use) throws {
		let line = use.line

		if use.epoch == feed.epoch, let events = feed.since(use.number) {
			phones[line.device]?.use(line, sent: feed.last)
			events.forEach { line.send($0) }
			tellAdmin(line.device)
		} else if let pause = phones[line.device]?.snapshots.begin(at: settings.clock.now()) {
			postpone(use, for: pause)
		} else {
			phones[line.device]?.use(line, sent: feed.last)

			if let phone = phones[line.device] {
				line.send(try snapshot(for: line.device, phone))
			}
		}
	}

	/// A snapshot is much work and has everything in it, so a phone can't get one after the other.
	private func postpone(_ use: Phone.Use, for pause: Duration) {
		let device = use.line.device

		guard phones[device]?.postpone(use) == true else { return }

		Task {
			await Task.pause(for: pause)

			guard !isClosed, let postponed = phones[device]?.endPostponing() else { return }

			do {
				try self.use(postponed)
			} catch {
				log("A snapshot could not be written: \(type(of: error))")
				postponed.line.close()
			}
		}
	}

	private func continueUse(of line: Line, number: Int) {
		guard let phone = phones[line.device], phone.used?.id != line.id, phone.postponed?.line.id != line.id, let sent = phone.sent(on: line),
			let events = feed.since(number <= feed.last ? max(sent, number) : sent) else { return }

		phones[line.device]?.use(line, sent: feed.last)
		events.forEach { line.send($0) }
		tellAdmin(line.device)
	}
}
