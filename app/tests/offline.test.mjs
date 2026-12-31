// The app without a network, and how a new version comes.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { entry, using, wait } from "./setup.mjs";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const isKept = page => page.evaluate(async () => (await navigator.serviceWorker.ready).active.state === "activated" && Boolean(navigator.serviceWorker.controller));

test("the list of files is up to date", () => {
	execFileSync("node", [new URL("../release.mjs", import.meta.url).pathname, "--check"]);
});

test("opens without a network, with everything that was there", using({ worker: "allow" }, async ({ page, bouncer, context }) => {
	await wait(() => isKept(page), "the worker");
	// It is shown a moment before it is stored.
	await wait(() => page.evaluate(async () => {
		const { phoneStore } = await import("/js/data/storage.js");

		return await phoneStore.read("servers", servers => servers.count()) > 0;
	}), "the servers in the storage");
	bouncer.setReachable(false);
	await context.setOffline(true);
	await page.reload();
	await entry(page, "It is you. The coat stays.").waitFor();
	// The app says so after eight seconds.
	await page.getByText("Mac mini can't be reached").waitFor({ timeout: 20_000 });
	await page.getByRole("button", { name: "Boards" }).click();
	await page.getByText("Lighthouse Walks").waitFor();
	// Another place of the same app is no other file.
	await page.goto(`${bouncer.address}#/harbor/messages`);
	await page.getByRole("heading", { name: "Messages" }).waitFor();
}));

test("a new version is offered, and starts when the user wants it", async () => {
	const changed = {};

	await using({ worker: "allow", replaced: path => changed[path] }, async ({ page }) => {
		await wait(() => isKept(page), "the worker");

		// Half of a new version, as while it is being put on the server. It must not be taken.
		changed["/sw.js"] = read("sw.js").replace(/^.*\n/, "// Version two\n");
		changed["/files.js"] = read("files.js").replace(/version = "[^"]+"/, 'version = "two"').replace(/("js\/texts\.js": ")[^"]+/, "$1another");
		await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update().catch(() => {}));
		await page.waitForTimeout(1_000);
		assert.deepEqual(await page.evaluate(async () => {
			const { installing, waiting } = await navigator.serviceWorker.getRegistration();

			return [installing, waiting].map(Boolean);
		}), [false, false]);
		assert.equal(await page.locator("#app .entry").count() > 0, true);

		changed["/files.js"] = read("files.js").replace(/version = "[^"]+"/, 'version = "three"');
		changed["/sw.js"] = read("sw.js").replace(/^.*\n/, "// Version three\n");
		await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
		await Promise.all([page.waitForEvent("load", { timeout: 15_000 }), page.getByRole("button", { name: "Restart" }).click()]);
		await entry(page, "It is you. The coat stays.").waitFor();
		assert.deepEqual(await page.evaluate(() => caches.keys()), ["app three"]);
	})();
});
