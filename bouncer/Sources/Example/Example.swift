import Crypto
import Foundation
import Gateway
import RelayWay

@testable import WiredCore

/// A client with Mobile Access in it, but without a window: the model is that of the Mac client. How the two come together is in
/// `ClientServers`. The rest here is only for the tests: each line that comes in is something that the user does, see `User`.
///
///   example <folder> <relay>
@main
@MainActor
struct Example {
	private struct Outcome: Encodable {
		var done: User.Answer
	}

	private struct Failure: Encodable {
		var failed: String
	}

	/// The relay has taken the client, so phones can come in.
	private struct Opened: Encodable {
		var opened = true
	}

	static func main() async throws {
		guard CommandLine.arguments.count == 3, let relay = URL(string: CommandLine.arguments[2]), let defaults = UserDefaults(suiteName: "example") else {
			FileHandle.standardError.write(Data("usage: example <folder> <relay>\n".utf8))
			exit(2)
		}

		// Whoever has gone is an error of the call, and no reason to end.
		signal(SIGPIPE, SIG_IGN)

		let folder = URL(filePath: CommandLine.arguments[1], directoryHint: .isDirectory), secrets = Secrets(folder.appending(path: "secrets.json"))
		let model = AppModel(settings: Settings(defaults: defaults), certificates: CertificateStore(applicationID: "example"), passwords: secrets)
		let servers = ClientServers(model)
		var settings = Gateway.Settings(app: URL(string: "https://app.example/")!, relay: relay, name: "Example")

		// That of the tests.
		settings.pushHosts = ["localhost"]

		let gateway = try Gateway(settings: settings,
			storage: Storage(folder: folder, key: try await secrets.keyForGateway()), owner: servers) { FileHandle.standardError.write(Data("\($0)\n".utf8)) }

		await gateway.start()

		let way = RelayWay(relay: relay, gateway: gateway)
		let work = [Task { await servers.tell(gateway) }, Task { await way.run { opened() } }, Task { await model.connectAtStart() }]
		let user = User(model: model, servers: servers, gateway: gateway, way: way)

		for await line in lines {
			do {
				try write(Outcome(done: try await user.run(line)))
			} catch {
				try write(Failure(failed: "\(error)"))
			}
		}

		// First, so that the end of the sessions doesn't look as if the user had closed them.
		await gateway.close()
		work.forEach { $0.cancel() }
		model.sessions.forEach(model.close)

		// What was typed last may still be on its way there.
		if let error = await model.finishSavingPasswords(within: .seconds(10)).value { throw error }

		defaults.synchronize()
	}

	private nonisolated static func opened() {
		do {
			try write(Opened())
		} catch {
			exit(1)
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

	private nonisolated static func write(_ value: some Encodable) throws {
		try FileHandle.standardOutput.write(contentsOf: JSONEncoder().encode(value) + Data("\n".utf8))
	}
}
