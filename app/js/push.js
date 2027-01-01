// The subscription for notifications. It can vanish without a word, so the bouncer gets it again at each start.

import { base64URL, decode } from "./link/bytes.js";
import { phoneStore } from "./data/storage.js";

/// Notifications only exist in the installed app on iPhone and iPad.
export const canNotify = "Notification" in window && "serviceWorker" in navigator && "PushManager" in window;

/// The key that every bouncer of this phone uses for its pushes.
async function findOrMakeKey() {
	const known = await phoneStore.getSealed("senderKey");

	if (known) return known;

	const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
	const { d } = await crypto.subtle.exportKey("jwk", pair.privateKey);
	const key = { publicKey: base64URL(await crypto.subtle.exportKey("raw", pair.publicKey)), privateKey: d };

	await phoneStore.setSealed("senderKey", key);

	return key;
}

async function findOrMakeSubscription() {
	const { pushManager } = await navigator.serviceWorker.ready;
	const { publicKey, privateKey } = await findOrMakeKey();
	const options = { userVisibleOnly: true, applicationServerKey: decode(publicKey) };

	try {
		return { privateKey, subscription: await pushManager.subscribe(options) };
	} catch (error) {
		// There is still one with the key before this one, which could not be ended then.
		if (error.name !== "InvalidStateError") throw error;

		await unsubscribe();

		return { privateKey, subscription: await pushManager.subscribe(options) };
	}
}

let inWork;

/// Subscribes, or takes the subscription that exists. The user must have allowed it before.
export async function subscribe(access) {
	// A web app can have only one, which is bound to one key. So two computers at the same time must not make two, or end that of the other.
	inWork ??= findOrMakeSubscription().finally(() => { inWork = undefined; });

	const { privateKey, subscription } = await inWork;

	await access.ask({
		do: "subscribe", key: privateKey,
		subscription: { endpoint: subscription.endpoint, p256dh: base64URL(subscription.getKey("p256dh")), auth: base64URL(subscription.getKey("auth")) },
	});
}

/// Not `ready`, which never comes where the browser doesn't let the worker run.
const registered = () => navigator.serviceWorker?.getRegistration();

export async function unsubscribe() {
	const registration = await registered();

	await (await registration?.pushManager?.getSubscription())?.unsubscribe();
}

/// The next start of the app makes a new one, and a new subscription for it.
export const forgetKey = () => phoneStore.set("senderKey", undefined);

/// The server that a notification leads to.
const serverIn = (url = "") => decodeURIComponent(url.split("#/").at(1)?.split("/")[0] ?? "");

/// Tells the bouncer which pushes have arrived, and removes them from the lock screen, as the app shows what they were about. What came
/// from another computer stays there, as nobody knows yet whether the app can show it. Its pushes can be among those that are told, which
/// does no harm.
export async function collectNotifications(access) {
	const registration = await registered();
	const notifications = (await registration?.getNotifications?.() ?? []).filter(({ data }) => !access.notices.isOfOther(serverIn(data?.url)));
	const received = await phoneStore.get("received") ?? [];
	// Those that only the system has shown are not among the received ones.
	const ids = [...new Set([...received, ...notifications.map(({ data }) => data?.id).filter(Boolean)])];

	notifications.forEach(notification => notification.close());

	if (ids.length) {
		await access.ask({ do: "seen", ids });
		await phoneStore.update("received", (all = []) => all.filter(id => !received.includes(id)));
	}
}

/// A stopped app can't warn later, so it does when the user leaves it.
export async function warnAboutUnsent(title, body) {
	if (canNotify && Notification.permission === "granted") {
		await (await registered())?.showNotification(title, { body, tag: "unsent" });
	}
}
