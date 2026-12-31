import assert from "node:assert/strict";
import test from "node:test";
import { entry, go, sleep, using, wait, write } from "./setup.mjs";

const topicOf = (world, title) => world.harbor.topics.find(topic => topic.title.startsWith(title));

test("leads from the boards to a topic, at the first new reply", using({}, async ({ page, bouncer, world }) => {
	await page.locator(".tab-bar").getByRole("button", { name: /Boards/ }).click();
	assert.equal(await page.locator(".board").count(), 6);
	await page.getByRole("img", { name: "Closed" }).waitFor();
	await page.getByRole("button", { name: /Lighthouse Walks/ }).click();
	await page.getByRole("button", { name: /Saturday: from the harbor/ }).click();
	await page.locator(".marker", { hasText: "New replies" }).waitFor();
	assert.equal(await page.locator(".marker + .entry .nick").first().textContent(), "Tomás");
	await page.getByText("I’ll bring the good microphones, and lemon cake.").waitFor();
	await wait(() => topicOf(world, "Saturday").unreadCount === 0, "the topic to be read");
	assert.deepEqual(bouncer.done.filter(({ do: task }) => task === "read").at(-1).place, "topic");
	await page.getByRole("button", { name: "Lighthouse Walks" }).click();
	await page.getByRole("button", { name: /Saturday: from the harbor/ }).waitFor();
	await page.getByRole("button", { name: "Boards" }).first().click();
	await page.getByRole("heading", { name: "Boards" }).waitFor();
}));

test("begins a topic", using({ place: "#/harbor/boards" }, async ({ page, bouncer, world }) => {
	await page.getByRole("button", { name: /Announcements/ }).click();
	await page.getByRole("button", { name: /Listening session/ }).waitFor();
	assert.equal(await page.getByRole("button", { name: "New Topic" }).count(), 0, "nobody may begin one there");
	await page.getByRole("button", { name: "Boards" }).first().click();
	await page.getByRole("button", { name: /Tape Swap/ }).click();
	await page.getByText("No topics yet").waitFor();
	await page.getByRole("button", { name: "New Topic" }).click();

	const text = page.getByRole("textbox", { name: "Text", exact: true });

	await text.click();
	await page.keyboard.insertText("Ferry horns from the north, please.");
	assert.equal(await page.getByRole("button", { name: "Send", exact: true }).count(), 0, "it has no title yet");
	await page.getByRole("textbox", { name: "Title" }).fill("Horns of 1987");
	await page.getByRole("button", { name: "Send", exact: true }).click();
	await page.getByRole("button", { name: /Horns of 1987/ }).click();
	await entry(page, "Ferry horns from the north, please.").waitFor();
	assert.equal(topicOf(world, "Horns").first.nick, "Alex");
	assert.equal(bouncer.done.filter(({ do: task }) => task === "beginTopic").length, 1);
}));

test("replies, reacts, changes and deletes", using({ place: "#/harbor/boards" }, async ({ page, world }) => {
	const topic = topicOf(world, "Who has");

	await go(page, `#/harbor/boards/${topic.board}/${topic.first.id}`);
	await page.getByText("Reply 2").waitFor();
	await write(page, "I have two of them.");

	const own = entry(page, "I have two of them.");

	await own.waitFor();
	await sleep(3_500);
	assert.equal(await own.count(), 1);
	assert.equal(topic.replies.length, 3);
	await own.dispatchEvent("contextmenu", { pointerType: "mouse", bubbles: true });
	await page.getByRole("menuitem", { name: "Edit" }).click();
	await page.keyboard.insertText(" And batteries.");
	await page.getByRole("button", { name: "Save" }).click();
	await entry(page, "And batteries.").getByText("edited").waitFor();
	await entry(page, "Reply 1").dispatchEvent("contextmenu", { pointerType: "mouse", bubbles: true });
	await page.getByRole("button", { name: "React with 👍" }).click();
	await entry(page, "Reply 1").getByRole("button", { name: "👍, 1 user" }).waitFor();
	await own.dispatchEvent("contextmenu", { pointerType: "mouse", bubbles: true });
	await page.getByRole("menuitem", { name: "Delete" }).click();
	await page.locator(".question").getByRole("button", { name: "Delete" }).click();
	await wait(async () => await own.count() === 0, "the reply to go");
	assert.equal(await page.getByText("Deleted", { exact: true }).count(), 0);
}));

