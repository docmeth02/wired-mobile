import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { entry, go, sleep, using, wait } from "./setup.mjs";

const maximumPart = 192 * 1024;

/// A photo of a camera: large, turned, and with the place where it was made.
function makePhoto(folder) {
	const file = join(folder, "photo.jpg");

	execFileSync("magick", ["-size", "3000x2000", "plasma:red-blue", "-quality", "95", "-set", "comment", "SECRET-PLACE", file]);
	turn(file);

	return file;
}

/// Says in the file that the camera was held upright, as a phone does it. Its left side is the top then.
function turn(file) {
	const exif = Buffer.from("457869660000" + "4d4d002a00000008" + "0001" + "011200030000000100060000" + "00000000", "hex");
	const length = Buffer.alloc(2);
	const photo = readFileSync(file);

	length.writeUInt16BE(exif.length + 2);
	writeFileSync(file, Buffer.concat([photo.subarray(0, 2), Buffer.from("ffe1", "hex"), length, exif, photo.subarray(2)]));
}

const isShown = image => image.evaluate(node => node.complete && node.naturalWidth > 0);

test("sends a photo smaller, turned and without what it says about the place", using({}, async ({ page, bouncer, world }) => {
	const folder = mkdtempSync(join(tmpdir(), "wired-classic-"));

	try {
		const photo = makePhoto(folder);

		assert.ok(readFileSync(photo).includes("SECRET-PLACE"));
		await page.getByRole("button", { name: "Add", exact: true }).click();

		const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("menuitem", { name: "Photo Library" }).click()]);

		await chooser.setFiles(photo);
		await page.getByRole("img", { name: "Picture 1" }).waitFor();
		await page.getByRole("button", { name: "Send", exact: true }).click();

		const { pictures: [id] } = await wait(() => bouncer.done.find(({ do: task }) => task === "say"), "the picture", 20_000);
		const { width, height } = world.harbor.pictures.get(id);
		const data = world.harbor.files.get(id);

		assert.equal(Math.max(width, height), 2048);
		assert.ok(height > width, `it is not turned: ${width} by ${height}`);
		assert.ok(!data.includes("SECRET-PLACE") && !data.includes("Exif"));
		assert.ok(bouncer.partSizes.every(size => size <= maximumPart), "a part is too large");
		await wait(async () => await page.locator(".pending").count() === 0, "the real line");
		await wait(() => isShown(page.locator("#app .entry").last().locator(".picture img")), "the picture on the page");
	} finally {
		rmSync(folder, { recursive: true });
	}
}));

