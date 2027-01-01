// Private messages, which no server stores: what is confirmed must be on the phone.

import assert from "node:assert/strict";
import test from "node:test";
import { allStored, go, sleep, using, wait, write } from "./setup.mjs";

/// How many messages are confirmed, and how many of a conversation are read.
const confirmed = bouncer => bouncer.messages.filter(({ mail }) => mail <= [...bouncer.devices.values()][0].confirmed).length;
const readIn = (bouncer, name) => bouncer.messages.filter(({ conversation, mail }) => conversation === name && mail <= bouncer.readMessages[name]).length;
const personOf = (server, nick) => server.people.find(person => person.nick === nick);

test("are stored, confirmed, and still there without a bouncer", using({}, async ({ page, bouncer, world }) => {
	bouncer.message(world.harbor, personOf(world.harbor, "Tomás"), { text: "Can you bring the long cable?" });
	await page.locator(".tab-bar").getByRole("button", { name: /Messages/ }).getByText("1").waitFor();
	await wait(() => confirmed(bouncer) === 1, "the confirmation");
	bouncer.setReachable(false);
	await page.reload();
	await page.locator(".tab-bar").getByRole("button", { name: /Messages/ }).click();
	await page.getByRole("button", { name: /Tomás/ }).click();
	await page.locator(".message", { hasText: "Can you bring the long cable?" }).waitFor();
}));

test("are not confirmed before they are written", using({}, async ({ page, bouncer, world, errors }) => {
	// The storage takes nothing for a while.
	await page.evaluate(() => {
		const { put } = IDBObjectStore.prototype;

		IDBObjectStore.prototype.put = function (...values) {
			if (this.name === "messages") throw new DOMException("There is no space left.", "QuotaExceededError");

			return put.apply(this, values);
		};
		window.repair = () => { IDBObjectStore.prototype.put = put; };
	});
	bouncer.message(world.harbor, personOf(world.harbor, "Noor"), { text: "Keep this one" });
	await page.getByText("This phone can't store anything").waitFor();
	await sleep(1_500);
	assert.equal(confirmed(bouncer), 0, "it was confirmed");
	await page.evaluate(() => window.repair());
	await wait(() => confirmed(bouncer) === 1, "the confirmation", 15_000);
	await wait(async () => await page.getByText("This phone can't store anything").count() === 0, "the warning to go");
	assert.ok(errors.length > 0 && errors.every(text => text.includes("There is no space left.")));
	errors.length = 0;
}));

test("are not confirmed before they are written after a start either, when another way comes first", using({}, async ({ page, bouncer, world, errors }) => {
	bouncer.message(world.harbor, personOf(world.harbor, "Noor"), { text: "one" });
	await wait(() => confirmed(bouncer) === 1, "the confirmation");
	bouncer.setReachable(false);
	bouncer.message(world.harbor, personOf(world.harbor, "Noor"), { text: "two" });
	await page.addInitScript(() => {
		const { put } = IDBObjectStore.prototype;

		IDBObjectStore.prototype.put = function (...values) {
			if (this.name === "messages") throw new DOMException("There is no space left.", "QuotaExceededError");

			return put.apply(this, values);
		};
	});
	await page.reload();
	bouncer.setReachable(true);
	await page.locator(".tab-bar").getByRole("button", { name: /Messages/ }).getByText("2").waitFor({ timeout: 15_000 });

	const before = new Set(bouncer.lines);

	bouncer.cut();
	await wait(() => [...bouncer.lines].some(line => !before.has(line)), "the next way");
	await sleep(500);
	assert.equal(confirmed(bouncer), 1);
	errors.length = 0;
}));

test("can be read before the bouncer is there again after a start", using({}, async ({ page, bouncer, world }) => {
	bouncer.message(world.harbor, personOf(world.harbor, "Noor"), { text: "one" });
	await wait(() => confirmed(bouncer) === 1, "the confirmation");
	bouncer.setReachable(false);
	await page.reload();
	await page.locator(".tab-bar").getByRole("button", { name: /Messages/ }).click();
	await page.locator(".row.conversation", { hasText: "one" }).click();
	await page.locator(".tab-bar").getByRole("button", { name: /Messages/ }).locator(".badge").waitFor({ state: "detached" });
	await sleep(300);
	bouncer.setReachable(true);
	bouncer.message(world.harbor, personOf(world.harbor, "Noor"), { text: "two" });
	await page.getByText("two", { exact: true }).waitFor({ timeout: 15_000 });
	await wait(() => confirmed(bouncer) === 2, "the next confirmation");
}));

