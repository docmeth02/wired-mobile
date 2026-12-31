import Foundation

/// One connection to a Wired server, which the bouncer gets from outside: one of its own in Docker, the open one in a client.
///
/// What happens comes as `events`, also what this side has said. The functions return when the server has done it, and throw when
/// it has not, or when nobody can know.
public protocol ServerSession: ServerAdministration {
	/// Everything in the order in which it happens, for one reader. They end after `close()`.
	var events: AsyncStream<SessionEvent> { get }

	/// Connects at once, in place of waiting for the next try, and also after a kick or a refusal.
	func connect() async
	/// Trusts the new certificate of the server and connects. Only for what the user has seen and accepted: it throws if the server
	/// has not shown exactly this one.
	func acceptCertificate(_ fingerprint: String) async throws(SessionError)
	/// Ends the connection for good. One that belongs to a client stays open.
	func close() async

	// MARK: Chat

	/// Says something in the public chat. An action can't have pictures. Returns its number if the server stores it.
	@discardableResult
	func say(_ text: StyledText, isAction: Bool, answering: EntryID?, pictures: [Picture.ID]) async throws(SessionError) -> EntryID?
	func setTopic(_ text: StyledText) async throws(SessionError)
	/// The stored chat before a number, or its end, in ascending order. This and the other lists have 100 elements at most.
	func history(before: EntryID?, limit: Int) async throws(SessionError) -> Listing<Entry>

	// MARK: Entries of the chat and of boards

	/// Only the first entry of a topic has a title.
	func edit(_ entry: EntryID, text: StyledText, title: String?) async throws(SessionError)
	func delete(_ entry: EntryID, withReplies: Bool) async throws(SessionError)
	func react(with emoji: String, to entry: EntryID, isAdded: Bool) async throws(SessionError)
	/// Everything up to this entry was read. Servers remember it for members, and tell their other clients.
	func markAsRead(_ place: Place, upTo entry: EntryID) async throws(SessionError)

	// MARK: Private messages

	/// To somebody who is there.
	func send(_ text: StyledText, to person: Person.ID, pictures: [Picture.ID]) async throws(SessionError)
	/// Also reaches somebody who has connected again since, if it is certainly the same one.
	func send(_ text: StyledText, toConversation conversation: UUID, pictures: [Picture.ID]) async throws(SessionError)

	/// The user has read all of a conversation or private chat elsewhere, for the window of a client.
	func markAsRead(conversation: UUID) async

	// MARK: Private chats

	/// Begins one and invites these people. Those who are gone are left out, unless all of them are. Returns when the user is in it.
	func beginChat(with people: [Person.ID]) async throws(SessionError) -> PrivateChat.ID
	/// Goes on with the others if one can't be invited, and then throws why.
	func invite(_ people: [Person.ID], to chat: PrivateChat.ID) async throws(SessionError)
	/// Returns when the user is in the chat, which has the `id` of the invitation.
	func join(_ invitation: Invitation.ID) async throws(SessionError)
	func decline(_ invitation: Invitation.ID) async throws(SessionError)
	/// An action can't have pictures. Servers send it back as a `message`, and those for 1.1 one for each line.
	func say(_ text: StyledText, in chat: PrivateChat.ID, isAction: Bool, pictures: [Picture.ID]) async throws(SessionError)
	func leave(_ chat: PrivateChat.ID) async throws(SessionError)

	// MARK: Boards

	/// The topics of a board, the one with the latest entry first.
	func topics(on board: EntryID, before: EntryID?, limit: Int) async throws(SessionError) -> Listing<BoardTopic>
	/// The replies in a topic in ascending order, without the entry that began it.
	func replies(to topic: EntryID, before: EntryID?, limit: Int) async throws(SessionError) -> Listing<Entry>
	@discardableResult
	func beginTopic(_ title: String, text: StyledText, on board: EntryID, pictures: [Picture.ID]) async throws(SessionError) -> EntryID?
	@discardableResult
	func reply(_ text: StyledText, to topic: EntryID, answering: EntryID?, pictures: [Picture.ID]) async throws(SessionError) -> EntryID?

	// MARK: Pictures

	/// Brings a picture to the server, small enough for it and without what it says about the place, the time and the camera. The
	/// server forgets it after some minutes if nothing uses it.
	func upload(_ picture: Data) async throws(SessionError) -> Picture
	func content(of picture: Picture) async throws(SessionError) -> Data
	/// The small picture of somebody who is there, as PNG.
	func icon(_ icon: String) async throws(SessionError) -> Data
	/// The picture in the profile of a member, who doesn't have to be there, as PNG, or `nil` if there is none.
	func profilePicture(of login: String) async throws(SessionError) -> Data?

	// MARK: Profile

	/// This and the status also count for the next connections. For all three, a client decides itself what comes of it.
	func setNick(_ nick: String) async
	func setStatus(_ status: String) async
	/// That of the user in the list of people, as PNG or JPEG. It also counts for the next connections, and `nil` removes it.
	func setPicture(_ picture: Data?) async
}

public enum SessionError: Error, Equatable {
	/// Nothing was sent.
	case notConnected
	/// The connection has ended before the answer, or there was none for a minute, so nobody knows whether the server has done it.
	case unanswered
	/// The server is too old for this, or doesn't let the user do it now.
	case notPossible
	/// The person has left.
	case personIsGone
	/// The error of the server with its number in the protocol, and after how many seconds it may be tried again.
	case refused(code: Int?, reason: String, retryAfter: Int?)
	case failed(reason: String)
}

/// A part of a longer list.
public struct Listing<Element: Sendable>: Sendable {
	public var elements: [Element]
	/// What the next part comes before, or `nil` if there is nothing older.
	public var older: EntryID?

	public init(_ elements: [Element], older: EntryID?) {
		(self.elements, self.older) = (elements, older)
	}
}

extension Listing: Encodable where Element: Encodable {}
