const lookPause = 30;

/// Returns when nothing waits any more in a WebSocket or a channel of WebRTC, or when it is not open. Neither tells by itself.
export async function drained(target) {
	while (target.bufferedAmount > 0 && [WebSocket.OPEN, "open"].includes(target.readyState)) {
		await new Promise(resolve => setTimeout(resolve, lookPause));
	}
}
