import Core
import Foundation

/// What the user should hear of and has not read yet, and which phone was told of what.
///
/// The first of something always comes at once. Then a phone hears of more about the same after the time that it has chosen, or of each
/// on its own.
struct Notices {
	/// One phone and one place, from the first notification until nothing new has come for the chosen time.
	struct Round: Equatable {
		let device: Device.ID
		let place: NoticePlace
		/// The item that has begun it.
		let first: Int
	}

	enum Way: Equatable {
		case alone
		case together(Round)
	}

	private struct Item {
		let id: Int
		/// That of the entry or message, if it has one.
		var number: Int64?
		var name: String
	}

	private struct Known {
		/// By the place, with the last item that the phone was told of.
		var rounds: [NoticePlace: (round: Round, last: Int)] = [:]
		/// When it was told of something for the first time or alone, in the last minute.
		var begun: [ContinuousClock.Instant] = []
	}

	/// More are not counted.
	private static let maximumCount = 1_000
	private static let maximumPlaces = 200
	/// How often a phone hears of something new within a minute. Somebody could write often, or under many names. After the first
	/// number, nothing comes alone any more, and after the second one nothing at all.
	private static let maximumAlone = 10, maximumBegun = 50
	private static let minute = Duration.seconds(60)

	private var unread: [NoticePlace: [Item]] = [:]
	private var known: [Device.ID: Known] = [:]
	private var last = 0
	/// Whether the user is at the computer with the client. Then they see there what is new.
	private(set) var isUserThere = false
	/// The first item in each place of which no phone was told because of that.
	private var held: [NoticePlace: Int] = [:]

	/// Returns the number of the item.
	mutating func add(_ place: NoticePlace, number: Int64?, by name: String) -> Int {
		if unread[place] == nil, unread.count >= Self.maximumPlaces, let oldest = unread.min(by: { $0.value.last?.id ?? 0 < $1.value.last?.id ?? 0 })?.key {
			unread[oldest] = nil
		}

		last += 1
		unread[place] = (unread[place, default: []] + [Item(id: last, number: number, name: name)]).suffix(Self.maximumCount)

		return last
	}

	/// How a phone hears of an item, or nothing if a round takes care of it already or it was too much within a minute.
	mutating func begin(_ item: Int, at place: NoticePlace, for device: Device.ID, isGrouped: Bool, now: ContinuousClock.Instant = .now) -> Way? {
		var state = known[device, default: Known()]

		defer { known[device] = state }

		state.begun.removeAll { $0.duration(to: now) >= Self.minute }

		guard state.rounds[place] == nil, state.begun.count < Self.maximumBegun else { return nil }

		state.begun.append(now)

		guard isGrouped || state.begun.count > Self.maximumAlone else { return .alone }

		let round = Round(device: device, place: place, first: item)

		state.rounds[place] = (round, item - 1)

		return .together(round)
	}

	/// For when the user leaves.
	mutating func hold(_ item: Int, at place: NoticePlace) {
		held[place] = min(held[place] ?? .max, item)
	}

	/// Ends all rounds, and holds what they had still to tell.
	mutating func userComes() {
		isUserThere = true

		for (device, state) in known {
			for (place, (_, last)) in state.rounds {
				if let next = unread[place]?.first(where: { $0.id > last }) { hold(next.id, at: place) }
			}

			known[device]?.rounds = [:]
		}
	}

	/// Returns what was held and is still unread: the first item in each place, in their order.
	mutating func userLeaves() -> [(place: NoticePlace, item: Int)] {
		defer { held = [:] }

		isUserThere = false

		return held.compactMap { place, first in unread[place]?.first { $0.id >= first }.map { (place, $0.id) } }.sorted { $0.item < $1.item }
	}

	func isUnread(_ item: Int, at place: NoticePlace) -> Bool {
		unread[place]?.contains { $0.id == item } == true
	}

	/// All that is unread there, if some of it is new for the phone. Otherwise the round is over.
	mutating func take(_ round: Round) -> (count: Int, names: [String])? {
		guard let (present, last) = known[round.device]?.rounds[round.place], present == round else { return nil }
		guard let items = unread[round.place], let newest = items.last?.id, newest > last else {
			known[round.device]?.rounds[round.place] = nil

			return nil
		}

		known[round.device]?.rounds[round.place]?.last = newest

		return (items.count, items.map(\.name).reduce(into: []) { if !$0.contains($1) { $0.append($1) } })
	}

	/// Without a number, everything there was read.
	mutating func read(upTo number: Int64?, where matches: (NoticePlace) -> Bool) {
		for place in unread.keys where matches(place) {
			unread[place]?.removeAll { item in number.map { item.number ?? .max <= $0 } ?? true }

			if unread[place]?.isEmpty == true { unread[place] = nil }
		}
	}

	/// The others have an answer, or whoever has sent them is gone.
	mutating func keepInvitations(_ ids: [Invitation.ID], on server: UUID) {
		read(upTo: nil) {
			if case .invitation(server, let id) = $0 { !ids.contains(id) } else { false }
		}
	}

