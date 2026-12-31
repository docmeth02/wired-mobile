import Core
import Foundation

@testable import WiredCore

/// All that is the same for a session of this side and for one that belongs to a client: what happens in it, and what can be done.
/// Where the connection comes from is up to the classes below it.
@MainActor
public class SessionAdapter {
	private static let longestAnswer = Duration.seconds(60)
	/// A server answers more with nothing at all.
	private static let longestList = 100
	/// Only the latest ones are remembered.
	private static let maximumPictures = 100, maximumEntries = 1000
	/// What a server tells waits here until the gateway takes it. The last places are for what this side has to say when it is too much.
	private static let maximumWaiting = 10_000, placesForStates = 100
	/// New entries on boards whose topic is still looked for.
	private static let maximumSearches = 100

	/// What the numbers of entries belong to.
	struct Source: Equatable {
		var connection: UUID?
		var store: String?
	}

	private enum Waiting {
		/// A message of the user is on its way.
		case sending(Int)
		case event(SessionEvent)
	}

	public nonisolated let events: AsyncStream<SessionEvent>

	private let emit: AsyncStream<SessionEvent>.Continuation
	/// Whether a window shows the session as well.
	let isShared: Bool

	private(set) var session: Session?
	private var changes: SessionChanges?
	private var watcher: StepWatcher?
	private(set) var state: ConnectionState?
	/// The lines that are gone since the first of the lists was asked for that are on their way. These may still have them.
	private var removed: Set<EntryID> = []
	private var listCount = 0
	/// The numbers of these two belong to `store`.
	private var store: String?
	/// The pictures that were sent, as a message of the user shows them.
	private var sent: [WiredCore.Picture] = []
	/// What the user has written on boards. A guest can't be recognised otherwise.
	private var written: [EntryID] = []
	/// How many entries for boards are on their way, and what has come since, which may be one of them.
	private var writingCount = 0
	private var doubtful: [PostNotice] = []
	/// The messages of the user that are on their way, and what has come since. The core says that a message was sent only after it has
	/// received what came next, so an answer could come before its question.
	private var waiting: [Waiting] = []
	private var sendingCount = 0
	/// Whether the message that was on its way is just being added.
	private var isAddingOwn = false
	/// Whether a private chat is being opened. The core doesn't say which one a new chat is, so there is only one at a time.
	private var isOpeningChat = false
	private var search: Task<Void, Never>?
	private var searchCount = 0
	/// The last question for the details of a person.
	var inspection: Task<PersonDetails, any Error>?

	init(isShared: Bool) {
		(events, emit) = AsyncStream.makeStream(bufferingPolicy: .bufferingOldest(Self.maximumWaiting))
		self.isShared = isShared
	}

	/// It has a usual format and not more pixels than others take.
	public static func canDraw(_ picture: Data) -> Bool {
		Icon(picture) != nil
	}

	// MARK: Following

	/// `lookAtStatus` is called after each change, also of what it reads itself.
	func follow(_ session: Session, lookAtStatus: @escaping (_ isSettled: Bool) -> Void) {
		let changes = SessionChanges(session, isShared: isShared) { [weak self] in self?.take($0) }

		(self.session, self.changes) = (session, changes)
		watcher = StepWatcher { isSettled in
			changes.look(isSettled: isSettled)
			lookAtStatus(isSettled)
		}
	}

	/// Nothing is told any more, and nothing can be done. Returns the session, which stays as it is.
	@discardableResult
	func endFollowing() -> Session? {
		defer { emit.finish() }

		// What the last change has left was not seen yet, and nothing waits for the end of sending any more.
		watcher?.lookOnceMore()
		waiting.forEach { if case .event(let event) = $0 { report(event) } }
		waiting = []

		return letGo()
	}

	private func letGo() -> Session? {
		defer { (session, changes) = (nil, nil) }

		watcher = nil
		changes?.stop()

		return session
	}

