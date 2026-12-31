// Nothing is lost and nothing comes twice, whatever happens to the connection.

import assert from "node:assert/strict";
import test from "node:test";
import { entry, go, sleep, using, wait, write } from "./setup.mjs";

const minute = 60_000;
const said = (bouncer, text) => bouncer.done.filter(body => body.text === text).length;
const waitsFor = (page, count) => page.getByText(count === 1 ? "1 message waits here." : `${count} messages wait here.`).waitFor();

test("a lost answer is asked for again, and the line comes once", using({}, async ({ page, bouncer }) => {
	bouncer.lostAnswers = 1;
	await write(page, "Did you hear that?");
	await wait(() => said(bouncer, "Did you hear that?") === 1, "the line");
	await wait(() => bouncer.lines.size, "the connection to come back");
	await wait(async () => await page.locator(".pending").count() === 0, "the answer");
	await sleep(3_500);
	assert.equal(said(bouncer, "Did you hear that?"), 1);
	assert.equal(await entry(page, "Did you hear that?").count(), 1);
}));

test("what is written without a connection goes out in order when it is back", using({}, async ({ page, bouncer }) => {
	bouncer.setReachable(false);
	await write(page, "first of two");
	await write(page, "second of two");
	await entry(page, "second of two").getByText("Not sent yet. Trying for 10 minutes.").waitFor();
	await page.getByText("Mac mini can't be reached").waitFor();
	await waitsFor(page, 2);
	bouncer.setReachable(true);
	await wait(() => said(bouncer, "second of two") === 1, "both lines", 15_000);
	assert.deepEqual(bouncer.done.filter(({ do: task }) => task === "say").map(({ text }) => text), ["first of two", "second of two"]);
	await wait(async () => await page.locator(".pending").count() === 0, "the lines to be there");
	assert.equal(await entry(page, "first of two").count(), 1);
}));

test("what waits survives the end of the app", using({}, async ({ page, bouncer }) => {
	bouncer.setReachable(false);
	await write(page, "written on the train");
	await entry(page, "written on the train").locator(".unsent").waitFor();
	await page.reload();
	await entry(page, "written on the train").locator(".unsent").waitFor();
	assert.equal(said(bouncer, "written on the train"), 0);
	bouncer.setReachable(true);
	await wait(() => said(bouncer, "written on the train") === 1, "the line", 15_000);
	await sleep(3_500);
	assert.equal(await entry(page, "written on the train").count(), 1);
}));

test("after ten minutes, the user decides", using({}, async ({ page, bouncer, skip }) => {
	bouncer.setReachable(false);
	await write(page, "too late");
	await write(page, "still true");
	await skip(12 * minute);
	await entry(page, "still true").getByText("Not sent. It has waited for 12 minutes.").waitFor();
	bouncer.setReachable(true);
	await page.getByRole("button", { name: "Connection to Mac mini: Detour" }).waitFor({ timeout: 15_000 });
	await sleep(1_000);
	assert.equal(bouncer.done.filter(({ do: task }) => task === "say").length, 0, "it was sent without asking");
	await entry(page, "too late").getByRole("button", { name: "Delete" }).click();
	await entry(page, "still true").getByRole("button", { name: "Send" }).click();
	await wait(() => said(bouncer, "still true") === 1, "the line");
	await wait(async () => await page.locator(".pending").count() === 0, "the list to be empty");
	assert.equal(said(bouncer, "too late"), 0);
	assert.equal(await entry(page, "too late").count(), 0);
}));

test("when the bouncer has forgotten everything, only the user can say it again", using({}, async ({ page, bouncer, world }) => {
	// It ends right after it has said the line, so the answer never comes.
	Object.assign(bouncer, { lostAnswers: 1, forgetsWithAnswer: true });
	await write(page, "Was that me?");
	await wait(() => said(bouncer, "Was that me?") === 1, "the line");

	const line = entry(page, "It may have been sent already.");

	await line.waitFor();
	await sleep(1_500);
	assert.equal(said(bouncer, "Was that me?"), 1, "it was sent again");
	await line.getByRole("button", { name: "Delete" }).click();
	await wait(async () => await entry(page, "Was that me?").count() === 1, "only the real line");

	// What has not been on its way has no such doubt.
	bouncer.setReachable(false);
	await write(page, "said to the new one");
	bouncer.forget();
	bouncer.setReachable(true);
	await wait(() => said(bouncer, "said to the new one") === 1, "the line", 15_000);
	await sleep(1_000);
	assert.equal(said(bouncer, "said to the new one"), 1);
	assert.equal(world.harbor.entries.filter(({ text }) => text === "said to the new one").length, 1);
}));

