import Core
import Crypto
import Foundation
import Testing

@testable import Gateway

/// Who may do admin tasks, and what they do.
struct AdminTests {
	typealias Object = MadeUpPhone.Object

	private static let other = Person.madeUp(5, "other", isMember: true)
	private static let right = "2468", wrong = "1357"
	private static let minute = Duration.seconds(60)

	private let world: World

	init() throws {
		world = try World()
	}

	/// A phone that may do admin tasks, with a server.
	private func start(isAllowed: Bool = true) async throws -> (phone: MadeUpPhone, server: String, session: MadeUpSession) {
		let phone = try await world.pair()

		if isAllowed { try await world.gateway.allowAdmin(true, for: phone.device) }

		try await phone.use()

		let (server, session) = try await world.addServer(by: phone)

		session.happen(.people([MadeUpSession.user, Self.other]))
		_ = try await phone.event("people") { ($0["people"] as! [Object]).count == 2 }

		return (phone, server, session)
	}

	private func kick(_ phone: MadeUpPhone, on server: String) async throws -> String? {
		try await phone.ask("kick", ["server": server, "person": Self.other.id.text, "text": "Bye"])["code"] as? String
	}

	private func unlock(_ phone: MadeUpPhone, _ pin: String, id: String = UUID().uuidString) async throws -> Object {
		try await phone.ask("unlock", ["proof": ["pin": pin]], id: id)
	}

	/// What the phone has heard last about itself.
	private func admin(_ phone: MadeUpPhone) async throws -> Object {
		// Whatever was sent before comes before this answer.
		try await phone.ask("notifications")

		let message = try #require(phone.messages.last { ["snapshot", "admin"].contains($0["kind"] as? String) })
		let body = message["body"] as! Object

		return body["admin"] as? Object ?? body
	}

	private func storedPIN() throws -> StoredPIN {
		guard case .pin(let pin) = try world.storedDevices()[0].protection else { throw Problem.unknown }

		return pin
	}

	// MARK: The permission

	@Test func offUntilTheBouncerAllowsIt() async throws {
		let (phone, server, session) = try await start(isAllowed: false)

		#expect(try await admin(phone)["isAllowed"] as? Bool == false)
		#expect(try await admin(phone)["isOpen"] as? Bool == false)

		for task in ["kick", "ban"] {
			#expect(try await phone.ask(task, ["server": server, "person": Self.other.id.text, "text": ""])["code"] as? String == "adminOff")
		}

		#expect(try await phone.ask("accounts", ["server": server])["code"] as? String == "adminOff")

		try await world.gateway.allowAdmin(true, for: phone.device)

		#expect(try await admin(phone)["isOpen"] as? Bool == true, "without a protection, everything is open")
		#expect(try await admin(phone)["protection"] as? String == "none")
		#expect(try await kick(phone, on: server) == nil)
		#expect(session.calls.withLock { $0.contains("kick 5 Bye") })
		#expect(await world.gateway.pairedPhones[0].isAdmin)
	}

	@Test func takenAwayWhileTheTasksAreOpen() async throws {
		let (phone, server, _) = try await start()

		#expect(try await phone.ask("setProtection", ["protection": "pin", "pin": Self.right]).isEmpty)
		#expect(try await unlock(phone, Self.right).isEmpty)
		#expect(try await kick(phone, on: server) == nil)
		try await world.gateway.allowAdmin(false, for: phone.device)
		#expect(try await admin(phone)["isAllowed"] as? Bool == false)
		#expect(try await kick(phone, on: server) == "adminOff")
		#expect(try await phone.ask("bans", ["server": server])["code"] as? String == "adminOff")
		#expect(try await unlock(phone, Self.right)["code"] as? String == "adminOff")
		try await world.gateway.allowAdmin(true, for: phone.device)
		#expect(try await kick(phone, on: server) == "locked", "the old proof is not good any more")
	}

