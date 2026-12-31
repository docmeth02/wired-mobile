// How the app talks to the bouncer before a line is open: each request is encrypted for the key in the QR code.

import { bytes, decode, join } from "./bytes.js";
import { openRelay } from "./relay-way.js";

export const curve = { name: "ECDH", namedCurve: "P-256" };
export const nonceLength = 12;

/// The bouncer has understood the request and doesn't do it. `reason` is its word for it, for example "wrongCode".
export class Refusal extends Error {
	constructor(reason) {
		super(`The bouncer refuses: ${reason}`);
		this.reason = reason;
	}
}

/// The key for one purpose, from a secret that both sides have. The bouncer does the same, see `Line.swift` and `Envelope.swift`.
export function deriveKey(material, salt, purpose, use) {
	return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: bytes(`wired-mobile ${purpose}`) }, material, { name: "AES-GCM", length: 256 }, false, [use]);
}

/// Through our relay, or through iroh if no answer comes from there. The bouncer may get the same request twice then, which does no harm:
/// pairing is the only one that works once, and a phone that is not paired yet doesn't know the name in the network of iroh.
async function exchangeByAnyWay(bouncer, request) {
	try {
		return await (await openRelay(bouncer)).exchange(request);
	} catch (error) {
		if (!bouncer.iroh) throw error;

		const { exchangeByIroh } = await import("./iroh-way.js");

		return exchangeByIroh(bouncer, request);
	}
}

/// Sends a request to a bouncer and returns its answer. Throws a `Refusal` if it doesn't want to.
export async function call(bouncer, kind, content = {}) {
	const own = await crypto.subtle.generateKey(curve, false, ["deriveBits"]);
	const sender = await crypto.subtle.exportKey("raw", own.publicKey);
	const receiver = await crypto.subtle.importKey("raw", decode(bouncer.key), curve, false, []);
	const secret = await crypto.subtle.deriveBits({ name: "ECDH", public: receiver }, own.privateKey, 256);
	const material = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);

	const nonce = crypto.getRandomValues(new Uint8Array(nonceLength));
	const request = bytes(JSON.stringify({ kind, token: bouncer.token, ...content }));
	const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, await deriveKey(material, sender, "request", "encrypt"), request);
	const answer = await exchangeByAnyWay(bouncer, join(sender, nonce, sealed));
	const opened = await crypto.subtle.decrypt({ name: "AES-GCM", iv: answer.slice(0, nonceLength) }, await deriveKey(material, sender, "answer", "decrypt"), answer.slice(nonceLength));
	const result = JSON.parse(new TextDecoder().decode(opened));

	if (result.refusal) {
		throw new Refusal(result.refusal);
	}

	return result;
}

/// The content of the pairing code: `1~<secret>~<key of the bouncer>~<its signing key>~<address of the relay>`, after the # of a link.
/// Returns `undefined` for something else, and only the version if this app doesn't know it.
export function parseCode(content) {
	const [version, secret, key, signingKey, relay] = content.trim().split("#").at(-1).split("~");

	if (!/^\d+$/.test(version) || !secret) return undefined;

	if (version !== "1") return { version };

	return key && signingKey && /^wss?:\/\//.test(relay ?? "") ? { version, secret, key, signingKey, relay } : undefined;
}
