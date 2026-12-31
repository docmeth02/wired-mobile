import Core
import CoreGraphics
import CryptoKit
import Foundation

@testable import WiredCore

/// Finds out what is new in a `Session` since the last look.
///
/// The session tells nobody what it receives, only `report` says so for a part of it and as a text. So this compares its state after
/// each single change, see `StepWatcher`.
@MainActor
final class SessionChanges {
	private struct Line {
		let number: EntryID?
		let revision: Int
	}

	/// Holding the conversation keeps its `id` from being used for another one.
	private struct Talk {
		let conversation: Conversation
		let id = UUID()
		/// The number of the last message that was told.
		var last = -1
	}

	/// The same for a private chat.
	private struct Room {
		let chat: Chat
		let id: UUID
		/// `nil` until the user is in it. Before that, nobody hears of it.
		var people: [Core.Person]?
		/// The number of the last line that was told.
		var last = -1
		/// Whether something was unread in the window.
		var wasUnread = false
	}

	/// How many stored lines are told when the session was open before.
	private static let maximumFirstLines = 100

	/// Who listens to a session last, as only they can give it back.
	private static var latest: [ObjectIdentifier: ObjectIdentifier] = [:]

	private let session: Session
	/// Whether a window shows the session as well. Then what it shows stays as it is, and what is read there counts here.
	private let isShared: Bool
	private let emit: (SessionEvent) -> Void
	/// Those who have listened to the session before, and still hear everything.
	private let report: (EventKind, String, SessionPage) -> Void
	private let didShow: (Conversation) -> Void

	/// Stands for the present connection in the names of people.
	private(set) var connection = UUID()
	private var status: Session.Status?
	private var description: ServerDescription?
	private var people: [Core.Person]?
	private var icons: [UserID: (image: CGImage, name: String, png: Data)] = [:]
	/// `nil` as long as it is not known whether there is one.
	private var topic: ChatTopic??
	private var lines: [Transcript.Entry.ID: Line] = [:]
	private var lastLine: (id: Transcript.Entry.ID, revision: Int)?
	/// More than the gateway shows.
	private static let maximumInvitations = 100

	/// The revision of the transcript when the connection began, as long as no line of this connection was told. The list of stored lines
	/// changes it, and lines that are said don't.
	private var revisionAtLogin: Int?
	/// Whether the transcript has no room, so that it drops its oldest lines, which the server still has.
	private var wasFull = false
	/// The store of the lines, and the first of its numbers that is told. In a window, the user can go back before that, and what comes
	/// then is nothing new.
	private var start: (store: String?, number: EntryID?) = (nil, nil)
	/// `nil` if nobody has heard of it yet.
	private var unread: (count: Int, first: EntryID?)?
	private var talks: [Conversation.ID: Talk] = [:]
	private var rooms: [Chat.ID: Room] = [:]
	private var invitations: [(chat: ChatID, invitation: Core.Invitation)] = []
	private var boards: [Core.Board] = []
	private var boardsFailure: String?
	/// Another store has other numbers.
	private var lastPost: (store: String?, entry: EntryID) = (nil, 0)

	init(_ session: Session, isShared: Bool, emit: @escaping (SessionEvent) -> Void) {
		(self.session, self.isShared, self.emit) = (session, isShared, emit)
		(report, didShow) = (session.report, session.messages.didShow)
		Self.latest[ObjectIdentifier(session)] = ObjectIdentifier(self)
		session.report = { [weak self, report] kind, text, page in
			report(kind, text, page)

			switch (kind, page) {
			case (.news, .boards): self?.notePost(text)
			case (.page, .applications): self?.noteApplication()
			default: break
			}
		}

		if isShared {
			session.messages.didShow = { [weak self, didShow] conversation in
				didShow(conversation)
				self?.noteShown(conversation)
			}
			skipOldContents()
		} else {
			unread = (0, nil)
		}
	}

