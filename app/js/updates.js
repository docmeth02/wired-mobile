// The worker that keeps the app on the phone, and shows notifications while it is closed.

/// `ready(restart)` is called when a new version was loaded, and `openAddress` when a notification was tapped.
export async function registerWorker(ready, openAddress) {
	const { serviceWorker } = navigator;

	// It is missing in private windows of some browsers. The app works without it, only not without a network.
	if (!serviceWorker) return;

	/// The first one only begins to keep the app, so nothing has to change for it.
	let hasWorker = Boolean(serviceWorker.controller);
	const offer = worker => ready(() => worker.postMessage("use"));

	serviceWorker.addEventListener("message", ({ data }) => openAddress(data));
	serviceWorker.addEventListener("controllerchange", () => {
		if (hasWorker) location.reload();

		hasWorker = true;
	});

	try {
		const registration = await serviceWorker.register("sw.js", { type: "module", updateViaCache: "none" });

		if (registration.waiting && hasWorker) offer(registration.waiting);

		registration.addEventListener("updatefound", () => {
			const { installing } = registration;

			installing.addEventListener("statechange", () => installing.state === "installed" && hasWorker && offer(installing));
		});
		document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && registration.update().catch(console.info));
	} catch (error) {
		console.warn(error);
	}
}
