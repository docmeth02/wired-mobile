import Core
import Foundation

/// How a server is now, for the snapshot. Each change of it is an event for the phones.
struct ServerState {
	struct Changes {
		var events: [Event] = []
		/// New lines that the user should hear of.
		var forUser: [Entry] = []
		var newInvitations: [Invitation] = []
	}

	private let server: UUID
	/// `nil` if the user has disconnected it.
	private(set) var connection: ConnectionState?
	private(set) var description: ServerDescription?
	private(set) var people: [Person] = []
	/// The guests with whom there is a conversation.
	private var guests: [Person.ID: UUID] = [:]
	/// The conversations of the present session with their names here, the latest last.
	private var conversations: [(id: UUID, name: String)] = []
	private var invitations: [InvitationBody] = []
	private var topic: ChatTopic?
	private var lines: [EntryBody] = []
	private var happenings: [HappeningBody] = []
	private(set) var boards: [Board] = []
	private var unread = UnreadBody(count: 0)
	private var unreadLines = UnreadLines()
	/// By author, also of those who have left.
	private var icons = Recent<String, String>(limit: Limits.authors)
	private(set) var marker: Marker

	init(server: UUID, marker: Marker) {
		(self.server, self.marker) = (server, marker)
	}

	var isConnected: Bool {
		if case .connected = connection { true } else { false }
	}

	private var storesChat: Bool { description?.features.contains(.history) == true }

	/// Whether the server remembers what the user has read.
	var countsUnread: Bool { storesChat && people.first { $0.id == description?.user }?.isMember == true }

	// MARK: What happens

	/// Not for private messages and chats, which are not kept here.
	mutating func take(_ event: SessionEvent, account: ServerAccount) -> Changes {
		var changes = Changes()

		switch event {
		case .state(let state):
			change(to: state)
			changes.events = [.server(body(of: account))]
		case .problem(let text): changes.events = [.problem(text)]
		case .people(let all):
			people = Array(all.prefix(Limits.people))
			people.forEach { noteIcon(of: $0) }
			changes.events = [.people(people.map(body))]
		case .joined(let person):
			guard people.count < Limits.people else { break }

			people.append(person)
			noteIcon(of: person)
			changes.events = [.joined(body(of: person))] + note(.joined, nick: person.nick)
		case .personChanged(let person):
			guard let index = people.firstIndex(where: { $0.id == person.id }) else { break }

			let old = people[index].nick

			people[index] = person
			noteIcon(of: person)
			changes.events = [.personChanged(body(of: person))] + (old == person.nick ? [] : note(.renamed, nick: old, newNick: person.nick))
		case .left(let id):
			let person = people.first { $0.id == id }

			people.removeAll { $0.id == id }
			guests[id] = nil
			changes.events = [.left(id.text)] + (person.map { note(.left, nick: $0.nick) } ?? [])
		case .topic(let topic):
			self.topic = topic
			changes.events = [.topic(topic.map(ChatTopicBody.init))]
		case .said(let entries): changes = add(entries)
		case .firstLine(let entry): beginBefore(entry)
		case .edited(let entries): changes.events = [.edited(replace(entries))]
		case .removed(let entries):
			let keys = entries.map(EntryBody.key)

			removeLines(Set(keys))
			unreadLines.remove(entries)
			changes.events = [.removed(keys)] + countedUnread()
		case .unread(let count, let first):
			// Otherwise it is counted here.
			guard countsUnread else { break }

			unread = UnreadBody(count: count, first: first)
			changes.events = [.unread(unread)]
		case .boards(let boards):
			self.boards = boards.prefix(Limits.boards).map(\.clipped)
			changes.events = [.boards(self.boards)]
		case .posted(let notice): changes.events = [.posted(notice)]
		case .invitations(let all):
			let present = all.prefix(Limits.invitations), known = Set(invitations.map(\.id))

			changes.newInvitations = present.filter { !known.contains($0.id) }
			invitations = present.map { new in
				InvitationBody(id: new.id, person: ParticipantBody(body(of: new.person)), date: invitations.first { $0.id == new.id }?.date ?? .now)
			}
			changes.events = [.invitations(invitations)]
		case .message, .messagesRead, .chat, .chatLeft, .applied: break
		}

		return changes
	}

	private mutating func change(to state: ConnectionState) {
		connection = state

		if case .connected(let description) = state {
			self.description = description

			if description.store != marker.store {
				(lines, happenings, boards, topic) = ([], [], [], nil)
				(unread, unreadLines) = (UnreadBody(count: 0), UnreadLines())
				marker = Marker(store: description.store)
			}
		} else {
			forgetPeople()
		}
	}

	private mutating func forgetPeople() {
		(people, guests, invitations) = ([], [:], [])
	}

	/// The session says the same a little later.
	mutating func beginConnecting() {
		connection = .connecting
	}

	/// The user has disconnected it.
	mutating func disconnect() {
		connection = nil
		conversations = []
		forgetPeople()
	}

