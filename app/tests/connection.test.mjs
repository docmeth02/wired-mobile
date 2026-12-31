// The ways to the bouncer as the user sees them, and what happens when one is lost.

import assert from "node:assert/strict";
import test from "node:test";
import { acceptDirectWays } from "./bouncer/direct.mjs";
import { go, sleep, using, wait, write } from "./setup.mjs";

const way = (page, name) => page.getByRole("button", { name: `Connection to Mac mini: ${name}` });

test("uses the direct way, and the detour when it is lost", using({}, async ({ page, bouncer, browser, world }) => {
	await way(page, "Detour").waitFor();

	const cut = await acceptDirectWays(bouncer, browser);

	// The app hears of it when the bouncer has begun anew, or at its next start.
	bouncer.forget();
	await way(page, "Direct").waitFor({ timeout: 15_000 });
	await way(page, "Direct").click();
	await page.getByText("Direct to Mac mini").waitFor();
	await page.getByText(/^Ready · \d+ ms$/).waitFor();
	await page.keyboard.press("Escape");
	bouncer.say(world.harbor, { nick: "Mira", text: "said directly" });
	await page.getByText("said directly").waitFor();
	await write(page, "answered directly");
	await wait(() => bouncer.done.some(({ text }) => text === "answered directly"), "the answer");
	await cut();
	await way(page, "Detour").waitFor();
	bouncer.say(world.harbor, { nick: "Mira", text: "said on the detour" });
	await page.getByText("said on the detour").waitFor();
	await way(page, "Direct").waitFor({ timeout: 15_000 });
}));

test("is up to date soon after the app has slept", using({}, async ({ page, bouncer, world, skip }) => {
	// As on a phone that has stopped the app: no timer runs, and the bouncer has given up.
	bouncer.cut();
	bouncer.say(world.harbor, { nick: "Mira", text: "said while it slept" });

	const began = Date.now();

	await skip(10 * 60_000);
	await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
	await page.getByText("said while it slept").waitFor();
	assert.ok(Date.now() - began < 2_000, `it took ${Date.now() - began} ms`);
}));

test("says that the computer can't be reached, and what is shown", using({}, async ({ page, bouncer }) => {
	bouncer.setReachable(false);
	await page.getByText("Mac mini can't be reached").waitFor();
	await page.getByText(/^Shown as it was at 10:1\d AM\. Newer lines come when Mac mini is back\.$/).waitFor();
	await page.getByRole("button", { name: "Details" }).click();
	await page.getByRole("dialog", { name: "Connection" }).getByText("Is it on and awake, and does this phone have a network?").waitFor();
	await page.keyboard.press("Escape");
	bouncer.setReachable(true);
	await way(page, "Detour").waitFor({ timeout: 15_000 });
	assert.equal(await page.locator(".banner").count(), 0);
}));

test("waits in the page Connection as well, where it can be sent or deleted", using({}, async ({ page, bouncer, skip }) => {
	bouncer.setReachable(false);
	await write(page, "wait for me");
	await skip(11 * 60_000);
	await way(page, "No connection").click();

	const sheet = page.getByRole("dialog", { name: "Connection" });

	await sheet.getByText("wait for me").waitFor();
	await sheet.getByRole("button", { name: "Delete" }).click();
	await wait(async () => await sheet.getByText("wait for me").count() === 0, "the message to go");
}));

test("comes to the relay with its pass, and leaves it alone for a minute when it has to", using({}, async ({ page, bouncer, skip }) => {
	assert.equal(bouncer.visits.filter(visit => visit === "stranger").length, 1, "it only came without a pass to be paired");
	assert.ok(bouncer.visits.slice(1).every(visit => visit === "phone") && bouncer.visits.length > 1);
	bouncer.isTooMuch = true;
	bouncer.cut();
	await page.getByText("Mac mini can't be reached").waitFor({ timeout: 15_000 });

	// One that was cut comes back at once, and hears that it was too much.
	const { length } = bouncer.visits;

	bouncer.isTooMuch = false;
	await sleep(6_000);
	assert.equal(bouncer.visits.length, length);
	await skip(60_000);
	await way(page, "Detour").waitFor({ timeout: 15_000 });
}));

