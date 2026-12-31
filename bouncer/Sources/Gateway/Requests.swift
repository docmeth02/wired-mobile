import Crypto
import Foundation

/// Why a single request is not answered as it should. The app knows these words.
enum Refusal: String, Error {
	case unknownDevice, wrongCode, spentCode, tooManyDevices, noWebRTC, failed, unknown

	var body: Data {
		get throws { try Coding.encode(["refusal": rawValue]) }
	}
}

/// By what phones can come in, for those who ask.
struct Ways {
	var iroh: (name: String, relays: [URL], places: Places)?
	var webRTC: (server: String, places: Places, connect: @Sendable (String, UUID) async throws -> String)?
	/// Tells the relay the hashes of all passes.
	var announce: (@Sendable ([String]) -> Void)?

	/// Ends the connections of a phone that was removed. Those by the relay end with their line.
	func dismiss(_ phone: UUID) {
		iroh?.places.dismiss(phone)
		webRTC?.places.dismiss(phone)
	}

	func dismissAll() {
		iroh?.places.dismissAll()
		webRTC?.places.dismissAll()
	}
}

/// Single requests, each in an envelope of its own.
extension Gateway {
	public struct Reply: Sendable {
		public let data: Data
		/// Who has asked, if it was a paired phone, or is one from now on.
		public let phone: UUID?
	}

	private struct Request: Decodable {
		var kind: String
		var token: Base64URL?
		var secret: String?
		var attempt: Base64URL?
		var name: String?
		var offer: String?
	}

	private struct Paired: Encodable {
		var token: Base64URL
		var signingKey: Base64URL
		var relay: URL
		var pass: String
		var bouncer: String
	}

	private struct WaysBody: Encodable {
		var relay: URL
		var iroh: String?
		var irohRelays: [URL]?
		/// The server that tells a phone its address, if it can come in by WebRTC.
		var webRTC: String?
	}

	/// Answers what has come through a way in, or returns nothing if it is not for this bouncer.
	public func answer(_ bytes: Data) async throws -> Reply? {
		guard !isClosed, bytes.count <= Limits.request, let envelope = try? Envelope(bytes, key: identity.agreementKey()) else { return nil }

		do {
			let (body, phone) = try await answer(request: envelope.request)

			return Reply(data: try envelope.seal(body), phone: phone)
		} catch {
			let refusal = error as? Refusal ?? .failed

			if !(error is Refusal) { log("A request has failed: \(type(of: error))") }

			return Reply(data: try envelope.seal(refusal.body), phone: nil)
		}
	}

	/// The answer if there are too many requests at once: nothing is done, but the phone keeps its connection.
	public func refuse(_ bytes: Data) throws -> Data? {
		guard !isClosed, let envelope = try? Envelope(bytes, key: identity.agreementKey()) else { return nil }

		return try envelope.seal(Refusal.failed.body)
	}

	/// Answers one request that comes on a connection of its own, and leaves it to the phone to end it. Returns who has asked, as `Reply`.
	@discardableResult
	public nonisolated func answerOne(on wire: Wire) async throws -> UUID? {
		guard let request = await wire.incoming.elements.first(where: { _ in true }), let reply = try await answer(request) else { return nil }

		try await wire.send(reply.data)

		for await _ in wire.incoming.elements {}

		return reply.phone
	}

	private func answer(request: Data) async throws -> (Data, phone: UUID) {
		guard let request = try? JSONDecoder().decode(Request.self, from: request) else { throw Refusal.unknown }

		if request.kind == "pair" {
			let device = try pair(secret: request.secret ?? "", name: request.name ?? "", attempt: request.attempt?.data)
			let signingKey = try identity.signingKey().publicKey.x963Representation

			return (try Coding.encode(Paired(token: device.token, signingKey: Base64URL(signingKey), relay: settings.relay, pass: device.pass, bouncer: name)), device.id)
		}

		guard let token = request.token, let device = device(withHash: Data(SHA256.hash(data: token.data))) else { throw Refusal.unknownDevice }

		switch request.kind {
		case "ways":
			return (try Coding.encode(WaysBody(relay: settings.relay, iroh: ways.iroh?.name, irohRelays: ways.iroh?.relays, webRTC: ways.webRTC?.server)), device.id)
		case "connect": return (try Coding.encode(["answer": try await connect(request.offer ?? "", from: device.id)]), device.id)
		default: throw Refusal.unknown
		}
	}

	/// Looking for a way takes seconds, and a phone only gets one of its places after it.
	private func connect(_ offer: String, from phone: Device.ID) async throws -> String {
		guard let webRTC = ways.webRTC else { throw Refusal.noWebRTC }
		guard connecting[phone, default: 0] < Limits.connecting else { throw Refusal.failed }

		connecting[phone, default: 0] += 1

		defer { connecting[phone] = connecting[phone].flatMap { $0 > 1 ? $0 - 1 : nil } }

		let answer = try await webRTC.connect(offer, phone)

		// It was removed meanwhile, when this connection had no place yet.
		guard !isClosed, phones[phone] != nil else {
			webRTC.places.dismiss(phone)

			throw Refusal.unknownDevice
		}

		return answer
	}

	/// By the hash of the token, so that the time it takes says nothing about a token.
	func device(withHash hash: Data) -> Device? {
		devices.first { $0.tokenHash == hash }
	}

	// MARK: Ways in

	/// Phones find this bouncer under a name in the network of iroh, and have `places` there.
	public func openIroh(name: String, relays: [URL], places: Places) {
		guard !isClosed else { return }

		ways.iroh = (name, relays, places)
	}

	/// `server` tells both sides their addresses. `connect` answers the offer of a phone, which gets one of `places`.
	public func openWebRTC(server: String, places: Places, connect: @escaping @Sendable (_ offer: String, _ phone: UUID) async throws -> String) {
		guard !isClosed else { return }

		ways.webRTC = (server, places, connect)
	}

	/// The relay has taken this bouncer. `announce` sends it the hashes of all passes, at once and after each change.
	public func openRelay(announce: @escaping @Sendable ([String]) -> Void) {
		guard !isClosed else { return }

		ways.announce = announce
		announcePasses()
	}

	func announcePasses() {
		ways.announce?(devices.map(\.passHash))
	}

	/// By which phones find this bouncer at the relay, and which proves that it is this one.
	public func relayKey() throws -> P256.Signing.PrivateKey { try identity.signingKey() }
	/// Makes the name in the network of iroh.
	public var irohKey: Data { identity.iroh.data }
}
