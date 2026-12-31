// The pages of the first start that need something of the phone, and that everything can be used without seeing it.

import assert from "node:assert/strict";
import test from "node:test";
import { computer, entry, go, iPad, phone, using, wait } from "./setup.mjs";

/// Runs in the page: buttons and fields without a name, and those that a finger can miss.
function lookForProblems() {
	const problems = [];
	const host = [...document.querySelectorAll("dialog")].at(-1) ?? document.body;

	for (const node of host.querySelectorAll("button, a, input, textarea, [contenteditable], [role=button]")) {
		const { width, height } = node.getBoundingClientRect();

		if (!width || node.closest("[inert], [aria-hidden=true]")) continue;

		const name = node.getAttribute("aria-label") || node.textContent.trim() || node.labels?.[0]?.textContent || node.placeholder;
		// What is around may belong to it as well.
		const around = parseFloat(getComputedStyle(node, "::before").height) || 0;

		if (!name) problems.push(`no name: ${node.outerHTML.slice(0, 120)}`);

		if (node.localName !== "a" && Math.max(height, around) < 43.5) problems.push(`${Math.round(height)} high: ${node.outerHTML.slice(0, 120)}`);

		if (node.matches("input, textarea, [contenteditable]") && parseFloat(getComputedStyle(node).fontSize) < 16) problems.push(`iOS would zoom: ${node.outerHTML.slice(0, 120)}`);
	}

	return problems;
}

const places = ["chat", "messages", "boards", "more", "more/access"];

for (const [name, device] of Object.entries({ phone, iPad })) {
	test(`everything has a name and is large enough on the ${name}`, using({ device }, async ({ page, bouncer, world }) => {
		const [, walks] = world.harbor.boards;
		const topic = world.harbor.topics.find(({ board }) => board === walks.id);

		bouncer.message(world.harbor, world.harbor.people[0], { text: "Hello" });

		for (const place of [...places, "messages/harbor%20mira", `boards/${walks.id}`, `boards/${walks.id}/${topic.first.id}`]) {
			await go(page, `#/harbor/${place}`);
			await page.waitForTimeout(250);
			assert.deepEqual(await page.evaluate(lookForProblems), [], place);
		}

		await go(page, "#/harbor/chat");
		await page.waitForTimeout(250);

		for (const open of [() => page.evaluate(() => document.querySelector("button.way").click()), () => page.getByRole("button", { name: "Add", exact: true }).click(), () => entry(page, "It is you.").dispatchEvent("contextmenu", { bubbles: true })]) {
			await open();
			await page.locator("dialog").waitFor();
			await page.waitForTimeout(350);
			assert.deepEqual(await page.evaluate(lookForProblems), []);
			await page.keyboard.press("Escape");
			await page.locator("dialog").waitFor({ state: "detached" });
		}
	}));
}

test("the focus goes into a sheet and back", using({ device: computer }, async ({ page }) => {
	const button = page.getByRole("button", { name: /^People/ }).or(page.getByRole("button", { name: /^Connection to/ })).first();

	await button.focus();
	await page.keyboard.press("Enter");
	await page.locator("dialog").waitFor();
	assert.ok(await page.evaluate(() => document.querySelector("dialog").contains(document.activeElement)));
	await page.keyboard.press("Escape");
	await page.locator("dialog").waitFor({ state: "detached" });
	assert.ok(await button.evaluate(node => node === document.activeElement));
}));

test("nothing moves for those who don't want it", using({ options: { reducedMotion: "reduce" } }, async ({ page }) => {
	await page.getByRole("button", { name: /^Connection to/ }).click();
	assert.deepEqual(await page.evaluate(() => document.getAnimations().filter(({ effect }) => effect.getComputedTiming().duration > 1).length), 0);
}));

const notifications = answer => `
	class Sample { static permission = "default"; static requestPermission = async () => (Sample.permission = "${answer}"); }
	window.Notification = Sample;
	PushManager.prototype.subscribe = async function (options) {
		window.asked = options.userVisibleOnly;

		return { endpoint: "https://push.example/1", options, getKey: name => new TextEncoder().encode(name), unsubscribe: async () => true };
	};
	PushManager.prototype.getSubscription = async () => null;`;

test("asks for notifications only when tapped, and tells the bouncer", using({ isPaired: false, worker: "allow", script: notifications("granted") }, async ({ page, bouncer }) => {
	await page.goto(bouncer.code());
	await page.getByRole("button", { name: "Pair This Phone" }).click();
	await page.getByRole("button", { name: "Allow Notifications" }).waitFor();
	assert.equal(await page.evaluate(() => Notification.permission), "default");
	await page.getByRole("button", { name: "Allow Notifications" }).click();
	await entry(page, "It is you.").waitFor();

	const { subscription, key } = await wait(() => bouncer.subscription, "the subscription");

	assert.deepEqual(subscription, { endpoint: "https://push.example/1", p256dh: Buffer.from("p256dh").toString("base64url"), auth: Buffer.from("auth").toString("base64url") });
	assert.ok(key);
}));

test("a no to notifications is no reason to stop", using({ isPaired: false, worker: "allow", script: notifications("denied") }, async ({ page, bouncer }) => {
	await page.goto(bouncer.code());
	await page.getByRole("button", { name: "Pair This Phone" }).click();
	await page.getByRole("button", { name: "Allow Notifications" }).click();
	await entry(page, "It is you.").waitFor();
	assert.equal(bouncer.subscription, undefined);
}));

test("says when the browser may delete what is stored", using({ script: "navigator.storage.persist = async () => false; navigator.storage.persisted = async () => false;" }, async ({ page }) => {
	await go(page, "#/harbor/more/access");
	await page.getByText("The system may delete what is stored here").waitFor();
}));