test("come once, also when the bouncer has begun anew", using({}, async ({ page, bouncer, world }) => {
	const mira = personOf(world.harbor, "Mira");

	bouncer.message(world.harbor, mira, { text: "one" });
	await wait(() => confirmed(bouncer) === 1, "the confirmation");

	const [first] = bouncer.messages;

	bouncer.forget();
	// It has kept this one, and doesn't know that it was confirmed.
	bouncer.messages = [first];
	[...bouncer.devices.values()][0].start = 0;
	bouncer.message(world.harbor, mira, { text: "two" });
	await go(page, "#/harbor/messages/harbor%20mira");
	await page.locator(".message", { hasText: "two" }).waitFor({ timeout: 15_000 });
	assert.deepEqual(await page.locator(".message .text").allTextContents(), ["one", "two"]);
	await wait(() => confirmed(bouncer) === 2, "the confirmation");
}));

test("count as read on all devices", using({}, async ({ page, bouncer, world }) => {
	bouncer.message(world.harbor, personOf(world.harbor, "Noor"), { text: "one" });
	bouncer.message(world.harbor, personOf(world.harbor, "Noor"), { text: "two" });
	bouncer.message(world.harbor, personOf(world.harbor, "Mira"), { text: "three" });

	const tab = page.locator(".tab-bar").getByRole("button", { name: /Messages/ });

	await tab.getByText("3").waitFor();
	await go(page, "#/harbor/messages/harbor%20noor");
	await wait(() => readIn(bouncer, "harbor noor") === 2, "the marker");
	await tab.getByText("1").waitFor();
	// Another phone has read the rest.
	bouncer.emit({ event: "messagesRead", conversation: "harbor mira", upTo: bouncer.mail });
	await wait(async () => await tab.locator(".badge").count() === 0, "the badge to go");
}));

test("on other servers show in the list of servers", using({}, async ({ page, bouncer, world }) => {
	bouncer.message(world.owls, personOf(world.owls, "Wren"), { text: "Awake?" });
	await page.getByRole("img", { name: "1 new message on other servers" }).waitFor();
	await page.getByRole("button", { name: /^Harbor Lights/ }).click();
	await page.getByText("Alex · 1 new message").click();
	await page.getByRole("button", { name: /^Night Owls/ }).waitFor();
	await page.locator(".tab-bar").getByRole("button", { name: /Messages/ }).click();
	await page.getByRole("button", { name: /Wren/ }).click();
	await page.locator(".message", { hasText: "Awake?" }).waitFor();
}));

test("a guest who has left can't be answered", using({}, async ({ page, bouncer, world }) => {
	const bo = personOf(world.harbor, "Bo");

	bouncer.message(world.harbor, bo, { text: "Just passing by" });
	await go(page, "#/harbor/messages");
	await page.getByRole("button", { name: /^Bo / }).click();
	world.harbor.people = world.harbor.people.filter(person => person !== bo);
	bouncer.emit({ event: "left", server: "harbor", person: bo.id });
	await write(page, "Wait!");
	await page.locator(".message", { hasText: "Wait!" }).getByText("This person is not there any more.").waitFor();
	await page.getByRole("button", { name: "Delete" }).click();
	await wait(async () => await page.locator(".message", { hasText: "Wait!" }).count() === 0, "the message to go");
}));

test("can't be answered when they went to everyone", using({}, async ({ page, bouncer, world }) => {
	bouncer.message(world.harbor, personOf(world.harbor, "Mira"), { text: "The server restarts tonight.", kind: "broadcast" });
	await go(page, "#/harbor/messages");
	await page.getByRole("button", { name: /To everyone/ }).click();
	await page.locator(".message", { hasText: "The server restarts tonight." }).waitFor();
	assert.equal(await page.getByRole("textbox").count(), 0);
}));

test("long conversations load in parts", using({}, async ({ page, bouncer, world }) => {
	for (let index = 0; index < 180; index += 1) bouncer.message(world.harbor, personOf(world.harbor, "Noor"), { text: `note ${index}`, date: bouncer.now() - 4_000 + index });

	await wait(() => confirmed(bouncer) === 180, "the confirmation");
	await go(page, "#/harbor/messages/harbor%20noor");
	await page.getByText("note 179", { exact: true }).waitFor();
	assert.ok(await page.locator(".message").count() < 180, "all were built at once");

	for (let step = 0; step < 60 && !await page.getByText("note 0", { exact: true }).count(); step += 1) {
		await page.locator(".transcript").evaluate(node => { node.scrollTop -= 500; });
		await sleep(60);
	}

	await page.getByText("note 0", { exact: true }).waitFor();
}));

