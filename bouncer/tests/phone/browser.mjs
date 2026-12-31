// What the code of the app needs from a browser and Node doesn't have, with a way to do what networks do to connections.

import { RTCPeerConnection } from "node-datachannel/polyfill";
import { readFile } from "node:fs/promises";

const listeners = new EventTarget();
const load = globalThis.fetch;
const Socket = globalThis.WebSocket;
const connections = new Set();

globalThis.document = { visibilityState: "visible" };
globalThis.addEventListener = (...all) => listeners.addEventListener(...all);
globalThis.removeEventListener = (...all) => listeners.removeEventListener(...all);

globalThis.WebSocket = class extends Socket {
	constructor(...all) {
		super(...all);
		connections.add(this);
		this.addEventListener("close", () => connections.delete(this));
	}
};

globalThis.RTCPeerConnection = class extends RTCPeerConnection {
	constructor(...all) {
		super(...all);
		connections.add(this);
	}
};

/// The app loads iroh from beside itself.
globalThis.fetch = async (address, ...more) => {
	const url = new URL(address.url ?? address);

	if (url.protocol !== "file:") return load(address, ...more);

	return new Response(await readFile(url), { headers: { "Content-Type": url.pathname.endsWith(".wasm") ? "application/wasm" : "text/javascript" } });
};

/// One more channel on the direct connection, which the app never opens. Returns whether the other side leaves it open.
export async function openChannel(name) {
	const channel = [...connections].find(connection => connection instanceof RTCPeerConnection).createDataChannel(name);

	return new Promise(resolve => {
		channel.onclose = () => resolve(false);
		setTimeout(resolve, 3_000, true);
	});
}

/// Ends everything that is open. The code of the app only learns of it by the events.
export function cut() {
	connections.forEach(connection => connection.close());
	connections.clear();
}
