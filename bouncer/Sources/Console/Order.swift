import Core
import Foundation

/// A line that somebody has typed.
struct Order {
	enum Mistake: Error {
		case unknownOrder, unknownPerson, missingWord
	}

	private let words: [String]
	private let line: String
	private let people: People

	init(_ line: String, people: People) {
		self.line = line
		self.people = people
		words = line.split(separator: " ").map(String.init)
	}

	private func word(_ index: Int) throws -> String {
		guard words.indices.contains(index) else { throw Mistake.missingWord }

		return words[index]
	}

	private func number(_ index: Int) throws -> EntryID {
		guard let number = EntryID(try word(index)) else { throw Mistake.missingWord }

		return number
	}

	private func id(_ index: Int) throws -> UUID {
		guard let id = UUID(uuidString: try word(index)) else { throw Mistake.missingWord }

		return id
	}

	/// Those whose names are the words from this one on.
	private func people(from index: Int) async throws -> [Person.ID] {
		var ids: [Person.ID] = []

		for nick in words.dropFirst(index) {
			guard let person = await people.id(of: nick) else { throw Mistake.unknownPerson }

			ids.append(person)
		}

		return ids
	}

	private func person(_ index: Int) async throws -> Person.ID {
		guard let person = await people.id(of: try word(index)) else { throw Mistake.unknownPerson }

		return person
	}

	/// "user alex" or "group crew" after the order.
	private func account() throws -> AccountID {
		guard let kind = AccountID.Kind(rawValue: try word(1)) else { throw Mistake.missingWord }

		return AccountID(kind, try word(2))
	}

	/// Such as "password=secret group=crew kickUsers=yes downloads=3 invite=given".
	private func changes(from index: Int) throws -> AccountChanges {
		var changes = AccountChanges()

		for pair in words.dropFirst(index).map({ $0.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false).map(String.init) }) where pair.count == 2 {
			switch pair[0] {
			case "password": changes.password = pair[1]
			case "group": changes.group = pair[1]
			case let name:
				if let privilege = Privilege(rawValue: name) {
					changes.privileges[privilege] = pair[1] == "yes"
				} else if let limit = AccountLimit(rawValue: name) {
					changes.limits[limit] = Int(pair[1])
				} else {
					changes.rights[name] = RightSetting(rawValue: pair[1])
				}
			}
		}

