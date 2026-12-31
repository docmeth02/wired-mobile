import Foundation
import Gateway
import RelayWay
import WebRTCWay
#if IROH
import IrohWay
#endif

/// Opens all ways in that the settings want and the program has.
enum Ways {
	/// Returns when the task is cancelled.
	static func run(_ settings: Settings, gateway: Gateway) async {
		let invited = Locked(false)
		let invite: @Sendable () async -> Void = {
			if !invited.withLock({ let was = $0; $0 = true; return was }) { await inviteFirstPhone(gateway) }
		}

		await withDiscardingTaskGroup { group in
			if settings.ways.contains(.webRTC) {
				await WebRTCWay(server: settings.stun, gateway: gateway).open()
			}

			if settings.ways.contains(.relay) {
				group.addTask { await RelayWay(relay: settings.gateway.relay, gateway: gateway).run(opened: invite) }
			} else {
				await invite()
			}

			if settings.ways.contains(.iroh) {
				#if IROH
				group.addTask { await IrohWay(relays: settings.irohRelays, gateway: gateway).run() }
				#else
				gateway.log("This program was built without iroh.")
				#endif
			}
		}
	}

	/// The first phone can only come in when a way is open.
	private static func inviteFirstPhone(_ gateway: Gateway) async {
		// Somebody may have asked for a code already, which a new one would take the place of.
		guard await !gateway.hasPhones, await !gateway.hasCode else { return }

		do {
			// Not by `log`, which takes the colours away.
			Bouncer.write(try await Invitation.make(by: gateway))
			gateway.log("Another code comes with a new start, or by \"docker exec <container> mobile-access pair\".")
		} catch {
			gateway.log("There is no code for a phone: \(error)")
		}
	}
}