	@Test func whatWaitsIsCheckedWhenItsTurnComes() async throws {
		let (phone, server, session) = try await start()

		session.delay.withLock { $0 = .seconds(3) }

		let first = Task { try await kick(phone, on: server) }

		await Task.pause(for: .milliseconds(100))

		let second = Task { try await phone.ask("deletePage", ["server": server, "page": 3])["code"] as? String }

		await Task.pause(for: .milliseconds(50))
		try await world.gateway.allowAdmin(false, for: phone.device)
		#expect(try await first.value == nil)
		#expect(try await second.value == "adminOff")
		#expect(session.calls.withLock { !$0.contains("delete page 3") })
	}

	@Test func eachPhoneForItself() async throws {
		let (phone, server, _) = try await start()
		let second = try await world.pair("Second")

		try await second.use("another", 0)
		_ = try await second.wait { $0["kind"] as? String == "snapshot" }
		#expect(try await phone.ask("setProtection", ["protection": "pin", "pin": Self.right]).isEmpty)
		_ = try await unlock(phone, Self.wrong)
		_ = try await unlock(phone, Self.right)
		#expect(second.messages.allSatisfy { $0["kind"] as? String != "admin" })
		#expect(try await admin(second)["isAllowed"] as? Bool == false)
		#expect(try await kick(second, on: server) == "adminOff")
	}

	@Test func filesOfAnOlderVersion() async throws {
		let phone = try await world.pair()
		let storage = await world.gateway.storage

		struct OldDevice: Codable {
			var id: UUID, name: String, token: Base64URL, pass: String, paired: Date, lastUse: Date
		}

		let old: [OldDevice] = try #require(try storage.read(.devices))

		try storage.write(old, as: .devices)

		let again = try await MadeUpPhone(phone.device, at: world.restart())

		try await again.use()
		_ = try await again.wait { $0["kind"] as? String == "snapshot" }
		#expect(try await admin(again)["isAllowed"] as? Bool == false)
		#expect(try await admin(again)["protection"] as? String == "none")
	}

	// MARK: Opening and closing

	@Test func openForFiveMinutes() async throws {
		let (phone, server, _) = try await start()

		#expect(try await phone.ask("setProtection", ["protection": "pin", "pin": Self.right]).isEmpty)
		#expect(try await kick(phone, on: server) == "locked")
		#expect(try await phone.ask("applications", ["server": server])["code"] == nil, "looking needs no proof")
		#expect(try await unlock(phone, Self.right).isEmpty)
		#expect(try await admin(phone)["openFor"] as? Int == 300)
		world.clock.pass(.seconds(299))
		#expect(try await kick(phone, on: server) == nil)
		world.clock.pass(.seconds(1))
		#expect(try await kick(phone, on: server) == "locked", "using them does not make it longer")

		_ = try await unlock(phone, Self.right)
		#expect(try await phone.ask("lock").isEmpty)
		#expect(try await admin(phone)["isOpen"] as? Bool == false)
		#expect(try await kick(phone, on: server) == "locked")

		_ = try await unlock(phone, Self.right)

		let gateway = try world.restart(), again = try await MadeUpPhone(phone.device, at: gateway)

		try await again.use()
		_ = try await again.wait { $0["kind"] as? String == "snapshot" }
		#expect(try await admin(again)["isOpen"] as? Bool == false)
		#expect(try await admin(again)["isAllowed"] as? Bool == true)
		#expect(try await kick(again, on: server) == "locked")
	}

	/// The phone has missed nothing but this, so no snapshot comes.
	@Test func toldAgainOnANewLine() async throws {
		let (phone, _, _) = try await start()
		let epoch = try await phone.wait { $0["kind"] as? String == "welcome" }["epoch"] as! String

		await world.gateway.leave(phone.line)
		try await world.gateway.allowAdmin(false, for: phone.device)

		let again = try await MadeUpPhone(phone.device, at: world.gateway)

		try await again.use(epoch, await world.gateway.feed.last)
		#expect(try await (again.wait { $0["kind"] as? String == "admin" }["body"] as! Object)["isAllowed"] as? Bool == false)
		#expect(!again.messages.contains { $0["kind"] as? String == "snapshot" })
	}

