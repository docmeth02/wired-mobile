// Reaches the bouncer directly, also through the routers of both sides. Another way that is open introduces them to each other.

import { call } from "./bouncer.js";
import { drained } from "./drained.js";
import { framed, unframe } from "./framing.js";
import { WayMissing } from "./way-missing.js";

const gatheringTime = 3_000;
const openTime = 15_000;
/// All browsers take messages of this size.
const messageSize = 16 * 1024;
/// So much may wait to be sent.
const maximumBuffer = 1024 * 1024;

function within(time, work, text) {
	return Promise.race([work, new Promise((_, reject) => setTimeout(() => reject(new Error(text)), time))]);
}

const when = (target, event) => new Promise(resolve => target.addEventListener(event, resolve, { once: true }));

/// The label says what the channel is for, see `WebRTCWay.swift`.
function openChannel(connection) {
	const channel = connection.createDataChannel("line");
	const closed = when(channel, "close");
	let sending = Promise.resolve();

	channel.binaryType = "arraybuffer";
	channel.bufferedAmountLowThreshold = maximumBuffer / 2;

	return {
		channel,
		opened: when(channel, "open"),
		/// One message after the other, in parts.
		send(message) {
			sending = sending.then(async () => {
				const data = framed(message);

				for (let start = 0; start < data.byteLength; start += messageSize) {
					if (channel.bufferedAmount > maximumBuffer) {
						await Promise.race([when(channel, "bufferedamountlow"), closed]);
					}

					channel.send(data.subarray(start, start + messageSize));
				}
			});

			return sending;
		},
		sent: () => sending.then(() => drained(channel)),
	};
}

/// Connects and opens the channel.
async function connect(bouncer) {
	if (!bouncer.webRTC) {
		throw new WayMissing("The bouncer has no WebRTC.");
	}

	const connection = new RTCPeerConnection({ iceServers: [{ urls: bouncer.webRTC }] });

	try {
		const opening = openChannel(connection);

		await connection.setLocalDescription();

		if (connection.iceGatheringState !== "complete") {
			// What was found until then has to do.
			await Promise.race([new Promise(resolve => {
				connection.onicegatheringstatechange = () => connection.iceGatheringState === "complete" && resolve();
			}), new Promise(resolve => setTimeout(resolve, gatheringTime))]);
		}

		const { answer } = await call(bouncer, "connect", { offer: connection.localDescription.sdp });

		await connection.setRemoteDescription({ type: "answer", sdp: answer });
		await within(openTime, opening.opened, `no direct connection, ${connection.iceConnectionState}`);

		return { connection, ...opening };
	} catch (error) {
		connection.close();

		throw error;
	}
}

/// A wire for `Line`.
export async function openWebRTCWire(bouncer) {
	const { connection, channel, send, sent } = await connect(bouncer);
	const end = reason => wire.closed?.(`the WebRTC connection has ended: ${reason}`);
	const wire = {
		send: data => { send(data).catch(error => end(error.message)); },
		sent,
		close: () => connection.close(),
	};
	// The bouncer says nothing before the phone does, so nobody misses anything.
	const receive = unframe(message => wire.received(message));

	channel.onmessage = ({ data }) => {
		try {
			receive(new Uint8Array(data));
		} catch (error) {
			end(error.message);
		}
	};
	channel.onclose = () => end("closed");
	connection.onconnectionstatechange = () => connection.connectionState === "failed" && end("failed");

	return wire;
}
