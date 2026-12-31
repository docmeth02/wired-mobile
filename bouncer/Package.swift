// swift-tools-version:6.2

import Foundation
import PackageDescription

/// The folder of the client core, see the Dockerfile. Without it, only what knows nothing about it is built.
let client = ProcessInfo.processInfo.environment["WIRED_CLIENT"]
/// The build folder of libwired.
let libwired = ProcessInfo.processInfo.environment["WIRED_BUILD"] ?? "build"

/// A folder with `include` and `lib` of libdatachannel. Without it, there are no ways in by WebRTC and by the relay.
let dataChannel = ProcessInfo.processInfo.environment["WIRED_DATACHANNEL"]
let headersOfDataChannel: [SwiftSetting] = dataChannel.map { [.unsafeFlags(["-Xcc", "-I\($0)/include"])] } ?? []

/// A folder with the package of iroh, see `Libraries/Iroh`. Without it, there is no way in by iroh.
let iroh = ProcessInfo.processInfo.environment["WIRED_IROH"]

let package = Package(
	name: "Bouncer",
	platforms: [.macOS(.v14)],
	products: [.library(name: "Core", targets: ["Core"]), .library(name: "Gateway", targets: ["Gateway"])],
	dependencies: [.package(url: "https://github.com/apple/swift-crypto.git", from: "4.5.2")],
	targets: [
		.target(name: "Core"),
		.target(name: "Gateway", dependencies: ["Core", .product(name: "Crypto", package: "swift-crypto"), .product(name: "CryptoExtras", package: "swift-crypto")]),
		.testTarget(name: "GatewayTests", dependencies: ["Core", "Gateway"], path: "tests/GatewayTests"),
	]
)

if let dataChannel {
	let libraries = ["datachannel", "usrsctp", "juice", "ssl", "crypto"].map { LinkerSetting.linkedLibrary($0) }

	package.products += [.library(name: "WebRTCWay", targets: ["WebRTCWay"]), .library(name: "RelayWay", targets: ["RelayWay"])]
	package.targets += [
		.systemLibrary(name: "DataChannel"),
		.target(name: "RTC", dependencies: ["DataChannel", "Gateway"], swiftSettings: headersOfDataChannel, linkerSettings: [.unsafeFlags(["-L\(dataChannel)/lib"])] + libraries + [
			.linkedLibrary("c++", .when(platforms: [.macOS])), .linkedLibrary("stdc++", .when(platforms: [.linux])),
		]),
		.target(name: "WebRTCWay", dependencies: ["Gateway", "RTC"], swiftSettings: headersOfDataChannel),
		.target(name: "RelayWay", dependencies: ["Gateway", "RTC", .product(name: "Crypto", package: "swift-crypto")], swiftSettings: headersOfDataChannel),
	]
}

if let iroh {
	package.dependencies.append(.package(name: "iroh", path: iroh))
	package.products.append(.library(name: "IrohWay", targets: ["IrohWay"]))
	package.targets.append(.target(name: "IrohWay", dependencies: ["Gateway", .product(name: "IrohLib", package: "iroh")]))
}

if let client {
	let core = Target.Dependency.product(name: "WiredCore", package: "client")
	// The same as in the package of the client, because whoever uses its module reads the headers of libwired as well.
	#if os(Windows)
	let headers = ["-I\(client)/wired/libwired/windows"]
	#else
	let headers = ["-I\(libwired)/libwired/include", "-DWI_SSL", "-DWI_PTHREADS", "-DWI_RSA", "-DWI_DIGESTS", "-DWI_CIPHERS"]
	#endif
	let settings: [SwiftSetting] = [.unsafeFlags(headers.flatMap { ["-Xcc", $0] })]

	package.dependencies.append(.package(name: "client", path: client))

	if dataChannel != nil {
		package.dependencies.append(.package(url: "https://github.com/fwcd/swift-qrcode-generator.git", from: "2.0.2"))

		let irohWay: [Target.Dependency] = iroh == nil ? [] : ["IrohWay"]

		package.targets.append(.executableTarget(name: "Bouncer", dependencies: irohWay + [
			"Core", "Gateway", "RelayWay", "WebRTCWay", "WiredConnection", .product(name: "Crypto", package: "swift-crypto"),
			.product(name: "QRCodeGenerator", package: "swift-qrcode-generator"),
		], swiftSettings: settings + headersOfDataChannel + (iroh == nil ? [] : [.define("IROH")])))
		package.targets.append(.executableTarget(name: "Example", dependencies: [
			"Core", "Gateway", "RelayWay", "WiredConnection", core, .product(name: "Crypto", package: "swift-crypto"),
		], swiftSettings: settings + headersOfDataChannel))
	}

	package.targets += [
		.target(name: "WiredConnection", dependencies: ["Core", core], swiftSettings: settings),
		.executableTarget(name: "Console", dependencies: ["Core", "WiredConnection", core], swiftSettings: settings),
	]
}
