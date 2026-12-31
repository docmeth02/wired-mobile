import Foundation

/// What is known of a paired phone while the bouncer runs.
///
/// It belongs to the pairing and not to a connection. The phone may have several lines open, and says which one it uses.
struct Phone {
	/// What a line has asked for with `use`.
	struct Use {
		let line: Line
		let epoch: String?
		let number: Int
	}

	private struct OpenLine {
		let line: Line
		/// Whether something has come that only this phone can have sent. How a line begins can be repeated by whoever has seen it.
		var hasSpoken = false
		/// The number of the last event that was sent on it.
		var sent: Int?
	}

	private var lines: [Line.ID: OpenLine] = [:]
	private(set) var used: Line?
	/// What waits on all of its lines, for the phone and for this side.
	let outgoing = Room(limit: Limits.waitingForPhone), incoming = Room(limit: Limits.waitingForPhone)
	var snapshots = Pace(atOnce: Limits.snapshots, pause: Limits.snapshotPause)
	/// Has to wait, as too many snapshots were asked for. Only the latest one counts.
	private(set) var postponed: Use?
	/// Whether somebody waits for the time to come for it.
	private(set) var isPostponing = false
	var asks = Asks()
	var uploads = Uploads()
	var lock = AdminLock()

	/// Up to here, the phone has stored all private messages and all lines of private chats.
	private(set) var confirmed: Mailbox.Confirmed

	/// It gets those after these numbers.
	init(after confirmed: Mailbox.Confirmed) {
		self.confirmed = confirmed
	}

	// MARK: Lines

	var openLines: [Line] { lines.values.map(\.line) }

	func has(_ line: Line) -> Bool {
		lines[line.id] != nil
	}

	/// Whether it is known to be there.
	var isConnected: Bool { lines.values.contains(where: \.hasSpoken) }

	func hasSpoken(on line: Line) -> Bool {
		lines[line.id]?.hasSpoken == true
	}

	mutating func open(_ line: Line) {
		line.messages.count(in: outgoing)
		lines[line.id] = OpenLine(line: line)
	}

	/// Returns whether it was the first time.
	mutating func speak(on line: Line) -> Bool {
		guard lines[line.id]?.hasSpoken == false else { return false }

		lines[line.id]?.hasSpoken = true

		return true
	}

	mutating func leave(_ line: Line) {
		lines[line.id] = nil

		if used?.id == line.id {
			used = nil
		}

		if postponed?.line.id == line.id {
			postponed = nil
		}
	}

	/// Until then, no line gets events, as the phone could take them for others. The snapshot has them. Returns whether somebody has to wait
	/// for the time.
	mutating func postpone(_ use: Use) -> Bool {
		defer { isPostponing = true }

		(used, postponed) = (nil, use)

		return !isPostponing
	}

	mutating func endPostponing() -> Use? {
		defer { (postponed, isPostponing) = (nil, false) }

		return postponed
	}

	/// From now on, events go over this line. The last one that was sent on it is `number`.
	mutating func use(_ line: Line, sent number: Int) {
		(used, postponed) = (line, nil)
		lines[line.id]?.sent = number
	}

	/// `number` is that of the latest event.
	mutating func send(_ event: Data, number: Int) {
		guard let used else { return }

		used.send(event)
		lines[used.id]?.sent = number
	}

	/// All that was sent on a line that is still open arrives.
	func sent(on line: Line) -> Int? {
		lines[line.id]?.sent
	}

	// MARK: Private messages

	/// Returns whether that is new.
	mutating func confirm(upTo number: Int, withChats: Bool) -> Bool {
		let old = confirmed

		confirmed.messages = max(old.messages, number)

		if withChats { confirmed.chatLines = max(old.chatLines, number) }

		return confirmed != old
	}
}

/// The questions of a phone, and the answers that it may ask for once more.
struct Asks {
	private enum State {
		/// The answer goes to the line on which it was asked last.
		case running(Line, bytes: Int)
		case done(Data)
	}

	private var states: [String: State] = [:]
	private var runningCount = 0
	private var runningBytes = 0
	/// The remembered ones, the oldest first.
	private var done: [(id: String, time: ContinuousClock.Instant)] = []

	/// Returns the answer if there is one, and whether the question is new.
	mutating func begin(_ id: String, on line: Line, bytes: Int, isDoneOnce: Bool) throws(Problem) -> (answer: Data?, isNew: Bool) {
		switch states[id] {
		case .done(let answer): return (answer, false)
		case .running(_, let bytes):
			states[id] = .running(line, bytes: bytes)

			return (nil, false)
		case nil: break
		}

		forgetOld()

		guard runningCount < Limits.questions, runningBytes + bytes <= Limits.questionBytes, !isDoneOnce || done.count < Limits.answers else { throw .tooMany }

		states[id] = .running(line, bytes: bytes)
		runningCount += 1
		runningBytes += bytes

		return (nil, true)
	}

	/// Returns who waits for the answer.
	mutating func end(_ id: String, answer: Data, isRemembered: Bool) -> Line? {
		guard case .running(let line, let bytes) = states[id] else { return nil }

		states[id] = isRemembered ? .done(answer) : nil
		runningCount -= 1
		runningBytes -= bytes

		if isRemembered { done.append((id, .now)) }

		return line
	}

	private mutating func forgetOld() {
		let count = done.firstIndex { $0.time.duration(to: .now) < Limits.answerTime } ?? done.count

		done.prefix(count).forEach { states[$0.id] = nil }
		done.removeFirst(count)
	}
}
