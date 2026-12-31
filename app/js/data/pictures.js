// Pictures on their way in both directions, in parts so that they don't hold up the chat.

import { base64, decode, join } from "../link/bytes.js";
import { AskError } from "../link/session.js";
import { announce } from "./changes.js";
import { Pace } from "./pace.js";

/// What all pictures of one computer may need on this phone. The ones that nobody has seen for the longest time go first.
const maximumStored = 150 * 1024 * 1024;
const usePrecision = 24 * 60 * 60 * 1000;
const longestSide = 2048;
const quality = 0.85;
/// For a picture that has to fit into few bytes, one after the other.
const smallQualities = [0.9, 0.8, 0.65, 0.5, 0.3];
/// Safari draws nothing on much larger ones.
const largestCanvas = 4096;
/// Larger ones with transparent parts become JPEG as well.
const maximumPNG = 1024 * 1024;
/// What an `img` may get. Anything else could be more than a picture.
const formats = { jpeg: "image/jpeg", jpg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp" };
/// The most that are loaded at the same time.
const maximumLoads = 3;
/// A larger one takes up to a minute on the slow detour, and everything else waits meanwhile.
const slowSize = 200_000;

/// Draws a picture from a file on a canvas, not larger than one of these: its longest or its shortest side. As it is drawn anew,
/// everything is gone that it said about the place, the time and the camera.
export async function drawSmaller(file, { longest = Infinity, shortest = Infinity }) {
	// Not by `createImageBitmap`, as older versions of Safari can't turn a picture there as the file says.
	const source = new Image();
	const address = URL.createObjectURL(file);
	const canvas = document.createElement("canvas");

	try {
		source.src = address;
		await source.decode();

		const { naturalWidth: width, naturalHeight: height } = source;
		const scale = Math.min(1, longest / Math.max(width, height), shortest / Math.min(width, height), largestCanvas / Math.max(width, height));

		canvas.width = Math.max(1, Math.round(width * scale));
		canvas.height = Math.max(1, Math.round(height * scale));
		canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
	} finally {
		URL.revokeObjectURL(address);
	}

	return canvas;
}

const encode = (canvas, type, quality) => new Promise((resolve, reject) => {
	canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("The picture could not be made smaller.")), type, quality);
});

function encodeJPEG(canvas, quality) {
	const context = canvas.getContext("2d");

	// It has no transparency, and would show black there.
	context.save();
	context.globalCompositeOperation = "destination-over";
	context.fillStyle = "#fff";
	context.fillRect(0, 0, canvas.width, canvas.height);
	context.restore();

	return encode(canvas, "image/jpeg", quality);
}

/// Makes a picture small enough.
export async function shrink(file) {
	const canvas = await drawSmaller(file, { longest: longestSide });
	let result = file.type === "image/png" ? await encode(canvas, "image/png") : undefined;

	if (!result || result.size > maximumPNG) {
		result = await encodeJPEG(canvas, quality);
	}

	return { type: result.type, width: canvas.width, height: canvas.height, data: await result.arrayBuffer() };
}

/// The best file of a small canvas that needs at most `maximum` bytes. A PNG comes first, as it keeps what is transparent.
export async function encodeSmall(canvas, maximum) {
	let result = await encode(canvas, "image/png");

	for (const quality of smallQualities) {
		if (result.size <= maximum) break;

		result = await encodeJPEG(canvas, quality);
	}

	if (result.size > maximum) throw new Error("The picture could not be made small enough.");

	return result.arrayBuffer();
}

const uploadPace = new Pace();
const downloadPace = new Pace();

/// Brings the pictures of an item of the outbox to the server and returns them with their numbers. `isWanted()` is false as soon as
/// nobody needs them any more.
export async function upload(access, { body, files }, isWanted) {
	const { epoch: began } = access.session;
	// A bouncer that has begun anew doesn't have the parts before, so all of them have to go there again.
	const maySend = epoch => epoch === began && isWanted();
	const result = [];

	try {
		for (const file of files) {
			if (file.picture) {
				result.push(file);
			} else {
				const picture = await uploadOne(access, body.server, file.data, maySend);

				await access.pictures.keep(body.server, picture, file.type.split("/")[1], file.data);
				result.push({ ...file, picture });
			}
		}
	} catch (error) {
		// The message itself has not been sent, so there is no doubt as with other answers that don't come.
		throw ["unanswered", "noAnswer"].includes(error.code) ? new AskError({ code: "failed", text: error.text }) : error;
	}

	return result;
}

async function uploadOne(access, server, data, maySend) {
	const upload = crypto.randomUUID();
	const total = data.byteLength;
	let offset = 0, answer;

	while (offset < total) {
		const way = access.session.used?.name;
		const part = data.slice(offset, offset + uploadPace.sizeOn(way));
		const began = performance.now();

		answer = await access.ask({ do: "upload", server, upload, offset, total, data: base64(part) }, { maySend, isLasting: true });
		offset += part.byteLength;

		// With the last one, the bouncer brings the picture to the server.
		if (offset < total) uploadPace.note(way, part.byteLength, performance.now() - began);
	}

	if (!answer?.picture) throw new AskError({ code: "failed" });

	return answer.picture.id;
}

/// Loads what is shown and keeps it on the phone. Whoever shows one gets an address for an `img` until it lets go.
export class Pictures {
	/// By server and identifier: the address, how many show it, or why there is none. `isLeftOut` if it only comes when the user asks.
	shown = new Map();
	queue = [];
	loads = 0;

