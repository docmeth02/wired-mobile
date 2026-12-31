import Foundation

/// Two of them with the same files would lose what the other has stored.
final class FolderLock {
	private let descriptor: Int32

	/// The system lets go of it when the program ends, however that happens.
	init(_ folder: URL) throws {
		let file = folder.appending(path: "lock").path

		descriptor = open(file, O_RDWR | O_CREAT | O_CLOEXEC, 0o600)

		guard descriptor >= 0 else { throw Mistake(description: "\(file) can't be written: \(String(cString: strerror(errno)))") }

		guard flock(descriptor, LOCK_EX | LOCK_NB) == 0 else {
			close(descriptor)

			throw Mistake(description: "Another one is already running with \(folder.path).")
		}
	}

	deinit {
		close(descriptor)
	}
}
