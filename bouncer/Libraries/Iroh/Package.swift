// swift-tools-version:6.2

import PackageDescription

#if os(Windows)
/// The ready-made library has another name there, and needs these of the system.
let libraries = [
	"iroh", "advapi32", "bcrypt", "crypt32", "iphlpapi", "ncrypt", "ntdll", "ole32", "oleaut32", "propsys", "runtimeobject", "secur32", "userenv", "ws2_32",
].map { LinkerSetting.linkedLibrary($0) }
#else
let libraries = [LinkerSetting.linkedLibrary("iroh_ffi")]
#endif

// The package of iroh is only for Apple's systems. This one takes its Swift code and its library, which the Dockerfile puts here.
let package = Package(
	name: "Iroh",
	products: [.library(name: "IrohLib", targets: ["IrohLib"])],
	targets: [
		.systemLibrary(name: "Iroh", path: "Headers"),
		.target(name: "IrohLib", dependencies: ["Iroh"], path: "Sources", swiftSettings: [.swiftLanguageMode(.v5)],
			linkerSettings: [.unsafeFlags(["-L\(Context.packageDirectory)/lib"])] + libraries),
	]
)
