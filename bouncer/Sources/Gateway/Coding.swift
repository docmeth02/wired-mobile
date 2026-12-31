import Foundation

/// How everything is written for phones.
enum Coding {
	static func encode(_ value: some Encodable) throws -> Data {
		let encoder = JSONEncoder()

		encoder.dateEncodingStrategy = .secondsSince1970
		encoder.outputFormatting = .withoutEscapingSlashes

		return try encoder.encode(value)
	}

	/// More than what `message` adds to a body.
	static let overhead = 200

	/// A message for a line. The body was encoded before, as it can be the same for many.
	static func message(_ kind: String, number: Int, body: Data) -> Data {
		Data(#"{"kind":"\#(kind)","number":\#(number),"body":"#.utf8) + body + Data("}".utf8)
	}
}
