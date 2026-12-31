import Foundation
#if canImport(Darwin)
import Darwin
#elseif os(Windows)
import WinSDK
#else
import Glibc
#endif

/// Files that only their owner can read, and that are never there by half, also not after a crash or a loss of power.
public enum SafeFile {
	public struct Failure: Error, CustomStringConvertible {
		public let description: String

		init(_ what: String, _ file: URL) {
			#if os(Windows)
			let reason = "error \(GetLastError()) of Windows"
			#else
			let reason = String(cString: strerror(errno))
			#endif

			description = "\(file.path) can't be \(what): \(reason)"
		}
	}

	#if os(Windows)
	/// Who can read it comes from the folder. The one for the data of apps is only for the user.
	public static func write(_ data: Data, to file: URL) throws {
		let new = file.appendingPathExtension("new")

		do {
			try fill(new, with: data, for: file)

			// Returns when the new name is on the disk.
			let isReplaced = path(new).withCString(encodedAs: UTF16.self) { new in
				path(file).withCString(encodedAs: UTF16.self) { MoveFileExW(new, $0, DWORD(MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) }
			}

			guard isReplaced else { throw Failure("replaced", file) }
		} catch {
			// On a full disk, it would take the last room of the others.
			_ = path(new).withCString(encodedAs: UTF16.self, DeleteFileW)

			throw error
		}
	}

	/// With this beginning, it can have more than 260 characters.
	private static func path(_ file: URL) -> String {
		"\\\\?\\" + file.path.replacing("/", with: "\\")
	}

	private static func fill(_ new: URL, with data: Data, for file: URL) throws {
		let handle = path(new).withCString(encodedAs: UTF16.self) {
			CreateFileW($0, DWORD(GENERIC_WRITE), 0, nil, DWORD(CREATE_ALWAYS), DWORD(FILE_ATTRIBUTE_NORMAL), nil)
		}

		guard let handle, handle != INVALID_HANDLE_VALUE else { throw Failure("written", file) }

		defer { CloseHandle(handle) }

		try data.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
			var rest = bytes

			while !rest.isEmpty {
				var count: DWORD = 0

				guard WriteFile(handle, rest.baseAddress, DWORD(min(rest.count, 1 << 30)), &count, nil), count > 0 else { throw Failure("written", file) }

				rest = UnsafeRawBufferPointer(rebasing: rest.dropFirst(Int(count)))
			}
		}

		guard FlushFileBuffers(handle) else { throw Failure("written", file) }
	}
	#else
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
	#endif
}