test("servers: connects, disconnects, adds and removes", using({}, async ({ page, bouncer, world }) => {
	bouncer.makeServer = body => world.make(body);
	await page.getByRole("button", { name: /^Harbor Lights/ }).click();

	const sheet = page.getByRole("dialog", { name: "Servers", exact: true });

	await sheet.getByRole("button", { name: "Connect to Zine Library" }).click();
	await sheet.getByRole("button", { name: "Disconnect from Zine Library" }).click();
	await page.locator(".question").getByRole("button", { name: "Disconnect" }).click();
	await sheet.getByRole("button", { name: "Connect to Zine Library" }).waitFor();
	await sheet.getByText(/^Can't be reached\. Next try in \d+ seconds\.$/).waitFor();
	await sheet.getByRole("button", { name: "More about Foghorn Archive" }).click();
	await page.getByRole("button", { name: "Remove Server" }).click();
	await page.locator(".question").getByRole("button", { name: "Remove Server" }).click();
	await wait(async () => await sheet.getByText("Foghorn Archive").count() === 0, "the server to go");
	await sheet.getByRole("button", { name: "Add Server…" }).click();
	await page.getByRole("textbox", { name: "Address" }).fill("dunes.example");
	await page.getByRole("textbox", { name: "Login" }).fill("alex");
	await page.getByRole("textbox", { name: "Password" }).fill("a secret");
	await page.getByRole("button", { name: "Add Server", exact: true }).click();
	await page.getByRole("button", { name: /^dunes\.example/ }).waitFor();

	const stored = await page.evaluate(async () => {
		const request = indexedDB.open("wired-classic");
		const database = await new Promise(resolve => { request.onsuccess = () => resolve(request.result); });
		const all = await Promise.all([...database.objectStoreNames].map(name => new Promise(resolve => {
			database.transaction(name).objectStore(name).getAll().onsuccess = ({ target }) => resolve(target.result);
		})));

		return JSON.stringify(all, (_, value) => value instanceof Uint8Array || value instanceof ArrayBuffer ? new TextDecoder().decode(value) : value);
	});

	assert.ok(!stored.includes("a secret"), "the password is stored on the phone");
	assert.ok(!stored.includes("lighthouse walk"), "lines are stored as anybody can read them");
}));

test("a removed phone forgets everything", using({}, async ({ page, bouncer }) => {
	bouncer.devices.clear();
	bouncer.cut();
	await page.getByText("This phone was removed from Mac mini.").waitFor({ timeout: 15_000 });
	await page.getByRole("button", { name: "Scan with the Camera" }).waitFor();
	assert.equal(await page.evaluate(async () => (await indexedDB.databases()).length), 1);
	await page.reload();
	await page.getByRole("button", { name: "Scan with the Camera" }).waitFor();
}));

test("devices: renames the computer, and removes a phone and itself", using({}, async ({ page, bouncer }) => {
	bouncer.devices.set("other", { id: "other", token: "", name: "Old Android", paired: bouncer.now() - 9_000_000, lastUse: bouncer.now() - 900_000, confirmed: 0 });
	await page.locator(".tab-bar").getByRole("button", { name: "More" }).click();
	await page.getByRole("button", { name: /Mobile Access/ }).click();
	await page.getByRole("button", { name: /^Name/ }).click();
	await page.getByRole("textbox", { name: "Name of the computer" }).fill("Attic");
	await page.getByRole("button", { name: "Save" }).click();
	await page.getByRole("heading", { name: "Attic" }).waitFor();
	await page.getByRole("button", { name: /Old Android/ }).click();
	await page.getByRole("button", { name: "Remove Device" }).click();
	await wait(async () => await page.getByText("Old Android").count() === 0, "the phone to go");
	await page.getByRole("button", { name: /This phone/ }).click();
	await page.getByRole("button", { name: "Remove This Phone" }).click();
	await page.getByRole("button", { name: "Scan with the Camera" }).waitFor();
	assert.equal(bouncer.devices.size, 0);
}));

test("nick, status and how long messages are kept", using({ place: "#/harbor/more" }, async ({ page, bouncer, world }) => {
	const mira = world.harbor.people[0];

	bouncer.message(world.harbor, mira, { text: "ten days old", date: bouncer.now() - 10 * 86_400 });
	bouncer.message(world.harbor, mira, { text: "from today" });
	await sleep(500);
	await page.getByRole("button", { name: /^Alex/ }).click();
	await page.getByRole("textbox", { name: "Nick" }).fill("Alexander");
	await page.getByRole("textbox", { name: "Status" }).fill("On the pier");
	await page.getByRole("button", { name: "Save" }).click();
	await page.getByRole("button", { name: "Alexander On the pier" }).waitFor();
	await page.getByRole("button", { name: /Keep Messages/ }).click();
	await page.getByRole("radio", { name: "7 days" }).click();
	await page.getByRole("button", { name: "Delete Older Messages" }).click();
	await page.getByRole("button", { name: "Keep Messages 7 days" }).waitFor();
	await page.locator(".tab-bar").getByRole("button", { name: /Messages/ }).click();
	await page.getByRole("button", { name: /Mira/ }).click();
	await page.getByText("from today").waitFor();
	assert.equal(await page.getByText("ten days old").count(), 0);
}));

test("asks again for the ways when it could not hear of them", using({}, async ({ page, bouncer, browser, skip }) => {
	const cut = await acceptDirectWays(bouncer, browser);

	bouncer.unanswered.add("ways");
	bouncer.forget();
	await way(page, "Detour").waitFor({ timeout: 15_000 });
	await wait(() => bouncer.requests.at(-1) === "ways", "the question");
	bouncer.unanswered.clear();
	// The question is given up first, and then there is a pause.
	await skip(20_000);
	await sleep(300);
	await skip(66_000);
	await way(page, "Direct").waitFor({ timeout: 15_000 });
	await cut();
}));

test("says which side is too old, and still shows and keeps everything", using({}, async ({ page, bouncer }) => {
	bouncer.versions = [2, 3];
	bouncer.cut();
	await page.getByText("This app is too old. Close it and open it again to get the new version.").waitFor({ timeout: 15_000 });
	await page.getByText("It is you. The coat stays.").waitFor();
	await write(page, "for later");
	assert.equal(bouncer.asked.filter(({ text }) => text === "for later").length, 0);
	bouncer.versions = [0];
	await page.getByText("Mobile Access on Mac mini is too old. Update it there.").waitFor({ timeout: 45_000 });
	bouncer.versions = [1];
	await wait(() => bouncer.done.some(({ text }) => text === "for later"), "the line", 45_000);
	assert.equal(await page.locator(".banner").count(), 0);
}));

test("another certificate is only taken when the user says so", using({}, async ({ page, bouncer, world }) => {
	const fingerprint = "3F:9A:00:C1:7E:52:B8:14:D6:0B:EE:91:27:4C:A5:68:3F:9A:00:C1:7E:52:B8:14:D6:0B:EE:91:27:4C:A5:68";

	bouncer.setState(world.harbor, { kind: "refused", reason: "The certificate has changed", fingerprint });
	await page.locator(".banner").getByRole("button", { name: "Check…" }).click();

	const question = page.locator(".question");

	await question.getByText(fingerprint).waitFor();
	await question.getByRole("button", { name: "Cancel" }).click();
	await sleep(300);
	assert.ok(!bouncer.asked.some(({ do: task }) => task === "acceptCertificate" || task === "connect"));
	await page.getByRole("button", { name: /^Harbor Lights/ }).click();
	await page.getByRole("button", { name: "Check the certificate of Harbor Lights" }).click();
	await question.getByRole("button", { name: "Trust This Server" }).click();
	await wait(() => world.harbor.state.kind === "connected", "the connection");
	assert.equal(bouncer.asked.find(({ do: task }) => task === "acceptCertificate").fingerprint, fingerprint);
}));

test("the server info keeps its distance from both edges", using({}, async ({ page }) => {
	await page.getByRole("button", { name: /^Harbor Lights/ }).click();
	await page.getByRole("button", { name: "More about Harbor Lights" }).click();
	await page.locator("dialog dd").first().waitFor();

	const { left, right } = await page.evaluate(() => {
		const all = selector => [...document.querySelectorAll(`dialog ${selector}`)].map(node => node.getBoundingClientRect());

		return { left: Math.min(...all("dt").map(({ left }) => left)), right: innerWidth - Math.max(...all("dd").map(({ right }) => right)) };
	});

	assert.deepEqual([left, right], [16, 16]);
}));

test("changes only what the user has changed at a server", using({}, async ({ page, bouncer, world }) => {
	const open = async () => {
		await page.getByRole("button", { name: /^Harbor Lights/ }).click();
		await page.getByRole("button", { name: "More about Harbor Lights" }).click();
		await page.getByRole("button", { name: "Change Server" }).click();
	};
	const close = async () => {
		for (let count = await page.locator("dialog").count(); count; count = await page.locator("dialog").count()) {
			await page.keyboard.press("Escape");
			await sleep(400);
		}
	};
	const changes = () => bouncer.asked.filter(({ do: task }) => task === "changeServer");

	await open();
	await page.getByRole("textbox", { name: "Address" }).fill("lights.example");
	await page.getByRole("button", { name: "Save" }).click();
	await wait(() => changes().length === 1, "the change");
	assert.deepEqual(changes()[0], { do: "changeServer", server: "harbor", address: "lights.example" });
	// The computer doesn't give the password that it has to another server.
	await page.getByRole("alert").getByText("Another address needs the password again.", { exact: false }).waitFor();
	await page.getByRole("textbox", { name: "Password" }).fill("secret");
	await page.getByRole("button", { name: "Save" }).click();
	await wait(() => changes().length === 2, "the change");
	assert.deepEqual(changes()[1], { do: "changeServer", server: "harbor", address: "lights.example", password: "secret" });
	await close();
	// The same for an account without one.
	await open();
	await page.getByRole("textbox", { name: "Address" }).fill("open.example");
	await page.getByRole("button", { name: "Save" }).click();
	await page.getByRole("alert").getByText("leave it empty", { exact: false }).waitFor();
	await page.getByRole("button", { name: "Save" }).click();
	await wait(() => changes().length === 4, "the change");
	assert.deepEqual(changes()[3], { do: "changeServer", server: "harbor", address: "open.example", password: "" });
	await close();
	await open();
	await page.getByRole("button", { name: "Save" }).click();
	await sleep(300);
	assert.equal(changes().length, 4, "nothing was changed");
	await close();
	await open();
	await page.getByRole("textbox", { name: "Login" }).fill("");
	await page.getByRole("button", { name: "Save" }).click();
	await wait(() => changes().length === 5, "the change");
	assert.deepEqual(changes()[4], { do: "changeServer", server: "harbor", login: "", password: "" });
	assert.equal(world.harbor.address, "open.example");
}));

test("the list of devices follows the others, and knows which one is this phone", using({ place: "#/harbor/more/access" }, async ({ page, bouncer }) => {
	const [own] = bouncer.devices.values();

	await page.getByRole("button", { name: /This phone/ }).waitFor();
	bouncer.emit({ event: "devices", devices: [{ id: own.id, name: own.name, paired: own.paired, lastUse: own.lastUse }, { id: "new", name: "Kitchen iPad", paired: bouncer.now() }] });
	await page.getByRole("button", { name: /Kitchen iPad/ }).waitFor();
	assert.equal(await page.getByRole("button", { name: /This phone/ }).count(), 1);
}));

/// Notifications that the user has allowed before.
const allowed = `
	window.Notification = class { static permission = "granted"; static requestPermission = async () => "granted"; };
	PushManager.prototype.subscribe = async options => ({ endpoint: "https://push.example/1", options, getKey: name => new TextEncoder().encode(name), unsubscribe: async () => true });
	PushManager.prototype.getSubscription = async () => ({ unsubscribe: async () => { throw new Error("no way to the service"); } });`;

/// With the worker, which the phone needs for notifications, and one push that has come.
async function pairWithNotifications({ page, bouncer }) {
	await page.goto(bouncer.code());
	await page.getByRole("button", { name: "Pair This Phone" }).click();
	await page.getByText("It is you. The coat stays.").waitFor();
	await wait(() => bouncer.subscription, "the subscription");
	await page.evaluate(async () => {
		const { phoneStore } = await import("/js/data/storage.js");

		await phoneStore.set("received", ["push 1"]);
	});
}

test("gets its subscription to the bouncer, also when something else fails or there was no way first", using({ isPaired: false, worker: "allow", script: allowed }, async ({ page, bouncer }) => {
	await pairWithNotifications({ page, bouncer });
	bouncer.subscription = undefined;
	bouncer.broken.add("seen");
	bouncer.setReachable(false);
	await page.reload();
	await page.getByText("Mac mini can't be reached").waitFor();
	bouncer.setReachable(true);
	await wait(() => bouncer.subscription, "the subscription", 15_000);
	await wait(() => bouncer.asked.some(({ do: task }) => task === "seen"), "the news about pushes");
	bouncer.broken.clear();
	bouncer.asked.length = 0;
	bouncer.cut();
	await wait(() => bouncer.asked.some(({ do: task, ids }) => task === "seen" && ids.join() === "push 1"), "the news about pushes", 15_000);
	assert.ok(!bouncer.asked.some(({ do: task }) => task === "subscribe"), "once is enough");
}));

test("chooses what the phone is notified of, and how it is grouped", using({ isPaired: false, worker: "allow", script: allowed }, async ({ page, bouncer }) => {
	await pairWithNotifications({ page, bouncer });
	bouncer.choice = { off: ["page"], minutes: 5 };
	bouncer.broken.add("notifications");
	await page.evaluate(() => { location.hash = "#/harbor/more"; });
	await page.getByRole("button", { name: /^Notifications/ }).click();
	await page.getByRole("button", { name: "Try Again" }).waitFor();
	bouncer.broken.clear();
	await page.getByRole("button", { name: "Try Again" }).click();

	const kind = (name, checked) => page.getByRole("switch", { name, checked });
	const grouping = (name, checked) => page.getByRole("radio", { name, checked, exact: true });

	await kind("Pages to the sysop", false).waitFor();
	await grouping("5 minutes", true).waitFor();
	await kind("Your name and replies in the chat", true).click();
	await kind("Pages to the sysop", false).click();
	await grouping("Don't group", false).click();
	await wait(() => bouncer.choice.minutes === 0, "the choice");
	assert.deepEqual(bouncer.choice, { off: ["chat"], minutes: 0 });
	await grouping("5 minutes", false).waitFor();

	// What the bouncer doesn't take is not shown either.
	bouncer.broken.add("setNotifications");
	await grouping("1 hour", false).click();
	await page.getByText(/^What this phone is notified of:/).waitFor();
	await grouping("Don't group", true).waitFor();
}));

test("a notification takes the place of the older one, unless it is alone", using({ isPaired: false, worker: "allow", options: { permissions: ["notifications"] } }, async ({ page, context }) => {
	await wait(() => page.evaluate(async () => (await navigator.serviceWorker.ready).active.state === "activated"), "the worker");

	const [worker] = context.serviceWorkers();
	const url = "#/harbor/chat";
	const push = (id, isAlone) => worker.evaluate(notification => {
		self.dispatchEvent(new PushEvent("push", { data: JSON.stringify({ notification }) }));
	}, { title: id, tag: id, data: { id, url, isAlone } });
	const shown = () => page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map(({ title }) => title).sort().join());
	const becomes = async titles => {
		let last;

		// Chrome on a Mac forgets a new one if it is asked right after it.
		await sleep(300);
		// What is there instead says more than that it isn't right.
		await wait(async () => (last = await shown()) === titles, titles).catch(() => assert.equal(last, titles));
		// It also has to stay so.
		await sleep(300);
		assert.equal(await shown(), titles);
	};

	await push("1", false);
	await becomes("1");
	await push("2", false);
	await becomes("2");
	await push("3", true);
	await push("4", true);
	await becomes("2,3,4");
	// All that is unread is in it.
	await push("5", false);
	await becomes("5");
}));

