// One phone with several computers.

import assert from "node:assert/strict";
import test from "node:test";
import { startBouncer } from "./bouncer/bouncer.mjs";
import { Server } from "./bouncer/world.mjs";
import { entry, go, iPad, using, wait, write } from "./setup.mjs";

const person = (login, nick, more = {}) => ({ id: `${login}-1`, nick, login, status: "", isMember: true, isIdle: false, isAdmin: false, ...more });

/// A second computer with two servers of its own, at the same relay.
async function startSecond({ bouncer, now }) {
	const [archive, quay] = [new Server("archive", "Fog Archive"), new Server("quay", "Quay Radio", { state: { kind: "off" } })];

	archive.people = [person("alex", "Alex"), person("ferry", "Ferry")];
	archive.add({ nick: "Ferry", text: "Welcome to the archive.", date: now() - 60 });

	const second = await startBouncer({ name: "Docker at home", servers: [archive, quay], now, beside: bouncer });

	second.makeServer = values => new Server("new", values.address, { address: values.address, login: values.login, people: [person("alex", "Alex")] });

	return Object.assign(second, { archive, quay });
}

async function pairSecond(test) {
	const { page } = test;
	const second = await startSecond(test);

	await go(page, "#/harbor/more/access");
	await page.getByRole("button", { name: "Add Another Computer…" }).click();
	await page.getByRole("heading", { name: "Add Another Computer" }).waitFor();
	await page.getByRole("button", { name: "Paste the Link of the Code" }).click();
	await page.getByRole("textbox", { name: "Link of the code" }).fill(second.code());
	await page.getByRole("button", { name: "Continue" }).click();
	await page.getByRole("button", { name: "Pair This Phone" }).click();
	await page.getByText("1 of 1 servers").waitFor();

	return second;
}

/// The same with a second computer, given as `second`.
const usingTwo = (options, work) => using(options, async test => work({ ...test, second: await pairSecond(test) }));

/// Chrome has no push service in a private window, but shows notifications there.
const subscribed = `
	PushManager.prototype.subscribe = async options => ({ endpoint: "https://push.example/1", options, getKey: name => new TextEncoder().encode(name) });`;

const rowOf = (page, name) => page.locator(".sheet .server-row", { hasText: name });
const openList = async page => {
	await page.locator(".server-button").click();
	await page.getByRole("heading", { name: "Servers" }).waitFor();
};
const databases = page => page.evaluate(async () => (await indexedDB.databases()).map(({ name }) => name).sort());

test("shows the servers of both, and talks to each on its own computer", usingTwo({}, async ({ page, bouncer, second }) => {
	await page.getByRole("button", { name: /^Mac mini/ }).waitFor();
	await go(page, "#/harbor/chat");
	await openList(page);
	await rowOf(page, "Harbor Lights").getByText("Mac mini").waitFor();
	await rowOf(page, "Quay Radio").getByText("Docker at home").waitFor();
	await rowOf(page, "Fog Archive").getByText("Docker at home").waitFor();
	await rowOf(page, "Fog Archive").locator("button.row").click();
	await entry(page, "Welcome to the archive.").waitFor();
	await write(page, "Is anybody here?");
	await wait(() => second.done.some(({ text }) => text === "Is anybody here?"), "the line at the second one");
	assert.ok(!bouncer.done.some(({ text }) => text === "Is anybody here?"), "the first one has got it as well");
	await go(page, "#/harbor/chat");
	await write(page, "Back in the harbor");
	await wait(() => bouncer.done.some(({ text }) => text === "Back in the harbor"), "the line at the first one");
	assert.ok(!second.done.some(({ text }) => text === "Back in the harbor"), "the second one has got it as well");
}));

test("connects and leaves a server on its own computer, from the list of all", usingTwo({ place: "#/harbor/chat" }, async ({ page, bouncer, second }) => {
	await go(page, "#/harbor/chat");
	await openList(page);
	await page.getByRole("button", { name: "Connect to Quay Radio" }).click();
	await wait(() => second.done.some(({ do: task, server }) => task === "connect" && server === "quay"), "the connection");
	assert.ok(!bouncer.done.some(({ do: task }) => task === "connect"));
}));

