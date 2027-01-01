// What all tests need: a bouncer, and Chrome with a phone or an iPad that is paired with it. Another bouncer only has to have the
// same `address`, `code()` and `close()`; what tests do on the servers comes from `bouncer/world.mjs`. They need Chrome, and `npm ci` in
// this folder once. `npm test` there runs all of them.

import { chromium } from "playwright-core";
import { startBouncer } from "./bouncer/bouncer.mjs";
import { makeWorld } from "./bouncer/world.mjs";

/// When everything in the design happens.
const start = new Date("2026-12-30T10:17:00+01:00").getTime();
export const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
export const iPad = { viewport: { width: 1180, height: 820 }, deviceScaleFactor: 1, hasTouch: true };
export const computer = { viewport: { width: 1000, height: 800 }, deviceScaleFactor: 1 };

export const sleep = time => new Promise(resolve => setTimeout(resolve, time));

/// Waits until `find` returns something.
export async function wait(find, what, limit = 10_000) {
	const end = Date.now() + limit;

	while (Date.now() < end) {
		const found = await find();

		if (found) return found;

		await sleep(50);
	}

	throw new Error(`Waited too long for ${what}.`);
}

/// Everything that the bouncer has said is in the storage of the phone.
export const allStored = (page, bouncer) => wait(() => page.evaluate(async ({ epoch, number }) => {
	const { phoneStore } = await import("/js/data/storage.js");
	const session = await phoneStore.read("values", store => store.get("session"));

	return session?.epoch === epoch && session.number === number;
}, { epoch: bouncer.epoch, number: bouncer.number }), "everything to be stored");

/// What came after Safari 16.4, the oldest that the app is for. Without it, Chrome shows as well when the app needs something newer.
function forgetNewer() {
	const newer = [
		[Map, "groupBy"], [Object, "groupBy"], [Promise, "withResolvers"], [Promise, "try"], [Array, "fromAsync"], [URL, "canParse"], [URL, "parse"], [AbortSignal, "any"],
		[Uint8Array, "fromBase64"], [Uint8Array, "fromHex"], [Uint8Array.prototype, "toBase64"], [Uint8Array.prototype, "toHex"], [RegExp, "escape"],
		...["union", "intersection", "difference", "symmetricDifference", "isSubsetOf", "isSupersetOf", "isDisjointFrom"].map(name => [Set.prototype, name]),
		...["map", "filter", "take", "drop", "flatMap", "reduce", "toArray", "forEach", "some", "every", "find"].map(name => [globalThis.Iterator?.prototype, name]),
		[Element.prototype, "checkVisibility"], [Element.prototype, "togglePopover"], [Element.prototype, "moveBefore"], [globalThis, "requestIdleCallback"],
	];

	newer.forEach(([owner, name]) => { if (owner) delete owner[name]; });
}

/// Everything of one test: `device` is one of the above, and `options` are more of Playwright. `change(world)` comes before the start, and
/// `script` runs in the page before the app. Without `isPaired`, the page is only opened.
export async function begin({ device = phone, isPaired = true, options = {}, change = () => {}, replaced, worker = "block", place = "", script, browser: given } = {}) {
	const began = Date.now();
	let skipped = 0;
	const now = () => (start + Date.now() - began + skipped) / 1000;
	const world = makeWorld(now());

	change(world);

	const bouncer = await startBouncer({ servers: world.all, now, replaced });
	// Chrome shows notifications itself. Those that it gives to macOS are missing in its list for a while, or for good.
	const browser = given ?? await chromium.launch({ channel: "chrome", args: ["--disable-features=WebRtcHideLocalIpsWithMdns,SystemNotifications"] });
	const context = await browser.newContext({ ...device, locale: "en-US", timezoneId: "Europe/Berlin", serviceWorkers: worker, ...options });
	const page = await context.newPage();
	/// What must not happen in any test: errors of the page, and what its policy has forbidden.
	const errors = [];

	page.setDefaultTimeout(10_000);
	page.on("pageerror", error => errors.push(error.stack));
	page.on("console", message => message.type() === "error" && !/WebSocket|ERR_INTERNET|Failed to load resource/.test(message.text()) && errors.push(message.text()));
	await page.clock.install({ time: start + Date.now() - began });

	await context.addInitScript(forgetNewer);

	if (script) await page.addInitScript(script);

	const test = {
		world, bouncer, browser, context, page, errors, now,
		/// Lets time pass for the page and the bouncer.
		skip: async time => {
			skipped += time;
			await page.clock.fastForward(time);
		},
		open: address => page.goto(address),
		end: async () => {
			await browser.close();
			await bouncer.close();

			if (errors.length) throw new Error(`The page had errors:\n${errors.join("\n")}`);
		},
	};

	try {
		if (isPaired) {
			await page.goto(bouncer.code());
			await page.getByRole("button", { name: "Pair This Phone" }).click();
			await page.getByRole("button", { name: "Not Now" }).click();
			await page.getByText("It is you. The coat stays.").waitFor();

			if (place) await go(page, place);
		} else {
			await page.goto(bouncer.address);
		}
	} catch (error) {
		// Otherwise they keep the tests from ending.
		await browser.close();
		await bouncer.close();

		throw error;
	}

	return test;
}

export const go = (page, place) => page.evaluate(place => { location.hash = place; }, place);

/// Runs `work` with everything that `begin` returns and cleans up.
export const using = (options, work) => async () => {
	const test = await begin(options);

	try {
		await work(test);
	} catch (error) {
		await test.browser.close();
		await test.bouncer.close();

		throw test.errors.length ? new Error(`${error.stack}\nThe page had errors:\n${test.errors.join("\n")}`) : error;
	}

	await test.end();
};

export const entry = (page, text) => page.locator("#app .entry", { hasText: text });
export const field = page => page.getByRole("textbox").last();

export async function write(page, text) {
	await field(page).click();
	await page.keyboard.insertText(text);
	await page.getByRole("button", { name: "Send", exact: true }).last().click();
}
