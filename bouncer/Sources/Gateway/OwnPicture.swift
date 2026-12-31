import Core
import Foundation

/// The avatar of the user, one for all servers as in the clients. It belongs to the connections, and not to the profile of a member.
struct OwnPicture: Codable {
	/// As the phone has sent it.
	var data: Data?
}

extension Gateway {
	private static let ownFormats = ["png", "jpeg"]

	/// Whether it looks like a small picture.
	static func check(_ picture: OwnPicture) throws(Problem) {
		guard let data = picture.data else { return }
		guard data.count <= Limits.ownPicture else { throw .tooLarge }
		guard format(of: data).map(ownFormats.contains) == true else { throw .unreadable }
	}

	/// Without data, it is removed.
	func setPicture(_ new: OwnPicture) async throws {
		try Self.check(new)

		if let data = new.data, await connector?.canDraw(data) != true { throw Problem.unreadable }

		try save(new, as: .picture)
		picture = new.data

		for session in servers.compactMap(\.session) { await session.setPicture(new.data) }
	}
}
