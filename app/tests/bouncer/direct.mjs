// The bouncer's end of the direct way. Node has no WebRTC, so another page of the browser has it, and passes everything on.

/// Runs in the page. `passOn(data)` and `ended()` lead to the bouncer.
async function answer(offer) {
	const { framed, unframe } = await import("/js/link/framing.js");
	const { base64, decode } = await import("/js/link/bytes.js");
	const connection = new RTCPeerConnection();

	connection.ondatachannel = ({ channel }) => {
		const receive = unframe(message => window.passOn(base64(message)));

		channel.binaryType = "arraybuffer";
		channel.onmessage = ({ data }) => receive(new Uint8Array(data));
		channel.onclose = () => window.ended();
		window.say = text => {
			const data = framed(decode(text));

			for (let start = 0; start < data.byteLength; start += 16_384) channel.send(data.subarray(start, start + 16_384));
		};
		window.end = () => connection.close();
	};
	await connection.setRemoteDescription({ type: "offer", sdp: offer });
	await connection.setLocalDescription();
	await new Promise(resolve => {
		const check = () => connection.iceGatheringState === "complete" && resolve();

		connection.onicegatheringstatechange = check;
		check();
	});

	return connection.localDescription.sdp;
}

/// Lets the bouncer accept direct ways. Returns a function that cuts the present one.
export async function acceptDirectWays(bouncer, browser) {
	const page = await browser.newPage();
	let line;

	await page.goto(`${bouncer.address}symbols.svg`);
	await page.exposeFunction("passOn", text => line.receive(Buffer.from(text, "base64")));
	await page.exposeFunction("ended", () => bouncer.lines.delete(line));
	bouncer.introduce = async offer => {
		line = bouncer.addLine({ send: data => page.evaluate(text => window.say(text), Buffer.from(data).toString("base64")), close: () => page.evaluate(() => window.end()) });

		return page.evaluate(answer, offer);
	};

	return () => page.evaluate(() => window.end());
}
