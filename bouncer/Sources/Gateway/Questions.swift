import Core
import Foundation

/// Does what the phones want.
extension Gateway {
	/// The answer to what is only done.
	struct Nothing: Encodable {}

	struct Added: Encodable {
		var server: UUID
	}

	private struct Written: Encodable {
		var entry: EntryID?
	}

	private struct Begun: Encodable {
		var chat: PrivateChat.ID
	}

	private struct Entries: Encodable {
		var entries: [EntryBody]
		var older: EntryID?
	}

	private struct Topics: Encodable {
		var topics: [TopicBody]
		var older: EntryID?
	}

	private struct Devices: Encodable {
		var devices: [DeviceBody]
	}

	private struct Answer<Body: Encodable>: Encodable {
		var kind = "answer"
		var id: String
		var body: Body
	}

	private struct Failure: Encodable {
		var kind = "answer"
		var id: String
		var error: ProblemBody
	}

	private static let maximumID = 100

	func ask(_ id: String, _ question: Result<Question, any Error>, bytes: Int, on line: Line) {
		guard id.utf8.count <= Self.maximumID else { return }

		do {
			let question = try question.get()

			guard let (answer, isNew) = try phones[line.device]?.asks.begin(id, on: line, bytes: bytes, isDoneOnce: question.isDoneOnce) else { return }

			if let answer { line.send(answer) }

			guard isNew else { return }

			let lane = owner == nil ? question.lane(of: line.device) : question.laneOfOwner ?? question.lane(of: line.device)
			let work: @Sendable () async -> Void = { [weak self] in await self?.work(on: question, id: id, lane: lane, line: line) }

			if let lane {
				lanes.enter(lane, work: work)
			} else {
				Task { await work() }
			}
		} catch {
			send(Failure(id: id, error: ProblemBody(error)), to: line)
		}
	}

	private func work(on question: Question, id: String, lane: String?, line: Line) async {
		// It may have been removed, or everything turned off, while this was waiting.
		guard !isClosed, phones[line.device] != nil else {
			if let lane { lanes.leave(lane) }

			return
		}

		var own: UUID?

		if case .send(let server, let receiver, let post) = question { own = expectOwn(post.text, to: receiver, on: server) }

		let answer: any Encodable

		do {
			answer = try await makeAnswer(id: id, to: question, for: line.device)
		} catch {
			if let failed = own { forgetOwn(failed) }

			own = nil

			let problem = ProblemBody(error)

			// Its text could have something private in it.
			if problem.code == "failed" { log("A question has failed: \(type(of: error))") }

			answer = Failure(id: id, error: problem)
		}

		if let lane { lanes.leave(lane) }

		if let own {
			// The next question doesn't wait for the disk.
			Task {
				await waitForOwn(own)
				finish(question, id: id, answer: answer, on: line)
			}
		} else {
			finish(question, id: id, answer: answer, on: line)
		}
	}

	private func finish(_ question: Question, id: String, answer: any Encodable, on line: Line) {
		do {
			let message = try Coding.encode(answer)
			var receiver: Line?

			if phones[line.device] != nil {
				// It may have asked again on another line.
				receiver = phones[line.device]?.asks.end(id, answer: message, isRemembered: question.isDoneOnce)
			} else if case .removeDevice = question {
				// It has removed itself. For everything else, a phone that is gone gets no answer.
				receiver = line
			}

			receiver?.send(message, urgency: question.urgency)
		} catch {
			log("An answer could not be written: \(type(of: error))")
		}
	}

	private func send(_ message: some Encodable, to line: Line) {
		do {
			line.send(try Coding.encode(message))
		} catch {
			log("A message could not be written: \(type(of: error))")
		}
	}

	private func makeAnswer(id: String, to question: Question, for device: Device.ID) async throws -> any Encodable {
		if let body = try await askOwner(for: question) { return Self.answer(id, body) }

		let body: any Encodable = switch question {
		case .addServer(let server): Added(server: try await add(server))
		case .say(let server, let post):
			Written(entry: try await session(of: server).say(try post.checkedText, isAction: post.isAction ?? false, answering: post.answering?.value,
				pictures: try post.checkedPictures))
		case .history(let server, let page):
			try await entries(try await session(of: server).history(before: page.before?.value, limit: page.checkedLimit), on: server)
		case .replies(let server, let topic, let page):
			try await entries(try await session(of: server).replies(to: topic, before: page.before?.value, limit: page.checkedLimit), on: server)
		case .topics(let server, let board, let page):
			try await topics(try await session(of: server).topics(on: board, before: page.before?.value, limit: page.checkedLimit), on: server)
		case .beginTopic(let server, let board, let post):
			Written(entry: try await session(of: server).beginTopic(try post.checkedTitle ?? "", text: try post.checkedText, on: board, pictures: try post.checkedPictures))
		case .reply(let server, let topic, let post):
			Written(entry: try await session(of: server).reply(try post.checkedText, to: topic, answering: post.answering?.value, pictures: try post.checkedPictures))
		case .beginChat(let server, let people):
			Begun(chat: try await sessionForNewChat(on: server).beginChat(with: try Self.checked(people)))
		case .upload(let server, let part): try await upload(part, to: server, for: device)
		case .picture(let server, let picture, let part): try await self.part(part, of: picture, on: server, for: device)
		case .icon(let server, let icon): try await self.icon(icon, on: server)
		case .notifications: devices.first { $0.id == device }?.choice ?? NoticeChoice()
		case .devices: Devices(devices: listDevices(for: device))
		case .challenge(let purpose): try makeChallenge(for: purpose, of: device)
		case .admin(let server, let task): try await answer(to: task, on: server, for: device)
		default: try await perform(question, for: device)
		}

		return Self.answer(id, body)
	}

