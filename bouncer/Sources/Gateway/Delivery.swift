import Core
import Foundation

/// Private messages and the lines of private chats on their way to the phones. No server has them any more, so each is on the disk
/// before anybody hears of it. The disk can be slow: nothing else waits for it, and what comes meanwhile goes there together.
struct Delivery {
	/// An own message that a phone has sent, and whose answer waits until it is stored.
	struct Sent {
		let id = UUID()
		let server: UUID
		let receiver: Question.Receiver
		let text: String
		var isTold = false
		var waiter: CheckedContinuation<Void, Never>?

		func isIn(_ message: MessageBody) -> Bool {
			guard message.isOwn, message.server == server else { return false }

			return switch receiver {
			case .person(let person): !message.kind.isInChat && message.person?.id == person.text
			case .conversation(let name, _): message.conversation == name
			case .chat(let chat): message.conversation == Conversations.inChat(chat)
			}
		}
	}

	/// Those of which nobody has heard yet, in order.
	var waiting: [MessageBody] = []
	fileprivate var sent: [Sent] = []
	/// Whether the file is not as it should be, and whether that shall change right now.
	var isBehind = false
	fileprivate var isWanted = false
	fileprivate var hasFailed = false
	fileprivate(set) var work: Task<Void, Never>?
	fileprivate var delay: Task<Void, Never>?
	fileprivate var aging: Task<Void, Never>?
}

extension Gateway {
	private static let agingPause = Duration.seconds(60 * 60)
	private static let retryPause = Duration.seconds(60)
	/// Longer than any disk should need. Then a phone gets its answer all the same.
	private static let patience = Duration.seconds(10)

	/// A new message has come from a server.
	func deliver(_ message: PrivateMessage, from index: Int) {
		let id = servers[index].account.id
		let (conversation, events) = servers[index].state.conversation(of: message)

		// A chat that was left out, as there are too many, has no lines either.
		guard !message.kind.isInChat || mailbox.chat(named: conversation) != nil else { return }

		let text = message.text.clipped(to: Limits.text)
		let body = MessageBody(server: id, mail: mailbox.nextNumber(), kind: message.kind, conversation: conversation, person: servers[index].state.body(of: message.person),
			isOwn: message.isOwn, date: message.date, text: text.string, style: text.style, pictures: message.pictures.clipped)

		events.forEach { post($0, of: id) }
		remember(message.pictures, on: id)
		deliver(body)
	}

	private func deliver(_ body: MessageBody) {
		// Nobody waits for it.
		guard hasPhones else { return tell(body) }

		do {
			if mailbox.keep(body, bytes: try Coding.encode(body).count) { logLoss() }
		} catch {
			log("A private message could not be written: \(type(of: error))")
		}

		delivery.waiting.append(body)
		storeMailbox()
	}

	private func logLoss() {
		logRarely("Private messages had to go before all phones have got them, as there were too many")
	}

	/// Who is in a private chat now. What has happened there comes as lines.
	func note(_ chat: PrivateChat, from index: Int) {
		do {
			guard let (chat, isTooMuch) = try mailbox.setChat(servers[index].state.body(of: chat)) else { return }

			if isTooMuch { logLoss() }

			post(.chat(chat), of: chat.server)
			storeMailboxSoon()
		} catch {
			log("A private chat could not be written: \(type(of: error))")
		}
	}

	func endChats(_ chats: [PrivateChat.ID], because reason: ChatEnd) {
		for chat in chats {
			if let end = mailbox.endChat(chat, because: reason) { deliver(end) }
		}
	}

	private func tell(_ message: MessageBody) {
		mailbox.noteTold(message.mail)

		if message.isOwn { noteStored(message) }

		// It was removed meanwhile.
		guard servers.contains(where: { $0.account.id == message.server }) else { return }

		post(message.kind.isInChat ? .chatLine(message) : .message(message), of: message.server)

		if message.kind == .ended, let chat = mailbox.chat(named: message.conversation) { post(.chat(chat), of: message.server) }

		if mailbox.isRead(message) {
			// The user was faster in the window of the client than the disk. With an own message, this is about those before it.
			post(.messagesRead(conversation: message.conversation, upTo: message.mail))
		} else if !message.isOwn, let person = message.person, let place = NoticePlace(message) {
			notify(place, number: Int64(message.mail), by: person.nick)
		}
	}

