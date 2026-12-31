import Crypto
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Where the pushes for a phone go. Nobody but the bouncer may know it.
struct Subscription: Codable, Equatable {
	private static let maximumAddress = 2_000
	private static let secretLength = 16

	let endpoint: URL
	let p256dh: Base64URL
	let auth: Base64URL
	/// The phone makes it, so that several bouncers can use the same subscription.
	let senderKey: Base64URL

	/// Throws if it can't be used. See `Gateway.Settings.pushHosts` for the trusted hosts.
	init(_ new: Question.NewSubscription, trusted: Set<String> = []) throws {
		(endpoint, p256dh, auth, senderKey) = (new.subscription.endpoint, new.subscription.p256dh, new.subscription.auth, new.key)

		guard PushAddress.isUsable(endpoint, trusted: trusted), endpoint.absoluteString.utf8.count <= Self.maximumAddress,
			auth.data.count == Self.secretLength else { throw Problem.unreadable }

		_ = try (receiverKey, signingKey)
	}

	var receiverKey: P256.KeyAgreement.PublicKey {
		get throws { try .init(x963Representation: p256dh.data) }
	}

	var signingKey: P256.Signing.PrivateKey {
		get throws { try .init(rawRepresentation: senderKey.data) }
	}
}

/// Encrypts and sends pushes, RFC 8291 and RFC 8292.
enum WebPush {
	enum Outcome: Equatable {
		case accepted
		/// The subscription does not exist any more.
		case gone
		/// It may work later.
		case busy(status: Int)
		case refused(status: Int)
		/// It is no push service, so nothing was sent.
		case notPublic
	}

	/// Takes only the status of each answer. A push service has nothing else to say, and an answer without an end would fill the memory.
	private final class Answers: NSObject, URLSessionDataDelegate {
		private let waiting = Locked<[Int: CheckedContinuation<URLResponse?, any Error>]>([:])

		func answer(to task: URLSessionDataTask) async throws -> URLResponse? {
			try await withCheckedThrowingContinuation { continuation in
				waiting.withLock { $0[task.taskIdentifier] = continuation }
				task.resume()
			}
		}

		private func end(_ task: URLSessionTask, with result: Result<URLResponse?, any Error>) {
			waiting.withLock { $0.removeValue(forKey: task.taskIdentifier) }?.resume(with: result)
		}

		func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
			completionHandler: @escaping @Sendable (URLSession.ResponseDisposition) -> Void) {
			end(dataTask, with: .success(response))
			completionHandler(.cancel)
			// On Linux, the line above does nothing.
			dataTask.cancel()
		}

		func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
			end(task, with: error.map { .failure($0) } ?? .success(task.response))
		}

		/// An answer that leads somewhere else is none.
		func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
			completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
			completionHandler(nil)
		}
	}

	private static let recordSize: UInt32 = 4096
	private static let timeToLive = 24 * 60 * 60
	private static let tokenLifetime: TimeInterval = 12 * 60 * 60
	/// Without any answer, and altogether.
	private static let requestTime: TimeInterval = 30, longestTime: TimeInterval = 60

	private static let answers = Answers()
	private static let session: URLSession = {
		let configuration = URLSessionConfiguration.ephemeral

		configuration.timeoutIntervalForRequest = requestTime
		configuration.timeoutIntervalForResource = longestTime

		return URLSession(configuration: configuration, delegate: answers, delegateQueue: nil)
	}()

	/// The contact is the address of the app, as the services want to know whom to ask.
	static func send(_ payload: Data, to subscription: Subscription, contact: URL, trusted: Set<String>) async throws -> Outcome {
		// Where a name leads can change, and older versions have stored other addresses.
		guard PushAddress.isUsable(subscription.endpoint, trusted: trusted), try await PushAddress.isPublic(subscription.endpoint, trusted: trusted) else { return .notPublic }

		var request = URLRequest(url: subscription.endpoint)

		request.httpMethod = "POST"
		request.httpBody = try encrypt(payload, for: subscription)
		request.setValue("aes128gcm", forHTTPHeaderField: "Content-Encoding")
		request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
		request.setValue(String(timeToLive), forHTTPHeaderField: "TTL")
		request.setValue("high", forHTTPHeaderField: "Urgency")
		request.setValue(try authorization(for: subscription, contact: contact), forHTTPHeaderField: "Authorization")

		guard let response = try await answers.answer(to: session.dataTask(with: request)) as? HTTPURLResponse else { throw URLError(.badServerResponse) }

		return switch response.statusCode {
		case 200..<300: .accepted
		case 404, 410: .gone
		case 429, 500...: .busy(status: response.statusCode)
		default: .refused(status: response.statusCode)
		}
	}

	static func encrypt(_ payload: Data, for subscription: Subscription, key: P256.KeyAgreement.PrivateKey = .init(), salt: Data = randomBytes(16)) throws -> Data {
		let receiver = try subscription.receiverKey
		let sender = key.publicKey.x963Representation
		let input = try key.sharedSecretFromKeyAgreement(with: receiver).hkdfDerivedSymmetricKey(using: SHA256.self,
			salt: subscription.auth.data, sharedInfo: Data("WebPush: info\0".utf8) + receiver.x963Representation + sender, outputByteCount: 32)

		func derive(_ purpose: String, count: Int) -> SymmetricKey {
			HKDF<SHA256>.deriveKey(inputKeyMaterial: input, salt: salt, info: Data("Content-Encoding: \(purpose)\0".utf8), outputByteCount: count)
		}

		// The 2 marks the last record.
		let box = try AES.GCM.seal(payload + [2], using: derive("aes128gcm", count: 16), nonce: AES.GCM.Nonce(data: derive("nonce", count: 12).bytes))
		let size = withUnsafeBytes(of: recordSize.bigEndian) { Data($0) }

		return salt + size + [UInt8(sender.count)] + sender + box.ciphertext + box.tag
	}

	static func authorization(for subscription: Subscription, contact: URL) throws -> String {
		struct Header: Encodable {
			var typ = "JWT"
			var alg = "ES256"
		}

		struct Claims: Encodable {
			var aud: String
			var exp: Int
			var sub: String
		}

		// Of the address only what a browser calls its origin.
		var origin = URLComponents()

		(origin.scheme, origin.host, origin.port) = (subscription.endpoint.scheme, subscription.endpoint.host(), subscription.endpoint.port)

		guard let audience = origin.string else { throw URLError(.badURL) }

		let key = try subscription.signingKey
		let claims = Claims(aud: audience, exp: Int(Date.now.addingTimeInterval(tokenLifetime).timeIntervalSince1970), sub: contact.absoluteString)
		let content = try [JSONEncoder().encode(Header()), JSONEncoder().encode(claims)].map { Base64URL($0).text }.joined(separator: ".")
		let signature = try key.signature(for: Data(content.utf8)).rawRepresentation

		return "vapid t=\(content).\(Base64URL(signature).text), k=\(Base64URL(key.publicKey.x963Representation).text)"
	}
}
