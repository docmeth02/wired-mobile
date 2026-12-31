// swift-tools-version:6.2

import PackageDescription

// The package of iroh is only for Apple's systems. This one takes its Swift code and its library, which the Dockerfile puts here.
let package = Package(
	name: "Iroh",
	products: [.library(name: "IrohLib", targets: ["IrohLib"])],
	targets: [
		.systemLibrary(name: "Iroh", path: "Headers"),
		.target(name: "IrohLib", dependencies: ["Iroh"], path: "Sources", swiftSettings: [.swiftLanguageMode(.v5)],
			linkerSettings: [.unsafeFlags(["-L\(Context.packageDirectory)/lib"]), .linkedLibrary("iroh_ffi")]),
	]
)