test("counts what is new on the servers of another computer", usingTwo({}, async ({ page, second }) => {
	await go(page, "#/harbor/chat");
	second.message(second.archive, second.archive.people[1], { text: "Are you there?" });
	await page.locator(".server-button .badge").waitFor();
	assert.equal(await page.locator(".server-button .badge").textContent(), "1");
	await openList(page);
	await rowOf(page, "Fog Archive").getByText("1 new message").waitFor();
}));

test("both are still there after a restart, each with what is stored of it", usingTwo({}, async ({ page, bouncer, second }) => {
	await go(page, "#/archive/chat");
	await entry(page, "Welcome to the archive.").waitFor();
	assert.deepEqual(await databases(page), ["wired-classic", "wired-classic 2"]);
	[bouncer, second].forEach(each => { each.setReachable(false); each.visits.length = 0; });
	await page.reload();
	await entry(page, "Welcome to the archive.").waitFor();
	await go(page, "#/harbor/chat");
	await entry(page, "It is you. The coat stays.").waitFor();
	[bouncer, second].forEach(each => each.setReachable(true));
	await wait(() => bouncer.visits.includes("phone") && second.visits.includes("phone"), "both connections", 20_000);
}));

test("the questions to one don't end the connection to the other", usingTwo({}, async ({ page, bouncer, second }) => {
	[bouncer, second].forEach(each => { each.requests.length = 0; each.visits.length = 0; });
	await page.reload();
	await wait(() => bouncer.requests.includes("ways") && second.requests.includes("ways"), "the question to both");
	await page.waitForTimeout(500);

	const visits = () => [bouncer.visits.length, second.visits.length];

	// A line, and one connection for the single requests.
	assert.deepEqual(visits(), [2, 2]);
	await page.evaluate(async () => {
		const { call } = await import("/js/link/bouncer.js");
		const { phoneStore, Store, storeName } = await import("/js/data/storage.js");
		const all = await Promise.all([phoneStore, new Store(storeName(2))].map(store => store.getSealed("bouncer")));

		await Promise.all([...all, ...all].map(each => call(each, "ways")));
	});
	assert.deepEqual(visits(), [2, 2], "each request has a connection of its own");
}));

