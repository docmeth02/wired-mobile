// Reads a QR code from the camera or from a picture.

/// Enough for the code in a photo of a whole screen, and still quick.
const longestSide = 1600;
let reading;

/// The reader is large and only needed once, so it comes when somebody scans. It puts itself into `self`.
async function reader() {
	reading ??= import("../vendor/jsQR.js");
	await reading;

	return self.jsQR;
}

async function readCode(source, sourceWidth, sourceHeight) {
	const read = await reader();
	const scale = Math.min(1, longestSide / Math.max(sourceWidth, sourceHeight));
	const [width, height] = [sourceWidth, sourceHeight].map(side => Math.round(side * scale));
	const canvas = Object.assign(document.createElement("canvas"), { width, height });
	const context = canvas.getContext("2d", { willReadFrequently: true });

	context.drawImage(source, 0, 0, width, height);

	return read(context.getImageData(0, 0, width, height).data, width, height)?.data;
}

/// The text of the code in a picture, or `undefined` if there is none.
export async function readPicture(file) {
	const image = new Image();

	image.src = URL.createObjectURL(file);

	try {
		await image.decode();

		return await readCode(image, image.naturalWidth, image.naturalHeight);
	} finally {
		URL.revokeObjectURL(image.src);
	}
}

/// Shows the camera in `video` until there is a code that `accept` takes, or `signal` says that it is enough. It throws if there is no
/// camera or the user doesn't allow it.
export async function scan(video, accept, signal) {
	const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });

	try {
		video.srcObject = stream;
		await video.play();

		while (!signal.aborted) {
			await new Promise(requestAnimationFrame);

			const content = video.videoWidth ? await readCode(video, video.videoWidth, video.videoHeight) : undefined;

			if (content && accept(content)) return;
		}
	} finally {
		stream.getTracks().forEach(track => track.stop());
	}
}
