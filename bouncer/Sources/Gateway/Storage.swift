import Crypto
import Foundation

/// The files of the bouncer. All are encrypted, as nearly each has a password or a key in it. The key comes from outside and has to be
/// kept apart from them.
public struct Storage: Sendable {
	public enum Failure: Error, CustomStringConvertible {
		case damaged(URL)
		/// It is whole, but this version doesn't understand what is in it.
		case unknown(URL)
		/// Others are there, which belong to it.
		case missing(URL)

		public var description: String {
			switch self {
			case .damaged(let file):
				"\(file.path) is damaged, or was encrypted with another key. Nothing was changed. Bring back a copy of it, or move it away to begin anew without what is in it."
			case .unknown(let file):
				"\(file.path) was written by another version of Mobile Access. Nothing was changed. Use that version or a newer one, or move the file away to begin anew without what is in it."
			case .missing(let file):
				"\(file.path) is missing, but others in its folder are still there. Nothing was changed. Bring back a copy of it, or empty the folder to begin anew."
			}
		}
	}

	enum Name: String, CaseIterable {
		case identity, devices, servers, markers, mailbox, picture
	}

	/// For large ones, as a slow disk must not hold up everything else.
	let queue = DispatchQueue(label: "storage")

	private let folder: URL
	private let key: SymmetricKey

	public init(folder: URL, key: SymmetricKey) {
		(self.folder, self.key) = (folder, key)
	}

	/// Whether there is something that a new key could not read.
	public static func isUsed(_ folder: URL) -> Bool {
		Name.allCases.contains { FileManager.default.fileExists(atPath: file($0, in: folder).path) }
	}

	private static func file(_ name: Name, in folder: URL) -> URL {
		folder.appendingPathComponent("\(name.rawValue).sealed")
	}

	/// Nothing if there is no such file yet. One that can't be read is an error, so that it is never replaced by an empty one.
	func read<Value: Decodable>(_ name: Name, as type: Value.Type = Value.self) throws -> Value? {
		let file = Self.file(name, in: folder)

		guard FileManager.default.fileExists(atPath: file.path) else { return nil }

		let sealed = try Data(contentsOf: file)

		guard let content = try? AES.GCM.open(.init(combined: sealed), using: key, authenticating: Data(name.rawValue.utf8)) else { throw Failure.damaged(file) }

		do {
			return try JSONDecoder().decode(Value.self, from: content)
		} catch {
			// The error itself could have some of the content in it.
			throw Failure.unknown(file)
		}
	}

	/// The keys of the bouncer. New ones are only made for an empty folder, as they would cost all pairings.
	func readIdentity() throws -> Identity {
		if let identity: Identity = try read(.identity) { return identity }

		guard !Self.isUsed(folder) else { throw Failure.missing(Self.file(.identity, in: folder)) }

		let new = Identity()

		try write(new, as: .identity)

		return new
	}

	func write(_ value: some Encodable, as name: Name) throws {
		// It is only missing with a nonce of another length than usual.
		let sealed = try AES.GCM.seal(JSONEncoder().encode(value), using: key, authenticating: Data(name.rawValue.utf8)).combined!

		try SafeFile.write(sealed, to: Self.file(name, in: folder))
	}

	/// The same without holding up the actor that waits for it. Whoever uses it for a file must not use `write` as well.
	func writeAside(_ value: some Encodable & Sendable, as name: Name) async throws {
		try await withCheckedThrowingContinuation { continuation in
			queue.async { continuation.resume(with: Result { try write(value, as: name) }) }
		}
	}
}
