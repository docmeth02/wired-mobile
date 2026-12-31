import Observation

/// Shows each single change of a model that can be observed, and not only what several of them have led to.
///
/// `Observation` tells of a change right before it happens. Looking again at this moment shows what the change before has left, so
/// that none is missed and their order stays. What the last one has left can only be seen a moment later.
@MainActor
final class StepWatcher {
	/// `isSettled` tells that nothing else is about to change in the same moment. All that is read here is watched.
	private let look: (_ isSettled: Bool) -> Void
	private var isWaiting = false
	/// Looking once more doesn't end the watch before, which would go on beside the new one. So only the latest one counts.
	private var watch = 0

	init(_ look: @escaping (_ isSettled: Bool) -> Void) {
		self.look = look
		watchAgain(isSettled: true)
	}

	/// Before the end, as the last change may just have happened.
	func lookOnceMore() {
		watchAgain(isSettled: true)
	}

	private func watchAgain(isSettled: Bool) {
		watch += 1

		withObservationTracking {
			look(isSettled)
		} onChange: { [weak self, watch] in
			// All that is watched belongs to the main actor.
			MainActor.assumeIsolated { self?.willChange(in: watch) }
		}
	}

	private func willChange(in watch: Int) {
		guard watch == self.watch else { return }

		watchAgain(isSettled: false)

		guard !isWaiting else { return }

		isWaiting = true

		// Nobody looks any more once it is gone.
		Task { [weak self] in
			self?.isWaiting = false
			self?.watchAgain(isSettled: true)
		}
	}
}
