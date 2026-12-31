import Foundation

/// Private messages and the lines of private chats, which no server stores, until all phones have them.
struct Mailbox {
	struct Item: Codable {
		let message: MessageBody
		let received: Date
		/// As it is in a snapshot.
		let bytes: Int
	}

	struct Conversation: Codable {
		let server: UUID
		/// The last message, and the last one that was read.
		var latest: Int
		var read: Int?
	}

	struct Chat: Codable {
		var body: ChatBody
		/// As it is in a snapshot.
		let bytes: Int
	}

	/// Up to which number something is confirmed. An app that doesn't know private chats only confirms messages.
	struct Confirmed: Equatable {
		var messages: Int
		var chatLines: Int
	}

	/// All that has to be there again after a new start. A new field has to be optional, or the file of an older version counts as damaged.
	struct Content: Codable {
		var last: Int
		var items: [Item]
		var conversations: [String: Conversation]
		/// Up to which message each phone has them.
		var confirmed: [UUID: Int]
		/// The same for private chats. The lines are not among `items`, as a version that doesn't know them could not read the file.
		var chatLines: [Item]?
		var chats: [UUID: Chat]?
		var confirmedChatLines: [UUID: Int]?
	}

	/// The number of the latest message. After a new start it goes on with the time in milliseconds, so it also rises over the messages
	/// that were not stored, but never falls behind the last one, as clocks can go back. Phones may still say earlier numbers.
	private(set) var last: Int
	/// The number of the latest message that phones have heard of.
	private(set) var told: Int
	private var items: [Item] = []
	private var bytes = 0
	private var conversations: [String: Conversation] = [:]
	private var chats: [UUID: Chat] = [:]

	/// `servers` are those that are still there. What is too old is left out as well.
	init(_ content: Content? = nil, servers: Set<UUID> = [], now: Date = .now) {
		last = max(Int(now.timeIntervalSince1970 * 1_000), (content?.last ?? 0) + 1)
		told = last

		if let content {
			let oldest = now.addingTimeInterval(-Limits.messageAge)

			items = (content.items + (content.chatLines ?? [])).filter { servers.contains($0.message.server) && $0.received >= oldest }
				.sorted { $0.message.mail < $1.message.mail }
			chats = (content.chats ?? [:]).filter { servers.contains($0.value.body.server) }
			conversations = content.conversations.filter { servers.contains($0.value.server) }
			forgetEndedChats()
		}
	}

	/// Whether some of it has gone since. `phones` are those that are still there.
	func lacksSome(of content: Content, phones: Set<UUID>) -> Bool {
		items.count < content.items.count + (content.chatLines?.count ?? 0) || conversations.count < content.conversations.count || !phones.isSuperset(of: content.confirmed.keys)
	}

	func content(confirmed: [UUID: Confirmed]) -> Content {
		Content(last: last, items: items.filter { !$0.message.kind.isInChat }, conversations: conversations, confirmed: confirmed.mapValues(\.messages),
			chatLines: items.filter(\.message.kind.isInChat), chats: chats, confirmedChatLines: confirmed.mapValues(\.chatLines))
	}

	mutating func nextNumber() -> Int {
		last += 1

		return last
	}

	/// If there is too much, the oldest one of the conversation with the most has to go, so that nobody can drive out the messages of
	/// others. Returns whether that was so.
	mutating func keep(_ message: MessageBody, bytes size: Int, now: Date = .now) -> Bool {
		items.append(Item(message: message, received: now, bytes: size))
		bytes += size
		conversations[message.conversation] = Conversation(server: message.server, latest: message.mail, read: conversations[message.conversation]?.read)

		let isTooMuch = makeRoom()

		if conversations.count > Limits.conversations, let oldest = conversations.min(by: { $0.value.latest < $1.value.latest })?.key {
			conversations[oldest] = nil
		}

		return isTooMuch
	}

	/// Returns whether there was too much.
	private mutating func makeRoom() -> Bool {
		let isTooMuch = bytes > Limits.messageBytes

		while bytes > Limits.messageBytes, let fullest = fullestConversation, let index = items.firstIndex(where: { $0.message.conversation == fullest }) {
			bytes -= items.remove(at: index).bytes
			forgetEndedChats()
		}

		return isTooMuch
	}

	private var fullestConversation: String? {
		Dictionary(items.map { ($0.message.conversation, $0.bytes) }, uniquingKeysWith: +).max { $0.value < $1.value }?.key
	}

	// MARK: Private chats

