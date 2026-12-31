// Bytes, and text that stands for them.

/// More arguments at once are too many for some browsers.
const partLength = 32 * 1024;

export const bytes = text => new TextEncoder().encode(text);

export function base64(data) {
	const all = new Uint8Array(data);
	let text = "";

	for (let start = 0; start < all.length; start += partLength) {
		text += String.fromCharCode(...all.subarray(start, start + partLength));
	}

	return btoa(text);
}

/// Without the signs that mean something else in addresses. Keys are sent this way.
export const base64URL = data => base64(data).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

/// Takes both kinds.
export const decode = text => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), letter => letter.charCodeAt(0));

export function join(...parts) {
	const result = new Uint8Array(parts.reduce((length, part) => length + part.byteLength, 0));
	let start = 0;

	for (const part of parts) {
		result.set(new Uint8Array(part), start);
		start += part.byteLength;
	}

	return result;
}