	constructor(access) {
		this.access = access;
	}

	/// `picture` has `id`, and the bouncer gives it for `question`. Returns `{ address, failure, isLeftOut }`, all missing while it is on the way.
	hold(server, id, question) {
		const name = JSON.stringify([server, id]);
		let holder = this.shown.get(name);

		if (!holder) {
			holder = { users: 0, server, id, question };
			this.shown.set(name, holder);
			this.queue.push(holder);
			this.loadNext();
		}

		holder.users += 1;

		return holder;
	}

	release(server, id) {
		const name = JSON.stringify([server, id]);
		const holder = this.shown.get(name);

		if (!holder) return;

		holder.users -= 1;

		if (!holder.users) {
			// It may be shown again at once, for example when a line is drawn anew.
			setTimeout(() => {
				if (!holder.users && this.shown.get(name) === holder) {
					this.shown.delete(name);
					this.queue = this.queue.filter(waiting => waiting !== holder);
					URL.revokeObjectURL(holder.address);
				}
			}, 2_000);
		}
	}

	/// The user wants this one, whatever it costs.
	ask(holder) {
		holder.isAsked = true;
		this.tryAgain();
	}

	/// Those that have failed, for example when there is a way to the bouncer again, and those that were left out but may be loaded now.
	tryAgain() {
		for (const holder of this.shown.values()) {
			if (holder.failure || holder.isLeftOut && this.mayLoad(holder)) {
				holder.failure = undefined;
				holder.isLeftOut = false;
				this.queue.push(holder);
			}
		}

		this.loadNext();
	}

	mayLoad({ isAsked, question }) {
		const { settings, session } = this.access;

		return isAsked || !settings.values.savesData && !(session?.state === "slowDetour" && question.size > slowSize);
	}

	loadNext() {
		while (this.loads < maximumLoads && this.queue.length) {
			// The last one that was asked for is where the user is now.
			const holder = this.queue.pop();

			this.loads += 1;
			this.load(holder).then(picture => {
				if (picture) {
					holder.address = URL.createObjectURL(new Blob([picture.data], { type: formats[picture.format] }));
				} else {
					holder.isLeftOut = true;
				}
			}).catch(error => {
				console.info(`A picture could not be loaded: ${error.message}`);
				holder.failure = error;
			}).finally(() => {
				this.loads -= 1;
				announce("pictures");
				this.loadNext();
			});
		}
	}

	/// Returns nothing if it is not on this phone and may not be loaded.
	async load(holder) {
		const { server, id, question } = holder;
		const known = await this.access.storage.read("files", files => files.get([server, id]));

		if (known) {
			const data = await this.access.storage.openBytes(known.sealed);

			// Not each time, as the whole picture is written again.
			if (Date.now() - known.usedAt > usePrecision) {
				await this.store({ ...known, usedAt: Date.now() }, holder);
			}

			return { data, format: known.format };
		}

		if (!this.mayLoad(holder)) return undefined;

		const parts = [];
		let answer, size = 0;

		do {
			const way = this.access.session?.used?.name;
			const began = performance.now();

			answer = await this.access.ask({ ...question, server, ...question.do === "picture" ? { offset: size, length: downloadPace.sizeOn(way) } : {} });

			const part = decode(answer.data);

			// For the first one, the bouncer may have to get the picture from the server.
			if (size) downloadPace.note(way, part.byteLength, performance.now() - began);

			parts.push(part);
			size += part.byteLength;
		} while (parts.at(-1).byteLength && size < (answer.total ?? 0));

		if (!formats[answer.format]) {
			throw new Error(`The format “${answer.format}” is not known.`);
		}

		const data = join(...parts);

		await this.keep(server, id, answer.format, data, holder);

		return { data, format: answer.format };
	}

	/// What they belonged to is gone from this phone. If something else shows one of them as well, it is loaded again. Without `ids`, all of
	/// the server are being deleted already, so this only keeps those from coming back that are on their way.
	async forget(server, ids) {
		for (const holder of this.shown.values()) {
			if (holder.server === server && (ids?.includes(holder.id) ?? true)) holder.isForgotten = true;
		}

		if (!ids) return;

		await this.access.storage.transact("files", "readwrite", transaction => { ids.forEach(id => transaction.objectStore("files").delete([server, id])); });
	}

	/// Also what this phone has sent, so that it isn't loaded again to be shown. `holder` is who has loaded it, if somebody has.
	async keep(server, id, format, data, holder) {
		await this.store({ server, id, format, size: data.byteLength, usedAt: Date.now(), sealed: await this.access.storage.sealBytes(data) }, holder);
	}

	/// It can be loaded again, so a full phone is no reason to show nothing.
	async store(record, holder) {
		try {
			await this.access.storage.transact("files", "readwrite", transaction => {
				// What it belongs to can have gone while it was on its way.
				if (holder?.isForgotten) return;

				const files = transaction.objectStore("files");
				let sum = 0;

				files.put(record);
				// The index has the size, so that no picture has to be read for this.
				files.index("use").openKeyCursor(null, "prev").onsuccess = ({ target: { result: cursor } }) => {
					if (!cursor) return;

					sum += cursor.key[1];

					if (sum > maximumStored) {
						files.delete(cursor.primaryKey);
					}

					cursor.continue();
				};
			});
		} catch (error) {
			console.warn(error);
		}
	}
}
