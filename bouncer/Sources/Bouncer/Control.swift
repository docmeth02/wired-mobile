import Foundation
import Gateway

/// Lets the commands in the same container talk to the running program, over a socket that only its user can open. A question and its
/// answer end with the end of the stream.
struct Control {
	private struct Answer: Codable {
		var text: String
		var isMistake = false
	}

	private static let maximumMessage = 64 * 1024
	private static let patience = 10

	private let source: any DispatchSourceRead

	private static var file: String {
		"\(ProcessInfo.processInfo.environment["WIRED_MOBILE_RUN"] ?? "/run/mobile-access")/control"
	}

	// MARK: The running program

	init(gateway: Gateway) throws {
		let file = Self.file

		// Left from a crash. Two programs at once are not possible, see `FolderLock`.
		unlink(file)

		let listener = try Self.withAddress(of: file) { bind($0, $1, $2) }

		guard chmod(file, 0o600) == 0, listen(listener, 8) == 0 else { throw Self.failure("opened") }

		source = DispatchSource.makeReadSource(fileDescriptor: listener, queue: .global())
		source.setEventHandler {
			let connection = accept(listener, nil, nil)

			guard connection >= 0 else { return }

			let handle = FileHandle(fileDescriptor: connection, closeOnDealloc: true)

			Self.limitWaiting(connection)

			do {
				let command = try JSONDecoder().decode(Command.self, from: Self.read(handle))

				Task {
					let answer: Answer

					do {
						answer = Answer(text: try await command.answer(by: gateway))
					} catch {
						answer = Answer(text: "\(error)", isMistake: true)
					}

					do {
						try handle.write(contentsOf: JSONEncoder().encode(answer))
					} catch {
						gateway.log("A command didn't wait for its answer.")
					}
				}
			} catch {
				gateway.log("A command could not be read.")
			}
		}
		source.setCancelHandler {
			Glibc.close(listener)
			unlink(file)
		}
		source.resume()
	}

	func close() {
		source.cancel()
	}

	// MARK: The command

	static func ask(_ command: Command) throws -> String {
		let handle = FileHandle(fileDescriptor: try withAddress(of: file) { connect($0, $1, $2) }, closeOnDealloc: true)

		limitWaiting(handle.fileDescriptor)
		try handle.write(contentsOf: JSONEncoder().encode(command))
		shutdown(handle.fileDescriptor, Int32(SHUT_WR))

		let answer = try JSONDecoder().decode(Answer.self, from: read(handle))

		guard !answer.isMistake else { throw Mistake(description: answer.text) }

		return answer.text
	}

	// MARK: Both

	private static func read(_ handle: FileHandle) throws -> Data {
		var data = Data()

		while data.count < maximumMessage, let part = try handle.read(upToCount: maximumMessage), !part.isEmpty { data += part }

		return data
	}

	private static func limitWaiting(_ descriptor: Int32) {
		var time = timeval(tv_sec: patience, tv_usec: 0)

		setsockopt(descriptor, SOL_SOCKET, SO_RCVTIMEO, &time, socklen_t(MemoryLayout<timeval>.size))
	}

	/// Makes a socket and does something with it and the address of the file.
	private static func withAddress(of file: String, _ work: (Int32, UnsafePointer<sockaddr>, socklen_t) -> Int32) throws -> Int32 {
		let descriptor = socket(AF_UNIX, Int32(SOCK_STREAM.rawValue) | Int32(SOCK_CLOEXEC.rawValue), 0)
		var address = sockaddr_un()

		address.sun_family = sa_family_t(AF_UNIX)

		let fits = file.withCString { name in
			withUnsafeMutableBytes(of: &address.sun_path) { path in
				guard strlen(name) < path.count else { return false }

				path.copyMemory(from: UnsafeRawBufferPointer(start: name, count: strlen(name) + 1))

				return true
			}
		}
		let result = withUnsafePointer(to: &address) { pointer in
			pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { work(descriptor, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
		}

		guard fits, descriptor >= 0, result == 0 else { throw failure("reached. Is Mobile Access running?") }

		return descriptor
	}

	private static func failure(_ what: String) -> Mistake {
		Mistake(description: "\(file) can't be \(what) (\(String(cString: strerror(errno))))")
	}
}