	private static func answer(_ id: String, _ body: some Encodable) -> any Encodable {
		Answer(id: id, body: body)
	}

	/// Those that are answered with nothing.
	private func perform(_ question: Question, for device: Device.ID) async throws -> Nothing {
		switch question {
		case .changeServer(let server, let changes): try await change(server, to: changes)
		case .removeServer(let server): try await remove(server)
		case .connect(let server): try await connect(server)
		case .disconnect(let server): try await switchOff(server)
		case .acceptCertificate(let server, let fingerprint): try await session(of: server).acceptCertificate(fingerprint)
		case .setTopic(let server, let post): try await session(of: server).setTopic(try post.checkedText)
		case .edit(let server, let entry, let post): try await session(of: server).edit(entry, text: try post.checkedText, title: try post.checkedTitle)
		case .delete(let server, let entry, let withReplies): try await session(of: server).delete(entry, withReplies: withReplies)
		case .react(let server, let entry, let emoji, let isAdded):
			try await session(of: server).react(with: try Self.checked(emoji, limit: Limits.name), to: entry, isAdded: isAdded)
		case .read(let server, let place, let entry): try await markAsRead(place, upTo: entry, on: server)
		case .send(let server, let receiver, let post): try await send(post, to: receiver, on: server)
		case .readMessages(let conversation, let number): await markAsRead(conversation: conversation, upTo: number)
		case .invite(let server, let chat, let people): try await session(of: server).invite(try Self.checked(people), to: chat)
		case .joinChat(let server, let invitation): try await sessionForNewChat(on: server).join(invitation)
		case .declineInvitation(let server, let invitation): try await session(of: server).decline(invitation)
		case .leaveChat(let server, let chat): try await session(of: server).leave(chat)
		case .stored(let number, let withChats):
			// More than there is would also confirm what is still to come.
			guard number <= mailbox.told, phones[device]?.confirm(upTo: number, withChats: withChats) == true else { break }

			storeMailboxSoon()
			releaseMessages()
		case .setNick(let server, let nick):
			let nick = try Self.checked(nick, limit: Limits.word)

			try await setProfile(of: server) { $0.nick = nick }
		case .setStatus(let server, let status):
			let status = try Self.checked(status, limit: Limits.word)

			try await setProfile(of: server) { $0.status = status }
		case .setIcon(let picture): try await setPicture(picture)
		case .removeDevice(let id):
			guard try removePhone(id) else { throw Problem.notPossible }
		case .rename(let name): try rename(name)
		case .subscribe(let new): try subscribe(device, to: Subscription(new, trusted: settings.pushHosts))
		case .setNotifications(let choice): try choose(choice, for: device)
		case .unlock(let proof): try await unlock(device, with: proof)
		case .lock: lock(device)
		case .setProtection(let new): try await protect(device, by: new)
		// That it has arrived is good to know, but nothing depends on it yet.
		case .seen: break
		case .addServer, .say, .history, .replies, .topics, .beginTopic, .reply, .beginChat, .upload, .picture, .icon, .devices, .notifications, .challenge, .admin:
			throw Problem.unknown
		}

		return Nothing()
	}

	// MARK: Lists

	private func entries(_ listing: Listing<Entry>, on server: UUID) async throws -> Entries {
		await prepare(listing.elements, on: server)

		var body = Entries(entries: try bodies(of: listing.elements, on: server), older: listing.older)

		while body.entries.count > 1, try Coding.encode(body).count > Limits.message - Coding.overhead {
			body.entries.removeFirst(body.entries.count / 2)
			body.older = body.entries.first?.id
		}

		return body
	}