test("the avatar: a section of a photo for all servers, and none again", using({ place: "#/harbor/more" }, async ({ page, bouncer }) => {
	const folder = mkdtempSync(join(tmpdir(), "wired-classic-"));
	const open = () => page.getByRole("button", { name: /^Alex/ }).click();
	const sent = () => bouncer.done.filter(({ do: task }) => task === "setIcon");
	const choose = async file => {
		const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Photo Library" }).click()]);

		await chooser.setFiles(file);
	};

	try {
		// Three stripes that stand upright, as the camera has turned it: red at the top, green in the middle, blue at the bottom.
		const photo = join(folder, "photo.jpg"), result = join(folder, "result");
		const color = () => execFileSync("magick", [result, "-format", `%[pixel:p{128,128}]`, "info:"], { encoding: "utf8" }).match(/\d+/g).slice(0, 3).map(Number);

		execFileSync("magick", ["-size", "1000x2000", "xc:red", "xc:lime", "xc:blue", "+append", "-set", "comment", "SECRET-PLACE", photo]);
		turn(photo);
		await open();
		writeFileSync(join(folder, "text.jpg"), "no picture");
		await choose(join(folder, "text.jpg"));
		await page.getByText("This picture can't be read.").waitFor();
		await choose(photo);

		const canvas = page.getByRole("img", { name: "Your picture" });
		const box = await canvas.boundingBox();
		const drag = async distance => {
			await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
			await page.mouse.down();
			await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + distance, { steps: 4 });
			await page.mouse.up();
		};
		const save = async () => {
			const count = sent().length;

			await page.getByRole("button", { name: "Save" }).click();
			await wait(() => sent().length > count, "the picture");

			const { data, server } = sent().at(-1);

			assert.equal(server, undefined);

			if (data) writeFileSync(result, Buffer.from(data, "base64"));

			return data;
		};

		await page.getByRole("slider", { name: "Size of the picture" }).fill("4");
		// The finger pulls the lower end into the square.
		for (let count = 0; count < 5; count++) await drag(-150);

		await save();

		const [red, green, blue] = color();

		assert.ok(blue > 180 && red < 90 && green < 90, `it is not the lower end of the turned photo: ${color()}`);

		const data = readFileSync(result);

		assert.equal(execFileSync("magick", ["identify", "-format", "%wx%h", result], { encoding: "utf8" }), "256x256");
		assert.ok(data.length <= 48 * 1024 && !data.includes("SECRET-PLACE") && !data.includes("Exif"));
		await wait(() => isShown(page.locator(".row.profile .avatar img")), "the avatar on the page");

		const own = [...bouncer.servers.values()].flatMap(({ people, user }) => people.filter(({ id }) => id === user));

		assert.ok(own.length > 1 && own.every(({ icon }) => icon.startsWith("own-")));

		await open();
		await page.getByRole("button", { name: "Remove Picture" }).click();
		assert.equal(await page.getByRole("button", { name: "Remove Picture" }).count(), 0);
		assert.equal(await save(), undefined);
		await wait(async () => await page.locator(".row.profile .avatar img").count() === 0, "the letter");

		// A real photo is too large as a PNG. This one is moved with the keys.
		execFileSync("magick", ["-size", "1200x800", "plasma:red-blue", "-attenuate", "0.5", "+noise", "Gaussian", photo]);
		await open();
		await choose(photo);

		const before = await canvas.evaluate(node => node.toDataURL());

		await canvas.press("ArrowRight");
		assert.notEqual(await canvas.evaluate(node => node.toDataURL()), before);
		await save();
		assert.equal(execFileSync("magick", ["identify", "-format", "%m %wx%h", result], { encoding: "utf8" }), "JPEG 256x256");
		assert.ok(readFileSync(result).length <= 48 * 1024);

		// Nothing is sent as long as the picture stays.
		await open();
		await page.getByRole("button", { name: "Save" }).click();
		await sleep(300);
		assert.equal(sent().length, 3);
	} finally {
		rmSync(folder, { recursive: true });
	}
}));

test("shows a picture, opens it, and keeps it on the phone", using({}, async ({ page, bouncer }) => {
	const picture = entry(page, "And this was the lighthouse walk").getByRole("button", { name: "Lighthouse at dusk.jpg" });

	await wait(() => isShown(picture.locator("img")), "the picture");
	await picture.click();
	await page.locator(".picture-viewer img").waitFor();
	await page.getByRole("button", { name: "Done" }).click();
	await page.locator("dialog").waitFor({ state: "detached" });
	// It comes from the phone now.
	bouncer.setReachable(false);
	await page.reload();
	await wait(() => isShown(picture.locator("img")), "the stored picture");
}));

/// The pictures that are stored on the phone.
const stored = page => page.evaluate(() => new Promise(resolve => {
	indexedDB.open("wired-classic").onsuccess = ({ target: { result: database } }) => {
		database.transaction("files").objectStore("files").getAllKeys().onsuccess = ({ target }) => {
			database.close();
			resolve(target.result.map(([, id]) => id));
		};
	};
}));

test("a picture goes from the phone with what it belongs to", using({}, async ({ page, bouncer, world: { harbor } }) => {
	const [first, second, third, old] = ["one", "two", "three", "old"].map(name => harbor.pictureNamed("harbor.jpg", name));
	const say = (text, ...pictures) => bouncer.say(harbor, { nick: "Mira", text, pictures });
	const removed = say("this will be removed", first), changed = say("this will be changed", second, third);
	const has = async ids => {
		const all = await stored(page);

		return [first, second, third, old].filter(({ id }) => all.includes(id)).map(({ name }) => name).join() === ids;
	};

	await wait(() => has("one,two,three"), "the pictures");
	bouncer.emit({ event: "removed", server: "harbor", keys: [removed.key] });
	bouncer.emit({ event: "edited", server: "harbor", entries: [{ ...changed, pictures: [third] }] });
	await wait(() => has("three"), "the end of two pictures");
	bouncer.message(harbor, harbor.people[0], { text: "from long ago", pictures: [old], date: bouncer.now() - 20 * 24 * 60 * 60 });
	await go(page, "#/harbor/messages/harbor%20mira");
	await wait(() => has("three,old"), "the picture of the message");
	await go(page, "#/harbor/more");
	await page.getByRole("button", { name: /^Keep Messages/ }).click();
	await page.getByRole("radio", { name: "7 days" }).click();
	await page.getByRole("button", { name: "Delete Older Messages" }).click();
	await wait(() => has("three"), "the end of the old picture");
}));