test("the pages follow a bouncer that has begun anew", using({}, async ({ page, bouncer, world }) => {
	bouncer.setReachable(false);
	world.harbor.add({ nick: "Mira", text: "While you were away", date: bouncer.now() });
	world.harbor.people = world.harbor.people.filter(({ nick }) => nick !== "Okapi");
	world.owls.name = "Night Owls and Bats";
	bouncer.forget();
	bouncer.setReachable(true);
	await page.getByText("While you were away").waitFor({ timeout: 15_000 });
	await page.getByRole("button", { name: "People: 4 here, 3 idle" }).click();
	await page.keyboard.press("Escape");
	bouncer.say(world.harbor, { nick: "Mira", text: "And now?" });
	await page.getByText("And now?").waitFor();
	assert.equal(await entry(page, "It is you. The coat stays.").count(), 1, "lines are there twice");
}));

test("says why a server refuses, and keeps the text", using({}, async ({ page, bouncer }) => {
	await write(page, "refuse this");

	const line = entry(page, "refuse this");

	await line.getByText("The server has refused it. Try again in 20 seconds.").waitFor();
	await page.reload();
	await line.getByText("The server has refused it. Try again in 20 seconds.").waitFor();
	await line.getByRole("button", { name: "Delete" }).click();
	await wait(async () => await line.count() === 0, "the line to go");
	assert.equal(said(bouncer, "refuse this"), 1);
}));

test("what was missed comes in order and once", using({}, async ({ page, bouncer, world }) => {
	bouncer.cut();
	Array.from({ length: 30 }, (_, index) => bouncer.say(world.harbor, { nick: "Noor", text: `missed ${String(index).padStart(2, "0")}` }));
	await page.getByText("missed 29").waitFor();

	const texts = await page.locator("#app .entry .text", { hasText: "missed" }).allTextContents();

	assert.deepEqual(texts, Array.from({ length: 30 }, (_, index) => `missed ${String(index).padStart(2, "0")}`));
}));

const shown = (page, text) => page.locator("#app .text", { hasText: text }).count();

for (const [place, name] of [["chat", "a line"], ["messages/harbor%20mira", "a private message"]]) {
	test(`${name} is there once between its event and its answer, and two equal ones are there twice`, using({}, async ({ page, bouncer }) => {
		await go(page, `#/harbor/${place}`);
		bouncer.holdsAnswers = true;
		await write(page, "Yes");
		await wait(() => said(bouncer, "Yes") === 1, "the first one");
		await sleep(300);
		assert.deepEqual([await shown(page, "Yes"), await page.locator(".pending").count()], [1, 0]);
		// The second one waits for the answer to the first, so it is still to be seen as not sent.
		await write(page, "Yes");
		await sleep(300);
		assert.deepEqual([await shown(page, "Yes"), await page.locator(".pending").count()], [2, 1]);
		bouncer.setReachable(false);
		await page.getByText("Mac mini can't be reached").waitFor();
		assert.deepEqual([await shown(page, "Yes"), await page.locator(".pending").count()], [2, 1]);
		bouncer.holdsAnswers = false;
		bouncer.setReachable(true);
		await wait(() => said(bouncer, "Yes") === 2, "the second one", 15_000);
		await sleep(3_500);
		assert.deepEqual([await shown(page, "Yes"), await page.locator(".pending").count()], [2, 0]);
		assert.equal(said(bouncer, "Yes"), 2);
	}));
}

test("the same text of another device doesn't hide one that was not sent", using({}, async ({ page, bouncer, world }) => {
	bouncer.setReachable(false);
	await write(page, "On my way");
	bouncer.say(world.harbor, { nick: "Alex", text: "On my way" });
	bouncer.broken.add("say");
	bouncer.setReachable(true);
	await entry(page, "On my way").getByText("It did not work.").waitFor({ timeout: 15_000 });
	assert.equal(await shown(page, "On my way"), 2);
}));