	/// Tells the gateway.
	func report(_ event: SessionEvent) {
		if case .enqueued(let remaining) = emit.yield(event), remaining < Self.placesForStates { giveUp() }
	}

	/// The server tells more than this side can take, and would fill the memory.
	private func giveUp() {
		guard let session = letGo() else { return }

		(waiting, doubtful, removed) = ([], [], [])
		change(to: leave(session, because: "The server sends more than this computer can handle."))
	}

	/// What becomes of a session that is not followed any more, as too much happens in it. Returns how that looks for others.
	func leave(_ session: Session, because reason: String) -> ConnectionState {
		.refused(reason: reason)
	}

	private func take(_ event: SessionEvent) {
		// These wait for an answer of the server, which may never come.
		guard max(waiting.count, doubtful.count, removed.count) < Self.maximumWaiting else { return giveUp() }

		switch event {
		case .state(let state): return change(to: state)
		case .removed(let entries) where listCount > 0: removed.formUnion(entries)
		case .message(let message) where !message.kind.isInChat && !waiting.isEmpty && !(message.isOwn && isAddingOwn): return waiting.append(.event(event))
		case .messagesRead where !waiting.isEmpty: return waiting.append(.event(event))
		case .posted(let notice) where writingCount > 0: return doubtful.append(notice)
		case .posted(let notice): return tell(notice)
		default: break
		}

		report(event)
	}

	/// Finds the topic before, if it is not known. One after another, so that they stay in order, and only as long as it is the same
	/// connection.
	private func tell(_ notice: PostNotice) {
		guard !written.contains(notice.entry), searchCount < Self.maximumSearches else { return }

		let source = source

		searchCount += 1
		search = Task { [search] in
			defer { searchCount -= 1 }

			var notice = notice

			await search?.value

			guard isCurrent(source) else { return }

			if notice.topic == nil {
				do {
					notice.topic = try await topic(of: notice.entry, on: notice.board)
				} catch {
					guard isCurrent(source) else { return }

					report(.problem("The topic of a new entry could not be found: \(error)"))
				}
			}

			if isCurrent(source) { report(.posted(notice)) }
		}
	}

	private func topic(of entry: EntryID, on board: EntryID) async throws(SessionError) -> EntryID? {
		for topic in try await list(.board(board), before: nil, limit: 20).entries.compactMap({ WiredCore.BoardTopic($0) }).reversed() {
			if topic.lastEntry == entry || topic.id == entry { return topic.id }

			// Others may have replied meanwhile.
			if topic.lastEntry > entry, try await list(.topic(topic.id), before: entry.next, limit: 1).entries.last?.id == entry { return topic.id }
		}

		return nil
	}

	func change(to state: ConnectionState) {
		if case .connected(let description) = state, description.store != store {
			(store, sent, written) = (description.store, [], [])
		}

		self.state = state
		report(.state(state))
	}

	// MARK: Commands

	func current() throws(SessionError) -> Session {
		guard let session, session.isConnected else { throw .notConnected }

		return session
	}

	var source: Source {
		Source(connection: changes?.connection, store: session?.agreement?.parameters.store)
	}

	private func isCurrent(_ source: Source) -> Bool {
		session?.isConnected == true && source == self.source
	}

	/// The session, if it is still connected as before something was asked for. What two connections have told doesn't fit together.
	func current(since source: Source) throws(SessionError) -> Session {
		guard let session, isCurrent(source) else { throw .unanswered }

		return session
	}

	/// Doesn't wait for ever for a server that never answers. What still follows after the answer has limits of its own, so
	/// `isAnswered` can be called before the end.
	func limited<Result: Sendable>(_ ask: @escaping @MainActor (_ isAnswered: () -> Void) async throws -> Result) async throws(SessionError) -> Result {
		var limit: Task<Void, any Error>?
		let work = Task { try await ask { limit?.cancel() } }

		limit = Task {
			try await Task.sleep(for: Self.longestAnswer)
			work.cancel()
		}

		defer { limit?.cancel() }

		do {
			return try await withTaskCancellationHandler { try await work.value } onCancel: { work.cancel() }
		} catch {
			throw SessionError(error)
		}
	}

