import Core
import Foundation

@testable import WiredCore

/// What those who run a server do there, see `ServerAdministration`.
extension SessionAdapter {
	/// No list has more, whatever a server says. One more than phones get, so that they learn of it.
	private static let maximumCount = 10_001

	private func need(_ permission: Permission) throws(SessionError) {
		try need(Set<Permission>(try current(), isShared: isShared).contains(permission))
	}

	// MARK: People

	public func peopleDetails() async throws(SessionError) -> [PersonDetails] {
		let source = source
		var activities: [UserActivity] = []

		try need(.peopleDetails)
		try await perform(.monitor) { message in
			if case .activity(let activity) = message, activities.count < Self.maximumCount { activities.append(activity) }
		}

		let session = try current(since: source)

		// The others have just come or gone.
		return activities.filter { session.person($0.id) != nil }.compactMap { activity in
			source.connection.map {
				PersonDetails(person: .init(connection: $0, number: activity.id), client: activity.clientVersion, onlineSince: session.date(activity.loginDate),
					activeSince: session.date(activity.activeDate))
			}
		}
	}

	/// The core only knows one person at a time whom it asks about, and a window shows this one. So it is only possible without a window.
	public func details(of id: Core.Person.ID) async throws(SessionError) -> PersonDetails {
		try need(.personDetails)

		let work = Task { [inspection] in
			_ = await inspection?.result

			return try await inspect(id)
		}

		inspection = work

		do {
			return try await work.value
		} catch {
			throw SessionError(error)
		}
	}

	private func inspect(_ id: Core.Person.ID) async throws(SessionError) -> PersonDetails {
		let session = try current()

		guard let person = person(id, in: session) else { throw .personIsGone }

		session.inspect(person)

		defer { session.inspect(nil) }

		// The answer comes before this one.
		try await perform(.ping)

		guard let info = session.inspectedInfo else { throw .personIsGone }

		return PersonDetails(person: id, client: info.clientVersion, onlineSince: session.date(info.loginDate), activeSince: session.date(info.idleDate),
			address: info.address, host: info.host)
	}

	public func kick(_ person: Core.Person.ID, reason: String) async throws(SessionError) {
		try need(.kick)
		try await perform(.kick(removable(person), reason: reason))
	}

	public func ban(_ person: Core.Person.ID, reason: String) async throws(SessionError) -> Bool? {
		var isBanned: Bool?

		try need(.ban)
		try await perform(.ban(removable(person), reason: reason)) { message in
			if case .commandEnded(_, nil, _, _, _, _, let summary) = message { isBanned = summary?.isBanned }
		}

		return isBanned
	}

	/// The number could belong to somebody else later, so it is only sent as long as they are there.
	private func removable(_ id: Core.Person.ID) throws(SessionError) -> UserID {
		let session = try current()

		guard let person = person(id, in: session) else { throw .personIsGone }

		try need(!session.isOwn(person))

		return person.id
	}

	public func bans() async throws(SessionError) -> [Core.Ban] {
		var bans: [WiredCore.Ban] = []

		try need(.bans)
		try await perform(.bans) { message in
			if case .ban(let ban) = message {
				// The latest come last.
				bans.append(ban)
				bans.removeFirst(max(bans.count - Self.maximumCount, 0))
			}
		}

		let session = try current()

		return bans.reversed().map { ban in
			Core.Ban(id: ban.id, date: session.date(ban.date), end: session.date(ban.end), nick: ban.nick, login: ban.login, isMember: ban.isMember,
				byNick: ban.bannedByNick, byLogin: ban.bannedByLogin, reason: ban.reason, address: ban.address)
		}
	}

	public func liftBan(_ ban: EntryID) async throws(SessionError) {
		try need(.bans)
		try await perform(.liftBan(ban), ignoring: .notFound)
	}

	// MARK: Accounts

