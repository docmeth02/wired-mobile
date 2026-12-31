import Foundation

/// What those who run a server do there. Each part of it is only possible with the `Permission` for it, otherwise it throws `notPossible`.
public protocol ServerAdministration: Sendable {
	// MARK: People

	func peopleDetails() async throws(SessionError) -> [PersonDetails]
	/// Also with the address, and on servers for 1.1. The server takes the user for active then.
	func details(of person: Person.ID) async throws(SessionError) -> PersonDetails
	func kick(_ person: Person.ID, reason: String) async throws(SessionError)
	/// Returns whether they are banned, if the server says it. It only disconnects somebody with the address of the user.
	func ban(_ person: Person.ID, reason: String) async throws(SessionError) -> Bool?
	/// Those that have not ended, the latest first.
	func bans() async throws(SessionError) -> [Ban]
	/// This, `decide` and `deletePage` are done as well if somebody else was faster.
	func liftBan(_ ban: EntryID) async throws(SessionError)

	// MARK: Accounts

	/// All of them, by name.
	func accounts() async throws(SessionError) -> [AccountID]
	/// The group of each user, or an empty text for none. Those who are gone are missing.
	func groups(of users: [String]) async throws(SessionError) -> [String: String]
	func account(_ id: AccountID) async throws(SessionError) -> Account
	/// How an account would be with these changes, and why the server would refuse it. A new one has no name yet.
	func draft(of account: AccountID, isNew: Bool, with changes: AccountChanges) async throws(SessionError) -> (account: Account, obstacle: AccountObstacle?)
	func createAccount(_ id: AccountID, with changes: AccountChanges) async throws(SessionError)
	/// Everything that the changes don't name stays as the server has it.
	func changeAccount(_ id: AccountID, with changes: AccountChanges) async throws(SessionError)
	/// Also what a user has written, if that is wanted.
	func deleteAccount(_ id: AccountID, withEntries: Bool) async throws(SessionError)

	// MARK: Applications and pages

	/// The first one has waited longest.
	func applications() async throws(SessionError) -> [Application]
	func decide(on login: String, isAccepted: Bool) async throws(SessionError)
	/// The latest first.
	func pages() async throws(SessionError) -> [SysopPage]
	func deletePage(_ page: EntryID) async throws(SessionError)
}

/// What the user can do for others on a server, by the privileges, the rights and what the server knows.
public enum Permission: String, Encodable, Sendable {
	case peopleDetails, personDetails, kick, ban
	/// Seeing and lifting them.
	case bans
	/// Seeing and changing them.
	case accounts
	case createAccount, deleteAccount
	/// Deleting what a user has written together with the account.
	case deleteEntries
	case applications, pages
}

/// What somebody who is there is doing.
public struct PersonDetails: Equatable, Encodable, Sendable {
	public var person: Person.ID
	public var client: String
	public var onlineSince: Date?
	public var activeSince: Date?
	public var address: String?
	public var host: String?

	public init(person: Person.ID, client: String, onlineSince: Date?, activeSince: Date?, address: String? = nil, host: String? = nil) {
		(self.person, self.client, self.onlineSince, self.activeSince) = (person, client, onlineSince, activeSince)
		(self.address, self.host) = (address, host)
	}
}

public struct Ban: Equatable, Encodable, Sendable {
	public var id: EntryID
	public var date: Date
	public var end: Date
	/// Who was banned. All of this and the rest is empty if the server doesn't tell it.
	public var nick: String
	public var login: String
	public var isMember: Bool?
	public var byNick: String
	public var byLogin: String
	public var reason: String
	/// Or a network.
	public var address: String

	public init(id: EntryID, date: Date, end: Date, nick: String, login: String, isMember: Bool?, byNick: String, byLogin: String, reason: String, address: String) {
		(self.id, self.date, self.end, self.nick, self.login, self.isMember) = (id, date, end, nick, login, isMember)
		(self.byNick, self.byLogin, self.reason, self.address) = (byNick, byLogin, reason, address)
	}
}

/// Somebody who wants an account.
public struct Application: Equatable, Encodable, Sendable {
	public var login: String
	public var date: Date
	public var text: String
	public var address: String?

