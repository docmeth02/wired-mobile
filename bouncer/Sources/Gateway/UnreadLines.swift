import Core

/// Counts the lines of the public chat that the user has not read, where the server doesn't.
struct UnreadLines {
	/// Those by others. A server that stores nothing gives them no numbers.
	private var lines: [EntryID?] = []

	var body: UnreadBody {
		UnreadBody(count: lines.count, first: lines.first ?? nil)
	}

	/// Those up to `read` were read before.
	mutating func add(_ entries: [Entry], readUpTo read: EntryID?) {
		for entry in entries where !entry.isOwn && [.said, .action].contains(entry.kind) {
			if let id = entry.id, id <= read ?? 0 { continue }

			lines.append(entry.id)
		}

		lines.removeFirst(max(lines.count - Limits.unreadLines, 0))
	}

	mutating func remove(_ entries: [EntryID]) {
		let gone = Set(entries)

		lines.removeAll { $0.map(gone.contains) == true }
	}

	/// Without a number, all were read.
	mutating func markAsRead(upTo number: EntryID?) {
		lines.removeAll { line in number.map { line ?? .max <= $0 } ?? true }
	}
}