	/// Gives the session back as it was. If somebody else has begun to listen meanwhile, they still need this in between, which only passes
	/// everything on from now on.
	func stop() {
		guard Self.latest[ObjectIdentifier(session)] == ObjectIdentifier(self) else { return }

		Self.latest[ObjectIdentifier(session)] = nil
		(session.report, session.messages.didShow) = (report, didShow)
	}

	/// What was said before is nothing new. Only the end of the stored chat is told, as after a login: whoever listens knows its numbers.
	private func skipOldContents() {
		let lines = session.publicChat.transcript.entries, told = lines.filter { $0.number != nil }.suffix(Self.maximumFirstLines), known = Set(told.map(\.id))

		for line in lines where !known.contains(line.id) {
			self.lines[line.id] = Line(number: line.number, revision: line.revision)
		}

		start = (session.agreement?.parameters.store, told.first?.number)

		for conversation in session.messages.conversations {
			talks[conversation.id] = Talk(conversation: conversation, last: conversation.messages.last?.id ?? -1)
		}

		for chat in session.privateChats {
			rooms[chat.id] = Room(chat: chat, id: UUID(), last: chat.transcript.entries.last?.id ?? -1)
		}
	}

	func look(isSettled: Bool) {
		lookAtConnection(isSettled: isSettled)
		lookAtPeople()
		lookAtTopic()
		lookAtLines()
		lookAtMessages()
		lookAtInvitations()
		session.privateChats.forEach(look)

		// These only say how things are, so nobody needs what is in between.
		if isSettled {
			forgetConversations()
			forgetChats()
			lookAtReading()
			lookAtUnread()
			lookAtBoards()
		}
	}

	private func lookAtConnection(isSettled: Bool) {
		if session.isConnected, status != .connected {
			connection = UUID()
			(people, topic, description, icons) = (nil, nil, nil, [:])
			// A window can have been open for long, and its lines are none that were just said.
			revisionAtLogin = isShared && lastLine == nil && session.publicChat.transcript.firstNumber != nil ? nil : session.publicChat.transcript.revision
		}

		status = session.status

		guard session.isConnected else { return }

		var description = ServerDescription(session, connection: connection, isShared: isShared)

		// The rights and the privileges come one after the other.
		if !isSettled, let known = self.description { description.permissions = known.permissions }

		if description != self.description {
			self.description = description
			emit(.state(.connected(description)))
		}
	}

	private func lookAtPeople() {
		// While the list is being replaced, the user is missing in it.
		guard session.isConnected, !session.publicChat.isLoading, people != nil || session.publicChat.people.contains(where: session.isOwn) else { return }

		let present = session.publicChat.people.map(person)

		defer { people = present }

		guard let people else { return emit(.people(present)) }

		let known = Dictionary(uniqueKeysWithValues: people.map { ($0.id, $0) }), ids = Set(present.map(\.id))

		for id in people.map(\.id) where !ids.contains(id) {
			icons[id.number] = nil
			emit(.left(id))
		}

		for person in present where person != known[person.id] {
			emit(known[person.id] == nil ? .joined(person) : .personChanged(person))
		}
	}

	private func person(_ person: WiredCore.Person) -> Core.Person {
		Core.Person(person, connection: connection, icon: person.icon.flatMap { name(of: $0, of: person.id) })
	}

	/// Making the file again for each look would take too long.
	private func name(of icon: Icon, of id: UserID) -> String? {
		if let known = icons[id], known.image === icon.image { return known.name }
		guard let png = icon.png else { return nil }

		let name = SHA256.hash(data: png).prefix(8).map { String(format: "%02x", $0) }.joined()

		icons[id] = (icon.image, name, png)

		return name
	}

	func icon(_ name: String) -> Data? {
		icons.values.first { $0.name == name }?.png
	}