test("a notification leads nowhere but into the app", using({ isPaired: false, worker: "allow", options: { permissions: ["notifications"] } }, async ({ page, context }) => {
	await wait(() => page.evaluate(async () => (await navigator.serviceWorker.ready).active.state === "activated"), "the worker");

	const [worker] = context.serviceWorkers();
	const { href } = new URL("./", page.url());
	const leadsTo = url => worker.evaluate(async url => {
		const page = { focus: async () => {}, postMessage: address => { page.address = address; } };
		const { matchAll } = self.clients;

		Object.defineProperty(self.clients, "matchAll", { configurable: true, value: async () => [page] });
		self.dispatchEvent(Object.assign(new Event("notificationclick"), { notification: { data: { url }, close() {} }, waitUntil() {} }));
		await new Promise(resolve => setTimeout(resolve, 100));
		Object.defineProperty(self.clients, "matchAll", { configurable: true, value: matchAll });

		return page.address;
	}, url);

	// Safari goes to this address by itself.
	const shownWith = (url, navigate) => worker.evaluate(async ([url, navigate]) => {
		const { registration } = self;
		let shown;

		registration.showNotification = async (_, options) => { shown = options.navigate; };
		self.dispatchEvent(new PushEvent("push", { data: JSON.stringify({ notification: { title: "one", tag: "one", navigate, data: { id: "one", url } } }) }));
		await new Promise(resolve => setTimeout(resolve, 200));
		delete registration.showNotification;

		return shown;
	}, [url, navigate]);

	assert.equal(await shownWith("#/harbor/chat", "https://evil.example/"), `${href}#/harbor/chat`);
	assert.equal(await shownWith("https://evil.example/", "https://evil.example/"), href);
	assert.equal(await leadsTo("#/harbor/chat"), `${href}#/harbor/chat`);

	for (const url of ["https://evil.example/", "//evil.example/", "elsewhere", undefined]) assert.equal(await leadsTo(url), href);
}));

