import Foundation

/// The numbered events, which are the same for all phones. Only in memory, so after a new start it is another one.
struct Feed {
	/// So many more are kept before the oldest go, as that takes time.
	private static let slack = 500

	let epoch = UUID().uuidString
	/// The number of the latest event.
	private(set) var last = 0
	/// As they go over the line. The latest one is `last`.
	private var messages: [Data] = []
	private var bytes = 0

	/// Returns the message for the phones.
	mutating func add(_ body: Data) -> Data {
		last += 1

		let message = Coding.message("event", number: last, body: body)

		messages.append(message)
		bytes += message.count

		if messages.count > Limits.events + Self.slack || bytes > Limits.eventBytes {
			dropOldest()
		}

		return message
	}

	private mutating func dropOldest() {
		var count = max(messages.count - Limits.events, 0)

		bytes -= messages.prefix(count).reduce(0) { $0 + $1.count }

		while bytes > Limits.eventBytes {
			bytes -= messages[count].count
			count += 1
		}

		messages.removeFirst(count)
	}

	/// All that came after an event, or nothing if some of them are gone or it never was there.
	func since(_ number: Int) -> ArraySlice<Data>? {
		guard number <= last, last - number <= messages.count else { return nil }

		return messages.suffix(last - number)
	}
}