	private func topics(_ listing: Listing<BoardTopic>, on server: UUID) async throws -> Topics {
		let firsts = listing.elements.map(\.first)

		await prepare(firsts, on: server)

		let topics = zip(listing.elements, try bodies(of: firsts, on: server)).map { topic, first in
			TopicBody(board: topic.board, title: topic.title.clipped(to: Limits.word), first: first, replyCount: topic.replyCount, lastEntry: topic.lastEntry,
				unreadCount: topic.unreadCount)
		}
		var body = Topics(topics: topics, older: listing.older)

		while body.topics.count > 1, try Coding.encode(body).count > Limits.message - Coding.overhead {
			body.topics.removeLast(body.topics.count / 2)
			body.older = body.topics.last?.lastEntry
		}

		return body
	}

	/// Notes their pictures, and gives the icons of their authors a moment to come.
	private func prepare(_ entries: [Entry], on server: UUID) async {
		remember(entries.flatMap(\.pictures), on: server)
		await findProfiles(of: entries, on: server)?.value(atMost: .seconds(1))
	}

	private func bodies(of entries: [Entry], on server: UUID) throws -> [EntryBody] {
		let index = try index(of: server)

		return entries.map { servers[index].state.body(of: $0) }
	}

	// MARK: What was read

	private func markAsRead(_ place: Place, upTo entry: EntryID?, on server: UUID) async throws {
		let index = try index(of: server)
		var number = entry

		if place == .chat {
			let (events, forServer) = servers[index].state.markChatAsRead(upTo: entry)

			events.forEach { post($0, of: server) }
			noteMarker(of: index)
			notices.read(upTo: entry) { $0 == .chat(server) }
			number = forServer
		} else {
			notices.read(upTo: entry) { $0.isOnBoard(place, of: server) }
		}

		if let number {
			try await session(of: server).markAsRead(place, upTo: number)
		}
	}

	private func markAsRead(conversation: String, upTo number: Int) async {
		// A session only knows whether all was read.
		guard noteRead(conversation, upTo: number), number == mailbox.latest(in: conversation) else { return }

		for server in servers {
			for id in server.state.conversations(named: conversation) { await server.session?.markAsRead(conversation: id) }
		}
	}

	// MARK: The rest

	private func send(_ post: Question.Post, to receiver: Question.Receiver, on server: UUID) async throws {
		let session = try session(of: server)
		let (text, pictures) = (try post.checkedText, try post.checkedPictures)

		// Nobody is known without a connection. That doesn't mean that they have gone. A private chat has ended with it.
		if case .chat = receiver {} else if try !servers[index(of: server)].state.isConnected { throw SessionError.notConnected }

		switch receiver {
		case .chat(let chat): try await session.say(text, in: chat, isAction: post.isAction ?? false, pictures: pictures)
		case .person(let person): try await session.send(text, to: person, pictures: pictures)
		case .conversation(let name, let person):
			if let member = servers[try index(of: server)].state.member(in: name, preferring: person) {
				try await session.send(text, to: member.id, pictures: pictures)
			} else if let conversation = Conversations.guest(in: name) {
				try await session.send(text, toConversation: conversation, pictures: pictures)
			} else {
				throw SessionError.personIsGone
			}
		}
	}

	private func sessionForNewChat(on server: UUID) throws -> any ServerSession {
		guard mailbox.openChats().count < Limits.chats else { throw Problem.failed("There are too many private chats already.") }

		return try session(of: server)
	}

	private static func checked(_ people: [Person.ID]) throws(Problem) -> [Person.ID] {
		guard people.count <= Limits.peopleInChat else { throw .tooMany }

		return people
	}

	/// The bouncer itself. Phones that are paired later get this name as well. Throws if nothing is left of the name, or if it can't be stored.
	public func rename(_ name: String) throws {
		guard let name = Self.cleanName(name) else { throw Problem.unreadable }

		var new = identity

		new.name = name
		try save(new, as: .identity)
		identity = new
		post(.bouncer(name: name))
	}

	private func subscribe(_ device: Device.ID, to subscription: Subscription) throws {
		guard let index = devices.firstIndex(where: { $0.id == device }), devices[index].subscription != subscription else { return }

		var new = devices

		new[index].subscription = subscription
		try store(new)
	}
}

private extension Question.Post {
	var checkedText: StyledText {
		get throws {
			guard text.utf8.count <= Limits.text, style?.utf8.count ?? 0 <= Limits.text else { throw Problem.tooLarge }

			return StyledText(text, style: style)
		}
	}

	var checkedTitle: String? {
		get throws { try title.map { try Gateway.checked($0, limit: Limits.word) } }
	}

	var checkedPictures: [Picture.ID] {
		get throws {
			guard pictures?.count ?? 0 <= Limits.picturesAtOnce else { throw Problem.tooMany }

			return pictures?.map(\.value) ?? []
		}
	}
}

private extension Question.Page {
	var checkedLimit: Int {
		min(max(Int(limit?.value ?? 50), 1), Limits.listLength)
	}
}
