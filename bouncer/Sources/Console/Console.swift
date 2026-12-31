import Core
import Foundation
import WiredConnection

/// Logs in to a server and writes what happens, one JSON object for each line. What it reads is said in the public chat, unless it
/// begins with "/" or "@", see `Order`.
///
///   WIRED_LOGIN=alex WIRED_PASSWORD=secret WIRED_NICK=Alex console [--window] <host:port>
///
/// With "--window", it behaves like a client that has a session of its own already. Lines that begin with "!" are what the user does there,
/// see `Window`. Everything else follows this session after "!follow", until "!leave".
@main
struct Console {
	/// What an order has led to, or why it has failed.
	private struct Outcome<Value: Encodable>: Encodable {
		var done: Value
	}

	private struct Failure: Encodable {
		var failed: String
	}

	static func main() async throws {
		let environment = ProcessInfo.processInfo.environment
		let arguments = CommandLine.arguments.dropFirst(), hasWindow = arguments.first == "--window"

		guard arguments.count == (hasWindow ? 2 : 1), let address = arguments.last else {
			FileHandle.standardError.write(Data("usage: console [--window] <host:port>\n".utf8))
			exit(2)
		}

		guard !hasWindow else {
			return try await run(Window(address: address, login: environment["WIRED_LOGIN"] ?? "", password: environment["WIRED_PASSWORD"] ?? "",
				nick: environment["WIRED_NICK"] ?? "Client"))
		}

		let account = WiredSession.Account(address: address, login: environment["WIRED_LOGIN"] ?? "",
			password: environment["WIRED_PASSWORD"] ?? "", nick: environment["WIRED_NICK"] ?? "Bouncer", status: environment["WIRED_STATUS"] ?? "")
		let session = try WiredSession(account, name: "console")
		let people = People()

		let reading = Task {
			for await line in lines {
				try await answer { try await Order(line, people: people).run(in: session) }
			}

			session.close()
		}

		session.connect()

		for await event in session.events {
			await people.take(event)
			try write(event)
		}

		try await reading.value
	}

	@MainActor private static func run(_ window: Window) async throws {
		var followed: FollowedSession?, people = People(), reading: Task<Void, any Error>?

		for await line in lines {
			switch line {
			case "!follow":
				let session = await window.follow(), known = People()

				// Only now, as a client may do it in this order as well.
				await followed?.close()

				(followed, people) = (session, known)
				reading = Task {
					for await event in session.events {
						await known.take(event)
						try write(event)
					}
				}
				try write(Outcome(done: true))
			case "!leave":
				await followed?.close()
				try await reading?.value
				try write(Outcome(done: true))
			case "!look": try write(Outcome(done: await window.look()))
			case _ where line.hasPrefix("!"):
				try await answer {
					try await window.run(line)

					return true
				}
			default:
				try await answer { [followed, people] in
					guard let followed else { throw SessionError.notConnected }

					return try await Order(line, people: people).run(in: followed)
				}
			}
		}

		await followed?.close()
		await window.close()
	}

	@MainActor private static func answer(_ work: () async throws -> some Encodable) async throws {
		do {
			try write(Outcome(done: try await work()))
		} catch {
			try write(Failure(failed: "\(error)"))
		}
	}

	/// The lines of the standard input. Waiting for them blocks a thread of its own.
	private static var lines: AsyncStream<String> {
		AsyncStream { continuation in
			Thread.detachNewThread {
				while let line = readLine() {
					continuation.yield(line)
				}

				continuation.finish()
			}
		}
	}

	private static func write(_ value: some Encodable) throws {
		let encoder = JSONEncoder()

		encoder.dateEncodingStrategy = .iso8601
		encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
		try FileHandle.standardOutput.write(contentsOf: encoder.encode(value) + Data("\n".utf8))
	}
}

/// Who is there, to find somebody by name.
actor People {
	private var people: [Person.ID: Person] = [:]

	func take(_ event: SessionEvent) {
		switch event {
		case .people(let all): people = Dictionary(uniqueKeysWithValues: all.map { ($0.id, $0) })
		case .joined(let person), .personChanged(let person): people[person.id] = person
		case .left(let id): people[id] = nil
		default: break
		}
	}

	func id(of nick: String) -> Person.ID? {
		people.values.first { $0.nick == nick }?.id
	}
}
