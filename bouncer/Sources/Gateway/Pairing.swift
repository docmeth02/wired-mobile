import Crypto
import Foundation

/// The phones: how they are paired, listed and removed.
extension Gateway {
	/// A new code for one phone, which takes the place of an earlier one. The link leads to the app, with everything that must not
	/// reach its host after the #.
	public func makeCode() throws -> (link: String, expiry: Date) {
		guard !isClosed else { throw Problem.turnedOff }

		let code = PairingCode()
		let keys = try [identity.agreementKey().publicKey.x963Representation, identity.signingKey().publicKey.x963Representation]

		self.code = code

		return (settings.app.absoluteString + "#" + (["1", code.secret] + keys.map { Base64URL($0).text } + [settings.relay.absoluteString]).joined(separator: "~"), code.expiry)
	}

	/// The present code lets nobody in any more, such as when its window was closed.
	public func endCode() {
		code = nil
	}

	public var hasPhones: Bool { !devices.isEmpty }

	/// Whether there is one that still lets in a phone.
	public var hasCode: Bool { code?.isSpent == false }

	/// The same `attempt` with the same code gives the same phone.
	func pair(secret: String, name: String, attempt: Data? = nil) throws(Refusal) -> Device {
		guard attempt?.count ?? UsedCode.attemptLength == UsedCode.attemptLength else { throw .failed }

		usedCodes.removeAll(where: \.code.hasExpired)

		if let used = usedCodes.first(where: { $0.attempt == attempt && $0.code.matches(secret) }), let device = devices.first(where: { $0.id == used.device }) {
			return device
		}

		switch code?.check(secret) ?? .spent {
		case .right: break
		case .wrong:
			logRarely("Somebody has tried a wrong code")

			throw .wrongCode
		case .spent:
			logRarely("Somebody has tried a code that is not valid any more")

			throw .spentCode
		}

		guard devices.count < Limits.devices else {
			logRarely("No other phone can be paired, as there are \(devices.count) already")

			throw .tooManyDevices
		}

		let device = Device(name: Self.cleanName(name) ?? "Phone")

		do {
			try store(devices + [device])
		} catch {
			log("The new phone could not be stored: \(error)")

			throw .failed
		}

		if let code, let attempt { usedCodes.append(UsedCode(code: code, attempt: attempt, device: device.id)) }

		code = nil
		// What was sent before is not for this phone.
		phones[device.id] = Phone(after: .init(messages: mailbox.told, chatLines: mailbox.told))
		// Before the phone hears of it, so that the relay knows it when it comes.
		announcePasses()
		log("\(device.name) is paired.")
		post(.devices(listDevices()))

		return device
	}

	/// A name of one line that is not too long, or nothing if there is none.
	static func cleanName(_ name: String) -> String? {
		let words = name.unicodeScalars.map { $0.properties.generalCategory == .control ? " " : Character($0) }
		let clean = String(words).trimmingCharacters(in: .whitespacesAndNewlines).clipped(to: Limits.name)

		return clean.isEmpty ? nil : clean
	}

	/// Stores them first, so that nobody relies on what is gone after a new start.
	func store(_ devices: [Device]) throws {
		try save(devices, as: .devices)
		self.devices = devices
		unstoredRemovals = [:]
	}

	func listDevices(for asking: Device.ID? = nil) -> [DeviceBody] {
		devices.map { DeviceBody(id: $0.id, name: $0.name, paired: $0.paired, lastUse: $0.lastUse, isThis: asking.map { [id = $0.id] in $0 == id }) }
	}

	/// A phone for the list of the command line, and of a client.
	public struct PairedPhone: Codable, Equatable, Identifiable, Sendable {
		public var id: UUID
		public var name: String
		public var paired: Date
		public var lastUse: Date
		public var isConnected: Bool
		/// The one that it uses now.
		public var way: WayIn?
		public var getsNotifications: Bool
		public var isAdmin: Bool
		/// What it asks for before admin tasks, if anything.
		public var protection: String?
	}

	public var pairedPhones: [PairedPhone] {
		devices.map { device in
			PairedPhone(id: device.id, name: device.name, paired: device.paired, lastUse: device.lastUse, isConnected: phones[device.id]?.isConnected == true, way: phones[device.id]?.used?.way,
				getsNotifications: device.subscription != nil, isAdmin: device.isAdmin == true, protection: device.protection?.name)
		}
	}

	/// Locks it out at once, also if that can't be stored. Then it throws in the end, as the phone would be back after the next start.
	/// It is tried again each minute, and when this is called once more. Returns whether it was there.
	@discardableResult
	public func removePhone(_ id: UUID) throws -> Bool {
		guard let device = devices.first(where: { $0.id == id }) else {
			guard unstoredRemovals[id] != nil else { return false }

			try store(devices)

			return true
		}

		let others = devices.filter { $0.id != id }
		let result = Result { try store(others) }

		if case .failure = result {
			devices = others

			unstoredRemovals[id] = device.name
			storeRemovalsLater()
		}

		let lines = phones.removeValue(forKey: id)?.openLines ?? []

		notices.forget(id)

		releaseMessages()
		storeMailbox()
		log("\(device.name) was removed.")
		post(.devices(listDevices()))

		Task {
			// If it has removed itself, it still waits for the answer.
			await Task.pause(for: .milliseconds(300))
			lines.forEach { $0.close() }
			ways.dismiss(id)
			announcePasses()
		}

		try result.get()

		return true
	}

	private func storeRemovalsLater() {
		guard removalWork == nil else { return }

		removalWork = Task {
			defer { removalWork = nil }

			while !unstoredRemovals.isEmpty {
				await Task.pause(for: .seconds(60))

				guard !unstoredRemovals.isEmpty, !Task.isCancelled else { return }

				do {
					try store(devices)
					log("The list without the removed phones is stored now.")
				} catch {
					logRarely("The list without the removed phones could not be stored: \(error)")
				}
			}
		}
	}

	func noteUse(of id: Device.ID) {
		guard let index = devices.firstIndex(where: { $0.id == id }) else { return }

		devices[index].lastUse = .now

		// Not each time, as phones come and go.
		if lastUseStored.timeIntervalSinceNow < -60 * 60 {
			storeLastUse()
		}
	}

	func storeLastUse() {
		do {
			try store(devices)
			lastUseStored = .now
		} catch {
			logRarely("When the phones were used last could not be stored: \(error)")
		}
	}
}