	public func accounts() async throws(SessionError) -> [Core.AccountID] {
		var accounts: Set<Core.AccountID> = []

		try need(.accounts)

		for command in [Command.users, .groups] {
			try await perform(command) { message in
				guard accounts.count < Self.maximumCount else { return }

				switch message {
				case .userAccountName(let name) where !name.isEmpty: accounts.insert(.init(.user, name))
				case .groupAccountName(let name) where !name.isEmpty: accounts.insert(.init(.group, name))
				default: break
				}
			}
		}

		return accounts.sorted(using: KeyPathComparator(\.name, comparator: .localizedStandard))
	}

	public func groups(of users: [String]) async throws(SessionError) -> [String: String] {
		let session = try current()
		var groups: [String: String] = [:]

		try need(.accounts)
		try await limited { _ in
			try await session.perform(users.map(Command.readUser), ignoring: .accountNotFound) { message in
				if case .userAccount(let user) = message { groups[user.name] = user.group }
			}
		}

		return groups
	}

	public func account(_ id: Core.AccountID) async throws(SessionError) -> Core.Account {
		try need(.accounts)

		let changes = AccountChanges(), editor = try await editor(of: id, isNew: false, with: changes)

		return Core.Account(try result(of: editor, with: changes), in: editor, with: try current().power)
	}

	public func draft(of id: Core.AccountID, isNew: Bool, with changes: AccountChanges) async throws(SessionError) -> (account: Core.Account, obstacle: AccountObstacle?) {
		try need(isNew ? .createAccount : .accounts)

		let editor = try await editor(of: id, isNew: isNew, with: changes)

		if editor.hasGroup {
			do {
				editor.setGroup(try await stored(.init(.group, editor.group)))
			} catch .refused {
				// Whoever creates accounts can't always read them. Then only the server knows whether the group has too much.
			}
		}

		let session = try current()
		let obstacle = editor.obstacle(with: session.power, hasMemberOnline: session.hasMemberOnline(as: editor.id))

		return (Core.Account(try result(of: editor, with: changes), in: editor, with: session.power), obstacle.map(AccountObstacle.init))
	}

	public func createAccount(_ id: Core.AccountID, with changes: AccountChanges) async throws(SessionError) {
		try need(.createAccount)

		let editor = try await editor(of: id, isNew: true, with: changes)

		guard editor.isValid else { throw .failed(reason: "An account can't have this name.") }

		let account = try result(of: editor, with: changes)

		try await perform(id.kind == .user ? .createUser(account.user, rights: editor.rightChanges) : .createGroup(account.asGroup, rights: editor.rightChanges))
	}

	/// The protocol only knows the whole account. It is read just before, so that nothing gets lost that somebody else has changed.
	public func changeAccount(_ id: Core.AccountID, with changes: AccountChanges) async throws(SessionError) {
		try need(.accounts)

		let editor = try await editor(of: id, isNew: false, with: changes)
		let account = try result(of: editor, with: changes)

		try await perform(id.kind == .user ? .editUser(account.user, rights: editor.rightChanges) : .editGroup(account.asGroup, rights: editor.rightChanges))

		if id.kind == .user, let password = changes.password {
			// The next login needs it.
			if id.name == session?.credentials.login { session?.adoptPassword(password) }

			// A client has it in its bookmarks as well.
			session?.didChangePassword(id.name, password)
		}
	}

	public func deleteAccount(_ id: Core.AccountID, withEntries: Bool) async throws(SessionError) {
		try need(.deleteAccount)

		if withEntries { try need(.deleteEntries) }

		try await perform(id.kind == .user ? .deleteUser(id.name, withEntries: withEntries) : .deleteGroup(id.name))
	}