	// MARK: PINs

	@Test func pausesGrow() async throws {
		let (phone, _, _) = try await start()

		#expect(try await phone.ask("setProtection", ["protection": "pin", "pin": Self.right]).isEmpty)

		for count in 1...4 {
			let answer = try await unlock(phone, Self.wrong)

			#expect(answer["code"] as? String == "wrongPIN")
			#expect(answer["count"] as? Int == count)
			#expect(answer["retryAfter"] == nil)
		}

		for (index, minutes) in [5, 15, 30, 60, 60, 60].enumerated() {
			let answer = try await unlock(phone, Self.wrong)

			#expect(answer["code"] as? String == "wrongPIN")
			#expect(answer["count"] as? Int == index + 5)
			#expect(answer["retryAfter"] as? Int == minutes * 60)
			#expect(try await admin(phone)["pauseFor"] as? Int == minutes * 60)

			// Also the right one isn't looked at, and nothing counts.
			world.clock.pass(Self.minute * minutes - .seconds(1))

			let paused = try await unlock(phone, Self.right)

			#expect(paused["code"] as? String == "pause")
			#expect(paused["retryAfter"] as? Int == 1)
			#expect(paused["count"] as? Int == index + 5)
			world.clock.pass(.seconds(1))
		}

		#expect(try await unlock(phone, Self.right).isEmpty)
		#expect(try await admin(phone)["wrongPINs"] as? Int == 0)
		#expect(try await unlock(phone, Self.wrong)["count"] as? Int == 1)
	}

	@Test func aNewStartGivesNoMoreTries() async throws {
		let (phone, _, _) = try await start()

		#expect(try await phone.ask("setProtection", ["protection": "pin", "pin": Self.right]).isEmpty)

		for _ in 1...3 { _ = try await unlock(phone, Self.wrong) }

		var again = try await MadeUpPhone(phone.device, at: world.restart())

		#expect(try await unlock(again, Self.wrong)["count"] as? Int == 4)
		#expect(try await unlock(again, Self.wrong)["retryAfter"] as? Int == 300)
		again = try await MadeUpPhone(phone.device, at: world.restart())
		world.clock.pass(Self.minute)
		#expect(try await unlock(again, Self.right)["retryAfter"] as? Int == 240)
		try await again.use()
		_ = try await again.wait { $0["kind"] as? String == "snapshot" }
		#expect(try await admin(again)["pauseFor"] as? Int == 240)
		#expect(try await admin(again)["wrongPINs"] as? Int == 5)
	}

	@Test func manyConnectionsGiveNoMoreTries() async throws {
		let (phone, _, _) = try await start()

		#expect(try await phone.ask("setProtection", ["protection": "pin", "pin": Self.right]).isEmpty)

		let device = phone.device, gateway = world.gateway
		let codes = try await withThrowingTaskGroup(of: String?.self) { group in
			for _ in 0..<4 {
				let line = try await MadeUpPhone(device, at: gateway)

				for _ in 0..<4 { group.addTask { try await unlock(line, Self.wrong)["code"] as? String } }
			}

			return try await group.reduce(into: []) { $0.append($1) }
		}

		#expect(codes.count { $0 == "wrongPIN" } == 5)
		#expect(codes.count { $0 == "pause" } == 11)
		#expect(try storedPIN().wrongCount == 5)
	}