	/// Returns the chat as it is known now if that is new, and whether messages had to go for it. One that has ended stays as it was, and a
	/// new one is left out if there are too many, as a server could open them without an end.
	mutating func setChat(_ body: ChatBody) throws -> (chat: ChatBody, isTooMuch: Bool)? {
		let known = chats[body.id]?.body
		var body = body

		body.begun = known?.begun ?? body.begun

		guard known?.ended == nil, body != known, known != nil || openChats().count < Limits.chats else { return nil }

		// The end is counted already, so that there is room for it.
		var ended = body

		ended.ended = ChatBody.End(reason: .restarted, date: body.begun)
		bytes -= chats[body.id]?.bytes ?? 0
		chats[body.id] = Chat(body: body, bytes: try Coding.encode(ended).count)
		bytes += chats[body.id]?.bytes ?? 0

		return (body, makeRoom())
	}

	/// Those that have not ended, on one server or on all.
	func openChats(on server: UUID? = nil) -> [UUID] {
		chats.values.map(\.body).filter { $0.ended == nil && $0.server == server ?? $0.server }.map(\.id)
	}

	/// Returns the last line of the chat, which says so and still has to be kept. So all phones get to know it. When none lacks a line
	/// any more, the chat goes as well.
	mutating func endChat(_ id: UUID, because reason: ChatEnd) -> MessageBody? {
		guard let chat = chats[id]?.body, chat.ended == nil else { return nil }

		let end = ChatBody.End(reason: reason, date: .now)

		chats[id]?.body.ended = end

		return MessageBody(server: chat.server, mail: nextNumber(), kind: .ended, conversation: Conversations.inChat(id), isOwn: false, date: end.date, text: "", pictures: [],
			reason: reason)
	}

	func chat(named name: String) -> ChatBody? {
		UUID(uuidString: name).flatMap { chats[$0]?.body }
	}

	/// All that are open, and those that have ended with lines after a number.
	func chats(after number: Int) -> [ChatBody] {
		let names = Set(items.lazy.filter { $0.message.kind.isInChat && $0.message.mail > number }.map(\.message.conversation))

		return chats.values.map(\.body).filter { $0.ended == nil || names.contains(Conversations.inChat($0.id)) }.sorted { $0.begun < $1.begun }
	}

	/// Also counts anew what is left.
	private mutating func forgetEndedChats() {
		let names = Set(items.lazy.filter(\.message.kind.isInChat).map(\.message.conversation))

		chats = chats.filter { $0.value.body.ended == nil || names.contains(Conversations.inChat($0.key)) }
		bytes = items.reduce(0) { $0 + $1.bytes } + chats.values.reduce(0) { $0 + $1.bytes }
	}

	mutating func noteTold(_ number: Int) {
		told = max(told, number)
	}

	/// All of these phones have what they have confirmed. Without a phone, nobody waits for anything. Returns whether any have gone.
	@discardableResult
	mutating func release(confirmed: [Confirmed], now: Date = .now) -> Bool {
		let oldest = now.addingTimeInterval(-Limits.messageAge)
		let messages = confirmed.map(\.messages).min() ?? last, chatLines = confirmed.map(\.chatLines).min() ?? last

		return remove { $0.message.mail <= ($0.message.kind.isInChat ? chatLines : messages) || $0.received < oldest }
	}

	mutating func removeAll(from server: UUID) {
		conversations = conversations.filter { $0.value.server != server }
		chats = chats.filter { $0.value.body.server != server }
		remove { $0.message.server == server }
	}

	@discardableResult
	private mutating func remove(where isGone: (Item) -> Bool) -> Bool {
		let count = items.count

		items.removeAll(where: isGone)
		forgetEndedChats()

		return items.count < count
	}

	/// Those that phones may hear of.
	func messages(after number: Int) -> [MessageBody] {
		items.map(\.message).filter { !$0.kind.isInChat && $0.mail > number && $0.mail <= told }
	}

	func chatLines(after number: Int) -> [MessageBody] {
		items.map(\.message).filter { $0.kind.isInChat && $0.mail > number && $0.mail <= told }
	}

	/// The last message that was read in each conversation.
	var read: [String: Int] { conversations.compactMapValues(\.read) }

	/// The number of the last message in a conversation.
	func latest(in conversation: String) -> Int? {
		conversations[conversation]?.latest
	}

	func isRead(_ message: MessageBody) -> Bool {
		message.mail <= conversations[message.conversation]?.read ?? 0
	}

	/// Returns whether that is new. A number after the latest message would also read what is still to come.
	mutating func markAsRead(_ name: String, upTo number: Int) -> Bool {
		guard let conversation = conversations[name], number > conversation.read ?? 0, number <= conversation.latest else { return false }

		conversations[name]?.read = number

		return true
	}
}
