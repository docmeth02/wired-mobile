// Only one window at a time can be connected and write to the storage. Two would send everything twice.

const name = "wired-classic";

const take = (options, lost) => new Promise((resolve, reject) => {
	navigator.locks.request(name, options, lock => {
		resolve(Boolean(lock));

		// It is held until the window is closed or another one takes it.
		return lock && new Promise(() => {});
	}).catch(error => error.name === "AbortError" ? lost() : reject(error));
});

/// Whether this window is the only one. `lost()` is called when another one has taken over.
export const takeTurn = lost => take({ ifAvailable: true }, lost);

/// Ends the turn of the other window and begins anew.
export async function takeOver() {
	await take({ steal: true }, () => {});
	location.reload();
}