	/// Each byte of the key counts.
	@Test func onlyTheRightOneIsRight() async throws {
		func pin(_ digits: String) throws -> PIN { try JSONDecoder().decode(PIN.self, from: Data("\"\(digits)\"".utf8)) }

		let stored = try await StoredPIN(pin(Self.right)), body = try JSONEncoder().encode(stored)
		var object = try JSONSerialization.jsonObject(with: body) as! Object
		var key = Base64URL(object["key"] as! String)!.data

		#expect(try await stored.matches(pin(Self.right)))
		#expect(try await !stored.matches(pin(Self.wrong)))

		for index in [0, 15, 31] {
			key[index] ^= 1
			object["key"] = Base64URL(key).text

			let changed = try JSONDecoder().decode(StoredPIN.self, from: JSONSerialization.data(withJSONObject: object))

			#expect(try await !changed.matches(pin(Self.right)), "byte \(index)")
			key[index] ^= 1
		}
	}

	/// Also when it doesn't go through the lane of the questions.
	@Test func countedBeforeItIsLookedAt() async throws {
		let (phone, _, _) = try await start()

		#expect(try await phone.ask("setProtection", ["protection": "pin", "pin": Self.right]).isEmpty)

		let proof = try JSONDecoder().decode(Proof.self, from: Data(#"{"pin":"\#(Self.wrong)"}"#.utf8))
		let gateway = world.gateway, device = phone.device
		let refused = await withTaskGroup(of: Bool.self) { group in
			for _ in 0..<12 {
				group.addTask {
					do { try await gateway.unlock(device, with: proof) } catch Problem.wrongPIN { return true } catch {}

					return false
				}
			}

			return await group.reduce(into: 0) { $0 += $1 ? 1 : 0 }
		}

		#expect(refused == 5)
		#expect(try storedPIN().wrongCount == 5)
	}

	@Test func nothingIsLookedAtWithoutTheDisk() async throws {
		let (phone, _, _) = try await start()

		#expect(try await phone.ask("setProtection", ["protection": "pin", "pin": Self.right]).isEmpty)

		// No file can be written where a folder is, for root and on Windows as well.
		for name in try FileManager.default.contentsOfDirectory(atPath: world.folder.path) where name.hasSuffix(".sealed") {
			try FileManager.default.createDirectory(at: world.folder.appendingPathComponent(name + ".new"), withIntermediateDirectories: false)
		}

		#expect(try await unlock(phone, Self.right)["code"] as? String == "failed")
		#expect(try await admin(phone)["isOpen"] as? Bool == false)
	}

	@Test func aRepeatedQuestionCountsOnce() async throws {
		let (phone, server, session) = try await start()

		#expect(try await phone.ask("setProtection", ["protection": "pin", "pin": Self.right]).isEmpty)

		for _ in 1...6 {
			let answer = try await unlock(phone, Self.wrong, id: "the wrong one")

			#expect(answer["code"] as? String == "wrongPIN")
			#expect(answer["count"] as? Int == 1)
		}

		#expect(try storedPIN().wrongCount == 1)
		_ = try await unlock(phone, Self.right, id: "the right one")
		world.clock.pass(.seconds(200))
		#expect(try await unlock(phone, Self.right, id: "the right one").isEmpty)
		world.clock.pass(.seconds(100))
		#expect(try await kick(phone, on: server) == "locked", "the repeated one has not opened them again")

		_ = try await unlock(phone, Self.right)

		for _ in 1...2 { try await phone.ask("deletePage", ["server": server, "page": 9], id: "the page") }

		#expect(session.calls.withLock { $0.count { $0 == "delete page 9" } } == 1)
	}

	@Test func aPINCountsForWhateverItIsTried() async throws {
		let (phone, _, _) = try await start()

		#expect(try await phone.ask("setProtection", ["protection": "pin", "pin": Self.right]).isEmpty)
		#expect(try await unlock(phone, Self.wrong)["count"] as? Int == 1)
		#expect(try await phone.ask("setProtection", ["protection": "none", "proof": ["pin": Self.wrong]])["count"] as? Int == 2)
		#expect(try await unlock(phone, Self.wrong)["count"] as? Int == 3)

		for digits in ["", "123", "123456789", "12 4", "١٢٣٤", "abcd"] {
			#expect(try await unlock(phone, digits)["code"] as? String == "failed")
			#expect(try await phone.ask("setProtection", ["protection": "pin", "pin": digits, "proof": ["pin": Self.right]])["code"] as? String == "failed")
		}

		#expect(try storedPIN().wrongCount == 3)
	}

	@Test func aChangeNeedsAProofOfItsOwn() async throws {
		let (phone, server, _) = try await start()

		#expect(try await phone.ask("setProtection", ["protection": "pin", "pin": Self.right]).isEmpty)
		_ = try await unlock(phone, Self.right)

		for protection in ["none", "pin"] {
			#expect(try await phone.ask("setProtection", ["protection": protection, "pin": Self.wrong])["code"] as? String == "locked", "also while they are open")
		}

		#expect(try await phone.ask("setProtection", ["protection": "pin", "pin": "13571357", "proof": ["pin": Self.right]]).isEmpty)
		#expect(try await kick(phone, on: server) == "locked")
		#expect(try await unlock(phone, Self.right)["code"] as? String == "wrongPIN")
		#expect(try await unlock(phone, "13571357").isEmpty)
		#expect(try await phone.ask("setProtection", ["protection": "none", "proof": ["pin": "13571357"]]).isEmpty)
		#expect(try await admin(phone)["protection"] as? String == "none")
		#expect(try await kick(phone, on: server) == nil)
	}

	@Test func aForgottenPIN() async throws {
		let (phone, server, _) = try await start()

		#expect(try await phone.ask("setProtection", ["protection": "pin", "pin": Self.right]).isEmpty)

		for _ in 1...5 { _ = try await unlock(phone, Self.wrong) }

		#expect(await world.gateway.pairedPhones[0].protection == "pin")
		try await world.gateway.removeProtection(of: phone.device)
		#expect(try await admin(phone)["protection"] as? String == "none")
		#expect(try await admin(phone)["pauseFor"] == nil)
		#expect(try await kick(phone, on: server) == nil)
		#expect(try await phone.ask("setProtection", ["protection": "pin", "pin": Self.wrong]).isEmpty)
		#expect(try await unlock(phone, Self.wrong).isEmpty)
	}

	@Test func aPINIsNeverWritten() async throws {
		let (phone, _, _) = try await start()

		try await phone.ask("setProtection", ["protection": "pin", "pin": "97531864"])
		_ = try await unlock(phone, "97531865")
		_ = try await unlock(phone, "97531864")
		#expect(world.log.withLock { $0.allSatisfy { !$0.contains("9753186") } })
		#expect(phone.messages.allSatisfy { !"\($0)".contains("9753186") })

		let stored = try JSONEncoder().encode(world.storedDevices())

		#expect(!String(decoding: stored, as: UTF8.self).contains("97531864"))
	}

	// MARK: Passkeys

	private struct MadeUpKey {
		let key = P256.Signing.PrivateKey()
		let id = Base64URL(Data([1, 2, 3]))

		var body: Object { ["id": id.text, "publicKey": Base64URL(key.publicKey.derRepresentation).text] }

		func proof(_ challenge: String, type: String = "webauthn.get", origin: String = "https://app.example", host: String = "app.example", flags: UInt8 = 0b101,
			id: Base64URL? = nil, signer: P256.Signing.PrivateKey? = nil) throws -> Object {
			let client = Data(#"{"type":"\#(type)","challenge":"\#(challenge)","origin":"\#(origin)","crossOrigin":false}"#.utf8)
			let authenticator = Data(SHA256.hash(data: Data(host.utf8))) + Data([flags, 0, 0, 0, 0])
			let signature = try (signer ?? key).signature(for: authenticator + Data(SHA256.hash(data: client)))

			return ["passkey": ["id": (id ?? self.id).text, "clientData": Base64URL(client).text, "authenticatorData": Base64URL(authenticator).text,
				"signature": Base64URL(signature.derRepresentation).text]]
		}
	}

	private func challenge(_ phone: MadeUpPhone, for purpose: String = "admin") async throws -> String {
		let answer = try await phone.ask("challenge", ["purpose": purpose])

		#expect(answer["expiresIn"] as? Int == 300)

		return try #require(answer["challenge"] as? String)
	}

	@Test func aPasskeyOpensThem() async throws {
		let (phone, server, _) = try await start(), key = MadeUpKey()

		#expect(try await phone.ask("setProtection", ["protection": "passkey", "passkey": key.body]).isEmpty)
		#expect(try await admin(phone)["passkey"] as? String == key.id.text)
		#expect(try await kick(phone, on: server) == "locked")

		let proof = try key.proof(await challenge(phone))

		#expect(try await phone.ask("unlock", ["proof": proof]).isEmpty)
		#expect(try await kick(phone, on: server) == nil)
		#expect(try await phone.ask("unlock", ["proof": proof])["code"] as? String == "proofRefused", "each challenge is good for one")
		#expect(try await unlock(phone, Self.right)["code"] as? String == "proofRefused", "another kind of proof")
		#expect(try await phone.ask("setProtection", ["protection": "none", "proof": key.proof(challenge(phone))])["code"] as? String == "proofRefused")
		#expect(try await phone.ask("setProtection", ["protection": "none", "proof": key.proof(challenge(phone, for: "protection"))]).isEmpty)
	}

	@Test func whatIsWrongWithAPasskey() async throws {
		let (phone, server, _) = try await start(), key = MadeUpKey()

		#expect(try await phone.ask("setProtection", ["protection": "passkey", "passkey": key.body]).isEmpty)

		let other = try await world.pair("Other")
		let proofs = [
			"kind": try key.proof(await challenge(phone), type: "webauthn.create"),
			"challenge": try key.proof(Base64URL(Data(repeating: 1, count: 32)).text),
			"challenge of another phone": try key.proof(await challenge(other)),
			"purpose": try key.proof(await challenge(phone, for: "protection")),
			"origin": try key.proof(await challenge(phone), origin: "https://evil.example"),
			"host": try key.proof(await challenge(phone), host: "evil.example"),
			"user": try key.proof(await challenge(phone), flags: 0b001),
			"key": try key.proof(await challenge(phone), id: Base64URL(Data([9]))),
			"signature": try key.proof(await challenge(phone), signer: .init()),
		]

		for (what, proof) in proofs {
			#expect(try await phone.ask("unlock", ["proof": proof])["code"] as? String == "proofRefused", "\(what)")
		}

		for part in ["clientData", "authenticatorData", "signature"] {
			for bytes in [Data(), Data(repeating: 65, count: 100_000)] {
				var proof = try key.proof(await challenge(phone))["passkey"] as! Object

				proof[part] = Base64URL(bytes).text
				#expect(try await phone.ask("unlock", ["proof": ["passkey": proof]])["code"] as? String == "proofRefused", "\(part) with \(bytes.count)")
			}
		}

		let late = try key.proof(await challenge(phone))

		world.clock.pass(.seconds(300))
		#expect(try await phone.ask("unlock", ["proof": late])["code"] as? String == "proofRefused")

		// The oldest of five has made room.
		var challenges: [String] = []

		for _ in 1...5 { challenges.append(try await challenge(phone)) }

		#expect(try await phone.ask("unlock", ["proof": key.proof(challenges[0])])["code"] as? String == "proofRefused")
		#expect(try await kick(phone, on: server) == "locked")
		#expect(try await phone.ask("unlock", ["proof": key.proof(challenges[1])]).isEmpty)
	}

	@Test func passkeysThatCanProveNothing() async throws {
		let (phone, _, _) = try await start(), key = MadeUpKey()

		for (id, publicKey) in [(Data(), key.key.publicKey.derRepresentation), (Data([1]), Data()), (Data([1]), Data(repeating: 4, count: 91)),
			(Data([1]), Data(repeating: 4, count: 5_000)), (Data(repeating: 1, count: 2_000), key.key.publicKey.derRepresentation)] {
			let body = ["id": Base64URL(id).text, "publicKey": Base64URL(publicKey).text]

			#expect(try await phone.ask("setProtection", ["protection": "passkey", "passkey": body])["code"] as? String == "failed")
		}

		#expect(try await admin(phone)["protection"] as? String == "none")
	}

	// MARK: The tasks

	@Test func peopleAndLists() async throws {
		let (phone, server, session) = try await start()
		let people = try await phone.ask("peopleDetails", ["server": server])["people"] as! [Object]

		#expect(people.map { $0["person"] as? String } == [MadeUpSession.user.id.text, Self.other.id.text])
		#expect(people[1]["client"] as? String == "Client of Other")
		#expect(try await phone.ask("personDetails", ["server": server, "person": Self.other.id.text])["address"] as? String == "10.0.0.1")
		#expect(try await phone.ask("ban", ["server": server, "person": Self.other.id.text, "text": "Spam"])["isBanned"] as? Bool == false)
		#expect(try await phone.event("listChanged")["list"] as? String == "bans")

		session.sysopPages.withLock { $0 = [.init(id: 7, date: .now, nick: "Other", login: "other", isMember: true, text: "Help"),
			.init(id: 6, date: .now, nick: "Guest", login: "guest", isMember: false, text: "Hello")] }

		let pages = try await phone.ask("pages", ["server": server])["pages"] as! [Object]

		#expect(pages.map { $0["id"] as? Int } == [7, 6])
		#expect(pages[0]["conversation"] as? String == Conversations.withMember("other", on: UUID(uuidString: server)!))
		#expect(pages[1]["conversation"] == nil)
	}

	/// All of them have to fit into one message, whatever a server says.
	@Test func largeLists() async throws {
		let (phone, server, session) = try await start()

		session.accountNames.withLock { $0 = (1...12_000).map { AccountID($0 % 2 == 0 ? .group : .user, "\u{1}\($0) " + String(repeating: "n", count: 250)) } }

		let accounts = try await phone.ask("accounts", ["server": server])

		#expect((accounts["users"] as! [String]).count == 5_000)
		#expect((accounts["groups"] as! [String]).count == 5_000)
		#expect(accounts["isCut"] as? Bool == true)

		session.accountNames.withLock { $0 = [.init(.user, "a"), .init(.group, String(repeating: "n", count: 400))] }

		let few = try await phone.ask("accounts", ["server": server])

		#expect(few["users"] as? [String] == ["a"])
		#expect(few["isCut"] as? Bool == true, "a name that is too long")

		session.applicants.withLock { $0 = (1...1_000).map { .init(login: "\($0)", date: .now, text: String(repeating: "x", count: 8_000), address: nil) } }

		let applications = try await phone.ask("applications", ["server": server]), shown = applications["applications"] as! [Object]

		#expect(applications["isCut"] as? Bool == true)
		#expect(shown.count == 500)
		#expect(shown[0]["login"] as? String == "1")

		for (count, isCut) in [(10_000, nil), (10_001, true)] as [(Int, Bool?)] {
			session.applicants.withLock { $0 = (1...count).map { .init(login: "\($0)", date: .now, text: "", address: nil) } }

			let short = try await phone.ask("applications", ["server": server])

			#expect((short["applications"] as! [Object]).count == 10_000)
			#expect(short["isCut"] as? Bool == isCut)
		}

		#expect(try await phone.ask("accountGroups", ["server": server, "names": (1...51).map(String.init)])["code"] as? String == "failed")
	}

	@Test func accounts() async throws {
		let (phone, server, session) = try await start()
		let account = try await phone.ask("account", ["server": server, "kind": "user", "name": "alex"])["account"] as! Object

		#expect(account["group"] as? String == "crew")
		#expect((account["rights"] as! [String: Object])["react"]!["setting"] as? String == "automatic")

		let changes: Object = ["password": "", "group": "crew", "privileges": ["kickUsers": true, "download": false], "limits": ["uploads": 3], "rights": ["react": "denied"]]
		let draft = try await phone.ask("draftAccount", ["server": server, "kind": "user", "changes": changes])

		#expect(draft["obstacle"] as? String == "rights")
		#expect(draft["rights"] as? [String] == ["moderate"])
		#expect(try await phone.ask("changeAccount", ["server": server, "kind": "user", "name": "alex", "changes": changes]).isEmpty)

		let expected = AccountChanges(password: "", group: "crew", privileges: [.kickUsers: true, .download: false], limits: [.uploads: 3], rights: ["react": .denied])

		#expect(session.changes.withLock(\.self) == [expected, expected])

		for wrong: Object in [["privileges": ["fly": true]], ["limits": ["downloads": -1]], ["limits": ["speed": 1]], ["rights": ["react": "maybe"]]] {
			#expect(try await phone.ask("changeAccount", ["server": server, "kind": "user", "name": "alex", "changes": wrong])["code"] != nil)
		}

		#expect(session.changes.withLock(\.count) == 2)
		session.failure.withLock { $0 = .refused(code: 516, reason: "No", retryAfter: nil) }
		#expect(try await phone.ask("deleteAccount", ["server": server, "kind": "group", "name": "crew"])["number"] as? Int == 516)
	}

	/// Otherwise the next connection would be refused.
	@Test func theOwnPassword() async throws {
		let (phone, server, _) = try await start()

		func stored() async throws -> String {
			let accounts: [ServerAccount] = try #require(try await world.gateway.storage.read(.servers))

			return accounts[0].password
		}

		try await phone.ask("changeAccount", ["server": server, "kind": "user", "name": "other", "changes": ["password": "new"]])
		#expect(try await stored() == "secret word")
		try await phone.ask("changeAccount", ["server": server, "kind": "user", "name": "me", "changes": ["password": "new"]])
		#expect(try await stored() == "new")
	}

	@Test func whatTheUserMayDo() async throws {
		let (phone, _, session) = try await start()

		func may(_ words: [String]) async throws { _ = try await phone.event("server") { ($0["server"] as! Object)["may"] as? [String] == words } }

		try await may(["accounts", "ban", "kick"])

		var description = ServerDescription.madeUp([.history])

		description.permissions = [.pages]
		session.happen(.state(.connected(description)))
		try await may(["pages"])
		session.happen(.applied("zoe"))
		#expect(try await phone.event("listChanged")["list"] as? String == "applications")
		session.happen(.message(PrivateMessage(kind: .page, conversation: UUID(), person: Self.other, isOwn: false, date: .now, text: StyledText("Help"), pictures: [])))
		_ = try await phone.event("listChanged") { $0["list"] as? String == "pages" }
	}

	/// Nobody else can do something about them.
	@Test func onlyThoseWithAdminTasksHearOfApplications() throws {
		var device = Device(name: "Phone")

		device.subscription = try JSONDecoder().decode(Subscription.self,
			from: Data(#"{"endpoint":"https://push.example/","p256dh":"AA","auth":"AA","senderKey":"AA"}"#.utf8))
		#expect(!device.wants(.application))
		#expect(device.wants(.page))
		device.isAdmin = true
		#expect(device.wants(.application))
		device.notices = NoticeChoice(off: [.application])
		#expect(!device.wants(.application))
		#expect(NoticePlace.applications(MadeUpSession.connection).link == "#/\(MadeUpSession.connection)/applications")
	}
}
