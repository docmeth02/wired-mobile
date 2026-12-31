import Core
import Crypto
import Foundation

/// Pictures come from the server at once, and go to a phone in parts. Icons are the small ones of people.
extension Gateway {
	struct PictureKey: Hashable {
		var server: UUID
		var picture: Picture.ID
	}

	struct IconKey: Hashable {
		var server: UUID
		var icon: String
	}

	struct PictureLoad {
		let id: UUID
		let content: Task<Data, any Error>
	}

	struct PartBody: Encodable {
		var data: Data
		var total: Int
		var format: String?
	}

	struct IconBody: Encodable {
		var data: Data
		var format = "png"
	}

	struct UploadBody: Encodable {
		/// Only after the last part.
		var picture: Picture?
	}

	// MARK: Pictures

	/// Their size has to be known to load them.
	func remember(_ new: [Picture], on server: UUID) {
		for picture in new {
			knownPictures.set(picture, for: PictureKey(server: server, picture: picture.id))
		}
	}

	func forgetPictures(of server: UUID) {
		knownPictures.removeAll { $0.server == server }
		pictures.removeAll { $0.server == server }
		// With filter, the optimizer of Swift 6.4.4 crashes here on Windows.
		for key in Array(pictureLoads.keys) where key.server == server { pictureLoads[key] = nil }
		icons.removeAll { $0.server == server }
	}

	func part(_ part: Question.PicturePart, of id: Picture.ID, on server: UUID, for device: Device.ID) async throws -> PartBody {
		let key = PictureKey(server: server, picture: id)
		let (offset, length) = (Int(part.offset?.value ?? 0), Int(part.length?.value ?? Int64(Limits.part)))

		// The phone may have it from before the last start.
		guard let picture = knownPictures[key] ?? part.size.map({ Picture(id: id, format: nil, size: Int($0.value), name: "", width: 0, height: 0) }) else {
			throw Problem.notPossible
		}
		guard 0...Limits.picture ~= picture.size else { throw Problem.tooLarge }

		let content = try await content(of: picture, key: key, for: device)

		guard length > 0, offset < content.count || offset == 0 else { throw Problem.unreadable }

		return PartBody(data: Data(content.dropFirst(offset).prefix(min(length, Limits.part))), total: content.count,
			format: picture.format ?? Self.format(of: content))
	}

	/// Two who want the same one wait for the same load.
	private func content(of picture: Picture, key: PictureKey, for device: Device.ID) async throws -> Data {
		// A phone may have said a wrong size for it.
		if let content = pictures[key], content.count == picture.size { return content }
		if let load = pictureLoads[key] { return try await load.content.value }

		let session = try session(of: key.server)
		let id = UUID()
		let load = PictureLoad(id: id, content: Task {
			await withCheckedContinuation { loading.enter(picture.size, for: device, begin: $0) }

			defer {
				loading.leave(picture.size, for: device)
				if pictureLoads[key]?.id == id { pictureLoads[key] = nil }
			}

			let content = try await session.content(of: picture)

			// The server may be another one by now, see `forgetPictures`.
			if pictureLoads[key]?.id == id { pictures.set(content, for: key, cost: content.count) }

			return content
		})

		pictureLoads[key] = load

		return try await load.content.value
	}

	func upload(_ part: Question.Upload, to server: UUID, for device: Device.ID) async throws -> UploadBody {
		let session = try session(of: server)

		guard phones.values.reduce(part.data.count, { $0 + $1.uploads.bytes }) <= Limits.allUploads else { throw Problem.tooMany }

		let content = try phones[device]?.uploads.add(part)

		watchUploads()

		guard let content else { return UploadBody() }

		defer { phones[device]?.uploads.end(content) }

		let picture = try await session.upload(content)

		remember([picture], on: server)

		return UploadBody(picture: picture)
	}

	/// By how the file begins, for a picture that only the phone knows.
	static func format(of content: Data) -> String? {
		func has(_ text: String, at offset: Int = 0) -> Bool { content.dropFirst(offset).starts(with: text.utf8) }

		return if content.starts(with: [0xFF, 0xD8, 0xFF]) { "jpeg" } else if has("PNG", at: 1) { "png" } else if has("GIF8") { "gif" }
			else if has("RIFF"), has("WEBP", at: 8) { "webp" } else { nil }
	}

	/// Looks for unfinished uploads as long as there are some.
	private func watchUploads() {
		guard uploadWork == nil, phones.values.contains(where: { $0.uploads.bytes > 0 }) else { return }

		uploadWork = Task {
			await Task.pause(for: .seconds(60))

			guard !Task.isCancelled else { return }

			uploadWork = nil

			for id in phones.keys { phones[id]?.uploads.dropOld() }

			watchUploads()
		}
	}

	// MARK: Icons

	func icon(_ name: String, on server: UUID) async throws -> IconBody {
		let key = IconKey(server: server, icon: try Self.checked(name, limit: Limits.name))

		if let icon = icons[key] { return IconBody(data: icon) }

		let icon = try await session(of: server).icon(name)

		icons.set(icon, for: key, cost: icon.count)

		return IconBody(data: icon)
	}

	/// They are kept, as lines of the chat still show them when somebody has left.
	func collectIcons(of people: [Person], on server: UUID) {
		let missing = Set(people.compactMap(\.knownIcon)).filter { !icons.contains(IconKey(server: server, icon: $0)) }

		guard !missing.isEmpty else { return }

		Task {
			for icon in missing {
				do {
					_ = try await self.icon(icon, on: server)
				} catch SessionError.personIsGone, SessionError.notConnected {
					// Then nobody shows it either.
				} catch {
					log("An icon could not be loaded: \(ProblemBody(error).code)")
				}
			}
		}
	}

	/// Looks for the pictures in the profiles of members who are not there. Returns nothing if there are none to look for.
	func findProfiles(of entries: [Entry], on server: UUID) -> Task<Void, Never>? {
		guard let index = servers.firstIndex(where: { $0.account.id == server }), let session = servers[index].session else { return nil }

		let authors = Set(entries.filter { $0.isMember == true && $0.kind != .deleted }.map(\.login))
		let unknown = authors.filter { !servers[index].knownProfiles.contains($0) && !servers[index].state.hasIcon(ofMember: $0) }

		// With too many at once, they are looked for with their next line.
		guard !unknown.isEmpty, servers[index].profileSearches < Limits.profileSearches else { return nil }

		if servers[index].knownProfiles.count + unknown.count > Limits.authors { servers[index].knownProfiles = [] }

		servers[index].knownProfiles.formUnion(unknown)
		servers[index].profileSearches += 1

		return Task { [generation = servers[index].generation] in
			defer {
				if let index = servers.firstIndex(where: { $0.generation == generation }) { servers[index].profileSearches -= 1 }
			}

			for login in unknown {
				do {
					guard let icon = try await session.profilePicture(of: login) else { continue }

					setIcon(icon, ofMember: login, on: server)
				} catch SessionError.notPossible, SessionError.notConnected {
					// An older server has no profiles, and with a new connection they are looked for again.
					return
				} catch {
					log("A picture of a profile could not be loaded: \(ProblemBody(error).code)")
				}
			}
		}
	}

	private func setIcon(_ icon: Data, ofMember login: String, on server: UUID) {
		guard let index = servers.firstIndex(where: { $0.account.id == server }) else { return }

		let name = Data(SHA256.hash(data: icon)).prefix(8).map { String(format: "%02x", $0) }.joined()

		icons.set(icon, for: IconKey(server: server, icon: name), cost: icon.count)
		servers[index].state.setIcon(name, ofMember: login).forEach { post($0, of: server) }
	}
}
