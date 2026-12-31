import Foundation
import Gateway

/// What the environment says. Everything has a default.
struct Settings {
	enum Way: String, CaseIterable {
		case webRTC = "webrtc", relay, iroh
	}

	let gateway: Gateway.Settings
	let ways: Set<Way>
	/// Tells phones and this side their addresses for WebRTC.
	let stun: String
	/// The relays in the network of iroh. The public ones if there are none.
	let irohRelays: [URL]
	let data: URL
	let key: URL

	init(_ environment: [String: String]) throws {
		func value(_ name: String, or usual: String) -> String {
			let value = environment["WIRED_MOBILE_\(name)"] ?? ""

			return value.isEmpty ? usual : value
		}

		func address(_ text: String, _ name: String, schemes: Set<String>) throws -> URL {
			guard let url = URL(string: text), schemes.contains(url.scheme ?? ""), url.host()?.isEmpty == false else {
				throw Mistake(description: "WIRED_MOBILE_\(name) is no address that begins with \(schemes.sorted().joined(separator: " or ")).")
			}

			return url
		}

		var gateway = Gateway.Settings(app: try address(value("APP", or: "https://app.wired-mobile.docmeth02.host/"), "APP", schemes: ["https", "http"]),
			relay: try address(value("RELAY", or: "wss://relay.wired-mobile.docmeth02.host/"), "RELAY", schemes: ["wss", "ws"]), name: value("NAME", or: "Mobile Access"))

		gateway.pushHosts = Set(value("PUSH_HOSTS", or: "").split(separator: ",").map { $0.lowercased() })
		self.gateway = gateway
		ways = Set(try value("WAYS", or: Way.allCases.map(\.rawValue).joined(separator: ",")).split(separator: ",").map { name in
			guard let way = Way(rawValue: name.trimmingCharacters(in: .whitespaces).lowercased()) else {
				throw Mistake(description: "WIRED_MOBILE_WAYS has \"\(name)\", but there are only \(Way.allCases.map(\.rawValue).joined(separator: ", ")).")
			}

			return way
		})
		stun = value("STUN", or: "stun:stun.cloudflare.com:3478")
		irohRelays = try value("IROH_RELAYS", or: "").split(separator: ",").map { try address(String($0), "IROH_RELAYS", schemes: ["https", "http"]) }
		data = URL(filePath: value("DATA", or: "/data"), directoryHint: .isDirectory)
		key = URL(filePath: value("KEY", or: "/key"), directoryHint: .isDirectory).appending(path: "key")
	}
}
