// Reaches the bouncer through iroh. It is loaded only when it is needed, as it is large, and a service worker can't load it at all.

import { WayMissing } from "./way-missing.js";

/// It is built from web/iroh and not part of the repository, so it may not be there.
const address = new URL("../../iroh/iroh.js", import.meta.url).href;

/// The phone in the network of iroh, by the relays that it uses there. It is started once for the page, and anew after a time without network.
const phones = new Map();
/// Those from before such a time. They need up to 12 seconds to find their relay again. A new one needs one or two.
const stale = new Set();

addEventListener("online", () => phones.forEach((_, name) => stale.add(name)));

async function findIroh() {
	const { ok, headers } = await fetch(address);

	// Some hosts answer with a page for everything that they don't have.
	if (!ok || !headers.get("Content-Type")?.includes("javascript")) {
		throw new WayMissing("This app comes without iroh.");
	}
}

function startIroh({ irohRelays }) {
	const name = JSON.stringify(irohRelays ?? []);

	// Whoever comes here needs a new connection, so the old one has not survived.
	if (stale.delete(name)) {
		phones.get(name)?.then(phone => phone.close()).catch(console.warn);
		phones.delete(name);
	}

	if (phones.has(name)) return phones.get(name);

	const starting = (async () => {
		await findIroh();

		const module = await import(address);
		await module.default();

		return module.Phone.start(irohRelays);
	})().catch(error => {
		// The next try starts it again.
		if (phones.get(name) === starting) phones.delete(name);

		throw error;
	});

	phones.set(name, starting);

	return starting;
}

/// One request by a connection of its own.
export async function exchangeByIroh(bouncer, request) {
	const way = await (await startIroh(bouncer)).connect(bouncer.iroh);

	try {
		return await way.call(request);
	} finally {
		way.close();
	}
}

/// A wire for `Line`.
export async function openIrohWire(bouncer) {
	if (!bouncer.iroh) {
		throw new WayMissing("The bouncer has no name in the network of iroh.");
	}

	const line = await (await startIroh(bouncer)).open(bouncer.iroh);
	const [sender, receiver] = [line.takeSender(), line.takeReceiver()];
	let last = Promise.resolve();
	// Nobody listens yet when it came too late and is closed at once.
	const wire = {
		// The next one may only begin when this one is written.
		send: data => { last = last.then(() => sender.send(data)).catch(error => wire.closed?.(error.message)); },
		sent: () => last,
		close: () => line.close(),
	};

	// Whoever opened it first says what to do with the messages.
	setTimeout(async () => {
		try {
			while (true) {
				wire.received(await receiver.receive());
			}
		} catch (error) {
			wire.closed?.(error.message);
		}
	});

	return wire;
}