	private mutating func add(_ entries: [Entry]) -> Changes {
		var changes = Changes()
		let new = entries.map { body(of: $0) }
		let latest = entries.compactMap(\.id).max()

		// What was there before the first connection is nothing new.
		if marker.handled == nil, let latest { setStart(latest) }

		changes.events = [.said(new)]
		changes.forUser = entries.filter { $0.isForUser && $0.id ?? .max > marker.handled ?? 0 }

		// The end of the stored chat comes a little after the login, when somebody can have joined already. Only then, the time has to say it.
		if lines.isEmpty {
			for index in happenings.indices { happenings[index].after = new.last { $0.date <= happenings[index].date }?.key }
		}

		keepLatest(of: lines + new)
		unreadLines.add(entries, readUpTo: marker.read)
		marker.handled = [marker.handled, latest].compactMap(\.self).max()
		changes.events += countedUnread()

		return changes
	}

	// MARK: Who comes and goes

	private mutating func note(_ kind: HappeningBody.Kind, nick: String, newNick: String? = nil) -> [Event] {
		// On a server that was just added, the lines from before are still to come. A phone could not know where this belongs.
		guard !storesChat || marker.handled != nil else { return [] }

		let new = HappeningBody(kind, nick: nick, newNick: newNick, after: lines.last?.key)

		happenings = (happenings + [new]).suffix(Limits.happenings)

		return [.happened(new)]
	}

	/// What was before the first line that is left goes with the others.
	private mutating func keepLatest(of all: [EntryBody]) {
		lines = all.suffix(Limits.lines)

		if all.count > lines.count { happenings = happenings(after: lines) }
	}

	private func happenings(after lines: some Sequence<EntryBody>) -> [HappeningBody] {
		let keys = Set(lines.map(\.key))

		return happenings.filter { $0.after.map(keys.contains) ?? false }
	}

	/// What was after one of them is after the line before it now.
	private mutating func removeLines(_ keys: Set<String>) {
		var places: [String: String?] = [:], last: String?

		for line in lines {
			if keys.contains(line.key) { places[line.key] = .some(last) } else { last = line.key }
		}

		for index in happenings.indices {
			if let after = happenings[index].after, let place = places[after] { happenings[index].after = place }
		}

		lines.removeAll { keys.contains($0.key) }
	}

	/// Where the chat was when this bouncer came for the first time. Only counts once.
	mutating func setStart(_ entry: EntryID) {
		if marker.handled == nil {
			(marker.handled, marker.read) = (entry, entry)
		}
	}

	/// It was said after the login, so it is new. Whoever has asked for the end of the chat may have got this line as its answer.
	private mutating func beginBefore(_ entry: EntryID) {
		let last = max(entry, 1) - 1

		setStart(last)
		(marker.handled, marker.read) = (marker.handled.map { min($0, last) }, marker.read.map { min($0, last) })
	}

	private mutating func replace(_ entries: [Entry]) -> [EntryBody] {
		let changed = entries.map { body(of: $0) }

		lines = lines.map { line in changed.last { $0.key == line.key } ?? line }

		return changed
	}

	// MARK: What was read

	/// Also returns the number for the server, if it remembers it.
	mutating func markChatAsRead(upTo entry: EntryID?) -> (events: [Event], forServer: EntryID?) {
		// A number that is higher than all would also read what is still to come.
		let last = [marker.handled, lines.last { $0.id != nil }?.id].compactMap(\.self).max() ?? 0
		let number = storesChat ? min(entry ?? last, last) : nil

		marker.read = [marker.read, number].compactMap(\.self).max()
		unreadLines.markAsRead(upTo: number)

		return (countedUnread(), countsUnread ? number : nil)
	}

	/// If it has changed, and is not up to the server.
	private mutating func countedUnread() -> [Event] {
		guard !countsUnread, unread != unreadLines.body else { return [] }

		unread = unreadLines.body

		return [.unread(unread)]
	}

	// MARK: Conversations

	/// The name of the one that a message belongs to. A guest gets it with the first message, which is a change of the person.
	mutating func conversation(of message: PrivateMessage) -> (name: String, events: [Event]) {
		let (name, events) = findConversation(of: message)

		// For the session, a page is a message of the one who has sent it. Here, all of them are together.
		if message.kind != .page, !conversations.contains(where: { $0.id == message.conversation }) {
			conversations = (conversations + [(id: message.conversation, name: name)]).suffix(Limits.conversations)
		}

		return (name, events)
	}

	func name(ofConversation id: UUID) -> String? {
		conversations.first { $0.id == id }?.name
	}

	func conversations(named name: String) -> [UUID] {
		conversations.filter { $0.name == name }.map(\.id)
	}

	private mutating func findConversation(of message: PrivateMessage) -> (name: String, events: [Event]) {
		if message.kind.isInChat { return (Conversations.inChat(message.conversation), []) }

		guard message.kind == .message else { return (Conversations.of(message.kind, on: server), []) }

		if let name = memberConversation(with: message.person) { return (name, []) }

		let isNew = guests[message.person.id] != message.conversation && people.contains { $0.id == message.person.id }

		if isNew { guests[message.person.id] = message.conversation }

		return (Conversations.withGuest(message.conversation), isNew ? [.personChanged(body(of: message.person))] : [])
	}

