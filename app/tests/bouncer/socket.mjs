// The server's side of WebSockets, as much of it as the tests need.

import { createHash } from "node:crypto";

const magic = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const [continuation, textFrame, binaryFrame, closeFrame, pingFrame, pongFrame] = [0, 1, 2, 8, 9, 10];

/// Takes over a request for an upgrade. The result calls `received(data)` with a string or a `Buffer`, and `closed()`.
export function accept(request, socket) {
	const key = createHash("sha1").update(request.headers["sec-websocket-key"] + magic).digest("base64");
	let buffer = Buffer.alloc(0), parts = [], kind;

	socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`);

	const sendFrame = (opcode, data) => {
		const { length } = data;
		const head = length < 126 ? Buffer.from([0x80 | opcode, length]) : length < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);

		if (length >= 126) {
			head[0] = 0x80 | opcode;
			head[1] = length < 65536 ? 126 : 127;

			if (length < 65536) {
				head.writeUInt16BE(length, 2);
			} else {
				head.writeBigUInt64BE(BigInt(length), 2);
			}
		}

		if (!socket.destroyed) socket.write(Buffer.concat([head, data]));
	};
	const result = {
		received: () => {}, closed: () => {},
		send: data => typeof data === "string" ? sendFrame(textFrame, Buffer.from(data)) : sendFrame(binaryFrame, Buffer.from(data)),
		close: (code = 1000, reason = "") => {
			const data = Buffer.alloc(2 + Buffer.byteLength(reason));

			data.writeUInt16BE(code);
			data.write(reason, 2);
			sendFrame(closeFrame, data);
			socket.end();
		},
	};
	const handle = (opcode, isLast, data) => {
		if (opcode === closeFrame) {
			result.close();
		} else if (opcode === pingFrame) {
			sendFrame(pongFrame, data);
		} else if (opcode !== pongFrame) {
			kind = opcode === continuation ? kind : opcode;
			parts.push(data);

			if (isLast) {
				const whole = Buffer.concat(parts);

				parts = [];
				result.received(kind === textFrame ? whole.toString() : whole);
			}
		}
	};

	socket.on("data", chunk => {
		buffer = Buffer.concat([buffer, chunk]);

		while (buffer.length >= 2) {
			let length = buffer[1] & 0x7f, start = 2;

			if (length === 126) {
				if (buffer.length < 4) return;

				[length, start] = [buffer.readUInt16BE(2), 4];
			} else if (length === 127) {
				if (buffer.length < 10) return;

				[length, start] = [Number(buffer.readBigUInt64BE(2)), 10];
			}

			// Those of a browser are always masked.
			const end = start + 4 + length;

			if (buffer.length < end) return;

			const mask = buffer.subarray(start, start + 4);
			const data = Buffer.from(buffer.subarray(start + 4, end));

			for (let index = 0; index < data.length; index += 1) data[index] ^= mask[index % 4];

			const [first] = buffer;

			buffer = buffer.subarray(end);
			handle(first & 0x0f, Boolean(first & 0x80), data);
		}
	});
	socket.on("error", () => socket.destroy());
	socket.on("close", () => result.closed());

	return result;
}
