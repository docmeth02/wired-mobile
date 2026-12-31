import Foundation
#if canImport(Darwin)
import Darwin
#else
import Glibc
#endif

/// Files that only their owner can read, and that are never there by half, also not after a crash or a loss of power.
public enum SafeFile {
	public struct Failure: Error, CustomStringConvertible {
		public let description: String

		init(_ what: String, _ file: URL) {
			description = "\(file.path) can't be \(what): \(String(cString: strerror(errno)))"
		}
	}

	public static func write(_ data: Data, to file: URL) throws {
		let new = file.appendingPathExtension("new")

		do {
			try fill(new, with: data, for: file)

			guard rename(new.path, file.path) == 0 else { throw Failure("replaced", file) }
		} catch {
			// On a full disk, it would take the last room of the others.
			unlink(new.path)

			throw error
		}

		// The new name has to be on the disk as well.
		let folder = open(file.deletingLastPathComponent().path, O_RDONLY | O_CLOEXEC)

		guard folder >= 0 else { throw Failure("found", file) }

		defer { close(folder) }

		guard fsync(folder) == 0 else { throw Failure("written", file) }
	}

	private static func fill(_ new: URL, with data: Data, for file: URL) throws {
		let descriptor = open(new.path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0o600)

		guard descriptor >= 0 else { throw Failure("written", file) }

		defer { close(descriptor) }

		try data.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
			var rest = bytes

			while !rest.isEmpty {
				// Not `FileHandle`, which doesn't say why it failed.
				let count = Foundation.write(descriptor, rest.baseAddress, rest.count)

				guard count > 0 || errno == EINTR else { throw Failure("written", file) }

				rest = UnsafeRawBufferPointer(rebasing: rest.dropFirst(max(count, 0)))
			}
		}

		guard fsync(descriptor) == 0 else { throw Failure("written", file) }
	}
}