	private func stored(_ id: Core.AccountID) async throws(SessionError) -> WiredCore.Account {
		let wanted = WiredCore.AccountID(id)
		var account: WiredCore.Account?

		try await perform(id.kind == .user ? .readUser(id.name) : .readGroup(id.name)) { message in
			switch message {
			case .userAccount(let user) where user.name == id.name: account = WiredCore.Account(user)
			case .groupAccount(let group) where group.name == id.name: account = WiredCore.Account(group)
			default: break
			}
		}

		guard let account, account.id == wanted else { throw .failed(reason: "The server has not sent the account.") }

		return account
	}

	private func editor(of id: Core.AccountID, isNew: Bool, with changes: AccountChanges) async throws(SessionError) -> AccountEditor {
		let editor = isNew ? AccountEditor(createdWith: try current().power) : AccountEditor(try await stored(id))
		let power = try current().power

		editor.id = WiredCore.AccountID(id)
		// A group has neither.
		try need(id.kind == .user || changes.password == nil && changes.group == nil)

		if let password = changes.password { editor.passwordChange = password.isEmpty ? .removed : .new(password) }
		if let group = changes.group { editor.group = group }
		if let speed = changes.limits[.downloadSpeed] { editor.downloadLimit = speed == 0 ? "" : String(speed) }
		if let speed = changes.limits[.uploadSpeed] { editor.uploadLimit = speed == 0 ? "" : String(speed) }

		for (privilege, value) in changes.privileges { editor.set(privilege.path, to: value) }

		for (name, setting) in changes.rights {
			guard let right = Right(rawValue: name), editor.hasRights, power.knownRights.contains(right) else { throw .notPossible }

			editor.set(right, to: .init(setting))
		}

		return editor
	}

	/// The editor knows no numbers of transfers.
	private func result(of editor: AccountEditor, with changes: AccountChanges) throws(SessionError) -> WiredCore.Account {
		let wrongLimit = SessionError.failed(reason: "A limit is not possible.")

		guard var account = editor.result else { throw wrongLimit }

		for (limit, path) in [(AccountLimit.downloads, \Privileges.downloadLimit), (.uploads, \.uploadLimit)] {
			guard let count = changes.limits[limit] else { continue }
			guard let count = UInt32(exactly: count) else { throw wrongLimit }

			account.privileges[keyPath: path] = count
		}

		return account
	}

	// MARK: Applications and pages

	public func applications() async throws(SessionError) -> [Application] {
		var applications: [AccountApplication] = []

		try need(.applications)
		try await perform(.applications) { message in
			if case .application(let application) = message, applications.count < Self.maximumCount { applications.append(application) }
		}

		let session = try current()

		return applications.map { Application(login: $0.login, date: session.date($0.date), text: $0.text, address: $0.address) }
	}

	public func decide(on login: String, isAccepted: Bool) async throws(SessionError) {
		try need(.applications)
		try await perform(.decide(login: login, isApproved: isAccepted), ignoring: .notFound)
	}

	public func pages() async throws(SessionError) -> [SysopPage] {
		var pages: [StoredPage] = []

		try need(.pages)
		try await perform(.pages) { message in
			if case .storedPage(let page) = message {
				pages.append(page)
				pages.removeFirst(max(pages.count - Self.maximumCount, 0))
			}
		}

		let session = try current()

		return pages.sorted { $0.id > $1.id }.map { page in
			SysopPage(id: page.id, date: session.date(page.date), nick: page.nick, login: page.login, isMember: page.isMember, text: page.text)
		}
	}

	public func deletePage(_ page: EntryID) async throws(SessionError) {
		try need(.pages)
		try await perform(.deletePage(page), ignoring: .notFound)
	}
}

extension Set<Permission> {
	/// `isShared` tells whether a window shows the session as well.
	@MainActor
	init(_ session: Session, isShared: Bool) {
		let own = session.privileges
		let possible: [(Permission, Bool)] = [
			(.peopleDetails, session.hasMonitor && own.getUserInfo), (.personDetails, own.getUserInfo && !isShared), (.kick, own.kickUsers), (.ban, own.banUsers),
			(.bans, session.hasMonitor && own.banUsers), (.accounts, own.editAccounts), (.createAccount, own.createAccounts),
			(.deleteAccount, own.deleteAccounts), (.deleteEntries, own.deleteAccounts && session.canDeleteAuthors),
			(.applications, session.canDecideApplications), (.pages, session.canAnswerPages),
		]

		self.init(possible.filter(\.1).map(\.0))
	}
}

