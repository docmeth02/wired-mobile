// What is on the phone stays there and has no holes, and nothing that is wrong with it keeps the app from starting.

import assert from "node:assert/strict";
import test from "node:test";
import { entry, go, sleep, using, wait, write } from "./setup.mjs";

const detour = page => page.getByRole("button", { name: "Connection to Mac mini: Detour" });

/// Runs `work(database, value)` in the page, with the database of the app.
async function inDatabase(page, work, value) {
	const database = await page.evaluateHandle(() => new Promise((resolve, reject) => {
		const request = indexedDB.open("wired-classic");

		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	}));

	try {
		return await database.evaluate(work, value);
	} finally {
		await database.evaluate(database => database.close());
	}
}

const allOf = (page, name) => inDatabase(page, (database, name) => new Promise(resolve => {
	database.transaction(name).objectStore(name).getAll().onsuccess = ({ target }) => resolve(target.result.map(value => JSON.stringify(value, (_, part) => part instanceof ArrayBuffer ? "bytes" : part)));
}), name);

/// Makes the last records of a store unreadable, every second one without its content.
const damage = (page, name, count) => inDatabase(page, (database, [name, count]) => new Promise(resolve => {
	const transaction = database.transaction(name, "readwrite");
	const store = transaction.objectStore(name);

	store.getAll().onsuccess = ({ target }) => target.result.slice(-count).forEach((record, index) => store.put({ ...record, sealed: index % 2 ? undefined : { iv: record.sealed.iv, data: new ArrayBuffer(40) } }));
	transaction.oncomplete = () => resolve();
}), [name, count]);

const setValue = (page, name, value) => inDatabase(page, (database, [name, value]) => new Promise(resolve => {
	database.transaction("values", "readwrite").objectStore("values").put(value ?? { iv: new Uint8Array(12), data: new ArrayBuffer(30) }, name).onsuccess = () => resolve();
}), [name, value]);

/// The numbers of the stored lines of a server, in their order.
async function storedLines(page, server) {
	const keys = await inDatabase(page, database => new Promise(resolve => {
		database.transaction("lines").objectStore("lines").index("order").getAllKeys().onsuccess = ({ target }) => resolve(target.result);
	}));

	return keys.filter(([owner]) => owner === server).map(([, key]) => key.startsWith("gap") ? "gap" : Number(key.split(" ").at(-1)));
}

const numbersOf = server => server.entries.map(({ id }) => id);
const addMany = (bouncer, server, count) => Array.from({ length: count }, (_, index) => server.add({ nick: "Noor", text: `while you were away ${index}`, date: bouncer.now() }));

test("a restart of the bouncer deletes nothing, and what is missing is filled in", using({}, async ({ page, bouncer, world }) => {
	const { harbor } = world;

	await sleep(500);

	const before = await storedLines(page, "harbor");

	assert.equal(before.length, 50);
	bouncer.setReachable(false);
	addMany(bouncer, harbor, 330);
	bouncer.forget();
	bouncer.setReachable(true);
	await page.getByText("while you were away 329").waitFor({ timeout: 15_000 });
	await wait(async () => (await storedLines(page, "harbor")).length === 380, "the missing lines");

	const after = await storedLines(page, "harbor");

	assert.deepEqual(after, numbersOf(harbor).slice(-380), "they are not in order");
	assert.equal(await page.locator(".gap").count(), 0);
	bouncer.setReachable(false);
	await page.reload();
	await page.getByText("while you were away 329").waitFor();

	for (let step = 0; step < 200 && !await entry(page, "Tomás said this as number 200").count(); step += 1) {
		await page.locator(".transcript").evaluate(node => { node.scrollTop -= 900; });
		await sleep(30);
	}

	await entry(page, "Tomás said this as number 200").waitFor();
}));

