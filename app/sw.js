// Version W/f/Fpj1arCH, written by release.mjs.
// Keeps the whole app on the phone, always all files of one version, and shows notifications while it is closed.

import { files, version } from "./files.js";
import { base64 } from "./js/link/bytes.js";
import { phoneStore } from "./js/data/storage.js";

const cacheName = `app ${version}`;
/// It is large and only on the server if it was built, so it is kept when it was used.
const optionalFolder = new URL("iroh/", self.registration.scope).href;

const addressOf = path => new URL(path, self.registration.scope).href;
/// Of a page of the app. A notification must not lead anywhere else.
const pageOf = (url = "") => addressOf(url.startsWith("#/") ? url : "");

self.addEventListener("install", event => event.waitUntil(load()));

/// All or nothing. While a new version is being put on the server, files of two versions could be mixed.
async function load() {
	const cache = await caches.open(cacheName);

	await Promise.all(Object.entries(files).map(async ([path, hash]) => {
		const response = await fetch(addressOf(path), { cache: "no-cache" });
		const content = response.ok ? await response.arrayBuffer() : undefined;

		if (!content || base64(await crypto.subtle.digest("SHA-256", content)) !== hash) {
			throw new Error(`${path} is not the file of this version.`);
		}

		// Without where it came from: some hosts lead from index.html to the folder, and browsers don't open a page from such an answer.
		await cache.put(addressOf(path), new Response(content, { headers: response.headers }));
	}));
}

self.addEventListener("activate", event => event.waitUntil((async () => {
	for (const name of await caches.keys()) {
		if (name !== cacheName) await caches.delete(name);
	}

	await self.clients.claim();
})()));

// The user has said that the new version may begin.
self.addEventListener("message", ({ data }) => data === "use" && self.skipWaiting());

self.addEventListener("fetch", event => {
	const { request } = event;

	if (request.method === "GET" && request.url.startsWith(self.registration.scope)) {
		event.respondWith(answer(request));
	}
});

async function answer(request) {
	const cache = await caches.open(cacheName);
	const { origin, pathname } = new URL(request.url);
	const known = await cache.match(request.mode === "navigate" ? addressOf("index.html") : origin + pathname);

	if (known) return known;

	const response = await fetch(request);

	if (response.ok && request.url.startsWith(optionalFolder)) {
		await cache.put(request, response.clone());
	}

	return response;
}

// MARK: Notifications

self.addEventListener("push", event => event.waitUntil(show(event.notification ?? event.data.json().notification)));

/// Shows it before anything else, as iOS takes the subscription away if there is none. Safari has already read those in the
/// declarative format.
async function show({ title, body, tag, data, navigate }) {
	// Before, as Chrome on a Mac forgets a new one if it is asked right after it.
	const older = data?.isAlone ? [] : (await self.registration.getNotifications()).filter(({ data: other }) => other?.url === data?.url && other?.id !== data?.id);

	// Safari refuses to change a declarative push without the address for a tap.
	await self.registration.showNotification(title, { body, tag, data, navigate: navigate && pageOf(data?.url) });
	// Not by the tag, as older versions of iOS ignore it.
	older.forEach(notification => notification.close());

	// The page tells the bouncer when it opens.
	if (data?.id && (await phoneStore.get("bouncer") || (await phoneStore.get("computers"))?.length)) {
		await phoneStore.update("received", (ids = []) => [...ids, data.id]);
	}
}

self.addEventListener("notificationclick", event => {
	const { notification } = event;
	const address = pageOf(notification.data?.url);

	notification.close();
	event.waitUntil((async () => {
		const [open] = await self.clients.matchAll({ type: "window" });

		if (open) {
			await open.focus();
			open.postMessage(address);
		} else {
			await self.clients.openWindow(address);
		}
	})());
});