test("what was read on another phone counts as read, also what came before the bouncer began anew", using({}, async ({ page, bouncer, world }) => {
	const mira = personOf(world.harbor, "Mira"), noor = personOf(world.harbor, "Noor");
	const badge = page.locator(".tab-bar").getByRole("button", { name: /Messages/ }).locator(".badge");

	bouncer.message(world.harbor, mira, { text: "one" });
	bouncer.message(world.harbor, noor, { text: "nobody has read this" });
	await badge.getByText("2").waitFor();
	bouncer.setReachable(false);
	bouncer.forget();
	bouncer.message(world.harbor, mira, { text: "two" });
	bouncer.readMessages["harbor mira"] = bouncer.mail;
	bouncer.setReachable(true);
	await wait(() => confirmed(bouncer) === 1 && bouncer.lines.size, "the new message", 15_000);
	await badge.getByText("1").waitFor();
}));

test("coming back to the app doesn't mark what is out of view as read", using({}, async ({ page, bouncer, world }) => {
	const noor = personOf(world.harbor, "Noor");

	for (let index = 0; index < 60; index += 1) bouncer.message(world.harbor, noor, { text: `note ${index}` });

	await go(page, "#/harbor/messages/harbor%20noor");
	await wait(() => readIn(bouncer, "harbor noor") === 60, "the marker");
	await page.locator(".transcript").evaluate(node => { node.scrollTop = -1_000; });
	await sleep(300);
	bouncer.message(world.harbor, noor, { text: "below" });
	await wait(() => confirmed(bouncer) === 61, "the message");
	await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
	await sleep(500);
	assert.equal(readIn(bouncer, "harbor noor"), 60);
	await page.locator(".transcript").evaluate(node => { node.scrollTop = 0; });
	await wait(() => readIn(bouncer, "harbor noor") === 61, "the marker");
}));

test("many messages of the same second all load", using({}, async ({ page, bouncer, world }) => {
	const date = bouncer.now() - 100;

	for (let index = 0; index < 180; index += 1) bouncer.message(world.harbor, personOf(world.harbor, "Noor"), { text: `all at once ${index}`, date });

	await wait(() => confirmed(bouncer) === 180, "the confirmation");
	await go(page, "#/harbor/messages/harbor%20noor");
	await page.locator(".message").first().waitFor();

	const seen = new Set();

	for (let step = 0; step < 100 && seen.size < 180; step += 1) {
		(await page.locator(".message .text").allTextContents()).forEach(text => seen.add(text));
		await page.locator(".transcript").evaluate(node => { node.scrollTop -= 500; });
		await sleep(60);
	}

	assert.equal(seen.size, 180);
}));

test("somebody who is there several times gets it where they were tapped, and then where they wrote last", using({}, async ({ page, bouncer, world }) => {
	const { harbor } = world;
	const studio = personOf(harbor, "Mira"), ferry = { ...studio, id: "mira-2", status: "Out at sea" }, attic = { ...studio, id: "mira-3", status: "In the attic" };
	const own = { ...personOf(harbor, "Alex"), id: "alex-2", status: "At the harbor" };
	const receivers = () => bouncer.done.filter(({ do: task }) => task === "send").map(({ person }) => person);
	const title = text => page.locator(".person-title", { hasText: text }).waitFor();

	for (const person of [ferry, attic, own]) {
		harbor.people.push(person);
		bouncer.emit({ event: "joined", server: harbor.id, person: harbor.known(person) });
	}

	const open = async status => {
		await page.getByRole("button", { name: /^People/ }).click();
		await page.getByRole("dialog").locator(".row.person", { hasText: status }).click();
		await title(status);
	};

	await open("Out at sea");
	await page.reload();
	await title("Out at sea");
	await write(page, "To the ferry");
	await wait(() => receivers().length === 1, "the first message");
	bouncer.message(harbor, attic, { text: "I am in the attic now" });
	await title("In the attic");
	await write(page, "To the attic");
	await wait(() => receivers().length === 2, "the second message");
	assert.deepEqual(await page.locator(".message .text").allTextContents(), ["To the ferry", "I am in the attic now", "To the attic"]);
	harbor.people = harbor.people.filter(person => person !== attic);
	bouncer.emit({ event: "left", server: harbor.id, person: attic.id });
	await title("Mixing recordings");
	await write(page, "To whoever is there");
	await wait(() => receivers().length === 3, "the third message");
	assert.deepEqual(receivers(), [ferry.id, attic.id, studio.id]);

	// The user has the same account in both places, and never writes to this phone.
	await page.locator(".tab-bar").getByRole("button", { name: /Chat/ }).click();
	await open("At the harbor");
	await write(page, "To myself");
	await wait(() => receivers().length === 4, "the message to the other device");
	assert.equal(receivers()[3], own.id);
}));

