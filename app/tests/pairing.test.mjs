// The first start, from the Home Screen to the chat.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";
import { phone, using } from "./setup.mjs";

const codePicture = new URL("pictures/code.png", import.meta.url).pathname;
const unpaired = { isPaired: false };

test("pairs with a link, and is still paired after a restart", using(unpaired, async ({ page, bouncer }) => {
	await page.goto(bouncer.code());
	await page.getByLabel("Name of this phone").fill("iPhone of Alex");
	assert.equal(new URL(page.url()).hash, "", "the secret stays in the address");
	await page.getByRole("button", { name: "Pair This Phone" }).click();
	await page.getByText("Paired with Mac mini").waitFor();
	await page.getByRole("button", { name: "Not Now" }).click();
	await page.getByText("It is you. The coat stays.").waitFor();
	assert.deepEqual([...bouncer.devices.values()].map(({ name }) => name), ["iPhone of Alex"]);
	await page.reload();
	await page.getByText("It is you. The coat stays.").waitFor();
	assert.equal(await page.getByRole("button", { name: "Not Now" }).count(), 0);
}));

test("says what is wrong with a code", using(unpaired, async ({ page, bouncer }) => {
	const paste = async code => {
		await page.getByRole("button", { name: "Paste the Link of the Code" }).click();
		await page.getByRole("textbox", { name: "Link of the code" }).fill(code);
		await page.getByRole("button", { name: "Continue" }).click();
	};

	await paste("https://example.org/#something");
	await page.getByText("This is not a pairing code of Wired Classic.").waitFor();
	await page.keyboard.press("Escape");
	await paste("https://app.example/#7~abc~def");
	await page.getByText("This code is from a newer version.").waitFor();
	await page.keyboard.press("Escape");

	const code = bouncer.code();

	bouncer.secrets.set(code.split("~")[1], true);
	await paste(code);
	await page.getByRole("button", { name: "Pair This Phone" }).click();
	await page.getByText("This code was used already or is too old.").waitFor();
	bouncer.setReachable(false);
	await page.getByRole("button", { name: "Pair This Phone" }).click();
	await page.getByText("Your computer can't be reached.").waitFor();
	bouncer.setReachable(true);
	await page.getByRole("button", { name: "Use Another Code" }).click();
	await page.getByRole("button", { name: "Scan with the Camera" }).waitFor();
}));

test("reads the code in a photo", using(unpaired, async ({ page }) => {
	await page.locator("input[type=file]").setInputFiles(new URL("pictures/harbor.jpg", import.meta.url).pathname);
	await page.getByText("There is no pairing code in this picture.").waitFor();
	await page.locator("input[type=file]").setInputFiles(codePicture);
	await page.getByText("The code was read").waitFor();
}));

test("reads the code with the camera", async () => {
	const folder = mkdtempSync(join(tmpdir(), "wired-classic-"));
	const film = join(folder, "code.mjpeg");

	execFileSync("ffmpeg", ["-loglevel", "error", "-loop", "1", "-i", codePicture, "-t", "2", "-r", "10", "-pix_fmt", "yuvj420p", "-q:v", "2", film]);
	const browser = await chromium.launch({ channel: "chrome", args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-video-capture=${film}`] });

	try {
		await using({ ...unpaired, browser }, async ({ page }) => {
			await page.getByRole("button", { name: "Scan with the Camera" }).click();
			await page.getByText("The code was read").waitFor();
		})();
	} finally {
		await browser.close();
		rmSync(folder, { recursive: true });
	}
});

test("asks for the Home Screen in Safari on an iPhone", using({ ...unpaired, script: () => {
	Object.defineProperty(Navigator.prototype, "standalone", { value: false });
	Object.defineProperty(Navigator.prototype, "maxTouchPoints", { value: 5 });
} }, async ({ page }) => {
	await page.getByRole("heading", { name: "Add it to your Home Screen first" }).waitFor();
	assert.equal(await page.getByRole("button").count(), 0, "something can be set up");
}));

test("a second code changes nothing", using({ device: phone }, async ({ page, bouncer }) => {
	await page.goto(bouncer.code());
	await page.getByText("This phone is paired with Mac mini already.").waitFor();
	await page.getByText("It is you. The coat stays.").waitFor();
	assert.equal(bouncer.devices.size, 1);
}));

test("a second window waits, and can take over", using({}, async ({ context, page, bouncer }) => {
	const other = await context.newPage();

	await other.goto(bouncer.address);
	await other.getByText("Wired Classic is open in another window").waitFor();
	await other.getByRole("button", { name: "Use Here" }).click();
	await other.getByText("It is you. The coat stays.").waitFor();
	await page.getByText("Wired Classic is open in another window").waitFor();
}));

test("a lost answer doesn't use up the code", using(unpaired, async ({ page, bouncer }) => {
	const pair = page.getByRole("button", { name: "Pair This Phone" });
	const code = bouncer.code();

	bouncer.lostPairings = 3;
	await page.goto(code);
	await pair.click();
	// It has tried twice by itself.
	await page.getByText("Your computer can't be reached.").waitFor();
	assert.equal(bouncer.lostPairings, 1);
	// Once more by the user, after the app was opened anew.
	await page.goto("about:blank");
	await page.goto(code);
	await pair.click();
	await page.getByText("Paired with Mac mini").waitFor();
	assert.equal(bouncer.lostPairings, 0);
	assert.equal(bouncer.devices.size, 1);
	await page.getByRole("button", { name: "Not Now" }).click();
	await page.getByText("It is you. The coat stays.").waitFor();
}));

test("another phone can't use a code once more", using(unpaired, async ({ page, bouncer, browser }) => {
	const code = bouncer.code();
	const other = await (await browser.newContext(phone)).newPage();

	for (const [each, text] of [[page, "Paired with Mac mini"], [other, "This code was used already or is too old."]]) {
		await each.goto(code);
		await each.getByRole("button", { name: "Pair This Phone" }).click();
		await each.getByText(text).waitFor();
	}

	assert.equal(bouncer.devices.size, 1);
}));
