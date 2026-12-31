import Dispatch
import Foundation
#if canImport(Darwin)
import Darwin
#elseif os(Windows)
import WinSDK
#else
import Glibc
#endif

/// Where the bouncer may send notifications. The address comes from a phone, which must not reach by it what only this computer can, such
/// as a router.
enum PushAddress {
	private static let beginning = "https://"
	private static let nameCharacters = Set("abcdefghijklmnopqrstuvwxyz0123456789-_.")

	/// Whether it can be that of a push service: https, the usual port, nobody's name, and a full name of a host. All of them have one, so an
	/// IP address is none in any notation. The last part of those begins with a digit, and the last part of a name never does.
	static func isUsable(_ address: URL, trusted: Set<String>) -> Bool {
		guard address.scheme == "https", let host = address.host()?.lowercased() else { return false }

		if trusted.contains(host) { return true }

		guard host.allSatisfy(nameCharacters.contains), let end = host.split(separator: ".", omittingEmptySubsequences: false).last?.first, end.isLetter,
			host.contains(".") else { return false }

		// Whoever connects may read an address in another way than this side, so there has to be nothing to argue about.
		let text = address.absoluteString.lowercased()

		return text.hasPrefix(beginning + host + "/") || text.hasPrefix(beginning + host + ":443/")
	}

	/// Whether everything that the name leads to is in the internet. Throws if it leads nowhere.
	static func isPublic(_ address: URL, trusted: Set<String>) async throws -> Bool {
		guard let host = address.host()?.lowercased() else { return false }

		if trusted.contains(host) { return true }

		return try await resolve(host).allSatisfy(isPublic)
	}

	#if os(Windows)
	/// Windows has no network before this. It is never ended, as others in the same program may use it as well.
	private static let hasNetwork: Bool = {
		var data = WSADATA()

		return WSAStartup(0x0202, &data) == 0
	}()
	#endif

	/// Both sorts of addresses, as their bytes. It takes a thread until the answer is there.
	private static func resolve(_ host: String) async throws -> [[UInt8]] {
		try await withCheckedThrowingContinuation { continuation in
			DispatchQueue.global().async {
				var hints = addrinfo(), first: UnsafeMutablePointer<addrinfo>?

				// Otherwise, each comes once for every kind of socket.
				#if canImport(Darwin) || os(Windows)
				hints.ai_socktype = SOCK_STREAM
				#else
				hints.ai_socktype = Int32(SOCK_STREAM.rawValue)
				#endif

				#if os(Windows)
				guard hasNetwork else { return continuation.resume(throwing: URLError(.cannotFindHost)) }
				#endif

				guard getaddrinfo(host, nil, &hints, &first) == 0, let first else { return continuation.resume(throwing: URLError(.cannotFindHost)) }

				defer { freeaddrinfo(first) }

				continuation.resume(returning: sequence(first: first) { $0.pointee.ai_next }.map { bytes(of: $0.pointee) })
			}
		}
	}

	/// Empty for something else than IP, which is not public.
	private static func bytes(of info: addrinfo) -> [UInt8] {
		guard let address = info.ai_addr else { return [] }

		return switch info.ai_family {
		case AF_INET: address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { withUnsafeBytes(of: $0.pointee.sin_addr, Array.init) }
		case AF_INET6: address.withMemoryRebound(to: sockaddr_in6.self, capacity: 1) { withUnsafeBytes(of: $0.pointee.sin6_addr, Array.init) }
		default: []
		}
	}

	private static func number(_ bytes: some Sequence<UInt8>) -> UInt32 { bytes.reduce(0) { $0 << 8 | UInt32($1) } }

	/// By the lists of the IANA for special addresses. `bytes` are 4 or 16.
	static func isPublic(_ bytes: [UInt8]) -> Bool {
		func isIn(_ ranges: [(start: UInt32, length: Int)]) -> Bool {
			ranges.contains { number(bytes.prefix(4)) >> (32 - $0.length) == $0.start >> (32 - $0.length) }
		}

		switch bytes.count {
		case 4:
			return !isIn([
				(0x0000_0000, 8), (0x0A00_0000, 8), (0x6440_0000, 10), (0x7F00_0000, 8), (0xA9FE_0000, 16), (0xAC10_0000, 12), (0xC000_0000, 24),
				(0xC000_0200, 24), (0xC058_6300, 24), (0xC0A8_0000, 16), (0xC612_0000, 15), (0xC633_6400, 24), (0xCB00_7100, 24), (0xE000_0000, 3),
			])
		case 16:
			// Networks without IPv4 have its addresses in here.
			if bytes.prefix(12) == [0, 0x64, 0xFF, 0x9B, 0, 0, 0, 0, 0, 0, 0, 0] { return isPublic(Array(bytes.suffix(4))) }

			// All that is given out so far, without tunnels and examples.
			return isIn([(0x2000_0000, 3)]) && !isIn([(0x2001_0000, 23), (0x2001_0DB8, 32), (0x2002_0000, 16), (0x3FFF_0000, 20)])
		default: return false
		}
	}
}