	public init(login: String, date: Date, text: String, address: String?) {
		(self.login, self.date, self.text, self.address) = (login, date, text, address)
	}
}

/// A page that waits for an answer.
public struct SysopPage: Equatable, Encodable, Sendable {
	public var id: EntryID
	public var date: Date
	public var nick: String
	public var login: String
	public var isMember: Bool?
	public var text: String

	public init(id: EntryID, date: Date, nick: String, login: String, isMember: Bool?, text: String) {
		(self.id, self.date, self.nick, self.login, self.isMember, self.text) = (id, date, nick, login, isMember, text)
	}
}

// MARK: - Accounts

public struct AccountID: Hashable, Encodable, Sendable {
	public enum Kind: String, Codable, Sendable {
		case user, group
	}

	public var kind: Kind
	public var name: String

	public init(_ kind: Kind, _ name: String) {
		(self.kind, self.name) = (kind, name)
	}
}

/// The privileges of Wired 1.1. The limits are apart from them.
public enum Privilege: String, CaseIterable, Sendable {
	case getUserInfo, broadcast, postNews, clearNews, setTopic
	case download, upload, uploadAnywhere, createFolders, alterFiles, deleteFiles, viewDropBoxes
	case createAccounts, editAccounts, deleteAccounts, elevatePrivileges, kickUsers, banUsers, cannotBeKicked
}

public enum AccountLimit: String, CaseIterable, Sendable {
	/// In KB per second.
	case downloadSpeed, uploadSpeed
	/// At the same time.
	case downloads, uploads
}

/// What an account says about a right of Wired 1.2.
public enum RightSetting: String, Codable, Sendable {
	/// It follows the privileges.
	case automatic
	case given, denied
}

public struct Account: Equatable, Encodable, Sendable {
	public struct Right: Equatable, Encodable, Sendable {
		public var setting: RightSetting
		/// What `automatic` means for this account.
		public var automatic: Bool

		public init(setting: RightSetting, automatic: Bool) {
			(self.setting, self.automatic) = (setting, automatic)
		}
	}

	/// What the user who asks can give to others.
	public struct Gifts: Equatable, Encodable, Sendable {
		public var privileges: [String]
		public var rights: [String]
		public var limits: Bool

		public init(privileges: [String], rights: [String], limits: Bool) {
			(self.privileges, self.rights, self.limits) = (privileges, rights, limits)
		}
	}

	public var kind: AccountID.Kind
	public var name: String
	/// Empty for none. With one, only its privileges, limits and rights count.
	public var group: String
	public var hasPassword: Bool
	/// Whose invitation has led to this account.
	public var inviter: String?
	/// By the names of `Privilege`, `AccountLimit` and the protocol. A limit of 0 is none.
	public var privileges: [String: Bool]
	public var limits: [String: Int]
	/// Those that the server knows, or `nil` if it knows none.
	public var rights: [String: Right]?
	public var mayGive: Gifts

	public init(kind: AccountID.Kind, name: String, group: String, hasPassword: Bool, inviter: String?, privileges: [String: Bool], limits: [String: Int],
		rights: [String: Right]?, mayGive: Gifts) {
		(self.kind, self.name, self.group, self.hasPassword, self.inviter) = (kind, name, group, hasPassword, inviter)
		(self.privileges, self.limits, self.rights, self.mayGive) = (privileges, limits, rights, mayGive)
	}
}

/// Only what shall be different.
public struct AccountChanges: Equatable, Sendable {
	/// An empty one removes it.
	public var password: String?
	public var group: String?
	public var privileges: [Privilege: Bool]
	public var limits: [AccountLimit: Int]
	/// By their names in the protocol.
	public var rights: [String: RightSetting]

	public init(password: String? = nil, group: String? = nil, privileges: [Privilege: Bool] = [:], limits: [AccountLimit: Int] = [:],
		rights: [String: RightSetting] = [:]) {
		(self.password, self.group, self.privileges, self.limits, self.rights) = (password, group, privileges, limits, rights)
	}
}

/// What an account has that the user who changes it doesn't have, so that the server would refuse it.
public enum AccountObstacle: Equatable, Sendable {
	case privileges
	case rights([String])
	case limits
	/// Its group has more.
	case group
}