test("its place doesn't change when it comes", using({}, async ({ page }) => {
	const frame = page.locator(".picture").first();
	const { height, width } = await frame.boundingBox();

	assert.ok(Math.abs(width / height - 708 / 438) < 0.05);
}));

test("shows no file that is not a picture", using({ change: ({ harbor }) => {
	const picture = harbor.addPicture(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>".padEnd(64)), { format: "svg", width: 100, height: 100 });

	harbor.add({ nick: "Bo", text: "Look at this", date: Date.now() / 1000, pictures: [picture] });
} }, async ({ page }) => {
	await entry(page, "Look at this").getByText("The picture could not be loaded.").waitFor();
	assert.equal(await entry(page, "Look at this").locator(".picture img").count(), 0);
}));

test("takes no more pictures than the server, and lets one go again", using({}, async ({ page }) => {
	await page.getByRole("button", { name: "Add", exact: true }).click();

	const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("menuitem", { name: "Photo Library" }).click()]);
	const file = new URL("pictures/harbor.jpg", import.meta.url).pathname;

	await chooser.setFiles(Array(5).fill(file));
	await page.getByText("One message can have 4 pictures on this server.").waitFor();
	await page.getByRole("button", { name: "Remove the picture" }).first().click();
	await sleep(100);
	assert.equal(await page.locator(".attachments img").count(), 3);
}));

async function attach(page) {
	await page.getByRole("button", { name: "Add", exact: true }).click();

	const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("menuitem", { name: "Photo Library" }).click()]);

	await chooser.setFiles(new URL("pictures/harbor.jpg", import.meta.url).pathname);
	await page.getByRole("img", { name: "Picture 1" }).waitFor();
	await page.getByRole("button", { name: "Send", exact: true }).click();
}

test("a picture that takes minutes is sent all the same", using({}, async ({ page, bouncer, skip }) => {
	bouncer.holdsAnswers = true;
	await attach(page);
	await wait(() => bouncer.asked.some(({ do: task }) => task === "upload"), "the first part");

	for (let step = 0; step < 4; step += 1) {
		await skip(20_000);
		await sleep(700);
	}

	assert.equal(await page.locator(".entry.pending").count(), 1);
	assert.equal(await page.getByText("It did not work.").count(), 0);
	bouncer.releaseAnswers();
	await wait(() => bouncer.done.some(({ do: task, pictures }) => task === "say" && pictures?.length), "the picture", 20_000);
	assert.equal(bouncer.done.filter(({ do: task }) => task === "say").length, 1);
}));

test("says when a picture can't be sent, and doesn't blame the phone", using({}, async ({ page, bouncer }) => {
	bouncer.broken.add("upload");
	await attach(page);

	const line = page.locator(".entry.pending");

	await line.getByText("It did not work.").waitFor();
	assert.equal(await page.locator(".banner").count(), 0);
	bouncer.broken.clear();
	await line.getByRole("button", { name: "Send" }).click();
	await wait(() => bouncer.done.some(({ do: task, pictures }) => task === "say" && pictures?.length), "the picture");
}));

/// Runs in the page.
async function paces() {
	const { Pace } = await import("/js/data/pace.js");
	const pace = new Pace();
	const sizes = [pace.sizeOn("slow")];

	// 40 KB in a second, as iroh had it, and a fast one beside it.
	for (let count = 0; count < 3; count += 1) {
		const size = pace.sizeOn("slow");

		pace.note("slow", size, size / 40);
		sizes.push(pace.sizeOn("slow"));
	}

	pace.note("fast", pace.sizeOn("fast"), 20);
	pace.note("dead slow", pace.sizeOn("dead slow"), 60_000);

	return [...sizes, pace.sizeOn("fast"), pace.sizeOn("dead slow")];
}