test("says which one can't be reached, while the other one goes on", usingTwo({}, async ({ page, bouncer, second }) => {
	await go(page, "#/harbor/chat");
	second.setReachable(false);
	await openList(page);
	await rowOf(page, "Fog Archive").getByText("Docker at home can't be reached").waitFor({ timeout: 20_000 });
	assert.equal(await rowOf(page, "Fog Archive").locator(".dot.on").count(), 0);
	assert.equal(await rowOf(page, "Harbor Lights").locator(".dot.on").count(), 1);
	await page.getByRole("button", { name: "Done" }).click();
	await write(page, "Still here");
	await wait(() => bouncer.done.some(({ text }) => text === "Still here"), "the line");
	assert.equal(await page.locator(".banner").count(), 0, "it is said of the wrong computer");
	await go(page, "#/harbor/more/access");
	await page.getByRole("button", { name: /^Docker at home.*Can't be reached\. Last time/ }).click();
	await page.getByRole("heading", { name: "Docker at home" }).first().waitFor();
	await page.locator(".banner").getByText("Docker at home can't be reached").waitFor();
	await page.getByRole("button", { name: /^Connection/ }).last().click();
	await page.locator(".sheet").getByText("Docker at home", { exact: true }).first().waitFor();
}));

test("the sidebar doesn't call a server connected whose computer can't be reached", usingTwo({ device: iPad }, async ({ page, second }) => {
	const dotOf = name => page.locator(".sidebar-server", { hasText: name }).locator(".dot.on");

	await dotOf("Fog Archive").waitFor();
	second.setReachable(false);
	await dotOf("Fog Archive").waitFor({ state: "detached", timeout: 20_000 });
	assert.equal(await dotOf("Harbor Lights").count(), 1);
}));

test("a server is added to the computer that the user chooses", usingTwo({}, async ({ page, bouncer, second }) => {
	await go(page, "#/harbor/chat");
	await openList(page);
	await page.getByRole("button", { name: "Add Server…" }).click();
	await page.getByText("The password goes to Mac mini").waitFor();
	await page.getByRole("combobox", { name: "Computer" }).selectOption({ label: "Docker at home" });
	await page.getByText("The password goes to Docker at home").waitFor();
	await page.getByRole("textbox", { name: "Address" }).fill("new.example");
	await page.getByRole("textbox", { name: "Login" }).fill("alex");
	await page.getByLabel("Password").fill("a secret");
	await page.getByRole("button", { name: "Add Server", exact: true }).click();
	await wait(() => second.done.some(({ do: task, address }) => task === "addServer" && address === "new.example"), "the server");
	assert.ok(!JSON.stringify([bouncer.done, bouncer.asked]).includes("a secret"), "the other computer has got the password");
}));

test("removing the first one leaves the second one and the settings", usingTwo({}, async ({ page, bouncer, second }) => {
	await go(page, "#/harbor/more");
	await page.getByRole("switch", { name: /Data Saver/ }).click();
	await page.getByRole("button", { name: /Mobile Access.*2 computers/ }).click();
	await page.getByRole("button", { name: /^Mac mini/ }).click();
	await page.getByRole("button", { name: /This phone/ }).click();
	await page.getByText("Your other computers stay.").waitFor();
	await Promise.all([page.waitForEvent("load"), page.getByRole("button", { name: "Remove This Phone" }).click()]);
	await page.locator(".tab-bar").waitFor();
	await go(page, "#/archive/chat");
	await entry(page, "Welcome to the archive.").waitFor();
	assert.equal(bouncer.devices.size, 0);
	assert.equal(second.devices.size, 1);
	await go(page, "#/archive/more");
	await page.getByRole("switch", { name: /Data Saver/, checked: true }).waitFor();

	const left = await page.evaluate(async () => {
		const { phoneStore } = await import("/js/data/storage.js");

		return Promise.all([phoneStore.get("bouncer"), phoneStore.get("session"), ...["servers", "lines", "messages", "conversations", "files", "outbox"].map(name => phoneStore.read(name, store => store.count()))]);
	});

	assert.deepEqual(left, [undefined, undefined, 0, 0, 0, 0, 0, 0]);

	// And back into the place that is free.
	await page.goto("about:blank");
	await page.goto(bouncer.code());
	await page.getByRole("heading", { name: "Add Another Computer" }).waitFor();
	await page.getByRole("button", { name: "Pair This Phone" }).click();
	await page.getByRole("button", { name: /^Mac mini.*2 of 3 servers/ }).waitFor();
	await go(page, "#/harbor/chat");
	await entry(page, "It is you. The coat stays.").waitFor();
	assert.deepEqual(await databases(page), ["wired-classic", "wired-classic 2"]);
}));

test("a computer that has removed this phone takes only its own things with it", usingTwo({}, async ({ page, second }) => {
	second.devices.clear();
	second.cut();
	await page.getByText("This phone was removed from Docker at home.").waitFor({ timeout: 15_000 });
	assert.deepEqual(await databases(page), ["wired-classic"]);
	await go(page, "#/harbor/chat");
	await entry(page, "It is you. The coat stays.").waitFor();
	await go(page, "#/harbor/more");
	await page.getByRole("button", { name: /Mobile Access.*Mac mini/ }).waitFor();
}));

test("the last one takes everything with it, also when it wasn't the first", usingTwo({}, async ({ page, bouncer, second }) => {
	for (const each of [bouncer, second]) {
		each.devices.clear();
		each.cut();
		await page.getByText(`This phone was removed from ${each.name}.`).waitFor({ timeout: 15_000 });
	}

	await page.getByRole("button", { name: "Scan with the Camera" }).waitFor();
	assert.deepEqual(await databases(page), ["wired-classic"]);
	assert.equal(await page.evaluate(async () => (await import("/js/data/storage.js")).phoneStore.get("computers")), undefined);
}));

test("adding another one can be left, and the same one can't come twice", using({}, async test => {
	const { page, bouncer } = test;

	await go(page, "#/harbor/more/access");
	await page.getByRole("button", { name: "Add Another Computer…" }).click();
	await page.getByRole("button", { name: "Paste the Link of the Code" }).click();
	await page.getByRole("textbox", { name: "Link of the code" }).fill(bouncer.code());
	await page.getByRole("button", { name: "Continue" }).click();
	await page.getByText("This phone is paired with Mac mini already.").waitFor();
	await page.keyboard.press("Escape");
	await page.locator(".first-start").getByRole("button", { name: "Cancel" }).click();
	await page.getByRole("heading", { name: "Mobile Access" }).waitFor();
	assert.equal(bouncer.devices.size, 1);
	await page.reload();
	await page.getByRole("button", { name: "Add Another Computer…" }).waitFor();
}));

test("nobody can leave while the computer is asked", using({}, async test => {
	const { page } = test;
	const second = await startSecond(test);
	const cancel = page.locator(".first-start").getByRole("button", { name: "Cancel" });

	second.unanswered.add("pair");
	await page.goto("about:blank");
	await page.goto(second.code());
	assert.equal(await cancel.isEnabled(), true);
	await page.getByRole("button", { name: "Pair This Phone" }).click();
	await page.getByText("Pairing…").waitFor();
	assert.equal(await cancel.isDisabled(), true);
	// Time only counts for the question once it was asked.
	await wait(() => second.requests.includes("pair"), "the question");
	await test.skip(16_000);
	await page.getByText("Your computer can't be reached.").waitFor();
	await cancel.click();
	await page.locator(".tab-bar").waitFor();
}));

test("a late answer about notifications of one computer isn't shown for the other", using({ isPaired: false, script: `
	window.Notification = class { static permission = "granted"; static requestPermission = async () => "granted"; };` }, async test => {
	const { page, bouncer } = test;

	await page.goto(bouncer.code());
	await page.getByRole("button", { name: "Pair This Phone" }).click();
	await entry(page, "It is you. The coat stays.").waitFor();

	const second = await pairSecond(test);

	second.choice = { off: ["message"], minutes: 1 };
	await go(page, "#/harbor/more");
	bouncer.holdsAnswers = true;
	await page.getByRole("button", { name: /^Notifications/ }).click();
	await page.getByRole("combobox", { name: "Computer" }).selectOption({ label: "Docker at home" });
	await page.getByRole("switch", { name: "Private messages", checked: false }).waitFor();
	bouncer.releaseAnswers();
	await page.waitForTimeout(500);
	assert.equal(await page.getByRole("switch", { name: "Private messages" }).getAttribute("aria-checked"), "false");
	await page.getByRole("switch", { name: "Private messages" }).click();
	await wait(() => second.done.some(({ do: task }) => task === "setNotifications"), "the choice at the second one");
	assert.ok(!bouncer.done.some(({ do: task }) => task === "setNotifications"));
}));

test("a pairing without an answer goes on after a restart", using({}, async test => {
	const { page } = test;
	const second = await startSecond(test), code = second.code();
	const pair = page.getByRole("button", { name: "Pair This Phone" });

	second.lostPairings = 2;
	await page.goto("about:blank");
	await page.goto(code);
	await pair.click();
	await page.getByText("Your computer can't be reached.").waitFor();
	await page.goto("about:blank");
	await page.goto(code);
	await pair.click();
	await page.getByRole("button", { name: /^Docker at home/ }).waitFor();
	assert.equal(second.devices.size, 1);
}));

test("the picture goes to all, and messages are kept equally long", usingTwo({ place: "#/harbor/more" }, async ({ page, bouncer, second }) => {
	const old = { text: "ten days old", date: bouncer.now() - 10 * 86_400 };

	second.message(second.archive, second.archive.people[1], old);
	await go(page, "#/archive/messages");
	await page.getByText("ten days old").waitFor();
	await go(page, "#/harbor/more");
	await page.getByRole("button", { name: /Keep Messages/ }).click();
	await page.getByRole("radio", { name: "7 days" }).click();
	await page.getByRole("button", { name: "Delete Older Messages" }).click();
	await go(page, "#/archive/messages");
	await wait(async () => await page.getByText("ten days old").count() === 0, "the old message to go");
	await go(page, "#/harbor/more");
	await page.locator(".row.profile").click();
	await page.getByRole("button", { name: "Remove Picture" }).click();
	await page.getByRole("button", { name: "Save" }).click();
	await wait(() => [bouncer, second].every(({ done }) => done.some(({ do: task }) => task === "setIcon")), "the picture on both");
}));

test("a notification of one computer waits until that one has told the app", using({ isPaired: false, worker: "allow", script: subscribed, options: { permissions: ["notifications"] } }, async test => {
	const { page, bouncer } = test;

	await page.goto(bouncer.code());
	await page.getByRole("button", { name: "Pair This Phone" }).click();
	await entry(page, "It is you. The coat stays.").waitFor();

	const second = await pairSecond(test);
	const shown = () => page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map(({ title }) => title));

	second.setReachable(false);
	await page.evaluate(async () => {
		const registration = await navigator.serviceWorker.ready;

		for (const server of ["harbor", "archive"]) await registration.showNotification(server, { tag: server, data: { id: server, url: `#/${server}/chat` } });
	});
	await wait(async () => (await shown()).length === 2, "both");
	await page.reload();
	await wait(async () => `${await shown()}` === "archive", "the one of the first to go", 20_000);
	second.setReachable(true);
	await wait(async () => (await shown()).length === 0, "the other one to go", 30_000);
}));

/// A push service with one subscription, which is bound to its key and stays when the page begins anew. `canEnd` is in the storage of the page.
const service = `
	const made = () => JSON.parse(localStorage.getItem("made") ?? "null");

	PushManager.prototype.subscribe = async ({ applicationServerKey }) => {
		const key = [...new Uint8Array(applicationServerKey)].join();

		if (made() && made().key !== key) throw new DOMException("Another key", "InvalidStateError");

		if (!made()) localStorage.setItem("made", JSON.stringify({ key, endpoint: "https://push.example/" + Math.random() }));

		return { endpoint: made().endpoint, getKey: name => new TextEncoder().encode(name) };
	};
	PushManager.prototype.getSubscription = async () => made() && { unsubscribe: async () => {
		if (localStorage.getItem("fails")) {
			localStorage.removeItem("fails");

			throw new Error("no way to the service");
		}

		localStorage.removeItem("made");
	} };`;

for (const fails of [false, true]) {
	test(`a computer that was removed can send no more notifications, ${fails ? "also if the service can't be reached first" : "and the other one can"}`, using({
		isPaired: false, worker: "allow", script: service, options: { permissions: ["notifications"] },
	}, async test => {
		const { page, bouncer } = test;

		await page.goto(bouncer.code());
		await page.getByRole("button", { name: "Pair This Phone" }).click();
		await page.getByText("It is you. The coat stays.").waitFor();

		const second = await pairSecond(test);
		const old = await wait(() => bouncer.subscription, "the subscription");

		await wait(() => second.subscription, "the subscription of the second one");
		assert.deepEqual(second.subscription, old);

		if (fails) await page.evaluate(() => localStorage.setItem("fails", "yes"));

		await page.getByRole("button", { name: /^Mac mini/ }).click();
		await page.getByRole("button", { name: /This phone/ }).click();
		await Promise.all([page.waitForEvent("load"), page.getByRole("button", { name: "Remove This Phone" }).click()]);
		await wait(() => second.subscription.key !== old.key, "the new key");
		assert.notEqual(second.subscription.subscription.endpoint, old.subscription.endpoint);
		assert.equal(bouncer.subscription.key, old.key, "the removed one has got the new key");
		assert.notEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("made")).endpoint), old.subscription.endpoint);
	}));
}

