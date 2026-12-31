import Crypto
import Foundation

@testable import WiredCore

/// Stands for the keychain of a client: it has the passwords, and the key for the files of the gateway. Only for the tests, as everybody who
/// has the file can read them.
actor Secrets: PasswordStore {
	private static let key = "key"

	private let file: URL

	init(_ file: URL) {
		self.file = file
	}

	private func read() throws -> [String: String] {
		guard FileManager.default.fileExists(atPath: file.path) else { return [:] }

		return try JSONDecoder().decode([String: String].self, from: Data(contentsOf: file))
	}

	private func write(_ secret: String?, for name: String) throws {
		var all = try read()

		all[name] = secret
		try JSONEncoder().encode(all).write(to: file, options: .atomic)
	}

	/// A password must not go to another server, or be used for another login, when the bookmark was changed.
	private static func name(of bookmark: Bookmark) -> String { "\(bookmark.id) \(bookmark.passwordOwner)" }

	func password(for bookmark: Bookmark) throws -> String {
		try read()[Self.name(of: bookmark)] ?? ""
	}

	func setPassword(_ password: String, for bookmark: Bookmark) throws {
		try write(password.isEmpty ? nil : password, for: Self.name(of: bookmark))
	}

	/// Always the same one. Without it, nobody can read the files.
	func keyForGateway() throws -> SymmetricKey {
		if let known = try read()[Self.key].flatMap({ Data(base64Encoded: $0) }) { return SymmetricKey(data: known) }

		let new = SymmetricKey(size: .bits256)

		try write(new.withUnsafeBytes { Data($0).base64EncodedString() }, for: Self.key)

		return new
	}
}