test("each part takes about a second, on any way", using({}, async ({ page }) => {
	const [first, ...rest] = await page.evaluate(paces);

	assert.equal(first, 32 * 1024);
	assert.deepEqual(rest, [40_000, 40_000, 40_000, 192 * 1024, 8 * 1024]);
}));

test("loads a picture that the bouncer has not seen since it was started", using({}, async ({ page, bouncer, world }) => {
	const { harbor } = world;

	bouncer.message(harbor, harbor.people[0], { text: "Look", pictures: [harbor.pictureNamed("harbor.jpg", "Harbor.jpg")] });
	await wait(() => bouncer.devices.values().next().value.confirmed === bouncer.mail, "the confirmation");
	bouncer.forget();
	await page.getByRole("button", { name: "Connection to Mac mini: Detour" }).waitFor({ timeout: 15_000 });
	await page.evaluate(() => { location.hash = "#/harbor/messages/harbor%20mira"; });
	await wait(() => isShown(page.locator(".message .picture img")), "the picture");
	assert.ok(bouncer.asked.filter(({ do: task }) => task === "picture").every(({ size }) => size > 0));
}));

test("the data saver loads pictures with a tap and no avatars, and shows what is on the phone already", using({}, async ({ page, bouncer }) => {
	const asked = () => bouncer.asked.filter(({ do: task }) => ["picture", "icon"].includes(task));
	const saver = isOn => page.getByRole("switch", { name: /^Data Saver/, checked: isOn });
	const go = place => page.evaluate(place => { location.hash = place; }, place);
	const picture = page.locator("#app .entry .picture").first();

	// What the first look has loaded is forgotten again.
	await wait(() => isShown(picture.locator("img")), "the picture");
	await go("#/harbor/more");
	await saver(false).click();
	await saver(true).waitFor();
	await page.evaluate(async () => {
		const { phoneStore } = await import("/js/data/storage.js");

		await phoneStore.transact("files", "readwrite", transaction => transaction.objectStore("files").clear());
	});
	bouncer.asked.length = 0;
	await page.reload();
	await saver(true).waitFor();
	await go("#/harbor/chat");
	await picture.getByText(/^Load the picture \(.+B\)$/).waitFor();
	await sleep(500);
	assert.deepEqual(asked(), []);
	assert.equal(await page.locator("#app .avatar img").count(), 0);

	// The tap also works when the page was left for so long that the picture was let go.
	await go("#/harbor/messages");
	await sleep(2_500);
	await go("#/harbor/chat");
	await picture.getByText(/^Load the picture/).waitFor();
	await picture.click();
	await wait(() => isShown(picture.locator("img")), "the picture that was wanted");
	assert.ok(asked().length > 0 && asked().every(({ do: task }) => task === "picture"));

	// It is on the phone now, so it needs no other tap.
	bouncer.asked.length = 0;
	await page.reload();
	await wait(() => isShown(picture.locator("img")), "the picture from the phone");
	assert.deepEqual(asked(), []);

	await go("#/harbor/more");
	await saver(true).click();
	await go("#/harbor/chat");
	await wait(async () => await page.locator("#app .entry .avatar img").count() > 0, "the avatars");
}));

test("a photo that was sent is not loaded again", using({}, async ({ page, bouncer }) => {
	const folder = mkdtempSync(join(tmpdir(), "wired-classic-"));

	try {
		await page.getByRole("button", { name: "Add", exact: true }).click();

		const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("menuitem", { name: "Photo Library" }).click()]);

		await chooser.setFiles(makePhoto(folder));
		await page.getByRole("img", { name: "Picture 1" }).waitFor();
		await page.getByRole("button", { name: "Send", exact: true }).click();

		const { pictures: [id] } = await wait(() => bouncer.done.find(({ do: task }) => task === "say"), "the picture", 20_000);

		await wait(async () => await page.locator(".pending").count() === 0, "the real line");
		await wait(() => isShown(page.locator("#app .entry").last().locator(".picture img")), "the picture on the page");
		assert.ok(!bouncer.asked.some(({ do: task, id: other }) => task === "picture" && other === id), "it was loaded again");
	} finally {
		rmSync(folder, { recursive: true });
	}
}));
