import Foundation

public enum SessionEvent: Equatable, Encodable, Sendable {
	case state(ConnectionState)
	/// Something has failed that nobody is waiting for.
	case problem(String)

	/// Everybody who is there, after each login. The user is one of them.
	case people([Person])
	case joined(Person)
	case left(Person.ID)
	case personChanged(Person)

	/// The present topic of the public chat, or `nil` if there is none.
	case topic(ChatTopic?)
	/// Lines that are new for this side: just said, or stored by the server while nobody was connected. Changes of the topic are
	/// not among them.
	case said([Entry])
	/// The line with this number, which `said` tells next, was said after the login. Only comes if the list of what was stored before is not
	/// there yet, as nobody could tell then what is new.
	case firstLine(EntryID)
	/// These lines are different now, or only keep the place of something that was deleted.
	case edited([Entry])
	/// These lines are gone. This and `edited` only come for lines that `said` has told, or for older ones that a client has.
	case removed([EntryID])
	/// How many lines of the public chat the user has not read with any client, and the first of them if it is known.
	case unread(count: Int, first: EntryID?)

	/// Also what is said and happens in private chats.
	case message(PrivateMessage)
	/// The user has read everything that has come so far in this conversation or private chat, in the window of a client. Also comes again
	/// when nothing was unread, and for conversations of which nothing was told.
	case messagesRead(UUID)

	/// All invitations that have no answer yet, after each change. One also goes when the person does. Servers don't tell when the chat
	/// has ended. Without a connection, there are none.
	case invitations([Invitation])
	/// A new private chat, or who is in it now. All of them end with the connection, which is not told for each.
	case chat(PrivateChat)
	case chatLeft(PrivateChat.ID)

	/// All boards, after each change of one of them.
	case boards([Board])
	/// Somebody else has written on a board.
	case posted(PostNotice)
	/// Somebody wants an account with this login. Only for those who decide about it.
	case applied(String)
}

public enum ConnectionState: Equatable, Encodable, Sendable {
	case connecting
	/// Comes again when the server says something else about itself.
	case connected(ServerDescription)
	/// It connects again by itself at this time at the latest. Without one, only `connect()` tries again, as the user of a client can
	/// choose that.
	case lost(reason: String, nextTry: Date?)
	/// The server doesn't let the user in. Only `connect()` tries again. If it has another certificate than before, `fingerprint` is
	/// that of the new one, for `acceptCertificate`.
	case refused(reason: String, fingerprint: String? = nil)
	/// Somebody has kicked or banned the user. Only `connect()` tries again.
	case kicked(reason: String)
}

public struct ServerDescription: Equatable, Encodable, Sendable {
	/// What the server can do beyond Wired 1.1.
	public enum Feature: String, Encodable, Sendable {
		case history, changes, reactions, styles, boards, pictures
	}

	public var name: String
	public var about: String
	public var protocolVersion: String
	/// Which person the user is.
	public var user: Person.ID
	public var features: Set<Feature>
	/// What the user can do for others.
	public var permissions: Set<Permission>
	/// The numbers of entries mean something else when this has changed.
	public var store: String?
	/// The most bytes of a text and lines of what is said at once, if the server tells it.
	public var maximumTextBytes: Int?
	public var maximumLines: Int?
	/// The most pictures at once.
	public var maximumPictures: Int
	/// For how many seconds the public chat is stored, and own lines can be edited.
	public var historyDuration: Int
	public var editDuration: Int

	public init(name: String, about: String, protocolVersion: String, user: Person.ID, features: Set<Feature>, permissions: Set<Permission>, store: String?,
		maximumTextBytes: Int?, maximumLines: Int?, maximumPictures: Int, historyDuration: Int, editDuration: Int) {
		(self.name, self.about, self.protocolVersion, self.user) = (name, about, protocolVersion, user)
		(self.features, self.permissions, self.store) = (features, permissions, store)
		(self.maximumTextBytes, self.maximumLines, self.maximumPictures) = (maximumTextBytes, maximumLines, maximumPictures)
		(self.historyDuration, self.editDuration) = (historyDuration, editDuration)
	}
}