	private func lookAtTopic() {
		let topic = session.publicChat.topic.map(ChatTopic.init)

		if session.isConnected, people != nil, .some(topic) != self.topic {
			self.topic = .some(topic)
			emit(.topic(topic))
		}
	}

	private func lookAtLines() {
		let transcript = session.publicChat.transcript
		let last = transcript.entries.last.map { (id: $0.id, revision: transcript.revision) }

		guard last?.id != lastLine?.id || last?.revision != lastLine?.revision else { return }

		// A chat can be long, and lines that are only added at the end don't change the revision. Then the others need no look.
		var end: ArraySlice<Transcript.Entry>?

		if let known = lastLine, known.revision == transcript.revision, let index = transcript.entries.lastIndex(where: { $0.id == known.id }) {
			end = transcript.entries[(index + 1)...]
		}

		if isShared {
			let store = session.agreement?.parameters.store

			if store != start.store {
				(start, end) = ((store, nil), nil)
			} else if transcript.entries.isEmpty, lines.count > 1 {
				// The user has cleared the window, which changes nothing for others. A single line that is gone was rather deleted.
				start.number = lines.values.compactMap(\.number).max().map { $0 + 1 } ?? start.number
				(lines, lastLine, wasFull) = ([:], last, false)

				return
			}
		}

		var present: [Transcript.Entry.ID: Line] = [:], new: [Entry] = [], edited: [Entry] = [], gone: [EntryID] = []

		present.reserveCapacity(end?.count ?? transcript.entries.count)

		for entry in end ?? transcript.entries {
			present[entry.id] = Line(number: entry.number, revision: entry.revision)

			if let known = lines[entry.id] {
				if known.revision != entry.revision, let line = Entry(entry, in: session) { edited.append(line) }
			} else if entry.number ?? .max >= start.number ?? .min, let line = Entry(entry, in: session) {
				new.append(line)
			}
		}

		// The first list is there. New lines alone don't change the revision, and could come before it.
		if isShared, start.number == nil, transcript.revision > 0 { start.number = (end ?? transcript.entries).first { $0.number != nil }?.number }

		if end != nil {
			lines.merge(present) { $1 }
		} else {
			let first = transcript.firstNumber ?? .max
			// It only drops lines when others come, or when one grows, which makes more room than there was.
			let hasNew = present.contains { lines[$0.key] == nil }, hasChanged = present.contains { lines[$0.key]?.revision != $0.value.revision }
			let hasDropped = hasNew ? wasFull || transcript.isFull : hasChanged && wasFull && !transcript.isFull

			gone = lines.filter { present[$0.key] == nil }.compactMap(\.value.number).filter { !hasDropped || $0 >= first }.sorted()
			lines = present
		}

		(lastLine, wasFull) = (last, transcript.isFull)

		if !gone.isEmpty { emit(.removed(gone)) }
		if !edited.isEmpty { emit(.edited(edited)) }

		guard !new.isEmpty else { return }

		if transcript.revision == revisionAtLogin, let first = new.lazy.compactMap(\.id).first { emit(.firstLine(first)) }

		revisionAtLogin = nil
		emit(.said(new))
	}

	private func lookAtUnread() {
		let entries = session.publicChat.transcript.entries
		var unread: (count: Int, first: EntryID?) = (session.publicChat.unreadCount, nil), rest = unread.count

		// Which lines are the user's own can change without a new revision, so they are looked at each time. Without copies, as there can be many.
		if rest > 0 {
			for index in entries.indices.reversed() where entries[index].item.canBeUnread {
				rest -= 1

				if rest == 0 {
					unread.first = entries[index].item.number
					break
				}
			}
		}

		if unread.count != self.unread?.count || unread.first != self.unread?.first {
			self.unread = unread
			emit(.unread(count: unread.count, first: unread.first))
		}
	}