test("missing lines that can't be loaded can be seen, also after a restart, and be asked for", using({}, async ({ page, bouncer, world }) => {
	bouncer.setReachable(false);
	addMany(bouncer, world.harbor, 80);
	bouncer.broken.add("history");
	bouncer.forget();
	bouncer.setReachable(true);
	await page.getByText("while you were away 79").waitFor({ timeout: 15_000 });
	await sleep(500);
	assert.ok((await storedLines(page, "harbor")).includes("gap"));
	bouncer.setReachable(false);
	await page.reload();
	await page.getByText("while you were away 79").waitFor();
	bouncer.setReachable(true);
	await detour(page).waitFor({ timeout: 15_000 });
	await sleep(500);

	const button = page.getByRole("button", { name: "Load Missing Lines" });

	for (let step = 0; step < 100 && !await button.count(); step += 1) {
		await page.locator(".transcript").evaluate(node => { node.scrollTop -= 500; });
		await sleep(50);
	}

	bouncer.broken.clear();
	await button.click();
	await wait(async () => !(await storedLines(page, "harbor")).includes("gap"), "the lines");

	const lines = await storedLines(page, "harbor");

	assert.deepEqual(lines, numbersOf(world.harbor).slice(-lines.length));
}));

test("a server that was lost for a while has its lines without a gap", using({}, async ({ page, bouncer, world }) => {
	const { harbor } = world;

	await sleep(500);
	bouncer.setState(harbor, { kind: "lost", reason: "Can't be reached" });
	addMany(bouncer, harbor, 70);
	bouncer.setState(harbor, { kind: "connected" });
	// It only gets the last ones from the server.
	bouncer.emit({ event: "said", server: "harbor", entries: harbor.entries.slice(-20) });
	await wait(async () => (await storedLines(page, "harbor")).length === 120, "the missing lines");
	assert.deepEqual(await storedLines(page, "harbor"), numbersOf(harbor).slice(-120));
}));

test("where the server stores nothing, it says that lines may be missing", using({ change: ({ harbor }) => {
	harbor.features = harbor.features.filter(feature => feature !== "history");
	harbor.entries = [];
	harbor.add({ nick: "Alex", text: "It is you. The coat stays.", date: Date.now() / 1000 });
	harbor.unread = { count: 0 };
} }, async ({ page, bouncer, world }) => {
	bouncer.setReachable(false);
	world.harbor.entries = [];
	bouncer.forget();
	bouncer.setReachable(true);
	await detour(page).waitFor({ timeout: 15_000 });
	bouncer.say(world.harbor, { nick: "Mira", text: "after the break" });
	await page.getByText("Some lines may be missing here.").waitFor();
	assert.equal(await entry(page, "It is you.").count(), 1);
}));

test("another store of a server takes the place of the old one, also on the phone", using({}, async ({ page, bouncer, world }) => {
	await sleep(500);
	bouncer.setReachable(false);
	world.harbor.store = "another";
	// The numbers begin again, so some lines have the same keys as before.
	world.harbor.entries = world.harbor.entries.slice(-60);
	bouncer.forget();
	bouncer.setReachable(true);
	await detour(page).waitFor({ timeout: 15_000 });
	await sleep(1_000);
	assert.deepEqual(await storedLines(page, "harbor"), numbersOf(world.harbor).slice(-50));
}));

test("a line that was changed and deleted at the same moment stays deleted", using({}, async ({ page, bouncer, world }) => {
	const line = bouncer.say(world.harbor, { nick: "Mira", text: "a mistake" });

	await page.getByText("a mistake").waitFor();
	bouncer.emit({ event: "edited", server: "harbor", entries: [{ ...line, text: "still a mistake", isEdited: true }] });
	bouncer.emit({ event: "removed", server: "harbor", keys: [line.key] });
	await wait(async () => await page.getByText("a mistake").count() === 0, "the line to go");
	await sleep(500);
	assert.ok(!(await storedLines(page, "harbor")).includes(line.id));
}));