		return changes
	}

	/// Everything from a word on.
	private func text(from index: Int) -> StyledText {
		StyledText(words.dropFirst(index).joined(separator: " "))
	}

	/// Sends a file and returns the number of the picture.
	private func upload(_ path: String, in session: some ServerSession) async throws -> Picture.ID {
		try await session.upload(Data(contentsOf: URL(filePath: path))).id
	}

	/// Returns what the server has answered.
	func run(in session: some ServerSession) async throws -> [String: Answer] {
		guard line.hasPrefix("/") || line.hasPrefix("@") else {
			return ["entry": .number(try await session.say(StyledText(line), isAction: false, answering: nil, pictures: []))]
		}

		switch try word(0) {
		case let name where name.hasPrefix("@"):
			guard let person = await people.id(of: String(name.dropFirst())) else { throw Mistake.unknownPerson }

			try await session.send(text(from: 1), to: person, pictures: [])
		case "/to":
			try await session.send(text(from: 2), toConversation: id(1), pictures: [])
		case "/accept": try await session.acceptCertificate(word(1))
		case "/me": return ["entry": .number(try await session.say(text(from: 1), isAction: true, answering: nil, pictures: []))]
		case "/answer": return ["entry": .number(try await session.say(text(from: 2), isAction: false, answering: number(1), pictures: []))]
		case "/picture": return ["entry": .number(try await session.say(text(from: 2), isAction: false, answering: nil, pictures: [upload(word(1), in: session)]))]
		case "/topic": try await session.setTopic(text(from: 1))
		case "/history": return ["entries": .entries(try await session.history(before: words.count > 1 ? number(1) : nil, limit: words.count > 2 ? Int(number(2)) : 100))]
		case "/edit": try await session.edit(number(1), text: text(from: 2), title: nil)
		case "/delete": try await session.delete(number(1), withReplies: false)
		case "/react": try await session.react(with: word(2), to: number(1), isAdded: true)
		case "/unreact": try await session.react(with: word(2), to: number(1), isAdded: false)
		case "/read": try await session.markAsRead(.chat, upTo: number(1))
		case "/topics": return ["topics": .topics(try await session.topics(on: number(1), before: nil, limit: words.count > 2 ? Int(number(2)) : 100))]
		case "/replies": return ["entries": .entries(try await session.replies(to: number(1), before: nil, limit: words.count > 2 ? Int(number(2)) : 100))]
		case "/begin": return ["entry": .number(try await session.beginTopic(word(2), text: text(from: 3), on: number(1), pictures: []))]
		case "/reply": return ["entry": .number(try await session.reply(text(from: 2), to: number(1), answering: nil, pictures: []))]
		case "/readtopic": try await session.markAsRead(.topic(number(1)), upTo: number(2))
		case "/load":
			let picture = Picture(id: try number(1), format: nil, size: Int(try number(2)), name: "", width: 0, height: 0)

			try await session.content(of: picture).write(to: URL(filePath: word(3)))
		case "/send": try await session.send(text(from: 3), to: person(1), pictures: [upload(word(2), in: session)])
		case "/private": return ["chat": .id(try await session.beginChat(with: people(from: 1)))]
		case "/invite": try await session.invite(people(from: 2), to: id(1))
		case "/join": try await session.join(id(1))
		case "/decline": try await session.decline(id(1))
		case "/in": try await session.say(text(from: 2), in: id(1), isAction: false, pictures: [])
		case "/mein": try await session.say(text(from: 2), in: id(1), isAction: true, pictures: [])
		case "/picturein": try await session.say(text(from: 3), in: id(1), isAction: false, pictures: [upload(word(2), in: session)])
		case "/leave": try await session.leave(id(1))
		case "/icon": try await session.icon(word(1)).write(to: URL(filePath: word(2)))
		case "/profile":
			guard let picture = try await session.profilePicture(of: word(1)) else { return ["hasPicture": .flag(false)] }

			try picture.write(to: URL(filePath: word(2)))

			return ["hasPicture": .flag(true)]
		case "/details": return ["people": .value(try await session.peopleDetails())]
		case "/info": return ["person": .value(try await session.details(of: person(1)))]
		case "/kick": try await session.kick(person(1), reason: text(from: 2).string)
		case "/ban": return ["isBanned": .value(try await session.ban(person(1), reason: text(from: 2).string))]
		case "/bans": return ["bans": .value(try await session.bans())]
		case "/lift": try await session.liftBan(number(1))
		case "/accounts": return ["accounts": .value(try await session.accounts())]
		case "/groups": return ["groups": .value(try await session.groups(of: Array(words.dropFirst())))]
		case "/account": return ["account": .value(try await session.account(account()))]
		case "/draft":
			let (account, obstacle) = try await session.draft(of: account(), isNew: words.last == "new", with: changes(from: 3))

			return ["account": .value(account), "obstacle": .value(obstacle.map { "\($0)" })]
		case "/create": try await session.createAccount(account(), with: changes(from: 3))
		case "/change": try await session.changeAccount(account(), with: changes(from: 3))
		case "/remove": try await session.deleteAccount(account(), withEntries: words.last == "all")
		case "/applications": return ["applications": .value(try await session.applications())]
		case "/decide": try await session.decide(on: word(1), isAccepted: word(2) == "yes")
		case "/pages": return ["pages": .value(try await session.pages())]
		case "/deletepage": try await session.deletePage(number(1))
		case "/nick": await session.setNick(text(from: 1).string)
		case "/status": await session.setStatus(text(from: 1).string)
		case "/avatar": await session.setPicture(try Data(contentsOf: URL(filePath: word(1))))
		case "/readmessages": await session.markAsRead(conversation: try id(1))
		case "/connect": await session.connect()
		default: throw Mistake.unknownOrder
		}

		return [:]
	}
}

enum Answer: Encodable {
	case number(EntryID?)
	case flag(Bool)
	case id(UUID)
	case entries(Listing<Entry>)
	case topics(Listing<BoardTopic>)
	case value(any Encodable)

	func encode(to encoder: any Encoder) throws {
		switch self {
		case .number(let number): try number.encode(to: encoder)
		case .flag(let flag): try flag.encode(to: encoder)
		case .id(let id): try id.encode(to: encoder)
		case .entries(let page): try page.encode(to: encoder)
		case .topics(let page): try page.encode(to: encoder)
		case .value(let value): try value.encode(to: encoder)
		}
	}
}