	/// Lets the server do something, and returns the number of what it has created.
	@discardableResult
	func perform(_ command: Command, ignoring ignoredError: ServerError.Code? = nil,
		receive: @escaping (ServerMessage) -> Void = { _ in }) async throws(SessionError) -> EntryID? {
		let session = try current(), source = source
		var number: EntryID?

		try await limited { [self] _ in
			// The numbers of people in it would be those of others on a new connection.
			guard isCurrent(source) else { throw SessionError.notConnected }

			try await session.perform([command], ignoring: ignoredError) { message in
				if case .commandEnded(_, _, _, _, let created?, _, _) = message { number = created }

				receive(message)
			}
		}

		return number
	}

	func need(_ isPossible: Bool) throws(SessionError) {
		guard isPossible else { throw .notPossible }
	}

	/// Whether the server takes the pictures and the text as it is.
	private func usable(_ text: StyledText, with pictures: [Core.Picture.ID] = []) throws(SessionError) -> FormattedText {
		let session = try current()

		try need(pictures.isEmpty || session.canSendPictures)

		return session.usable(FormattedText(text))
	}

	public func say(_ text: StyledText, isAction: Bool, answering: EntryID?, pictures: [Core.Picture.ID]) async throws(SessionError) -> EntryID? {
		let session = try current(), text = try usable(text, with: pictures)

		try need((answering == nil || session.canAnswerLines(of: session.publicChat)) && !(isAction && !pictures.isEmpty))

		return try await perform(isAction ? .me(Chat.publicID, text, answering: answering) : .say(Chat.publicID, text, answering: answering, pictures: pictures))
	}

	public func setTopic(_ text: StyledText) async throws(SessionError) {
		try await perform(.topic(Chat.publicID, usable(text)))
	}

	public func edit(_ entry: EntryID, text: StyledText, title: String?) async throws(SessionError) {
		try need(try current().agreement?.has(.change) == true)
		try await perform(.edit(entry, usable(text), title: title))
	}

	public func delete(_ entry: EntryID, withReplies: Bool) async throws(SessionError) {
		try need(try current().agreement?.has(.change) == true)
		try await perform(.deleteEntry(entry, withReplies: withReplies))
	}

	public func react(with emoji: String, to entry: EntryID, isAdded: Bool) async throws(SessionError) {
		try need(try current().hasReactions)
		try await perform(.react(entry, emoji, isAdded: isAdded))
	}

	/// The server tells only the other clients of the user, so the numbers of this one are changed here.
	public func markAsRead(_ place: Core.Place, upTo entry: EntryID) async throws(SessionError) {
		let session = try current()

		// It remembers nothing for guests.
		if session.isMember {
			try await perform(.seen(WiredCore.Place(place), entry))
		}

		if place == .chat {
			session.publicChat.forgetUnreadLines(upTo: entry, count: nil)
		} else {
			session.boards.reload()
		}
	}

	/// Only a window shows what is unread there.
	public func markAsRead(conversation: UUID) {
		if isShared { changes?.markAsRead(conversation) }
	}

	public func send(_ text: StyledText, to person: Core.Person.ID, pictures: [Core.Picture.ID]) async throws(SessionError) {
		let session = try current()

		guard let person = self.person(person, in: session) else { throw .personIsGone }

		try await send(text, to: person, in: session, pictures: pictures)
	}

	public func send(_ text: StyledText, toConversation conversation: UUID, pictures: [Core.Picture.ID]) async throws(SessionError) {
		let session = try current()

		guard let person = changes?.conversation(conversation).flatMap(session.recipient) else { throw .personIsGone }

		try await send(text, to: person, in: session, pictures: pictures)
	}