test("the first message to a guest makes it a conversation, and shows once", using({}, async ({ page, bouncer }) => {
	await page.getByRole("button", { name: /^People/ }).click();
	await page.getByRole("button", { name: "Message to Bo" }).click();
	assert.match(page.url(), /messages\/to%3Abo-1$/);
	bouncer.holdsAnswers = true;
	await write(page, "Hello, stranger");
	await page.waitForURL(/messages\/harbor%20guest%20bo-1$/);
	await sleep(500);
	assert.deepEqual(await page.locator(".message .text").allTextContents(), ["Hello, stranger"]);
	assert.equal(await page.locator(".pending").count(), 0);
	bouncer.releaseAnswers();
	await sleep(500);
	assert.deepEqual(await page.locator(".message .text").allTextContents(), ["Hello, stranger"]);
}));

test("what waits for a guest who has left is still to be seen, and can be deleted", using({}, async ({ page, bouncer, world }) => {
	const { harbor } = world, bo = personOf(harbor, "Bo"), message = page.locator(".message", { hasText: "Are you there?" });

	await page.getByRole("button", { name: /^People/ }).click();
	await page.getByRole("button", { name: "Message to Bo" }).click();
	await page.waitForURL(/messages\/to%3Abo-1$/);
	bouncer.setReachable(false);
	await write(page, "Are you there?");
	await message.locator(".unsent").waitFor();
	harbor.people = harbor.people.filter(person => person !== bo);
	bouncer.emit({ event: "left", server: harbor.id, person: bo.id });
	bouncer.setReachable(true);
	await message.getByText("This person is not there any more.").waitFor({ timeout: 15_000 });
	await message.getByRole("button", { name: "Delete" }).click();
	await wait(async () => await message.count() === 0, "the message to go");
}));

test("a message that is not written yet is there in a page that is opened now", using({ script: `
	const put = IDBObjectStore.prototype.put;

	IDBObjectStore.prototype.put = function (...all) {
		if (window.isFull && this.name === "messages") throw new DOMException("No room", "QuotaExceededError");

		return put.apply(this, all);
	};` }, async ({ page, bouncer, world, errors }) => {
	await page.evaluate(() => { window.isFull = true; });
	bouncer.message(world.harbor, personOf(world.harbor, "Noor"), { text: "no room for this" });
	await sleep(300);
	await go(page, "#/harbor/messages/harbor%20noor");
	await page.locator(".message").getByText("no room for this").waitFor();
	errors.length = 0;
}));

/// A finger that goes to the left over a row.
async function swipe(page, row, distance) {
	const { x, y, width } = await row.boundingBox();
	const at = offset => ({ pointerType: "touch", isPrimary: true, pointerId: 1, clientX: x + width - 40 - offset, clientY: y + 30, bubbles: true });

	// A made-up finger can't be captured.
	await row.evaluate(node => { node.setPointerCapture = () => {}; });
	await row.dispatchEvent("pointerdown", at(0));

	for (let offset = 20; offset <= distance; offset += 20) await row.dispatchEvent("pointermove", at(offset));

	await row.dispatchEvent("pointerup", at(distance));
}

const rowWith = (page, text) => page.locator(".row.conversation", { hasText: text });
const storedMessages = (page, { id }, conversation) => page.evaluate(async start => (await import("/js/data/storage.js")).phoneStore.read("messages", store =>
	store.index("conversation").count(IDBKeyRange.bound(start, [...start, []]))), [id, conversation]);

/// The bouncer gives everything to the phone once more.
async function begunAnew(page, bouncer) {
	bouncer.epoch = crypto.randomUUID();
	Object.assign([...bouncer.devices.values()][0], { start: 0, confirmedLines: 0 });
	await page.reload();
	await rowWith(page, "This one stays").waitFor();
	await allStored(page, bouncer);
}

