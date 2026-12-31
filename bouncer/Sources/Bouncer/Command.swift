import Foundation
import Gateway

/// What the user can ask the running one, such as with "docker exec".
enum Command: Codable {
	case pair, devices
	case remove(String)
	case admin(String, isAllowed: Bool)
	case removeProtection(String)

	private static let help = """
		Without a command, Mobile Access starts. The one that is running knows these:
		  mobile-access pair                   a code for another phone
		  mobile-access devices                all paired phones
		  mobile-access remove <id>            locks out a phone, by the id in that list
		  mobile-access admin <id> on|off      whether a phone may do admin tasks
		  mobile-access protection <id> off    removes the PIN or Face ID for admin tasks, if it was forgotten
		"""

	init(_ arguments: [String]) throws {
		switch (arguments[0], arguments.count, arguments.last) {
		case ("pair", 1, _): self = .pair
		case ("devices", 1, _): self = .devices
		case ("remove", 2, _): self = .remove(arguments[1])
		case ("admin", 3, "on"): self = .admin(arguments[1], isAllowed: true)
		case ("admin", 3, "off"): self = .admin(arguments[1], isAllowed: false)
		case ("protection", 3, "off"): self = .removeProtection(arguments[1])
		default: throw Mistake(description: Self.help)
		}
	}

	func answer(by gateway: Gateway) async throws -> String {
		switch self {
		case .pair: return try await Invitation.make(by: gateway)
		case .devices:
			let phones = await gateway.pairedPhones

			return phones.isEmpty ? "No phone is paired." : phones.map(\.line).joined(separator: "\n")
		case .remove(let id):
			// It is not in the list any more, but it was not stored.
			if let phone = await gateway.unstoredRemovals.first(where: { $0.key.uuidString.hasPrefix(id.uppercased()) }), !id.isEmpty {
				try await gateway.removePhone(phone.key)

				return "\(phone.value) was removed."
			}

			let phone = try await Self.phone(id, of: gateway)

			try await gateway.removePhone(phone.id)

			return "\(phone.name) was removed."
		case .admin(let id, let isAllowed):
			let phone = try await Self.phone(id, of: gateway)

			try await gateway.allowAdmin(isAllowed, for: phone.id)

			return isAllowed ? "\(phone.name) may do admin tasks now. A PIN or Face ID for them is set up on the phone." : "\(phone.name) may not do admin tasks any more."
		case .removeProtection(let id):
			let phone = try await Self.phone(id, of: gateway)

			try await gateway.removeProtection(of: phone.id)

			return "\(phone.name) has no PIN or Face ID for admin tasks any more."
		}
	}

	private static func phone(_ id: String, of gateway: Gateway) async throws -> Gateway.PairedPhone {
		let found = await gateway.pairedPhones.filter { !id.isEmpty && $0.id.uuidString.hasPrefix(id.uppercased()) }

		guard found.count == 1, let phone = found.first else {
			throw Mistake(description: found.isEmpty ? "There is no phone with this id." : "More than one phone has an id that begins like this.")
		}

		return phone
	}
}

private extension Gateway.PairedPhone {
	private static let idLength = 8

	var line: String {
		[
			String(id.uuidString.prefix(Self.idLength)), name, "paired \(paired.formatted(.iso8601))",
			isConnected ? "connected" : "last seen \(lastUse.formatted(.iso8601))", getsNotifications ? "notifications" : "no notifications",
			isAdmin ? "admin tasks" : "no admin tasks", protection.map { "protected by \($0)" } ?? "no protection",
		].joined(separator: "  ")
	}
}
