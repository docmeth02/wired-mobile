// Face ID, a finger or the code of the phone. The key is made by the system and only signs when the user has shown it, and the computer
// checks what was signed.

import { base64URL, decode } from "./link/bytes.js";

const challengeLength = 32;
const userLength = 16;
/// The only kind that the bouncer takes: ES256.
const algorithm = -7;

/// Whether this phone can do it.
export const canUsePasskey = async () => Boolean(await globalThis.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable());

/// Whoever says no, or waits too long, gets this one from the browser.
export const wasCancelled = ({ name }) => name === "NotAllowedError" || name === "AbortError";

const random = length => crypto.getRandomValues(new Uint8Array(length));

/// Makes a new one, which the system shows with this name. It has to follow a tap.
export async function createPasskey(name) {
	const { rawId, response } = await navigator.credentials.create({ publicKey: {
		rp: { id: location.hostname, name }, user: { id: random(userLength), name, displayName: name },
		// Nothing is proved with it yet, so nobody checks it.
		challenge: random(challengeLength), pubKeyCredParams: [{ type: "public-key", alg: algorithm }],
		authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "preferred", userVerification: "required" },
	} });

	return { id: base64URL(rawId), publicKey: base64URL(response.getPublicKey()) };
}

/// Proves that the user is there. It has to follow a tap, so nothing may be loaded in between.
export async function signWithPasskey(id, challenge) {
	const { rawId, response } = await navigator.credentials.get({ publicKey: {
		challenge: decode(challenge), rpId: location.hostname, userVerification: "required", allowCredentials: [{ type: "public-key", id: decode(id) }],
	} });

	return { id: base64URL(rawId), clientData: base64URL(response.clientDataJSON), authenticatorData: base64URL(response.authenticatorData), signature: base64URL(response.signature) };
}