	private func lookAtMessages() {
		for conversation in session.messages.conversations.reversed() {
			var talk = talks[conversation.id] ?? Talk(conversation: conversation)

			let new = conversation.messages.reversed().prefix { $0.id > talk.last }.reversed()

			for message in new {
				emit(.message(PrivateMessage(message, in: conversation, id: talk.id, person: person(conversation.person))))
			}

			// If the server refuses a message, the client takes it back, and gives its number to the next one.
			talk.last = conversation.messages.last?.id ?? -1
			talks[conversation.id] = talk

			// Whoever answers has read what was there.
			if isShared, new.last?.isOwn == true { noteRead(talk) }
		}
	}

	// MARK: What the user reads in the window

	/// The user has gone to a conversation, or come back to it. The client also calls it for a message that comes while the window shows
	/// it, but this doesn't tell whether anybody sits there. Nobody has heard of such a message yet.
	private func noteShown(_ conversation: Conversation) {
		if let talk = talks[conversation.id], talk.last == conversation.messages.last?.id { noteRead(talk) }
	}

	private func noteRead(_ talk: Talk) {
		// All broadcasts are one conversation for others.
		let same = talk.conversation.kind == .broadcasts ? session.messages.conversations.filter { $0.kind == .broadcasts } : [talk.conversation]

		if same.allSatisfy({ $0.unreadCount == 0 }) { emit(.messagesRead(talk.id)) }
	}

	/// The client says nothing about private chats, so only what was unread there before can be read.
	private func lookAtReading() {
		guard isShared else { return }

		for chat in session.privateChats {
			guard let room = rooms[chat.id] else { continue }

			rooms[chat.id]?.wasUnread = chat.unreadCount > 0

			if room.wasUnread, chat.unreadCount == 0 { emit(.messagesRead(room.id)) }
		}
	}

	/// The user has read it on a phone.
	func markAsRead(_ id: UUID) {
		if let conversation = conversation(id) {
			session.messages.markAsRead(conversation)
		} else if let chat = chat(id) {
			rooms[chat.id]?.wasUnread = false
			chat.setUnreadCount(0)
		}
	}

	func conversation(_ id: UUID) -> Conversation? {
		talks.values.first { $0.id == id }?.conversation
	}

	/// A conversation is missing for a moment while it moves to the top, so only what is still missing afterwards is gone.
	private func forgetConversations() {
		let present = Set(session.messages.conversations.map(\.id))

		talks = talks.filter { present.contains($0.key) }
	}

	// MARK: Private chats

	private func lookAtInvitations() {
		let present = session.invitations.prefix(Self.maximumInvitations)

		guard present.map(\.chatID) != invitations.map(\.chat) else { return }

		invitations = present.map { new in
			invitations.first { $0.chat == new.chatID } ?? (new.chatID, Core.Invitation(id: UUID(), person: person(new.person)))
		}
		emit(.invitations(invitations.map(\.invitation)))
	}

	func invitation(_ id: UUID) -> Session.Invitation? {
		guard let chat = invitations.first(where: { $0.invitation.id == id })?.chat else { return nil }

		return session.invitations.first { $0.chatID == chat }
	}

	private func look(at chat: Chat) {
		let present = chat.people.map(person)
		var room = rooms[chat.id] ?? Room(chat: chat, id: UUID())

		// While the list is being replaced, and at the end, the user is missing in it.
		guard present.contains(where: { $0.id.number == session.userID }) else { return }

		if let known = room.people {
			let knownIDs = Set(known.map(\.id)), ids = Set(present.map(\.id))

			known.filter { !ids.contains($0.id) }.forEach { emit(.message(PrivateMessage(.left, by: $0, in: room.id))) }
			present.filter { !knownIDs.contains($0.id) }.forEach { emit(.message(PrivateMessage(.joined, by: $0, in: room.id))) }
		}

		if present != room.people {
			room.people = present
			emit(.chat(PrivateChat(id: room.id, people: present)))
		}

		let new = chat.transcript.entries.reversed().prefix { $0.id > room.last }.reversed()

		for line in new {
			message(of: line, in: room).map { emit(.message($0)) }
		}

		room.last = chat.transcript.entries.last?.id ?? room.last
		rooms[chat.id] = room

		// As with private messages.
		if isShared, new.last?.isOwn == true, chat.unreadCount == 0 { emit(.messagesRead(room.id)) }
	}

