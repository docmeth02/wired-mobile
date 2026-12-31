import Crypto
import Foundation
import Gateway

/// The key that encrypts all files. It is in a volume of its own, so that a copy of the data alone is worthless.
enum KeyFile {
	private static let length = 32

	/// Makes one if there is nothing yet that needs it.
	static func read(_ file: URL, for data: URL) throws -> SymmetricKey {
		if FileManager.default.fileExists(atPath: file.path) {
			let key = try Data(contentsOf: file)

			guard key.count == length else {
				throw Mistake(description: "\(file.path) is damaged. Nothing was changed. Bring back a copy of it. Without it, nobody can read what is in \(data.path).")
			}

			return SymmetricKey(data: key)
		}

		guard !Storage.isUsed(data) else {
			throw Mistake(description: """
				\(file.path) is missing, but \(data.path) was encrypted with it. Nothing was changed. Bring back a copy of it, \
				or empty \(data.path) to begin anew and pair all phones again.
				""")
		}

		let key = SymmetricKey(size: .bits256)

		try SafeFile.write(key.withUnsafeBytes { Data($0) }, to: file)

		return key
	}
}