test("changes and deletes a reply that is not among the newest", using({ place: "#/harbor/boards", change: ({ harbor }) => {
	const add = (nick, text) => harbor.make({ kind: "post", nick, text, date: Date.now() / 1000 });

	topicOf({ harbor }, "Who has").replies = [add("Alex", "mine, answered"), add("Alex", "mine, alone"), add("Alex", "mine, wrong"), ...Array.from({ length: 80 }, (_, index) => add("Noor", `reply ${index}`))];
	topicOf({ harbor }, "Who has").replies.at(-1).answered = topicOf({ harbor }, "Who has").replies[0].id;
} }, async ({ page, world }) => {
	const topic = topicOf(world, "Who has");
	const remove = async text => {
		await entry(page, text).first().dispatchEvent("contextmenu", { pointerType: "mouse", bubbles: true });
		await page.getByRole("menuitem", { name: "Delete" }).click();
		await page.locator(".question").getByRole("button", { name: "Delete" }).click();
	};

	await go(page, `#/harbor/boards/${topic.board}/${topic.first.id}`);
	await page.locator(".gap").getByRole("button").click();
	await entry(page, "mine, alone").waitFor();
	assert.equal(await page.locator(".gap").count(), 0);
	await remove("mine, alone");
	await wait(async () => await entry(page, "mine, alone").count() === 0, "the reply to go");
	await remove("mine, answered");
	await page.locator(".entry-note", { hasText: "Deleted" }).waitFor();
	await entry(page, "mine, wrong").dispatchEvent("contextmenu", { pointerType: "mouse", bubbles: true });
	await page.getByRole("menuitem", { name: "Edit" }).click();
	await page.keyboard.insertText(" no more");
	await page.getByRole("button", { name: "Save" }).click();
	await entry(page, "mine, wrong no more").getByText("edited").waitFor();
	assert.equal(await page.locator(".gap").count(), 0);
}));

test("shows what others write while it is open", using({ place: "#/harbor/boards" }, async ({ page, bouncer, world }) => {
	const topic = topicOf(world, "Saturday");

	await go(page, `#/harbor/boards/${topic.board}/${topic.first.id}`);
	await page.getByText("I’ll bring the good microphones").waitFor();
	world.harbor.reply({ topic: topic.first.id, nick: "Wren", text: "I will be asleep.", date: bouncer.now() }, event => bouncer.emit({ ...event, server: "harbor" }));
	await page.getByText("I will be asleep.").waitFor();
	await page.getByText("4 replies").waitFor();
	// Not always is it known where it was.
	world.harbor.reply({ topic: topic.first.id, nick: "Wren", text: "Or awake again.", date: bouncer.now() }, event => bouncer.emit({ ...event, topic: undefined, server: "harbor" }));
	await page.getByText("Or awake again.").waitFor();
}));

test("loads the older replies of a long topic when asked", using({ place: "#/harbor/boards" }, async ({ page, bouncer, world }) => {
	const [, walks] = world.harbor.boards;
	const topic = world.harbor.addTopic(walks, "A very long one", { nick: "Mira", text: "Here it begins.", date: bouncer.now() - 9_000 }, Array.from({ length: 130 }, (_, index) => ({ nick: "Noor", text: `answer ${index}.`, date: bouncer.now() - 8_000 + index })));

	await go(page, `#/harbor/boards/${walks.id}/${topic.first.id}`);
	await page.getByText("Here it begins.").waitFor();
	await page.getByText("answer 80.").waitFor();
	await page.getByRole("button", { name: "Load Older Replies" }).click();
	await page.getByText("answer 30.").waitFor();
	await page.getByRole("button", { name: "Load Older Replies" }).click();
	await page.getByText("answer 0.").waitFor();
	assert.equal(await page.getByRole("button", { name: "Load Older Replies" }).count(), 0);
}));