private extension Session {
	/// By the clock of this side.
	func date(_ date: Date) -> Date { date - serverTimeOffset }
	func date(_ date: Date?) -> Date? { date.map(self.date) }
}

private extension WiredCore.AccountID {
	init(_ id: Core.AccountID) {
		self.init(kind: id.kind == .user ? .user : .group, name: id.name)
	}
}

private extension Core.Account {
	@MainActor
	init(_ account: WiredCore.Account, in editor: AccountEditor, with power: Power) {
		let own = account.privileges
		let limits: [(AccountLimit, Int)] = [
			(.downloadSpeed, Int(SpeedLimit.text(own.downloadSpeedLimit)) ?? 0), (.uploadSpeed, Int(SpeedLimit.text(own.uploadSpeedLimit)) ?? 0),
			(.downloads, Int(own.downloadLimit)), (.uploads, Int(own.uploadLimit)),
		]
		let rights = power.knownRights.map { right in
			(right.rawValue, Right(setting: .init(editor.setting(of: right)), automatic: editor.derivedValue(of: right, with: power)))
		}

		self.init(kind: account.id.kind == .user ? .user : .group, name: account.id.name, group: account.group, hasPassword: !account.password.string.isEmpty,
			inviter: account.inviter,
			privileges: Dictionary(uniqueKeysWithValues: Privilege.allCases.map { ($0.rawValue, own[keyPath: $0.path]) }),
			limits: Dictionary(uniqueKeysWithValues: limits.map { ($0.rawValue, $1) }),
			rights: editor.hasRights ? Dictionary(uniqueKeysWithValues: rights) : nil,
			mayGive: Gifts(privileges: Privilege.allCases.filter { power.privileges.elevatePrivileges || power.privileges[keyPath: $0.path] }.map(\.rawValue),
				rights: editor.hasRights ? power.knownRights.filter(power.canGive).map(\.rawValue) : [], limits: power.privileges.elevatePrivileges))
	}
}

private extension AccountObstacle {
	init(_ obstacle: AccountEditor.Obstacle) {
		self = switch obstacle {
		case .privileges: .privileges
		case .rights(let rights): .rights(rights.map(\.rawValue))
		case .limits: .limits
		case .group: .group
		}
	}
}

private extension Core.RightSetting {
	init(_ setting: WiredCore.RightSetting) {
		self = switch setting {
		case .derived: .automatic
		case .given: .given
		case .denied: .denied
		}
	}
}

private extension WiredCore.RightSetting {
	init(_ setting: Core.RightSetting) {
		self = switch setting {
		case .automatic: .derived
		case .given: .given
		case .denied: .denied
		}
	}
}

private extension Privilege {
	var path: WritableKeyPath<Privileges, Bool> {
		switch self {
		case .getUserInfo: \.getUserInfo
		case .broadcast: \.broadcast
		case .postNews: \.postNews
		case .clearNews: \.clearNews
		case .setTopic: \.setTopic
		case .download: \.download
		case .upload: \.upload
		case .uploadAnywhere: \.uploadAnywhere
		case .createFolders: \.createFolders
		case .alterFiles: \.alterFiles
		case .deleteFiles: \.deleteFiles
		case .viewDropBoxes: \.viewDropBoxes
		case .createAccounts: \.createAccounts
		case .editAccounts: \.editAccounts
		case .deleteAccounts: \.deleteAccounts
		case .elevatePrivileges: \.elevatePrivileges
		case .kickUsers: \.kickUsers
		case .banUsers: \.banUsers
		case .cannotBeKicked: \.cannotBeKicked
		}
	}
}