test("stored lines follow what has changed on the server meanwhile", using({}, async ({ page, bouncer, world }) => {
	const line = world.harbor.entries.at(-20);

	await sleep(500);
	bouncer.setReachable(false);
	line.text = "changed while you were away";
	addMany(bouncer, world.harbor, 100);
	bouncer.forget();
	bouncer.setReachable(true);
	await page.getByText("while you were away 99").waitFor({ timeout: 15_000 });
	await wait(async () => (await storedLines(page, "harbor")).length === 150, "the missing lines");
	await page.reload();
	await page.getByText("while you were away 99").waitFor();

	for (let step = 0; step < 150 && !await page.getByText("changed while you were away").count(); step += 1) {
		await page.locator(".transcript").evaluate(node => { node.scrollTop -= 700; });
		await sleep(50);
	}

	await page.getByText("changed while you were away").waitFor();
}));

test("starts with damaged and incomplete records, and gets back what the bouncer has", using({}, async ({ page, bouncer, world }) => {
	const mira = world.harbor.people[0];

	bouncer.message(world.harbor, mira, { text: "whole" });
	bouncer.message(world.harbor, world.harbor.people[1], { text: "with a damaged conversation" });
	await sleep(500);
	bouncer.setReachable(false);
	await write(page, "not sent, but damaged");
	await sleep(300);

	for (const [name, count] of [["servers", 2], ["lines", 3], ["conversations", 1], ["outbox", 1]]) {
		await damage(page, name, count);
	}

	await setValue(page, "session", { number: 3 });
	await page.reload();
	await page.getByText("Something that was stored on this phone was damaged and is gone.").waitFor();
	await page.locator(".page").waitFor();
	bouncer.setReachable(true);
	await detour(page).waitFor({ timeout: 15_000 });
	await entry(page, "It is you.").waitFor();
	await page.getByRole("button", { name: /^Harbor Lights/ }).click();
	await page.getByRole("dialog").getByText("Foghorn Archive").waitFor();
	await page.keyboard.press("Escape");
	await go(page, "#/harbor/messages");
	await page.getByRole("button", { name: /^Mira/ }).waitFor();
}));

test("a damaged pairing begins with a new one, and the messages are still there", using({}, async ({ page, bouncer, world }) => {
	bouncer.message(world.harbor, world.harbor.people[0], { text: "from before" });
	await sleep(500);
	await setValue(page, "bouncer");
	await page.reload();
	await page.getByRole("button", { name: "Scan with the Camera" }).waitFor();
	await page.goto(bouncer.code());
	await page.getByRole("button", { name: "Pair This Phone" }).click();
	await entry(page, "It is you.").waitFor();
	await go(page, "#/harbor/messages/harbor%20mira");
	await page.getByText("from before").waitFor();
}));

test("a message of a server that was removed can come again and does no harm", using({}, async ({ page, bouncer, world }) => {
	bouncer.message(world.harbor, world.harbor.people[0], { text: "before the end" });
	await sleep(500);

	const [message] = bouncer.messages;

	// This one can't go out any more.
	bouncer.broken.add("say");
	await write(page, "for nobody");
	await wait(async () => (await allOf(page, "outbox")).length === 1, "the line that waits");
	bouncer.servers.delete("harbor");
	bouncer.emit({ event: "serverRemoved", server: "harbor" });
	await sleep(500);
	assert.equal((await allOf(page, "messages")).length, 0);
	assert.equal((await allOf(page, "outbox")).length, 0);
	bouncer.emit({ event: "message", message });
	await sleep(500);
	bouncer.servers.set("harbor", world.harbor);
	bouncer.emit({ event: "server", server: world.harbor.description() });
	await sleep(500);
	await go(page, "#/harbor/messages");
	await page.getByRole("button", { name: /^Mira/ }).getByText("before the end").waitFor();
	await page.reload();
	await page.getByRole("button", { name: /^Mira/ }).getByText("before the end").waitFor();
}));

