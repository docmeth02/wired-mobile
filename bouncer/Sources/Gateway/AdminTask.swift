import Core
import Foundation

/// What a phone wants to do as somebody who runs a server, see "Admin tasks" in docs/phone.md.
enum AdminTask {
	/// What it takes. There is no default, so that a new task has to say it.
	enum Need {
		/// The phone may do admin tasks. Enough for looking at something.
		case permission
		/// A proof was given as well. For everything that changes something.
		case openLock
	}

	enum List: String {
		case bans, accounts, applications, pages
	}

	case peopleDetails
	case personDetails(Person.ID)
	case kick(Person.ID, reason: String)
	case ban(Person.ID, reason: String)
	case bans
	case liftBan(EntryID)
	case accounts
	case accountGroups([String])
	case account(AccountID)
	/// Without a name for a new one.
	case draftAccount(AccountID.Kind, name: String?, AccountChanges)
	case createAccount(AccountID, AccountChanges)
	case changeAccount(AccountID, AccountChanges)
	case deleteAccount(AccountID, withEntries: Bool)
	case applications
	case decideApplication(login: String, isAccepted: Bool)
	case pages
	case deletePage(EntryID)

	var need: Need {
		switch self {
		case .peopleDetails, .personDetails, .bans, .accounts, .accountGroups, .account, .draftAccount, .applications, .pages: .permission
		case .kick, .ban, .liftBan, .createAccount, .changeAccount, .deleteAccount, .decideApplication, .deletePage: .openLock
		}
	}

	/// The lists that are different afterwards.
	var changedLists: [List] {
		switch self {
		case .ban, .liftBan: [.bans]
		case .createAccount, .changeAccount, .deleteAccount: [.accounts]
		case .decideApplication(_, let isAccepted): isAccepted ? [.applications, .accounts] : [.applications]
		case .deletePage: [.pages]
		case .kick, .peopleDetails, .personDetails, .bans, .accounts, .accountGroups, .account, .draftAccount, .applications, .pages: []
		}
	}
}

extension AdminTask {
	private enum Key: String, CodingKey {
		case person, text, ban, names, kind, name, changes, withEntries, login, isAccepted, page
	}

	/// `nil` if it is no admin task.
	init?(_ name: String, from decoder: any Decoder) throws {
		let body = try decoder.container(keyedBy: Key.self)

		func text(_ key: Key) throws -> String { try Gateway.checked(try body.decode(String.self, forKey: key), limit: Limits.word) }
		func number(_ key: Key) throws -> Int64 { try body.decode(Number.self, forKey: key).value }
		func person() throws -> Person.ID {
			guard let id = Person.ID(try text(.person)) else { throw Problem.unreadable }

			return id
		}
		func kind() throws -> AccountID.Kind { try body.decode(AccountID.Kind.self, forKey: .kind) }
		func account() throws -> AccountID { AccountID(try kind(), try text(.name)) }
		func changes() throws -> AccountChanges { try body.decodeIfPresent(AccountChanges.self, forKey: .changes) ?? AccountChanges() }

		switch name {
		case "peopleDetails": self = .peopleDetails
		case "personDetails": self = .personDetails(try person())
		case "kick": self = .kick(try person(), reason: try text(.text))
		case "ban": self = .ban(try person(), reason: try text(.text))
		case "bans": self = .bans
		case "liftBan": self = .liftBan(try number(.ban))
		case "accounts": self = .accounts
		case "accountGroups":
			let names = try body.decode([String].self, forKey: .names)

			guard names.count <= Limits.accountsAtOnce else { throw Problem.tooMany }

			self = .accountGroups(try names.map { try Gateway.checked($0, limit: Limits.word) })
		case "account": self = .account(try account())
		case "draftAccount": self = .draftAccount(try kind(), name: body.contains(.name) ? try text(.name) : nil, try changes())
		case "createAccount": self = .createAccount(try account(), try changes())
		case "changeAccount": self = .changeAccount(try account(), try changes())
		case "deleteAccount": self = .deleteAccount(try account(), withEntries: try body.decodeIfPresent(Bool.self, forKey: .withEntries) ?? false)
		case "applications": self = .applications
		case "decideApplication": self = .decideApplication(login: try text(.login), isAccepted: try body.decode(Bool.self, forKey: .isAccepted))
		case "pages": self = .pages
		case "deletePage": self = .deletePage(try number(.page))
		default: return nil
		}
	}
}

extension AccountChanges: Decodable {
	private enum Key: String, CodingKey {
		case password, group, privileges, limits, rights
	}

	public init(from decoder: any Decoder) throws {
		let body = try decoder.container(keyedBy: Key.self)

		func text(_ key: Key) throws -> String? { try body.decodeIfPresent(String.self, forKey: key).map { try Gateway.checked($0, limit: Limits.word) } }
		/// Something that this version doesn't know must not get lost without a word.
		func values<Name: RawRepresentable<String> & Hashable, Value: Decodable>(_ key: Key, _ names: Name.Type) throws -> [Name: Value] {
			let values = try body.decodeIfPresent([String: Value].self, forKey: key) ?? [:]

			return Dictionary(uniqueKeysWithValues: try values.map { name, value in
				guard let name = Name(rawValue: name) else { throw Problem.unknown }

				return (name, value)
			})
		}

		self.init(password: try text(.password), group: try text(.group), privileges: try values(.privileges, Privilege.self),
			limits: (try values(.limits, AccountLimit.self) as [AccountLimit: Number]).mapValues { Int($0.value) },
			rights: try body.decodeIfPresent([String: RightSetting].self, forKey: .rights) ?? [:])
	}
}
