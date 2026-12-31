import Crypto
import Foundation

/// A single request of a phone: its fresh public key, then what it wants, encrypted. Only the owner of the key in the QR code can read
/// it. The app does the same in `bouncer.js`.
struct Envelope {
	let request: Data
	private let answerKey: SymmetricKey

	init(_ bytes: Data, key: P256.KeyAgreement.PrivateKey) throws {
		let sender = Data(bytes.prefix(Derivation.keyLength))
		let secret = try key.sharedSecretFromKeyAgreement(with: .init(x963Representation: sender)).material

		request = try AES.GCM.open(.init(combined: bytes.dropFirst(Derivation.keyLength)), using: Derivation.key(from: secret, salt: sender, for: "request"))
		answerKey = Derivation.key(from: secret, salt: sender, for: "answer")
	}

	func seal(_ answer: Data) throws -> Data {
		// It is only missing with a nonce of another length than usual.
		try AES.GCM.seal(answer, using: answerKey).combined!
	}
}

/// How all keys between phone and bouncer are made.
enum Derivation {
	/// A point on the curve P-256 without compression.
	static let keyLength = 65

	static func key(from secret: SymmetricKey, salt: Data, for purpose: String) -> SymmetricKey {
		HKDF<SHA256>.deriveKey(inputKeyMaterial: secret, salt: salt, info: Data("wired-mobile \(purpose)".utf8), outputByteCount: 32)
	}
}

extension SharedSecret {
	var material: SymmetricKey {
		withUnsafeBytes { SymmetricKey(data: $0) }
	}
}

extension SymmetricKey {
	var bytes: Data {
		withUnsafeBytes { Data($0) }
	}
}

/// Bytes that nobody can guess.
func randomBytes(_ count: Int) -> Data {
	SymmetricKey(size: .init(bitCount: count * 8)).bytes
}