test("what waits for a server that had gone before goes as well", using({}, async ({ page, bouncer }) => {
	bouncer.broken.add("say");
	await write(page, "for nobody");
	await wait(async () => (await allOf(page, "outbox")).length === 1, "the line that waits");
	await sleep(500);
	bouncer.setReachable(false);
	bouncer.servers.delete("harbor");
	// As an older version has left it.
	await inDatabase(page, database => new Promise(resolve => {
		database.transaction("servers", "readwrite").objectStore("servers").delete("harbor").onsuccess = () => resolve();
	}));
	bouncer.forget();
	await page.reload();
	await page.locator(".page").waitFor();
	assert.equal((await allOf(page, "outbox")).length, 1);
	bouncer.setReachable(true);
	await wait(async () => !(await allOf(page, "outbox")).length, "its end", 15_000);
}));

test("the pairing is not stored openly", using({}, async ({ page, bouncer }) => {
	const [{ token, pass }] = bouncer.devices.values();
	const values = (await allOf(page, "values")).join();

	assert.ok(!values.includes(token) && !values.includes(pass) && !values.includes(bouncer.keys.key));
}));

const asksFor = (bouncer, ...tasks) => bouncer.asked.filter(({ do: task }) => tasks.includes(task)).length;
const scroll = (page, distance) => page.locator(".transcript").evaluate((node, distance) => { node.scrollTop -= distance; }, distance);

/// Goes up until a line is on the page.
async function scrollTo(page, text) {
	for (let step = 0; step < 250 && !await entry(page, text).count(); step += 1) {
		await scroll(page, 900);
		await sleep(30);
	}

	await entry(page, text).first().waitFor();
}

test("scrolling up after a restart asks for each part once, whatever has changed on the server", using({}, async ({ page, bouncer, world }) => {
	const { harbor } = world;

	await sleep(500);
	bouncer.setReachable(false);
	addMany(bouncer, harbor, 200);
	bouncer.forget();
	bouncer.setReachable(true);
	await wait(async () => (await storedLines(page, "harbor")).length === 250, "the missing lines", 15_000);
	// All of them, so each one that is stored is replaced.
	harbor.entries.forEach(line => { line.isEdited = true; });
	await page.reload();
	await page.getByText("while you were away 199").waitFor();
	await detour(page).waitFor({ timeout: 15_000 });
	bouncer.asked.length = 0;
	await scrollTo(page, "Noor said this as number 1,");
	await sleep(1_000);
	assert.ok(asksFor(bouncer, "history") < 20, `it has asked ${asksFor(bouncer, "history")} times`);
	assert.deepEqual(bouncer.refusals, []);
	assert.deepEqual((await storedLines(page, "harbor")).slice(-250), numbersOf(harbor).slice(-250), "the stored ones are not in order any more");
	await entry(page, "Noor said this as number 1,").getByText("edited").waitFor();
}));

/// Runs in the page: a list that always says that there is more, and never has it.
async function loadNothing() {
	const { Transcript } = await import("/js/views/transcript.js");
	const { element } = await import("/js/views/dom.js");
	let count = 0;
	const items = Array.from({ length: 30 }, (_, id) => ({ id }));
	const transcript = new Transcript({
		source: { items, hasOlder: true, loadOlder: async () => { count += 1; } }, keyOf: ({ id }) => id, stateOf: () => 0, explain: String, build: ({ id }) => element("p", { style: { height: "60px" } }, `${id}`),
	});
	const wait = () => new Promise(resolve => setTimeout(resolve, 400));
	const counts = [];

	Object.assign(transcript.root.style, { height: "600px", flex: "none" });
	document.querySelector("#app").replaceChildren(transcript.root);
	transcript.update();

	for (const distance of [0, 5_000, 0, 5_000, 0]) {
		transcript.root.scrollTop -= distance;
		await wait();
		transcript.update();
		await wait();
		counts.push(count);
		transcript.root.scrollTop += distance / 2;
		await wait();
	}

	return counts;
}