	mutating func remove(server: UUID) {
		read(upTo: nil) { $0.server == server }
	}

	mutating func forget(_ device: Device.ID) {
		known[device] = nil
	}
}

private extension EntryID {
	// Servers can say any number, also the largest or the smallest one.
	var next: EntryID { self == .max ? self : self + 1 }
	var previous: EntryID { self == .min ? self : self - 1 }
}

extension NoticePlace {
	func isConversation(_ name: String) -> Bool {
		switch self {
		case .conversation(_, name, _), .privateChat(_, name): true
		default: false
		}
	}

	/// Reading a board reads all of its topics.
	func isOnBoard(_ place: Place, of server: UUID) -> Bool {
		guard case .topic(server, let board, let topic) = self else { return false }

		return place == .board(board) || place == .topic(topic)
	}
}

/// The rules for notifications, and how they get to the phones.
extension Gateway {
	private static let grace = Duration.seconds(1)
	private static let checkedPosts = 20
	/// How far a new entry is looked for, as others may have come since.
	private static let nearby = 20
	private static let attempts = 4

	/// Whether any phone wants to hear of this kind.
	private func isWanted(_ kind: NoticeChoice.Kind) -> Bool {
		devices.contains { $0.wants(kind) }
	}

	/// Something new waits a moment, as another phone or client may be open and read it.
	func notify(_ place: NoticePlace, number: Int64?, by name: String) {
		guard isWanted(place.kind) else { return }

		let name = name.clipped(to: Limits.name)
		let item = notices.add(place, number: number, by: name)

		guard !notices.isUserThere else { return notices.hold(item, at: place) }

		for device in devices where device.wants(place.kind) {
			switch notices.begin(item, at: place, for: device.id, isGrouped: device.choice.minutes > 0) {
			case .alone:
				dueNotices += 1

				Task {
					defer { endNotice() }

					await Task.pause(for: Self.grace)

					guard notices.isUnread(item, at: place) else { return }

					if notices.isUserThere {
						notices.hold(item, at: place)
					} else {
						push(place, count: 1, names: [name], isAlone: true, to: device.id)
					}
				}
			case .together(let round): run(round)
			case nil: break
			}
		}
	}

	private func run(_ round: Notices.Round) {
		dueNotices += 1

		Task {
			var isDue = true

			await Task.pause(for: Self.grace)

			while let (count, names) = notices.take(round) {
				push(round.place, count: count, names: names, isAlone: false, to: round.device)

				// What comes after the pause is not due yet.
				if isDue { endNotice() }

				isDue = false
				await pauseRound(of: round.device)
			}

			if isDue { endNotice() }
		}
	}

	private func endNotice() {
		dueNotices -= 1

		guard dueNotices == 0 else { return }

		noticeWaiters.forEach { $0.resume() }
		noticeWaiters = []
	}

	/// Returns when all notifications that are due were sent, or after this time. For a computer that is about to sleep, after
	/// `noteUser(isThere: false)`. They wait for a second first, as always.
	public func finishNotices(within limit: Duration) async {
		await Task {
			while dueNotices > 0 {
				await withCheckedContinuation { noticeWaiters.append($0) }
			}
		}.value(atMost: limit)
	}

	/// Whether somebody is at the computer, which only a client can say. Phones hear of nothing until they have left, and then of all
	/// that is still unread, once for each place.
	public func noteUser(isThere: Bool) {
		guard !isClosed, isThere != notices.isUserThere else { return }
		guard !isThere else { return notices.userComes() }

		for (place, item) in notices.userLeaves() {
			for device in devices where device.wants(place.kind) {
				if case .together(let round) = notices.begin(item, at: place, for: device.id, isGrouped: true) { run(round) }
			}
		}
	}

	/// For the time that the phone has chosen, also if it chooses another one meanwhile. At least a minute, as one that wants each alone
	/// has a round when there were too many.
	private func pauseRound(of device: Device.ID) async {
		var minutes = 0

		repeat {
			await Task.pause(for: .seconds(60))
			minutes += 1
		} while minutes < devices.first { $0.id == device }?.choice.minutes ?? 0
	}

	/// Does nothing if the phone doesn't want this kind any more.
	private func push(_ place: NoticePlace, count: Int, names: [String], isAlone: Bool, to device: Device.ID) {
		guard let account = servers.first(where: { $0.account.id == place.server })?.account,
			let phone = devices.first(where: { $0.id == device }), phone.wants(place.kind), let subscription = phone.subscription else { return }

		let title = names.count == 1 ? names[0] : "\(names[names.count - 1]) and others"
		let notice = Notice(id: UUID(), title: title, body: place.text(count: count, server: account.name ?? account.address), link: place.link, isAlone: isAlone,
			app: settings.app)

		dueNotices += 1

		Task {
			await push(notice, to: device, subscription)
			endNotice()
		}
	}

	/// What a phone wants to hear of, and how.
	func choose(_ choice: NoticeChoice, for device: Device.ID) throws {
		guard NoticeChoice.possibleMinutes ~= choice.minutes else { throw Problem.unreadable }
		guard let index = devices.firstIndex(where: { $0.id == device }), devices[index].choice != choice else { return }

		var new = devices

		new[index].notices = choice
		try store(new)
	}

