// Whole messages on a stream of bytes: each begins with its length, four bytes.

import { join } from "./bytes.js";

const lengthSize = 4;
/// The largest of docs/phone.md, and what encryption adds.
const maximumLength = 4 * 1024 * 1024 + 1024;

export function framed(message) {
	const length = new Uint8Array(lengthSize);

	new DataView(length.buffer).setUint32(0, message.byteLength);

	return join(length, message);
}

/// Returns a function that takes the parts as they come, and calls `received` with each message. It throws if one is too large.
export function unframe(received) {
	/// What is being filled: first the length, then the message that has it.
	let buffer = new Uint8Array(lengthSize), filled = 0, isLength = true;

	const expect = size => {
		[buffer, filled] = [new Uint8Array(size), 0];
	};
	const finish = () => {
		const whole = buffer;

		if (isLength) {
			const length = new DataView(whole.buffer).getUint32(0);

			if (length > maximumLength) throw new Error("a message is too large");

			isLength = false;
			expect(length);
		} else {
			isLength = true;
			expect(lengthSize);
			received(whole);
		}
	};

	return part => {
		let offset = 0;

		while (offset < part.byteLength) {
			const piece = part.subarray(offset, offset + buffer.byteLength - filled);

			buffer.set(piece, filled);
			filled += piece.byteLength;
			offset += piece.byteLength;

			// More than once for a message without content.
			while (filled === buffer.byteLength) finish();
		}
	};
}