test("the computers that are left don't end the subscription of each other", using({ isPaired: false, worker: "allow", script: service, options: { permissions: ["notifications"] } }, async ({ page }) => {
	const [told, made] = await page.evaluate(async () => {
		const { forgetKey, subscribe } = await import("/js/push.js");
		const told = [];
		const computer = { ask: async ({ key, subscription }) => { told.push([key, subscription.endpoint]); } };

		await subscribe(computer);
		// The one with the old key is still there.
		await forgetKey();
		await Promise.all([subscribe(computer), subscribe(computer)]);

		return [told, JSON.parse(localStorage.getItem("made")).endpoint];
	});

	assert.notEqual(told[1][0], told[0][0]);
	assert.deepEqual(told[2], told[1]);
	assert.equal(told[1][1], made);
}));

test("the subscription ends with the next start, if it could not when the last computer was removed", using({ isPaired: false, worker: "allow", script: service, options: { permissions: ["notifications"] } }, async ({ page, bouncer }) => {
	await page.goto(bouncer.code());
	await page.getByRole("button", { name: "Pair This Phone" }).click();
	await page.getByText("It is you. The coat stays.").waitFor();
	await wait(() => bouncer.subscription, "the subscription");
	await page.evaluate(() => localStorage.setItem("fails", "yes"));
	await go(page, "#/harbor/more/access");
	await page.getByRole("button", { name: /This phone/ }).click();
	await Promise.all([page.waitForEvent("load"), page.getByRole("button", { name: "Remove This Phone" }).click()]);
	await wait(() => page.evaluate(() => localStorage.getItem("made") === null), "the end of the subscription");
}));
