import Foundation

/// How a phone proves that its user is there before admin tasks. Without one, whoever holds the phone can do them.
enum Protection: Codable, Equatable {
	case passkey(Passkey)
	case pin(StoredPIN)

	/// For phones, and for the list of the command line.
	var name: String {
		switch self {
		case .passkey: "passkey"
		case .pin: "pin"
		}
	}
}

/// What a phone may do right now. Only in memory, so everything is locked after a new start.
struct AdminLock {
	/// What a proof is for. One for something else is worth nothing.
	enum Purpose: String, Decodable {
		case admin, protection
	}

	private struct Challenge {
		let bytes: Data
		let purpose: Purpose
		let end: ContinuousClock.Instant
	}

	static let openTime = Duration.seconds(5 * 60)
	static let challengeTime = Duration.seconds(5 * 60)
	private static let maximumChallenges = 4
	private static let challengeLength = 32

	private var end: ContinuousClock.Instant?
	/// The oldest first.
	private var challenges: [Challenge] = []

	/// For how long it is still open, if it is.
	func openFor(at now: ContinuousClock.Instant) -> Duration? {
		end.flatMap { $0 > now ? now.duration(to: $0) : nil }
	}

	mutating func open(at now: ContinuousClock.Instant) {
		end = now + Self.openTime
	}

	mutating func close() {
		end = nil
	}

	mutating func makeChallenge(for purpose: Purpose, at now: ContinuousClock.Instant) -> Data {
		let challenge = Challenge(bytes: randomBytes(Self.challengeLength), purpose: purpose, end: now + Self.challengeTime)

		challenges = (challenges + [challenge]).suffix(Self.maximumChallenges)

		return challenge.bytes
	}

	/// Whether it waits for a proof for this purpose. Afterwards it doesn't any more.
	mutating func take(_ bytes: Data, for purpose: Purpose, at now: ContinuousClock.Instant) -> Bool {
		guard let index = challenges.firstIndex(where: { $0.bytes == bytes }) else { return false }

		let challenge = challenges.remove(at: index)

		return challenge.purpose == purpose && challenge.end > now
	}
}

/// How it is for one phone, which nobody else gets to know.
struct AdminBody: Encodable {
	var isAllowed: Bool
	var protection: String
	var passkey: Base64URL?
	var isOpen: Bool
	var openFor: Int?
	var wrongPINs: Int?
	var pauseFor: Int?
}

/// What a phone sends to prove it.
enum Proof: Decodable {
	case pin(PIN)
	case passkey(PasskeyProof)

	private enum Key: String, CodingKey {
		case pin, passkey
	}

	init(from decoder: any Decoder) throws {
		let body = try decoder.container(keyedBy: Key.self)

		self = if let pin = try body.decodeIfPresent(PIN.self, forKey: .pin) { .pin(pin) } else { .passkey(try body.decode(PasskeyProof.self, forKey: .passkey)) }
	}
}

/// The protection of admin tasks, which each phone has for itself.
extension Gateway {
	struct ChallengeBody: Encodable {
		var challenge: Base64URL
		var expiresIn = Int(AdminLock.challengeTime / .seconds(1))
	}

	private struct AdminMessage: Encodable {
		var kind = "admin"
		var body: AdminBody
	}

	private func device(_ id: Device.ID) throws -> Device {
		guard let device = devices.first(where: { $0.id == id }) else { throw Problem.notPossible }

		return device
	}

	/// Stores it before anybody hears of it.
	private func change(_ id: Device.ID, _ work: (inout Device) -> Void) throws {
		guard let index = devices.firstIndex(where: { $0.id == id }) else { throw Problem.notPossible }

		var new = devices

		work(&new[index])
		try store(new)
	}

	/// The only place where it is decided whether a phone may do an admin task now.
	func demand(_ need: AdminTask.Need, of id: Device.ID) throws {
		let device = try device(id)

		guard device.isAdmin == true else { throw Problem.adminOff }

		switch need {
		case .permission: break
		case .openLock:
			guard device.protection == nil || phones[id]?.lock.openFor(at: settings.clock.now()) != nil else { throw Problem.locked }
		}
	}

	// MARK: What the phone gets to know

	func adminBody(for id: Device.ID) throws -> AdminBody {
		let device = try device(id), isAllowed = device.isAdmin == true
		let openFor = phones[id]?.lock.openFor(at: settings.clock.now())
		var body = AdminBody(isAllowed: isAllowed, protection: device.protection?.name ?? "none", isOpen: isAllowed && (device.protection == nil || openFor != nil))

		switch device.protection {
		case nil: return body
		case .passkey(let passkey): body.passkey = passkey.id
		case .pin(let pin):
			(body.wrongPINs, body.pauseFor) = (pin.wrongCount, pin.pauseLeft(at: settings.clock.date()))
		}

		body.openFor = isAllowed ? openFor.map { Int(($0 / .seconds(1)).rounded(.up)) } : nil

		return body
	}