test("what was sent and never answered is in doubt, and the user can send it without a double", using({}, async ({ page, bouncer, skip }) => {
	bouncer.lostAnswers = 1;
	await write(page, "Is it so?");
	await wait(() => said(bouncer, "Is it so?") === 1, "the line");
	bouncer.setReachable(false);
	await skip(12 * minute);

	const line = entry(page, "It may have been sent already.");

	await line.waitFor();
	bouncer.setReachable(true);
	await page.getByRole("button", { name: "Connection to Mac mini: Detour" }).waitFor({ timeout: 15_000 });
	await line.getByRole("button", { name: "Send" }).click();
	await wait(async () => await page.locator(".pending").count() === 0, "the answer");
	await sleep(500);
	assert.equal(said(bouncer, "Is it so?"), 1, "the bouncer knew it");
	assert.equal(await shown(page, "Is it so?"), 1);
}));

test("after an hour, the bouncer has forgotten it, so it is not sent without asking", using({}, async ({ page, bouncer, skip }) => {
	bouncer.lostAnswers = 1;
	await write(page, "Long ago");
	await wait(() => said(bouncer, "Long ago") === 1, "the line");
	bouncer.setReachable(false);
	await skip(30 * minute);
	// The user wants it sent, but it does not get out for another while.
	await entry(page, "It may have been sent already.").getByRole("button", { name: "Send" }).click();
	await skip(9 * minute);
	await entry(page, "Not sent yet.").waitFor();
	await skip(25 * minute);
	bouncer.answers.clear();
	bouncer.setReachable(true);
	await page.getByRole("button", { name: "Connection to Mac mini: Detour" }).waitFor({ timeout: 15_000 });
	await entry(page, "It may have been sent already.").waitFor();
	await sleep(1_000);
	assert.equal(said(bouncer, "Long ago"), 1);
	await entry(page, "It may have been sent already.").getByRole("button", { name: "Send" }).click();
	await wait(() => said(bouncer, "Long ago") === 2, "the second one, which the user wanted");
}));

test("one without an answer holds up nothing after it was deleted", using({}, async ({ page, bouncer, skip }) => {
	bouncer.hung.add("say");
	await write(page, "nobody answers this");
	await wait(() => bouncer.asked.some(({ text }) => text === "nobody answers this"), "the question");
	await write(page, "and this waits behind it");
	await skip(11 * minute);
	await entry(page, "nobody answers this").getByRole("button", { name: "Delete" }).click();
	await page.getByRole("button", { name: "Connection to Mac mini: Detour" }).waitFor({ timeout: 15_000 });
	bouncer.hung.clear();
	await entry(page, "and this waits behind it").getByRole("button", { name: "Send" }).click();
	await wait(() => said(bouncer, "and this waits behind it") === 1, "the next one");
	assert.equal(said(bouncer, "nobody answers this"), 0);
	await page.reload();
	await entry(page, "and this waits behind it").waitFor();
	assert.equal(await entry(page, "nobody answers this").count(), 0, "it has come back");
}));

test("the next one goes out while the one before waits for the user", using({}, async ({ page, bouncer }) => {
	Object.assign(bouncer, { lostAnswers: 1, forgetsWithAnswer: true });
	await write(page, "first, in doubt");
	await entry(page, "It may have been sent already.").waitFor();
	bouncer.forgetsWithAnswer = false;
	await write(page, "second, new");
	await wait(() => said(bouncer, "second, new") === 1, "the second one");
	assert.equal(said(bouncer, "first, in doubt"), 1);
}));

/// Lets the page say that it is in the background, and notes what is shown then.
const leaving = `
	window.shown = [];
	Object.defineProperty(Notification, "permission", { get: () => "granted" });
	PushManager.prototype.subscribe = async () => { throw new Error("not in this test"); };
	ServiceWorkerRegistration.prototype.showNotification = async (title, { body }) => { window.shown.push(body); };
	window.leave = () => {
		Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
		document.dispatchEvent(new Event("visibilitychange"));
		delete document.visibilityState;
	};`;