	// MARK: The answer for the sender

	/// Has to come before the message is sent, as nobody knows what is faster, the message or the end of sending it.
	func expectOwn(_ text: String, to receiver: Question.Receiver, on server: UUID) -> UUID {
		let new = Delivery.Sent(server: server, receiver: receiver, text: text)

		delivery.sent.append(new)

		return new.id
	}

	/// Returns when the message is on the disk, or could not get there.
	func waitForOwn(_ id: UUID) async {
		guard let index = delivery.sent.firstIndex(where: { $0.id == id }), !delivery.sent[index].isTold else { return forgetOwn(id) }

		let limit = Task {
			await Task.pause(for: Self.patience)
			forgetOwn(id)
		}

		await withCheckedContinuation { delivery.sent[index].waiter = $0 }
		limit.cancel()
	}

	func forgetOwn(_ id: UUID) {
		guard let index = delivery.sent.firstIndex(where: { $0.id == id }) else { return }

		delivery.sent.remove(at: index).waiter?.resume()
	}

	private func noteStored(_ message: MessageBody) {
		let same = delivery.sent.indices.filter { !delivery.sent[$0].isTold && delivery.sent[$0].isIn(message) }

		// The server may have got the text without something that it doesn't know.
		guard let index = same.first(where: { delivery.sent[$0].text == message.text }) ?? same.first else { return }

		delivery.sent[index].isTold = true

		if delivery.sent[index].waiter != nil { forgetOwn(delivery.sent[index].id) }
	}

	// MARK: The file

	/// At once, but without holding up anybody.
	func storeMailbox() {
		guard !isFinished else { return }

		(delivery.isBehind, delivery.isWanted) = (true, true)

		if delivery.work == nil {
			delivery.work = Task { await writeMailbox() }
		}
	}

	/// For what a crash may cost: a phone gets a message again, and knows that it has it.
	func storeMailboxSoon(after time: Duration = .seconds(5)) {
		delivery.isBehind = true

		guard delivery.delay == nil else { return }

		delivery.delay = Task {
			await Task.pause(for: time)

			guard !Task.isCancelled else { return }

			delivery.delay = nil

			if delivery.isBehind { storeMailbox() }
		}
	}

	private func writeMailbox() async {
		while delivery.isWanted {
			let messages = delivery.waiting

			(delivery.waiting, delivery.isBehind, delivery.isWanted) = ([], false, false)

			do {
				try await storage.writeAside(mailbox.content(confirmed: phones.mapValues(\.confirmed)), as: .mailbox)

				if delivery.hasFailed { log("Private messages are stored again.") }

				delivery.hasFailed = false
			} catch {
				if !delivery.hasFailed { log("Private messages can't be stored, so those that a phone doesn't have yet would be lost with a new start. \(error)") }

				delivery.hasFailed = true
				// The next message tries it as well, for all of them.
				storeMailboxSoon(after: Self.retryPause)
			}

			messages.forEach { tell($0) }
		}

		delivery.work = nil
	}

	/// Those that all phones have don't have to stay, nor those that are too old. Without a phone, nobody waits for any.
	func releaseMessages() {
		if mailbox.release(confirmed: phones.values.map(\.confirmed)) { storeMailboxSoon() }
	}

	/// Also when nothing else happens.
	func watchAge() {
		delivery.aging = Task {
			while !Task.isCancelled {
				releaseMessages()
				await Task.pause(for: Self.agingPause)
			}
		}
	}

	/// Nothing comes any more. Returns when all is on the disk.
	func finishDelivery() async {
		delivery.aging?.cancel()
		delivery.delay?.cancel()

		if delivery.isBehind { storeMailbox() }

		await delivery.work?.value
	}
}