	/// `nil` for what the client only notes, except that somebody has declined, which it tells in no other way.
	private func message(of line: Transcript.Entry, in room: Room) -> PrivateMessage? {
		switch line.content {
		case .said(let text, _), .action(let text, _):
			guard let author = line.person else { return nil }

			var message = PrivateMessage(.said, by: person(author), in: room.id)

			if case .action = line.content { message.kind = .action }

			(message.isOwn, message.date, message.text, message.pictures) = (line.isOwn, line.date, StyledText(text), line.pictures.map(Core.Picture.init))

			return message
		case .event(let text):
			let invited = session.publicChat.people.first {
				!room.chat.contains($0) && text.string == String(localized: "\($0.nick) has declined invitation")
			}

			return invited.map { PrivateMessage(.declined, by: person($0), in: room.id) }
		}
	}

	/// The `id` by which others know a chat of the session, which can be given before anybody has heard of it.
	@discardableResult
	func name(_ chat: Chat, _ id: UUID = UUID()) -> UUID {
		if let known = rooms[chat.id] { return known.id }

		rooms[chat.id] = Room(chat: chat, id: id)

		return id
	}

	func chat(_ id: UUID) -> Chat? {
		rooms.values.first { $0.id == id && $0.people != nil && !$0.chat.hasEnded }?.chat
	}

	private func forgetChats() {
		for chat in session.privateChats where chat.hasEnded {
			rooms[chat.id] = nil

			// The user of a client can still read them, but otherwise somebody else keeps the lines.
			if !isShared { session.leave(chat) }
		}

		for (key, room) in rooms where !session.privateChats.contains(where: { $0 === room.chat }) {
			rooms[key] = nil

			if room.people != nil { emit(.chatLeft(room.id)) }
		}
	}

	private func lookAtBoards() {
		if session.boards.failure != boardsFailure {
			boardsFailure = session.boards.failure
			boardsFailure.map { emit(.problem("The boards could not be loaded: \($0)")) }
		}

		guard session.isConnected, session.boards.isLoaded else { return }

		let boards = session.boards.boards.map { Core.Board($0, in: session) }

		if boards != self.boards {
			self.boards = boards
			emit(.boards(boards))
		}
	}

	/// The session has put it at the end of its list just before.
	private func noteApplication() {
		if let login = session.applications.list.last?.login { emit(.applied(login)) }
	}

	/// The session only says what was written. Where is known from the numbers, as the entry is the latest of all.
	private func notePost(_ summary: String) {
		guard let board = session.boards.boards.max(by: { $0.board.lastEntry ?? 0 < $1.board.lastEntry ?? 0 }), let entry = board.board.lastEntry
		else { return }

		let store = session.agreement?.parameters.store

		guard store != lastPost.store || entry > lastPost.entry else { return }

		lastPost = (store, entry)
		// The session only has the topics of some boards.
		emit(.posted(PostNotice(board: board.id, topic: board.topics.first { $0.lastEntry == entry }?.id, entry: entry, summary: summary)))
	}
}

private extension Messages {
	/// The client only counts what its window shows as read. So this shows it for a moment, in which nothing is drawn.
	func markAsRead(_ conversation: Conversation) {
		guard conversation.unreadCount > 0 else { return }

		let (isShown, selection, didShow) = (isShown, selection, didShow)

		// The pages of this person are read elsewhere.
		self.didShow = { _ in }
		self.isShown = false
		self.selection = conversation.id
		self.isShown = true
		self.isShown = false
		self.selection = selection
		self.isShown = isShown
		self.didShow = didShow
	}
}