	/// Outside the numbered events, as those are the same for all phones.
	func tellAdmin(_ id: Device.ID) {
		do {
			phones[id]?.used?.send(try Coding.encode(AdminMessage(body: adminBody(for: id))))
		} catch {
			log("What a phone may do could not be written: \(type(of: error))")
		}
	}

	// MARK: What the phone wants

	func makeChallenge(for purpose: AdminLock.Purpose, of id: Device.ID) throws -> ChallengeBody {
		guard let challenge = phones[id]?.lock.makeChallenge(for: purpose, at: settings.clock.now()) else { throw Problem.notPossible }

		return ChallengeBody(challenge: Base64URL(challenge))
	}

	func unlock(_ id: Device.ID, with proof: Proof) async throws {
		try demand(.permission, of: id)
		try await check(proof, for: .admin, of: id)
		// It can have been taken away while the PIN was checked.
		try demand(.permission, of: id)
		phones[id]?.lock.open(at: settings.clock.now())
		tellAdmin(id)
	}

	func lock(_ id: Device.ID) {
		phones[id]?.lock.close()
		tellAdmin(id)
	}

	func protect(_ id: Device.ID, by new: Question.NewProtection) async throws {
		if case .passkey(let passkey) = new.protection, !passkey.isUsable { throw Problem.unreadable }

		try await check(new.proof, for: .protection, of: id)

		let old = try device(id).protection
		let protection: Protection? = switch new.protection {
		case .none: nil
		case .passkey(let passkey): .passkey(passkey)
		case .pin(let pin): .pin(try await StoredPIN(pin))
		}

		// What was proved is only good for the protection that was there.
		guard try device(id).protection == old else { throw Problem.locked }

		try setProtection(protection, of: id)
	}

	private func setProtection(_ protection: Protection?, of id: Device.ID) throws {
		try change(id) { $0.protection = protection }
		lock(id)
	}

	// MARK: Proofs

	/// Throws unless it proves that the user is there. Without a protection, there is nothing to prove.
	private func check(_ proof: Proof?, for purpose: AdminLock.Purpose, of id: Device.ID) async throws {
		guard let protection = try device(id).protection else { return }
		guard let proof else { throw Problem.locked }

		switch (protection, proof) {
		case (.pin(let known), .pin(let pin)): try await check(pin, against: known, of: id)
		case (.passkey(let passkey), .passkey(let proof)):
			do {
				try proof.check(passkey, page: settings.app) { phones[id]?.lock.take($0, for: purpose, at: settings.clock.now()) == true }
			} catch {
				log("A proof by \(try device(id).name) was refused: \(error.rawValue)")

				throw Problem.proofRefused
			}
		default: throw Problem.proofRefused
		}
	}

	/// It is stored as a wrong one before it is looked at, so neither a crash nor many connections at once give more tries.
	private func check(_ pin: PIN, against known: StoredPIN, of id: Device.ID) async throws {
		let date = settings.clock.date()
		var counted = known

		if let seconds = known.pauseLeft(at: date) { throw Problem.pause(wrongCount: known.wrongCount, seconds: seconds) }

		counted.countWrong(at: date)
		try change(id) { $0.protection = .pin(counted) }

		guard try await known.matches(pin) else {
			log("A wrong PIN by \(try device(id).name), \(counted.wrongCount) in a row.")
			tellAdmin(id)

			throw Problem.wrongPIN(count: counted.wrongCount, pause: counted.pauseLeft(at: date))
		}

		// Another one was chosen or the count has changed meanwhile.
		guard try device(id).protection == .pin(counted) else { throw Problem.locked }

		counted.forgetWrong()
		try change(id) { $0.protection = .pin(counted) }
	}

	// MARK: At the bouncer

	/// Whether a phone may do admin tasks at all.
	public func allowAdmin(_ isAllowed: Bool, for id: UUID) throws {
		try change(id) { $0.isAdmin = isAllowed }
		lock(id)
		log("\(try device(id).name) \(isAllowed ? "may" : "may not") do admin tasks from now on.")
	}

	/// For a PIN that was forgotten.
	public func removeProtection(of id: UUID) throws {
		try setProtection(nil, of: id)
		log("\(try device(id).name) has no protection for admin tasks any more.")
	}
}
