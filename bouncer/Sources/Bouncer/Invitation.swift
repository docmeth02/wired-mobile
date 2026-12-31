import Foundation
import Gateway
import QRCodeGenerator

/// What the user needs to pair a phone.
enum Invitation {
	/// With a new code, which takes the place of an earlier one.
	static func make(by gateway: Gateway) async throws -> String {
		let (link, _) = try await gateway.makeCode()

		return """
			\(draw(try QRCode.encode(text: link, ecl: .low)))
			Scan this within 10 minutes with the app on the phone, or paste this link there:
			\(link)
			It is for one phone only.
			"""
	}

	/// Two rows of the code in each line. The colours are set, as the code must be dark on light in every terminal.
	private static func draw(_ code: QRCode) -> String {
		let border = 2
		let range = -border..<(code.size + border)

		return stride(from: range.lowerBound, to: range.upperBound, by: 2).map { y in
			"\u{1B}[30;107m" + range.map { x in
				switch (code.getModule(x: x, y: y), code.getModule(x: x, y: y + 1)) {
				case (true, true): "█"
				case (true, false): "▀"
				case (false, true): "▄"
				case (false, false): " "
				}
			}.joined() + "\u{1B}[0m"
		}.joined(separator: "\n")
	}
}
