import Foundation

/// Bytes that are written as Base64 for addresses in JSON, as browsers do it for keys.
public struct Base64URL: Codable, Hashable, Sendable {
	var data: Data

	public init(_ data: some DataProtocol) {
		self.data = Data(data)
	}

	init?(_ text: String) {
		let standard = text.replacing("-", with: "+").replacing("_", with: "/")
		let padding = String(repeating: "=", count: (4 - standard.count % 4) % 4)

		guard let data = Data(base64Encoded: standard + padding) else { return nil }

		self.data = data
	}

	public init(from decoder: any Decoder) throws {
		let container = try decoder.singleValueContainer()

		guard let value = Base64URL(try container.decode(String.self)) else {
			throw DecodingError.dataCorruptedError(in: container, debugDescription: "This is no Base64.")
		}

		self = value
	}

	public func encode(to encoder: any Encoder) throws {
		var container = encoder.singleValueContainer()

		try container.encode(text)
	}

	public var text: String {
		data.base64EncodedString().replacing("+", with: "-").replacing("/", with: "_").replacing("=", with: "")
	}
}