	private func memberConversation(with person: Person) -> String? {
		memberConversation(login: person.login, isMember: person.isMember)
	}

	func memberConversation(login: String, isMember: Bool?) -> String? {
		isMember == true && !login.isEmpty ? Conversations.withMember(login, on: server) : nil
	}

	/// Who gets a message to a member. One that is there several times has a single conversation, and the user can be one of them.
	func member(in conversation: String, preferring person: Person.ID?) -> Person? {
		let members = people.filter { memberConversation(with: $0) == conversation && $0.id != description?.user }

		return members.first { $0.id == person } ?? members.first { !$0.isIdle } ?? members.first
	}

	// MARK: Icons

	private static func author(login: String, nick: String, isMember: Bool?) -> String {
		// The login of a guest belongs to nobody.
		isMember == true ? "member \(login)" : "guest \(login) \(nick)"
	}

	private mutating func noteIcon(of person: Person) {
		let author = Self.author(login: person.login, nick: person.nick, isMember: person.isMember)

		if let icon = person.knownIcon {
			icons.set(icon, for: author)
		} else {
			icons.remove(author)
		}
	}

	/// Of the profile of a member. Returns the lines that have it now.
	mutating func setIcon(_ icon: String, ofMember login: String) -> [Event] {
		icons.set(icon, for: Self.author(login: login, nick: "", isMember: true))

		var changed: [EntryBody] = []

		for index in lines.indices where lines[index].isMember == true && lines[index].login == login && lines[index].icon == nil {
			lines[index].icon = icon
			changed.append(lines[index])
		}

		return changed.isEmpty ? [] : [.edited(changed)]
	}

	mutating func icon(ofLogin login: String, nick: String, isMember: Bool?) -> String? {
		icons[Self.author(login: login, nick: nick, isMember: isMember)]
	}

	func hasIcon(ofMember login: String) -> Bool {
		icons.contains(Self.author(login: login, nick: "", isMember: true))
	}

	// MARK: Bodies

	func body(of person: Person) -> PersonBody {
		PersonBody(person, conversation: memberConversation(with: person) ?? guests[person.id].map(Conversations.withGuest))
	}

	/// If there are too many, the user is still among those who are named.
	func body(of chat: PrivateChat) -> ChatBody {
		let own = chat.people.filter { $0.id == description?.user }, others = chat.people.filter { $0.id != description?.user }
		let people = (own + others).prefix(Limits.peopleInChat).map { ParticipantBody(body(of: $0), isOwn: $0.id == description?.user) }

		return ChatBody(id: chat.id, server: server, begun: .now, people: people, count: chat.people.count)
	}

	mutating func body(of entry: Entry) -> EntryBody {
		EntryBody(entry, icon: icon(ofLogin: entry.login, nick: entry.nick, isMember: entry.isMember))
	}

	/// Without people, boards and lines.
	func body(of account: ServerAccount) -> ServerBody {
		var body = ServerBody(id: account.id, name: account.name ?? account.address, address: account.address, login: account.login, state: StateBody(connection))

		body.topic = topic.map(ChatTopicBody.init)
		body.unread = unread

		if isConnected, let description {
			body.invitations = invitations
			body.about = description.about.clipped(to: Limits.about)
			body.user = description.user.text
			body.features = description.features.map(\.rawValue).sorted()
			body.store = description.store?.clipped(to: Limits.word)
			body.limits = LimitsBody(textBytes: description.maximumTextBytes, lines: description.maximumLines, pictures: description.maximumPictures,
				historySeconds: description.historyDuration, editSeconds: description.editDuration)
			body.may = description.permissions.map(\.rawValue).sorted()
		}

		return body
	}

	/// With everything, or less of it for a phone that could not take so much at once.
	func wholeBody(of account: ServerAccount, detail: Detail) -> ServerBody {
		var body = body(of: account)

		body.people = people.prefix(detail.people).map(self.body)
		body.boards = boards.prefix(detail.boards).map { board in
			var board = board

			if !detail.hasAbouts { board.about = "" }

			return board
		}
		body.lines = lines.suffix(detail.lines)
		body.happenings = detail.lines < lines.count ? happenings(after: lines.suffix(detail.lines)) : happenings

		return body
	}

	struct Detail {
		var people = Limits.people
		var boards = Limits.boards
		/// Whether boards have their descriptions.
		var hasAbouts = true
		var lines = 0

		/// The first that fits into a message is used. Usually, this is the first one. Phones can ask for lines later, so they go first.
		static let all = [
			Detail(lines: Limits.lines), Detail(lines: 10), Detail(hasAbouts: false), Detail(people: 200, boards: 100, hasAbouts: false), Detail(people: 0, boards: 0),
		]
	}
}