	private func send(_ text: StyledText, to person: WiredCore.Person, in session: Session, pictures: [Core.Picture.ID]) async throws(SessionError) {
		let text = try usable(text, with: pictures)
		let number = sendingCount

		sendingCount += 1
		waiting.append(.sending(number))

		defer { endSending(number) }

		try await perform(.message(text, to: person.id, pictures: pictures))
		isAddingOwn = true

		defer { isAddingOwn = false }

		// Nobody but this client knows its own messages. What the pictures are was only told when they were sent.
		session.messages.add(text, to: session.conversation(with: person), isOwn: true, pictures: pictures.compactMap { id in sent.last { $0.id == id } })
		// Otherwise it would only be seen after what was held back.
		changes?.look(isSettled: false)
	}

	/// Tells what has only waited for this message.
	private func endSending(_ number: Int) {
		waiting.removeAll { if case .sending(number) = $0 { true } else { false } }

		while case .event(let event)? = waiting.first {
			waiting.removeFirst()
			report(event)
		}
	}

	func person(_ id: Core.Person.ID, in session: Session) -> WiredCore.Person? {
		id.connection == changes?.connection ? session.person(id.number) : nil
	}

	// MARK: Private chats

	public func beginChat(with people: [Core.Person.ID]) async throws(SessionError) -> UUID {
		let session = try current()
		let known = Set(session.privateChats.map(\.id))

		guard let first = people.lazy.compactMap({ self.person($0, in: session) }).first else { throw .personIsGone }

		return try await openChat { () throws(SessionError) in
			try await withoutShowing(in: session) { () throws(SessionError) in
				session.startPrivateChat(with: first)
				// Whatever the server says about the new chat comes before.
				try await perform(.ping)
			}

			guard let chat = session.privateChats.first(where: { !known.contains($0.id) }) else { throw .failed(reason: "The server has not opened a private chat.") }

			// The chat is there also if somebody can't be invited.
			do throws(SessionError) {
				try await invite(people.filter { $0.number != first.id }, to: chat, in: session)
			} catch .personIsGone {
				// Who is gone is left out.
			} catch {
				report(.problem("Not everybody could be invited: \(error)"))
			}

			try await perform(.ping)

			return chat
		}
	}

	public func join(_ invitation: UUID) async throws(SessionError) {
		let session = try current()

		// Another phone was faster.
		guard changes?.chat(invitation) == nil else { return }
		guard let present = changes?.invitation(invitation) else { throw .notPossible }

		_ = try await openChat { () throws(SessionError) in
			try await withoutShowing(in: session) { () throws(SessionError) in session.accept(present) }

			guard let chat = session.privateChats.last(where: { $0.chatID == present.chatID }) else { throw .notPossible }

			changes?.name(chat, invitation)

			do throws(SessionError) {
				// The server says about this as well why the user is not in the chat.
				try await perform(.who(chat.chatID))
			} catch {
				session.leave(chat)
				throw error
			}

			return chat
		}
	}

	/// Returns when the user is in it.
	private func openChat(_ open: () async throws(SessionError) -> Chat) async throws(SessionError) -> UUID {
		guard !isOpeningChat, let changes else { throw .failed(reason: "Another private chat is just being opened.") }

		isOpeningChat = true

		defer { isOpeningChat = false }

		let chat = try await open()

		guard !chat.hasEnded, !chat.isLoading else {
			session?.leave(chat)
			// A server for 1.1 says nothing about a chat that is not there any more.
			throw .failed(reason: "The private chat has ended.")
		}

		return changes.name(chat)
	}

	/// A chat that is opened on a phone is no reason for the window to show it in place of what the user has there.
	private func withoutShowing(in session: Session, _ open: () async throws(SessionError) -> Void) async throws(SessionError) {
		let show = session.show

		session.show = { page, isWanted in
			if case .privateChat = page, isWanted { return }

			show(page, isWanted)
		}

		defer { session.show = show }

		try await open()
	}