	private func push(_ notice: Notice, to device: Device.ID, _ subscription: Subscription) async {
		do {
			let payload = try JSONEncoder().encode(notice)

			for attempt in 1...Self.attempts {
				// The phone can have been removed while this has waited.
				guard !isClosed, devices.contains(where: { $0.id == device && $0.subscription == subscription }) else { return }

				switch try await WebPush.send(payload, to: subscription, contact: settings.app, trusted: settings.pushHosts) {
				case .accepted: return
				case .gone: return try forget(subscription, of: device)
				case .notPublic: return log("A notification was not sent, as its address is not that of a push service in the internet.")
				case .refused(let status): return log("The push service has refused a notification with \(status).")
				case .busy(let status):
					guard attempt < Self.attempts else { return log("The push service was busy too long, \(status).") }

					await Task.pause(for: .seconds(5 << (2 * attempt)))
				}
			}
		} catch let error as URLError {
			// Without the address, which nobody else may know.
			log("The push service could not be reached: \(error.code.rawValue)")
		} catch {
			log("A notification could not be sent: \(type(of: error))")
		}
	}

	/// The phone has given it up. It makes a new one when the app is opened.
	private func forget(_ subscription: Subscription, of device: Device.ID) throws {
		guard let index = devices.firstIndex(where: { $0.id == device && $0.subscription == subscription }) else { return }

		var new = devices

		new[index].subscription = nil
		log("\(new[index].name) gets no notifications any more, until the app is opened.")
		try store(new)
	}

	// MARK: What was read elsewhere

	func noteUnread(count: Int, first: EntryID?, on server: UUID) {
		if count == 0 {
			notices.read(upTo: nil) { $0 == .chat(server) }
		} else if let first {
			notices.read(upTo: first.previous) { $0 == .chat(server) }
		}
	}

	/// Returns whether that is new.
	func noteRead(_ conversation: String, upTo number: Int) -> Bool {
		guard mailbox.markAsRead(conversation, upTo: number) else { return false }

		storeMailboxSoon()
		notices.read(upTo: Int64(number)) { $0.isConversation(conversation) }

		// Before that, nobody knows the message. Then `tell` says it.
		if number <= mailbox.told { post(.messagesRead(conversation: conversation, upTo: number)) }

		return true
	}

	/// In the window of the client. All that it has told is read.
	func noteRead(_ conversation: UUID, on index: Int) {
		guard let name = servers[index].state.name(ofConversation: conversation), let latest = mailbox.latest(in: name) else { return }

		_ = noteRead(name, upTo: latest)
	}

	func noteUnread(_ boards: [Board], on server: UUID) {
		// Guests have no count, so nothing can be said about theirs.
		guard let index = servers.firstIndex(where: { $0.account.id == server }), servers[index].state.countsUnread else { return }

		let read = Set(boards.filter { $0.unreadCount == 0 }.map(\.id))

		notices.read(upTo: nil) {
			if case .topic(server, let board, _) = $0 { read.contains(board) } else { false }
		}
	}

	// MARK: Boards

	/// The server only says that somebody has written. Whether it is for the user is in the entry.
	func check(_ notice: PostNotice, on server: UUID) {
		guard let topic = notice.topic, isWanted(.board), let index = servers.firstIndex(where: { $0.account.id == server }),
			let session = servers[index].session, servers[index].waitingPosts < Self.checkedPosts else { return }

		let last = servers[index].postCheck

		servers[index].waitingPosts += 1
		servers[index].postCheck = Task { [generation = servers[index].generation] in
			await last?.value

			do {
				if let entry = try await Self.entryForUser(notice, in: topic, session) {
					notify(.topic(server, board: notice.board, topic: topic), number: entry.id, by: entry.nick)
				}
			} catch {
				log("A new entry on a board could not be read: \(ProblemBody(error).code)")
			}

			if let index = servers.firstIndex(where: { $0.account.id == server }), servers[index].generation == generation {
				servers[index].waitingPosts -= 1
			}
		}
	}

	static func entryForUser(_ notice: PostNotice, in topic: EntryID, _ session: any ServerSession) async throws -> Entry? {
		if topic == notice.entry {
			return try await session.topics(on: notice.board, before: nil, limit: nearby).elements.map(\.first).first { $0.id == topic && $0.isForUser }
		}

		let replies = try await session.replies(to: topic, before: notice.entry.next, limit: nearby).elements

		guard let entry = replies.first(where: { $0.id == notice.entry }) else { return nil }

		if entry.isForUser { return entry }

		// What it answers may be further away.
		guard let answered = entry.answered, answered != topic, !replies.contains(where: { $0.id == answered }) else { return nil }

		let isAnswerToUser = try await session.replies(to: topic, before: answered.next, limit: 1).elements.contains { $0.id == answered && $0.isOwn }

		return isAnswerToUser ? entry : nil
	}
}