test("a conversation can be removed, and only what is new brings it back", using({}, async ({ page, bouncer, world: { harbor } }) => {
	const noor = personOf(harbor, "Noor");

	bouncer.message(harbor, personOf(harbor, "Mira"), { text: "This one stays" });
	bouncer.message(harbor, noor, { text: "An old secret" });
	await go(page, "#/harbor/messages");

	const row = rowWith(page, "An old secret");

	await row.waitFor();

	await wait(() => storedMessages(page, harbor, harbor.conversationOf(noor)), "the message to be stored");

	assert.ok(await page.locator("main").last().evaluate(node => node.scrollWidth <= node.clientWidth), "the page can be moved sideways");

	// Not far enough, and then not meant.
	await swipe(page, row, 30);
	assert.equal(await page.getByRole("dialog").count(), 0);
	await sleep(100);
	await row.click();
	await page.locator(".message", { hasText: "An old secret" }).waitFor();
	await page.getByRole("button", { name: "Messages" }).first().click();
	await row.waitFor();
	await swipe(page, row, 100);
	await page.getByRole("button", { name: "Cancel" }).click();
	await page.locator("dialog").waitFor({ state: "detached" });
	assert.ok(page.url().endsWith("#/harbor/messages"), "the conversation was opened");
	await swipe(page, row, 100);
	await page.getByText("Its messages are deleted from this phone").waitFor();
	await page.getByRole("button", { name: "Remove", exact: true }).click();
	await row.waitFor({ state: "detached" });
	await wait(() => bouncer.done.some(({ do: task, conversation }) => task === "readMessages" && conversation === harbor.conversationOf(noor)), "the messages to be read");
	await wait(async () => !await storedMessages(page, harbor, harbor.conversationOf(noor)), "the messages to be gone from the storage");

	await begunAnew(page, bouncer);
	assert.equal(await row.count(), 0);
	bouncer.message(harbor, noor, { text: "Something new" });
	await rowWith(page, "Something new").click();
	await page.locator(".message", { hasText: "Something new" }).waitFor();
	assert.equal(await page.getByText("An old secret").count(), 0);

	// From its own page.
	await page.getByRole("button", { name: "Remove This Conversation" }).click();
	await page.getByRole("button", { name: "Remove", exact: true }).click();
	await page.getByRole("heading", { name: "Messages" }).waitFor();
	assert.equal(await rowWith(page, "Something new").count(), 0);
}));

test("a private chat can be removed after it has ended", using({}, async ({ page, bouncer, world: { harbor } }) => {
	const noor = personOf(harbor, "Noor");
	const { id } = bouncer.beginChat(harbor, [noor]);

	bouncer.message(harbor, personOf(harbor, "Mira"), { text: "This one stays" });
	bouncer.chatLine(harbor, id, noor, { text: "Only between us" });
	await go(page, "#/harbor/messages");

	const row = rowWith(page, "Only between us");

	await row.waitFor();
	await swipe(page, row, 100);
	assert.equal(await page.getByRole("dialog").count(), 0, "one that goes on can be removed");
	bouncer.endChat(harbor, id, "left");
	await row.getByText("Ended").waitFor();
	await row.click({ button: "right" });
	await page.getByRole("button", { name: "Remove", exact: true }).click();
	await row.waitFor({ state: "detached" });
	await begunAnew(page, bouncer);
	assert.equal(await row.count(), 0);
}));

test("what was not sent to a guest goes with the conversation", using({}, async ({ page, bouncer, world: { harbor } }) => {
	const bo = personOf(harbor, "Bo");

	await go(page, `#/harbor/messages/${encodeURIComponent(`to:${bo.id}`)}`);
	bouncer.hung.add("send");
	await write(page, "nobody answers this");
	await wait(() => bouncer.asked.some(({ text }) => text === "nobody answers this"), "the question");
	bouncer.message(harbor, bo, { text: "I was faster" });
	await page.locator(".message", { hasText: "I was faster" }).waitFor();
	await page.locator(".message.pending", { hasText: "nobody answers this" }).waitFor();
	// It has to go as well when the guest is no longer there.
	harbor.people = harbor.people.filter(person => person !== bo);
	bouncer.emit({ event: "left", server: harbor.id, person: bo.id });
	await page.getByRole("button", { name: "Remove This Conversation" }).click();
	await page.getByRole("button", { name: "Remove", exact: true }).click();
	await page.getByRole("heading", { name: "Messages" }).waitFor();
	await wait(() => page.evaluate(async () => (await (await import("/js/data/storage.js")).phoneStore.read("outbox", store => store.getAll())).filter(({ id }) => id).length === 0), "the message to go");
}));