test("forgets everything, also if the subscription can't be ended", using({ isPaired: false, worker: "allow", script: allowed }, async ({ page, bouncer }) => {
	await pairWithNotifications({ page, bouncer });
	bouncer.devices.clear();
	bouncer.cut();
	await page.getByRole("button", { name: "Scan with the Camera" }).waitFor({ timeout: 15_000 });
	await page.reload();
	await page.getByRole("button", { name: "Scan with the Camera" }).waitFor();
	assert.equal(await page.getByText("It is you.").count(), 0);
}));

test("asks by iroh when the relay opens and nothing comes back", using({ replaced: file => file === "/js/link/iroh-way.js" ? `
	export const openIrohWire = async () => { throw new Error("not in this test"); };
	export const exchangeByIroh = async () => { window.askedByIroh = true; throw new Error("not in this test"); };` : undefined }, async ({ page, bouncer, skip }) => {
	// It is known from an earlier answer.
	await page.evaluate(async () => {
		const { phoneStore } = await import("/js/data/storage.js");

		await phoneStore.setSealed("bouncer", { ...await phoneStore.getSealed("bouncer"), iroh: "somewhere" });
	});
	bouncer.unanswered.add("ways");
	bouncer.requests.length = 0;
	await page.reload();
	await wait(() => bouncer.requests.includes("ways"), "the question");
	await sleep(500);
	assert.equal(await page.evaluate(() => window.askedByIroh), undefined);
	await skip(16_000);
	await wait(() => page.evaluate(() => window.askedByIroh), "the other way");
}));