	public func invite(_ people: [Core.Person.ID], to chat: UUID) async throws(SessionError) {
		let session = try current()

		try await invite(people, to: self.chat(chat), in: session)
	}

	/// Goes on with the others when one can't be invited, and throws what was wrong afterwards.
	private func invite(_ people: [Core.Person.ID], to chat: Chat, in session: Session) async throws(SessionError) {
		var problem: SessionError?

		for id in people {
			guard let person = person(id, in: session) else {
				problem = problem ?? .personIsGone
				continue
			}

			do {
				try await perform(.invite(person.id, to: chat.chatID))
			} catch {
				problem = error
			}
		}

		if let problem { throw problem }
	}

	public func decline(_ invitation: UUID) throws(SessionError) {
		let session = try current()

		guard let invitation = changes?.invitation(invitation) else { throw .notPossible }

		session.decline(invitation)
	}

	public func say(_ text: StyledText, in chat: UUID, isAction: Bool, pictures: [Core.Picture.ID]) async throws(SessionError) {
		let id = try self.chat(chat).chatID, text = try usable(text, with: pictures)

		try need(!(isAction && !pictures.isEmpty))
		try await perform(isAction ? .me(id, text) : .say(id, text, pictures: pictures))
	}

	public func leave(_ chat: UUID) throws(SessionError) {
		try current().leave(self.chat(chat))
	}

	private func chat(_ id: UUID) throws(SessionError) -> Chat {
		_ = try current()

		guard let chat = changes?.chat(id) else { throw .notPossible }

		return chat
	}

	// MARK: Lists

	public func history(before: EntryID?, limit: Int) async throws(SessionError) -> Listing<Entry> {
		let source = source

		listCount += 1

		defer {
			listCount -= 1

			if listCount == 0 { removed = [] }
		}

		let (entries, hasMore) = try await list(.chat(Chat.publicID), before: before, limit: limit)
		let session = try current(since: source)
		// The answer may be older than what has come while it was on its way.
		let present = Dictionary(session.publicChat.transcript.entries.compactMap { line in line.number.map { ($0, line) } }, uniquingKeysWith: { $1 })

		return Listing(entries.filter { !removed.contains($0.id) }.map { entry in
			present[entry.id].flatMap { Entry($0, in: session) } ?? Entry(entry, among: entries, in: session, isOwn: isOwn)
		}, older: hasMore ? entries.first?.id : nil)
	}

	public func topics(on board: EntryID, before: EntryID?, limit: Int) async throws(SessionError) -> Listing<Core.BoardTopic> {
		let source = source
		let (entries, hasMore) = try await list(.board(board), before: before, limit: limit)
		let session = try current(since: source)
		let topics = entries.compactMap { Core.BoardTopic($0, in: session, isOwn: isOwn) }.sorted { $0.lastEntry > $1.lastEntry }

		// Also counts what is no topic, as the next part begins after that.
		return Listing(topics, older: hasMore ? entries.map { $0.topicState?.lastEntry ?? $0.id }.min() : nil)
	}

	public func replies(to topic: EntryID, before: EntryID?, limit: Int) async throws(SessionError) -> Listing<Entry> {
		let source = source
		let (entries, hasMore) = try await list(.topic(topic), before: before, limit: limit)
		// What answers nothing else answers the first entry.
		let first = entries.first?.id == topic ? [] : try await list(.topic(topic), before: topic.next, limit: 1).entries
		let session = try current(since: source)

		return Listing(entries.filter { $0.id != topic }.map { Entry($0, among: first + entries, in: session, isOwn: isOwn) }, older: hasMore ? entries.first?.id : nil)
	}

