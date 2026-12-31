import Foundation

/// Pictures that a phone sends in parts.
struct Uploads {
	private struct Upload {
		let name: String
		let total: Int
		var data = Data()
		var lastPart = ContinuousClock.now
	}

	/// The oldest first.
	private var uploads: [Upload] = []
	/// The whole ones that are on their way to the server.
	private var leaving = (count: 0, bytes: 0)

	var bytes: Int { uploads.reduce(leaving.bytes) { $0 + $1.data.count } }

	/// Returns the whole picture with its last part. It counts until `end`. A part that is there already does no harm.
	mutating func add(_ part: Question.Upload) throws -> Data? {
		let offset = Int(part.offset.value), total = Int(part.total.value)

		guard part.data.count <= Limits.part, total <= Limits.upload, part.upload.utf8.count <= Limits.name else { throw Problem.tooLarge }

		if offset == 0, !uploads.contains(where: { $0.name == part.upload }) {
			guard leaving.count < Limits.uploadsAtOnce else { throw Problem.tooMany }

			// The phone has given up those that it has not finished.
			uploads = uploads.suffix(Limits.uploadsAtOnce - leaving.count - 1) + [Upload(name: part.upload, total: total)]
		}

		guard let index = uploads.firstIndex(where: { $0.name == part.upload }) else { throw Problem.failed("The beginning of the picture is missing.") }

		let upload = uploads[index]

		guard total == upload.total, !part.data.isEmpty, offset <= upload.data.count, offset + part.data.count <= total else {
			throw Problem.failed("A part of the picture is missing.")
		}

		uploads[index].lastPart = .now

		if offset == upload.data.count {
			uploads[index].data += part.data
		}

		guard uploads[index].data.count == total else { return nil }

		let content = uploads.remove(at: index).data

		leaving = (leaving.count + 1, leaving.bytes + content.count)

		return content
	}

	/// The server has it, or doesn't want it.
	mutating func end(_ content: Data) {
		leaving = (leaving.count - 1, leaving.bytes - content.count)
	}

	/// Those that the phone doesn't go on with.
	mutating func dropOld(after time: Duration = Limits.uploadTime) {
		uploads.removeAll { $0.lastPart.duration(to: .now) > time }
	}
}
