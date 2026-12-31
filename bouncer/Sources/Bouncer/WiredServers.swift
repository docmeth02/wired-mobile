import Core
import Foundation
import Gateway
import WiredConnection

/// Connections of their own to all servers.
struct WiredServers: ServerConnector {
	func session(for account: ServerAccount) async throws -> any ServerSession {
		try await WiredSession(.init(address: account.address, login: account.login, password: account.password, nick: account.nick, status: account.status),
			name: Self.name(of: account))
	}

	func forget(_ account: ServerAccount) async throws {
		let folder = Self.settings.appending(path: Self.name(of: account))

		if FileManager.default.fileExists(atPath: folder.path) {
			try FileManager.default.removeItem(at: folder)
		}
	}

	func canDraw(_ picture: Data) async -> Bool {
		await WiredSession.canDraw(picture)
	}

	/// That of the folder with the certificate that the server had first.
	private static func name(of account: ServerAccount) -> String {
		"server-\(account.id.uuidString)"
	}

	/// Where the core of the client has its folders on Linux.
	private static var settings: URL {
		ProcessInfo.processInfo.environment["XDG_CONFIG_HOME"].map { URL(filePath: $0) } ?? FileManager.default.homeDirectoryForCurrentUser.appending(path: ".config")
	}
}
