import Crypto
import Foundation

/// The keys of one line. The phone begins with a fresh public key and what only this bouncer can read: the hash of its token. The
/// bouncer answers with a fresh key of its own. The keys for both directions come from both fresh keys, that of the bouncer and the
/// token, so that only these two have them, and nobody has them later. The app does the same in `line.js`.
struct LineKeys {
	private struct Hello: Decodable {
		var device: Base64URL
		var versions: [Int]?
	}

	/// The hash of the token of the phone.
	let device: Data
	/// What the phone understands.
	let versions: [Int]
	private let sender: Data
	private let phone: P256.KeyAgreement.PublicKey
	private let fixed: SymmetricKey

	init(_ hello: Data, key: P256.KeyAgreement.PrivateKey) throws {
		sender = Data(hello.prefix(Derivation.keyLength))
		phone = try P256.KeyAgreement.PublicKey(x963Representation: sender)
		fixed = try key.sharedSecretFromKeyAgreement(with: phone).material

		let content = try AES.GCM.open(.init(combined: hello.dropFirst(Derivation.keyLength)), using: Derivation.key(from: fixed, salt: sender, for: "hello"))
		let opened = try JSONDecoder().decode(Hello.self, from: content)

		(device, versions) = (opened.device.data, opened.versions ?? [])
	}

	/// The answer for the phone, and what encrypts both directions.
	func agree(token: Data) throws -> (answer: Data, up: LineCipher, down: LineCipher) {
		let own = P256.KeyAgreement.PrivateKey()
		let fresh = try own.sharedSecretFromKeyAgreement(with: phone).material
		let answer = own.publicKey.x963Representation
		let secret = SymmetricKey(data: fresh.bytes + fixed.bytes + token)

		return (answer, LineCipher(key: Derivation.key(from: secret, salt: sender + answer, for: "up")),
			LineCipher(key: Derivation.key(from: secret, salt: sender + answer, for: "down")))
	}
}

/// Encrypts one direction. The number of the message is the nonce, so none can be left out, repeated or moved.
struct LineCipher {
	static let tagLength = 16

	private let key: SymmetricKey
	private var count: UInt64 = 0

	init(key: SymmetricKey) {
		self.key = key
	}

	private mutating func nonce() throws -> AES.GCM.Nonce {
		defer { count += 1 }

		return try .init(data: Data(repeating: 0, count: 4) + withUnsafeBytes(of: count.bigEndian) { Data($0) })
	}

	mutating func seal(_ data: Data) throws -> Data {
		let box = try AES.GCM.seal(data, using: key, nonce: nonce())

		return box.ciphertext + box.tag
	}

	mutating func open(_ data: Data) throws -> Data {
		try AES.GCM.open(.init(nonce: nonce(), ciphertext: data.dropLast(Self.tagLength), tag: data.suffix(Self.tagLength)), using: key)
	}
}
