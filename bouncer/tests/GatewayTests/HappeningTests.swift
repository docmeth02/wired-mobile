import Core
import Foundation
@testable import Gateway
import Testing

/// Who comes, goes and changes their name in the public chat.
struct HappeningTests {
	typealias Object = MadeUpPhone.Object

	private let world: World

	init() throws {
		world = try World()
	}

	private let friend = Person.madeUp(5, "friend", isMember: true)

	/// What a phone gets that was away for too long.
	private func snapshot(for phone: MadeUpPhone) async throws -> (lines: [Object], happenings: [Object]) {
		let count = phone.messages.count { $0["kind"] as? String == "snapshot" }

		try await phone.use()
		_ = try await phone.wait { _ in phone.messages.count { $0["kind"] as? String == "snapshot" } > count }

		let body = phone.messages.last { $0["kind"] as? String == "snapshot" }?["body"] as! Object
		let server = (body["servers"] as! [Object])[0]

		return (server["lines"] as! [Object], server["happenings"] as! [Object])
	}

	@Test func theyAreKeptBetweenTheLines() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let session = try await world.addServer(by: phone).session
		var renamed = friend, idle = friend

		renamed.nick = "Pal"
		idle.isIdle = true
		session.happen(.said([.madeUp(1)]))
		session.happen(.joined(friend))
		session.happen(.personChanged(idle))
		session.happen(.personChanged(renamed))
		session.happen(.said([.madeUp(2)]))
		session.happen(.left(friend.id))

		let last = try await phone.event("happened") { ($0["happening"] as? Object)?["kind"] as? String == "left" }["happening"] as! Object

		#expect(last["nick"] as? String == "Pal")
		#expect(last["after"] as? String == "2")

		let happenings = try await snapshot(for: phone).happenings

		// That somebody is idle is nothing to tell.
		#expect(happenings.map { $0["kind"] as? String } == ["joined", "renamed", "left"])
		#expect(happenings.map { $0["nick"] as? String } == ["Friend", "Friend", "Pal"])
		#expect(happenings.map { $0["newNick"] as? String } == [nil, "Pal", nil])
		#expect(happenings.map { $0["after"] as? String } == ["1", "1", "2"])
		#expect(happenings.last?["key"] as? String == last["key"] as? String)
		#expect(!phone.messages.contains { ($0["body"] as? Object)?["event"] as? String == "unread" && (($0["body"] as? Object)?["count"] as? Int ?? 0) > 2 })
	}

	@Test func whoIsThereAfterTheLoginHasNotJoined() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let session = try await world.addServer(by: phone).session

		session.happen(.said([.madeUp(1)]))
		session.happen(.state(.lost(reason: "", nextTry: nil)))
		session.happen(.state(.connected(.madeUp([.history]))))
		session.happen(.people([MadeUpSession.user, friend]))
		_ = try await phone.event("people") { ($0["people"] as? [Object])?.count == 2 }
		#expect(try await snapshot(for: phone).happenings.isEmpty)
	}

	/// The line before them is what puts them in their place.
	@Test func theyStayWhenTheLineBeforeThemIsDeleted() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let session = try await world.addServer(by: phone).session

		session.happen(.said([.madeUp(1), .madeUp(2), .madeUp(3)]))
		session.happen(.joined(friend))
		session.happen(.removed([2, 3]))
		_ = try await phone.event("removed")
		#expect(try await snapshot(for: phone).happenings.map { $0["after"] as? String } == ["1"])
	}

	@Test func onlyTheLatestAreKept() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let session = try await world.addServer(by: phone).session

		session.happen(.said([.madeUp(1)]))

		for _ in 1...Limits.happenings {
			session.happen(.joined(friend))
			session.happen(.left(friend.id))
		}

		session.happen(.said([.madeUp(2)]))
		_ = try await phone.event("said") { ($0["entries"] as? [Object])?.first?["key"] as? String == "2" }
		#expect(try await snapshot(for: phone).happenings.count == Limits.happenings)

		// They go with the line before them.
		session.happen(.joined(friend))
		session.happen(.said((3...Limits.lines + 1).map { .madeUp(EntryID($0)) }))
		_ = try await phone.event("said") { ($0["entries"] as? [Object])?.last?["key"] as? String == "\(Limits.lines + 1)" }

		let (lines, happenings) = try await snapshot(for: phone)

		#expect(lines.first?["key"] as? String == "2")
		#expect(happenings.map { $0["after"] as? String } == ["2"])
	}

	@Test func theyFindTheirPlaceWhenTheLinesComeLater() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let session = try await world.addServer(by: phone).session
		var later = Entry.madeUp(3)

		// Before that, nobody knows whether there are lines at all.
		while await world.gateway.handled == nil { await Task.pause(for: .milliseconds(5)) }

		session.happen(.joined(friend))
		_ = try await phone.event("happened")
		later.date = .now + 60
		session.happen(.said([.madeUp(1), .madeUp(2), later].map { entry in
			var entry = entry

			if entry.id != 3 { entry.date = .now - 60 }

			return entry
		}))
		_ = try await phone.event("said")
		#expect(try await snapshot(for: phone).happenings.map { $0["after"] as? String } == ["2"])
	}

	/// Where the server has no numbers, there may be no line at all.
	@Test func theyAreKeptWithoutLines() async throws {
		let phone = try await world.pair()

		try await phone.use()

		let session = try await world.addServer(by: phone, features: []).session

		session.happen(.joined(friend))
		_ = try await phone.event("happened")
		session.happen(.said([.madeUp(nil, "one")]))
		session.happen(.left(friend.id))
		_ = try await phone.event("happened") { ($0["happening"] as? Object)?["kind"] as? String == "left" }

		let (lines, happenings) = try await snapshot(for: phone)

		#expect(happenings.map { $0["after"] as? String } == [nil, lines[0]["key"] as? String])
	}
}