test("only what stays here is worth a warning when the user leaves", using({ worker: "allow", script: leaving, isPaired: false }, async ({ page, bouncer }) => {
	await page.goto(bouncer.code());
	await page.getByRole("button", { name: "Pair This Phone" }).click();
	await entry(page, "It is you.").waitFor();
	bouncer.holdsAnswers = true;
	await write(page, "just going out");
	await wait(() => said(bouncer, "just going out") === 1, "the line");
	await page.evaluate(() => window.leave());
	await sleep(300);
	assert.deepEqual(await page.evaluate(() => window.shown), []);
	bouncer.setReachable(false);
	await write(page, "this one stays");
	await page.getByText("Mac mini can't be reached").waitFor();
	await page.evaluate(() => window.leave());
	await wait(() => page.evaluate(() => window.shown.length), "the warning");
	assert.deepEqual(await page.evaluate(() => window.shown), ["2 messages still wait on this phone. Open Wired Classic to send them."]);
}));

test("what follows a refusal waits for as long as the server says", using({}, async ({ page, bouncer, skip }) => {
	await write(page, "refuse this");
	await entry(page, "refuse this").getByText(/Try again in 20 seconds/).waitFor();
	await write(page, "the next one");
	await sleep(500);
	bouncer.cut();
	await sleep(1_500);
	assert.equal(bouncer.asked.filter(({ text }) => text === "the next one").length, 0);
	assert.equal(bouncer.asked.filter(({ text }) => text === "refuse this").length, 1);
	await skip(20_000);
	await wait(() => said(bouncer, "the next one") === 1, "the next one", 15_000);
}));

test("a read marker that was refused comes later", using({}, async ({ page, bouncer, world, skip }) => {
	const reads = () => bouncer.asked.filter(({ do: task }) => task === "read").length;

	await wait(() => reads() === 1, "the first one");
	bouncer.uses.set("harbor read", Array(120).fill(bouncer.now()));
	bouncer.say(world.harbor, { nick: "Mira", text: "read this" });
	await wait(() => bouncer.refusals.includes("read"), "the refusal");
	bouncer.say(world.harbor, { nick: "Mira", text: "and this" });
	await sleep(500);
	assert.equal(reads(), 2);
	await skip(61_000);
	await wait(() => world.harbor.unread.count === 0, "the marker", 15_000);
	assert.equal(bouncer.refusals.length, 1);
}));

test("the server hears what was read while it was not there, and only the latest", using({}, async ({ page, bouncer, world }) => {
	const { harbor } = world;
	const asked = () => bouncer.asked.filter(({ do: task }) => task === "read");
	let last;

	await wait(() => harbor.heard.length === 1, "the first one");
	await go(page, "#/harbor/more");
	bouncer.say(harbor, { nick: "Mira", text: "right before the end" });
	bouncer.setState(harbor, { kind: "lost", reason: "Can't be reached" });
	await go(page, "#/harbor/chat");
	await wait(() => asked().length === 2, "the marker");

	// Lines that the bouncer still had to pass on.
	for (const text of ["one more", "and the last"]) {
		last = bouncer.say(harbor, { nick: "Mira", text });
		await page.getByText(text).waitFor();
		await wait(() => harbor.unread.count === 0, "the count");
	}

	await sleep(300);
	assert.equal(harbor.heard.length, 1);
	// It is stored, so it also comes after a restart.
	await page.reload();
	await page.getByText("and the last").waitFor();
	await sleep(500);
	bouncer.setState(harbor, { kind: "connected" });
	await wait(() => harbor.heard.length > 1, "the marker at the server");
	await sleep(500);
	assert.deepEqual(harbor.heard.slice(1).map(({ upTo }) => upTo), [last.id]);
}));

test("a marker without an answer comes again on the next way", using({}, async ({ page, bouncer, world, skip }) => {
	const { harbor } = world;

	await wait(() => harbor.heard.length === 1, "the first one");
	bouncer.hung.add("read");

	const line = bouncer.say(harbor, { nick: "Mira", text: "read, but nobody says so" });

	await wait(() => bouncer.asked.some(({ do: task, upTo }) => task === "read" && upTo === line.id), "the marker");
	await skip(125_000);
	await sleep(500);
	bouncer.hung.clear();
	bouncer.cut();
	await wait(() => harbor.heard.at(-1).upTo === line.id, "the marker at the server", 15_000);
	assert.equal(await page.locator(".pending, .banner").count(), 0);
}));
