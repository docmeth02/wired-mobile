import Foundation
import Gateway

/// The program in the container. Without a command it is the bouncer itself, and with one it asks the one that is running.
@main
enum Bouncer {
	static func main() async {
		do {
			let arguments = Array(CommandLine.arguments.dropFirst())

			if arguments.isEmpty {
				try await run()
			} else {
				try print(Control.ask(Command(arguments)))
			}
		} catch {
			fail("\(error)")
		}
	}

	private static func run() async throws {
		// Whoever has gone is an error of the call, and no reason to end.
		signal(SIGPIPE, SIG_IGN)
		// Also for the files that the connections to servers write.
		umask(0o077)

		let settings = try Settings(ProcessInfo.processInfo.environment)
		let ending = Ending()
		// Held until the end.
		let lock = try FolderLock(settings.data)
		let storage = Storage(folder: settings.data, key: try KeyFile.read(settings.key, for: settings.data))
		let gateway = try Gateway(settings: settings.gateway, storage: storage, connector: WiredServers()) { write($0) }
		let control = try Control(gateway: gateway)

		write("Mobile Access has started.")
		await gateway.start()

		let ways = Task { await Ways.run(settings, gateway: gateway) }

		await ending.wait()
		write("Mobile Access ends.")
		control.close()
		ways.cancel()
		await gateway.close()
		await ways.value
		withExtendedLifetime(lock) {}
	}

	/// At once, as a container may end at any time.
	static func write(_ line: String) {
		FileHandle.standardOutput.write(Data("\(line)\n".utf8))
	}

	private static func fail(_ reason: String) -> Never {
		FileHandle.standardError.write(Data("\(reason)\n".utf8))
		exit(1)
	}
}

/// A mistake of the user, in words for them.
struct Mistake: Error, CustomStringConvertible {
	let description: String
}