test("a list whose loading adds nothing stops until the user scrolls", using({}, async ({ page }) => {
	const counts = await page.evaluate(loadNothing);

	assert.ok(counts[2] === 1 && counts.at(-1) === 2, `loaded ${counts} times`);
}));

test("goes on where a part of the history is empty", using({}, async ({ page, world }) => {
	const { harbor } = world;

	// More than one part, right before what the phone has.
	harbor.entries.slice(-170, -50).forEach(({ id }) => harbor.missing.add(id));
	await scrollTo(page, "Noor said this as number 1,");
	assert.equal(await page.locator(".failure").count(), 0);
}));

test("lines that were deleted while the phone was away go here as well", using({}, async ({ page, bouncer, world }) => {
	const { harbor } = world;

	await sleep(500);
	bouncer.setReachable(false);
	addMany(bouncer, harbor, 150);
	bouncer.forget();
	bouncer.setReachable(true);
	await wait(async () => (await storedLines(page, "harbor")).length === 200, "the missing lines", 15_000);
	bouncer.setReachable(false);

	const [old, recent, answered] = [-150, -10, -20].map(place => harbor.entries.at(place));

	harbor.add({ nick: "Mira", text: "About that", answered: answered.id, date: bouncer.now() });
	[old, recent, answered].forEach(line => bouncer.delete(harbor, line));
	bouncer.forget();
	bouncer.setReachable(true);
	await wait(async () => !(await storedLines(page, "harbor")).includes(recent.id), "the recent line to go", 15_000);
	await page.locator(".entry-note", { hasText: "Deleted" }).first().waitFor();
	// The older one is compared when somebody comes there.
	await scrollTo(page, "said this as number 160,");
	await wait(async () => !(await storedLines(page, "harbor")).includes(old.id), "the old line to go");
	assert.deepEqual((await storedLines(page, "harbor")).slice(-199), numbersOf(harbor).slice(-199));
}));

test("a bouncer that was started again before its servers were there brings everything later", using({}, async ({ page, bouncer, world }) => {
	const { harbor } = world;

	await sleep(500);
	bouncer.setReachable(false);
	addMany(bouncer, harbor, 90);
	bouncer.restart();
	bouncer.setReachable(true);
	await detour(page).waitFor({ timeout: 15_000 });
	await entry(page, "It is you.").waitFor();
	bouncer.connectServers();
	await wait(async () => (await storedLines(page, "harbor")).length === 140, "the missing lines");
	assert.deepEqual(await storedLines(page, "harbor"), numbersOf(harbor).slice(-140));
}));

/// Everything that the server allows in a minute was used, for example by another phone.
const useUp = (bouncer, name, count) => bouncer.uses.set(name, Array(count).fill(bouncer.now()));

test("leaves a server alone for as long as it says, and goes on by itself then", using({}, async ({ page, bouncer, world, skip }) => {
	const { harbor } = world;

	await sleep(500);
	bouncer.setReachable(false);
	addMany(bouncer, harbor, 120);
	useUp(bouncer, "harbor history", 60);
	bouncer.forget();
	bouncer.setReachable(true);
	await wait(() => bouncer.refusals.length === 1, "the refusal", 15_000);

	// Neither another way, nor somebody who scrolls, nor another page.
	bouncer.cut();
	await detour(page).waitFor({ timeout: 15_000 });
	await scrollTo(page, "It is you.");
	await scroll(page, 5_000);
	await go(page, `#/harbor/boards/${harbor.boards[1].id}`);
	await page.getByText(/^The server has refused it\. Try again in \d+ seconds\.$/).waitFor();
	await sleep(500);
	assert.deepEqual(bouncer.refusals, ["history"]);
	await skip(61_000);
	await wait(async () => (await storedLines(page, "harbor")).length === 170, "the missing lines", 15_000);
	assert.deepEqual(bouncer.refusals, ["history"]);
}));
