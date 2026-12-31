import Core
import Foundation

/// A list under its name.
private struct ListBody<Element: Encodable>: Encodable {
	private struct Key: CodingKey {
		var stringValue: String
		var intValue: Int? { nil }

		init(_ name: String) { stringValue = name }
		init?(stringValue: String) { self.init(stringValue) }
		init?(intValue: Int) { nil }
	}

	let name: String
	var elements: [Element]
	/// Whether there are more.
	var isCut = false

	/// The first of them, as many as fit into a message.
	init(_ name: String, _ all: [Element], limit: Int = Limits.adminList) throws {
		(self.name, elements, isCut) = (name, Array(all.prefix(limit)), all.count > limit)

		while elements.count > 1, try Coding.encode(self).count > Limits.message - Coding.overhead {
			elements.removeLast(elements.count / 2)
			isCut = true
		}
	}

	func encode(to encoder: any Encoder) throws {
		var body = encoder.container(keyedBy: Key.self)

		try body.encode(elements, forKey: Key(name))
		try body.encodeIfPresent(isCut ? true : nil, forKey: Key("isCut"))
	}
}

private struct PersonDetailsBody: Encodable {
	var person: String
	var client: String
	var onlineSince: Date?
	var activeSince: Date?
	var address: String?
	var host: String?

	init(_ details: PersonDetails) {
		(person, client) = (details.person.text, details.client.clipped(to: Limits.name))
		(onlineSince, activeSince) = (details.onlineSince, details.activeSince)
		(address, host) = (details.address?.clipped(to: Limits.address), details.host?.clipped(to: Limits.address))
	}
}

private struct PageBody: Encodable {
	var id: EntryID
	var date: Date
	var nick: String
	var login: String
	var isMember: Bool?
	var text: String
	var icon: String?
	var conversation: String?
}

private struct AccountNames: Encodable {
	var users: [String]
	var groups: [String]
	var isCut: Bool?
}

private struct AccountGroups: Encodable {
	var groups: [String: String]
}

private struct AccountBody: Encodable {
	var account: Account
	var obstacle: String?
	/// Those that are the obstacle.
	var rights: [String]?
}

private struct BanResult: Encodable {
	var isBanned: Bool?
}

/// Does the admin tasks.
extension Gateway {
	/// The only way to them, so that none is done without the permission and the proof that it needs.
	func answer(to task: AdminTask, on server: UUID, for device: Device.ID) async throws -> any Encodable {
		try demand(task.need, of: device)

		let answer = try await perform(task, in: try session(of: server), on: server)

		task.changedLists.forEach { post(.listChanged($0), of: server) }

		return answer
	}

	private func perform(_ task: AdminTask, in session: any ServerSession, on server: UUID) async throws -> any Encodable {
		switch task {
		case .peopleDetails: return try ListBody("people", try await session.peopleDetails().map(PersonDetailsBody.init), limit: Limits.people)
		case .personDetails(let person): return PersonDetailsBody(try await session.details(of: person))
		case .kick(let person, let reason): try await session.kick(person, reason: reason)
		case .ban(let person, let reason): return BanResult(isBanned: try await session.ban(person, reason: reason))
		case .bans: return try ListBody("bans", try await session.bans().map(\.clipped))
		case .liftBan(let ban): try await session.liftBan(ban)
		case .accounts: return Self.names(of: try await session.accounts())
		case .accountGroups(let users): return AccountGroups(groups: try await session.groups(of: users))
		case .account(let id): return AccountBody(account: try await session.account(id))
		case .draftAccount(let kind, let name, let changes):
			let (account, obstacle) = try await session.draft(of: AccountID(kind, name ?? ""), isNew: name == nil, with: changes)

			return AccountBody(account, obstacle)
		case .createAccount(let id, let changes): try await session.createAccount(id, with: changes)
		case .changeAccount(let id, let changes):
			try await session.changeAccount(id, with: changes)

			if id.kind == .user, let password = changes.password { try adoptPassword(password, of: id.name, on: server) }
		case .deleteAccount(let id, let withEntries): try await session.deleteAccount(id, withEntries: withEntries)
		case .applications:
			let applications = try await session.applications()

			notices.read(upTo: nil) { $0 == .applications(server) }

			return try ListBody("applications", applications.map(\.clipped))
		case .decideApplication(let login, let isAccepted): try await session.decide(on: login, isAccepted: isAccepted)
		case .pages:
			let pages = try await session.pages(), index = try index(of: server)

			return try ListBody("pages", pages.map { servers[index].state.body(of: $0) })
		case .deletePage(let page): try await session.deletePage(page)
		}

		return Nothing()
	}

	private static func names(of accounts: [AccountID]) -> AccountNames {
		// One that is cut would be another one.
		let usable = accounts.filter { $0.name.clipped(to: Limits.accountName) == $0.name }
		let shown = usable.prefix(Limits.adminList)

		func names(_ kind: AccountID.Kind) -> [String] { shown.filter { $0.kind == kind }.map(\.name) }

		return AccountNames(users: names(.user), groups: names(.group), isCut: shown.count < accounts.count ? true : nil)
	}

	/// The user has changed the own password. The next connection needs the new one. A client has heard of it by its session.
	private func adoptPassword(_ password: String, of login: String, on server: UUID) throws {
		if owner == nil, servers[try index(of: server)].account.login == login { try change(server) { $0.password = password } }
	}

	/// Somebody wants an account.
	func noteApplication(of login: String, on server: UUID) {
		post(.listChanged(.applications), of: server)
		notify(.applications(server), number: nil, by: login)
	}
}

private extension AccountBody {
	init(_ account: Account, _ obstacle: AccountObstacle?) {
		self.account = account

		switch obstacle {
		case nil: break
		case .privileges: self.obstacle = "privileges"
		case .rights(let rights): (self.obstacle, self.rights) = ("rights", rights)
		case .limits: self.obstacle = "limits"
		case .group: self.obstacle = "group"
		}
	}
}

private extension Ban {
	var clipped: Ban {
		Ban(id: id, date: date, end: end, nick: nick.clipped(to: Limits.word), login: login.clipped(to: Limits.word), isMember: isMember,
			byNick: byNick.clipped(to: Limits.word), byLogin: byLogin.clipped(to: Limits.word), reason: reason.clipped(to: Limits.word),
			address: address.clipped(to: Limits.address))
	}
}

private extension Application {
	/// Its login names it in the answer, so it stays as it is.
	var clipped: Application {
		Application(login: login, date: date, text: text.clipped(to: Limits.about), address: address?.clipped(to: Limits.address))
	}
}

private extension ServerState {
	mutating func body(of page: SysopPage) -> PageBody {
		PageBody(id: page.id, date: page.date, nick: page.nick.clipped(to: Limits.word), login: page.login.clipped(to: Limits.word), isMember: page.isMember,
			text: page.text.clipped(to: Limits.about), icon: icon(ofLogin: page.login, nick: page.nick, isMember: page.isMember),
			conversation: memberConversation(login: page.login, isMember: page.isMember))
	}
}