	private func list(_ place: WiredCore.Place, before: EntryID?, limit: Int) async throws(SessionError) -> (entries: [StoredEntry], hasMore: Bool) {
		let agreement = try current().agreement
		let limit = min(max(limit, 1), Self.longestList)
		var entries: [StoredEntry] = [], hasMore = false, isBoard = false

		if case .board = place { isBoard = true }

		try need(agreement?.has(place == .chat(Chat.publicID) ? .entries : .boards) == true)
		try await perform(.entries(place, before: before, limit: limit, sortedByLast: isBoard)) { message in
			switch message {
			case .entry(let entry) where entries.count < limit: entries.append(entry)
			case .commandEnded(_, _, hasMore: true, _, _, _, _): hasMore = true
			default: break
			}
		}

		return (entries, hasMore)
	}

	private func isOwn(_ entry: StoredEntry) -> Bool {
		written.contains(entry.id) || session?.isOwnAccount(entry.login, isMember: entry.isMember) == true
	}

	/// Remembers the number, by which a guest knows it again.
	private func write(_ command: Command) async throws(SessionError) -> EntryID? {
		let source = source

		writingCount += 1

		defer {
			writingCount -= 1

			if writingCount == 0 {
				doubtful.forEach(tell)
				doubtful = []
			}
		}

		let number = try await perform(command)

		if let number, isCurrent(source) {
			written = (written + [number]).suffix(Self.maximumEntries)
		}

		return number
	}

	public func beginTopic(_ title: String, text: StyledText, on board: EntryID, pictures: [Core.Picture.ID]) async throws(SessionError) -> EntryID? {
		try need(try current().usesBoards)

		return try await write(.write(.board(board), usable(text, with: pictures), title: title, pictures: pictures))
	}

	public func reply(_ text: StyledText, to topic: EntryID, answering: EntryID?, pictures: [Core.Picture.ID]) async throws(SessionError) -> EntryID? {
		try need(try current().usesBoards)

		return try await write(.write(.topic(topic), usable(text, with: pictures), answering: answering, pictures: pictures))
	}

	// MARK: Pictures

	public func upload(_ picture: Data) async throws(SessionError) -> Core.Picture {
		let session = try current()
		let preparation = PicturePreparation(maximumBytes: session.maximumPictureBytes)

		try need(session.canSendPictures)

		do {
			let original = try await runInThread { try PictureFile(converting: picture) }
			let content = try await PictureDecoder.shared.prepare(original, as: preparation)
			let picture = try await limited { isAnswered in
				try await session.pictureUploads.send(content.file, name: WiredCore.Picture.Kind.neutralName) { _ in isAnswered() }
			}

			sent = (sent + [picture]).suffix(Self.maximumPictures)

			return Core.Picture(picture)
		} catch {
			throw SessionError(error)
		}
	}

	public func content(of picture: Core.Picture) async throws(SessionError) -> Data {
		let session = try current()
		var key: String?

		try need(session.agreement?.has(.pictures) == true && (0...PictureFile.maximumBytes).contains(picture.size))
		try await perform(.picture(picture.id)) { message in
			if case .pictureReady(picture.id, let hash) = message { key = hash }
		}

		do {
			guard let key else { throw PictureError.noAnswer }

			return try await session.transferConnection.receive(picture.size, with: TransferTicket(offset: 0, hash: key))
		} catch {
			throw SessionError(error)
		}
	}

	public func icon(_ icon: String) async throws(SessionError) -> Data {
		_ = try current()

		guard let png = changes?.icon(icon) else { throw .personIsGone }

		return png
	}

	public func profilePicture(of login: String) async throws(SessionError) -> Data? {
		let session = try current()

		try need(session.hasProfiles)

		return try await limited { _ in try await session.profile(of: login).image.flatMap(Icon.ofProfile)?.png }
	}
}

private extension EntryID {
	/// To include an entry itself in what comes before.
	var next: EntryID { self == .max ? self : self + 1 }
}

private extension WiredCore.Place {
	@MainActor
	init(_ place: Core.Place) {
		self = switch place {
		case .chat: .chat(Chat.publicID)
		case .board(let id): .board(id)
		case .topic(let id): .topic(id)
		}
	}
}
