import Core
import Foundation
import UniformTypeIdentifiers

@testable import WiredCore

/// The numbers of people only count for one connection.
extension Core.Person {
	@MainActor
	init(_ person: WiredCore.Person, connection: UUID, icon: String?) {
		self.init(id: ID(connection: connection, number: person.id), nick: person.nick, login: person.login, status: person.status,
			isMember: person.isMember, isIdle: person.isIdle, isAdmin: person.isAdmin, icon: icon)
	}
}

extension StyledText {
	init(_ text: FormattedText) {
		self.init(text.string, style: text.styles.isEmpty ? nil : text.attribute)
	}
}

extension FormattedText {
	init(_ text: StyledText) {
		self.init(received: text.string, style: text.style, isLine: false)
	}
}

extension Core.Picture {
	init(_ picture: WiredCore.Picture) {
		self.init(id: picture.id, format: picture.kind?.rawValue, size: picture.size, name: picture.name, width: picture.dimensions.width,
			height: picture.dimensions.height)
	}
}

extension Core.Reaction {
	init(_ reaction: WiredCore.Reaction) {
		self.init(emoji: reaction.emoji, count: reaction.count, isOwn: reaction.isOwn)
	}
}

extension ChatTopic {
	init(_ topic: WiredCore.Topic) {
		self.init(text: StyledText(topic.text), nick: topic.nick, date: topic.date)
	}
}

extension Entry {
	/// A line of the chat, or `nil` for what only the client notes there. The model has a topic only as a sentence, in the language of
	/// the client.
	@MainActor
	init?(_ line: Transcript.Entry, in session: Session) {
		let kind: Kind

		switch line.content {
		case .said: kind = .said
		case .action: kind = .action
		case .event where line.isPlaceholder: kind = .deleted
		case .event: return nil
		}

		self.init(id: line.number, kind: kind, nick: line.content.nick ?? "", login: line.person?.login ?? "",
			isMember: line.person?.isMember, date: line.date, text: kind == .deleted ? StyledText("") : StyledText(line.content.text), isOwn: line.isOwn,
			isForUser: !line.isOwn && (session.publicChat.isOwnLine(line.answeredNumber) || session.saysNick(line.content.text)), isEdited: line.isEdited,
			answered: line.answeredNumber,
			pictures: line.pictures.map(Core.Picture.init), reactions: line.reactions.map(Core.Reaction.init))
	}

	/// `list` is what has come together with it, where the entry that it answers may be. `isOwn` tells what the user has written.
	@MainActor
	init(_ entry: StoredEntry, among list: [StoredEntry], in session: Session, isOwn wasWritten: (StoredEntry) -> Bool) {
		let isOwn = wasWritten(entry)
		let answersUser = session.publicChat.isOwnLine(entry.answeredEntry) || list.contains { $0.id == entry.answeredEntry && wasWritten($0) }
		let kind: Kind = switch entry.kind {
		case _ where entry.isDeleted: .deleted
		case .said: .said
		case .action: .action
		case .topic: .topic
		case .post: .post
		}

		self.init(id: entry.id, kind: kind, nick: entry.nick, login: entry.login, isMember: entry.isMember, date: entry.date,
			text: StyledText(entry.text), isOwn: isOwn, isForUser: !isOwn && (answersUser || session.saysNick(entry.text)), isEdited: entry.isEdited, answered: entry.answeredEntry, pictures: entry.pictures.map(Core.Picture.init),
			reactions: entry.reactions.map(Core.Reaction.init))
	}
}

extension PrivateMessage {
	@MainActor
	init(_ message: Conversation.Message, in conversation: Conversation, id: UUID, person: Core.Person) {
		self.init(kind: message.isPage ? .page : conversation.kind == .broadcasts ? .broadcast : .message,
			conversation: id, person: person, isOwn: message.isOwn, date: message.date, text: StyledText(message.text),
			pictures: message.pictures.map(Core.Picture.init))
	}
}

extension PrivateMessage {
	/// What somebody does in a private chat.
	init(_ kind: Kind, by person: Core.Person, in chat: UUID) {
		self.init(kind: kind, conversation: chat, person: person, isOwn: false, date: .now, text: StyledText(""), pictures: [])
	}
}

extension Core.Board {
	@MainActor
	init(_ contents: BoardContents, in session: Session) {
		let board = contents.board

		self.init(id: board.id, name: board.name, about: board.about, isClosed: session.has(.manageBoards) ? board.isClosed : nil,
			isPublic: session.agreement?.has(.pictures) == true ? board.isPublic : nil, canBeginTopics: board.canStartTopics, canReply: board.canReply,
			topicCount: board.topicCount, lastEntry: board.lastEntry, unreadCount: contents.unreadCount)
	}
}

extension Core.BoardTopic {
	/// `nil` for an entry that begins no topic.
	@MainActor
	init?(_ entry: StoredEntry, in session: Session, isOwn: (StoredEntry) -> Bool) {
		guard let topic = WiredCore.BoardTopic(entry) else { return nil }

		self.init(board: topic.boardID, title: entry.title, first: Entry(entry, among: [], in: session, isOwn: isOwn), replyCount: topic.state.replyCount,
			lastEntry: topic.lastEntry, unreadCount: topic.unreadCount)
	}
}

extension Session {
	/// By the rule for the words that a user of the client can choose.
	func saysNick(_ text: FormattedText) -> Bool {
		guard let nick = ownPerson?.nick else { return false }

		return !Highlight(text: nick, color: ChatAppearance.Color(red: 0, green: 0, blue: 0)).ranges(in: text.string).isEmpty
	}
}

extension Icon {
	/// It was checked and drawn anew, so it has nothing of the file that somebody has sent.
	var png: Data? {
		image.file(as: .png)
	}
}

extension ServerDescription {
	private static let capabilities: [(Feature, Capability, version: Int)] = [
		(.history, .entries, 1), (.changes, .change, 1), (.reactions, .change, 2), (.styles, .style, 1), (.boards, .boards, 1), (.pictures, .pictures, 1),
	]

	@MainActor
	init(_ session: Session, connection: UUID, isShared: Bool) {
		let agreement = session.agreement, parameters = agreement?.parameters

		self.init(name: session.serverInfo.name, about: session.serverInfo.description, protocolVersion: session.protocolVersion,
			user: Person.ID(connection: connection, number: session.userID),
			features: Set(Self.capabilities.filter { agreement?.has($0.1, version: $0.version) == true }.map(\.0)), permissions: Set(session, isShared: isShared),
			store: parameters?.store, maximumTextBytes: parameters?.textLength, maximumLines: parameters?.lineCount, maximumPictures: session.maximumPictureCount,
			historyDuration: parameters?.historyDuration ?? 0, editDuration: parameters?.editDuration ?? 0)
	}
}

extension SessionError {
	init(_ error: any Error) {
		self = switch error {
		case let error as SessionError: error
		case let error as ServerError: .refused(code: error.code?.rawValue, reason: error.reasonOrTitle, retryAfter: error.retryDelay.map(Int.init))
		// Whoever gives up waiting doesn't know the answer either.
		case is LinkError, is CancellationError: .unanswered
		default: .failed(reason: error.reasonOrTitle)
		}
	}
}
