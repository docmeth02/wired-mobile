import Crypto
import Foundation

struct Passkey: Codable, Equatable {
	private static let maximumID = 1023, maximumKey = 200

	var id: Base64URL
	/// As browsers export it, with the kind of the key in front.
	var publicKey: Base64URL

	/// Whether it can ever prove something.
	var isUsable: Bool {
		1...Self.maximumID ~= id.data.count && publicKey.data.count <= Self.maximumKey && (try? P256.Signing.PublicKey(derRepresentation: publicKey.data)) != nil
	}
}

/// What the phone answers when the user has shown Face ID, a finger or the code.
struct PasskeyProof: Decodable {
	enum Failure: String, Error {
		case unreadable, wrongKey, wrongKind, wrongChallenge, wrongOrigin, wrongHost, notVerified, wrongSignature
	}

	private struct ClientData: Decodable {
		var type: String
		var challenge: Base64URL
		var origin: String
	}

	private static let maximumClientData = 4 * 1024, maximumAuthenticatorData = 1024, maximumSignature = 100
	/// The hash of the host name, the flags and a counter.
	private static let minimumAuthenticatorData = 37
	private static let hashLength = 32
	private static let userWasVerified: UInt8 = 0b100

	var id: Base64URL
	var clientData: Base64URL
	var authenticatorData: Base64URL
	var signature: Base64URL

	/// Throws unless the user has confirmed a challenge on this page. `takeChallenge` says whether it is one that waits for that, and
	/// is called once, so that no challenge is good for two proofs.
	func check(_ passkey: Passkey, page: URL, takeChallenge: (Data) -> Bool) throws(Failure) {
		guard clientData.data.count <= Self.maximumClientData, authenticatorData.data.count <= Self.maximumAuthenticatorData, signature.data.count <= Self.maximumSignature,
			let client = try? JSONDecoder().decode(ClientData.self, from: clientData.data) else { throw .unreadable }

		guard takeChallenge(client.challenge.data) else { throw .wrongChallenge }
		guard id == passkey.id else { throw .wrongKey }
		guard client.type == "webauthn.get" else { throw .wrongKind }
		guard client.origin == page.origin else { throw .wrongOrigin }

		let authenticator = [UInt8](authenticatorData.data)

		guard authenticator.count >= Self.minimumAuthenticatorData,
			authenticator.prefix(Self.hashLength).elementsEqual(SHA256.hash(data: Data((page.host() ?? "").utf8))) else { throw .wrongHost }
		guard authenticator[Self.hashLength] & Self.userWasVerified != 0 else { throw .notVerified }

		guard let key = try? P256.Signing.PublicKey(derRepresentation: passkey.publicKey.data),
			let signature = try? P256.Signing.ECDSASignature(derRepresentation: signature.data),
			key.isValidSignature(signature, for: authenticatorData.data + Data(SHA256.hash(data: clientData.data))) else { throw .wrongSignature }
	}
}

private extension URL {
	/// As a browser names it, without a path.
	var origin: String {
		"\(scheme ?? "")://\(host() ?? "")" + (port.map { ":\($0)" } ?? "")
	}
}
