// The public chat: reading, writing, and what can be done with a line.

import assert from "node:assert/strict";
import test from "node:test";
import { allStored, computer, entry, field, go, phone, sleep, using, wait, write } from "./setup.mjs";

const scroller = page => page.locator(".transcript");
const topOf = locator => locator.evaluate(node => node.getBoundingClientRect().top);

/// Holds a line as a finger does, until its menu opens.
async function hold(page, line) {
	const { x, y } = await line.boundingBox();

	await line.dispatchEvent("pointerdown", { pointerType: "touch", isPrimary: true, clientX: x + 60, clientY: y + 20, bubbles: true });
	await page.getByRole("menu").waitFor();
	await line.dispatchEvent("pointerup", { pointerType: "touch", isPrimary: true, bubbles: true });
}

test("shows the newest lines, and marks the first new one", using({}, async ({ page, bouncer }) => {
	await page.locator(".marker", { hasText: "New" }).waitFor();
	assert.equal(await page.locator(".marker + .entry .nick").first().textContent(), "Juniper");
	assert.ok(await scroller(page).evaluate(node => Math.abs(node.scrollTop) < 2), "it doesn't begin at the end");
	await wait(() => bouncer.done.some(({ do: task, place }) => task === "read" && place === "chat"), "the lines to be marked as read");
	await page.getByText("The server stores this chat for up to 30 days").waitFor();
}));

test("loads older lines while scrolling up, without moving what is read", using({}, async ({ page }) => {
	const first = "as number 1,";
	let jumps = 0;

	for (let step = 0; step < 200 && !await page.getByText(first).count(); step += 1) {
		// The line at the top must move by exactly as much as the finger did.
		jumps += await scroller(page).evaluate(async node => {
			const top = node.getBoundingClientRect().top;
			const line = [...node.querySelectorAll(".entry")].find(entry => entry.getBoundingClientRect().bottom > top + 1);
			const before = line.getBoundingClientRect().top, place = node.scrollTop;

			node.scrollTop -= 500;

			const moved = place - node.scrollTop;

			await new Promise(resolve => setTimeout(resolve, 60));

			return line.isConnected && Math.abs(line.getBoundingClientRect().top - before - moved) > 2 ? 1 : 0;
		});
	}

	await page.getByText(first).waitFor();
	assert.equal(jumps, 0, "the text has jumped");
	assert.ok(await page.locator(".entry").count() <= 220, "too many lines are built");

	// Down again to the newest.
	await page.getByRole("button", { name: "To the newest line" }).click();
	await page.getByText("It is you. The coat stays.").waitFor();
	assert.ok(await page.locator(".entry").count() <= 60);
}));

test("a new line doesn't move somebody who reads older ones", using({}, async ({ page, bouncer, world }) => {
	await scroller(page).evaluate(node => { node.scrollTop = -1_500; });
	await sleep(300);

	const line = page.locator(".entry").nth(20);
	const before = await topOf(line);

	bouncer.say(world.harbor, { nick: "Noor", text: "Is anybody up here?" });
	await sleep(400);
	assert.ok(Math.abs(await topOf(line) - before) < 2, "the text has jumped");
	await scroller(page).evaluate(node => { node.scrollTop = 0; });
	await page.getByText("Is anybody up here?").waitFor();
}));

test("marks what is meant for the user, and shows a letter where no picture is known", using({}, async ({ page, bouncer, world }) => {
	bouncer.say(world.harbor, { nick: "Mira", text: "Alex, are you there?", isForUser: true, icon: undefined });

	const line = entry(page, "Alex, are you there?");

	await line.waitFor();
	assert.equal(await line.getAttribute("aria-description"), "Meant for you");
	assert.equal(await line.locator(".avatar").textContent(), "M");
	assert.equal(await page.locator(".for-user").count(), 1);
	await page.screenshot({ path: new URL("./shots/05-meant-for-you-phone-light.png", import.meta.url).pathname });
}));

test("sends, and shows the line once", using({}, async ({ page, bouncer }) => {
	await write(page, "Good morning to all of you");
	await entry(page, "Good morning to all of you").waitFor();
	await wait(() => bouncer.done.some(({ text }) => text === "Good morning to all of you"), "the line");
	await sleep(3_500);
	assert.equal(await entry(page, "Good morning to all of you").count(), 1);
	assert.equal(await page.locator(".unsent").count(), 0);
	assert.equal((await field(page).textContent()), "");
}));

test("sends an action", using({}, async ({ page, bouncer }) => {
	await write(page, "/me opens the window");
	await page.locator(".entry.action", { hasText: "opens the window" }).waitFor();
	assert.deepEqual(bouncer.done.filter(({ do: task }) => task === "say").map(({ text, isAction }) => [text, isAction]), [["opens the window", true]]);
}));

test("answers a line by its menu, and by pulling it", using({}, async ({ page, bouncer, world }) => {
	const line = entry(page, "Is that me in the yellow coat?").first();
	const { id } = world.harbor.entries.find(({ text }) => text.startsWith("Is that me"));

	await hold(page, line);
	await page.getByRole("menuitem", { name: "Reply" }).click();
	await page.locator(".about", { hasText: "Okapi" }).waitFor();
	await write(page, "Yes, it is.");
	await page.locator(".entry", { hasText: "Yes, it is." }).locator(".answered", { hasText: "Okapi" }).waitFor();
	await wait(() => bouncer.done.find(({ text }) => text === "Yes, it is.")?.answering === id, "the answer");

	const { x, y } = await line.boundingBox();
	const touch = (type, clientX) => line.dispatchEvent(type, { pointerType: "touch", isPrimary: true, pointerId: 1, clientX, clientY: y + 20, bubbles: true });

	// Without a real finger, nothing can be captured.
	await line.evaluate(node => { node.setPointerCapture = () => {}; });
	await touch("pointerdown", x + 60);
	await touch("pointermove", x + 80);
	await touch("pointermove", x + 140);
	await touch("pointerup", x + 140);
	await page.locator(".about", { hasText: "Okapi" }).waitFor();
	await page.locator(".about").getByRole("button", { name: "Cancel" }).click();
	assert.equal(await page.locator(".about").count(), 0);
}));

test("reacts, and takes it back", using({}, async ({ page, bouncer }) => {
	const line = entry(page, "That is the cover.");

	await hold(page, line);
	await page.getByRole("button", { name: "React with 🎉" }).click();
	await line.getByRole("button", { name: "🎉, 1 user" }).click();
	await wait(async () => await line.locator(".reaction").count() === 0, "the reaction to go");
	await hold(page, line);
	await page.getByRole("button", { name: "More Emoji" }).click();
	await page.getByRole("button", { name: "React with 🦉" }).click();
	await line.getByRole("button", { name: "🦉, 1 user" }).waitFor();
	assert.deepEqual(bouncer.done.filter(({ do: task }) => task === "react").map(({ emoji, isAdded }) => [emoji, isAdded]), [["🎉", true], ["🎉", false], ["🦉", true]]);
}));

test("changes and deletes own lines, but not those of others or old ones", using({}, async ({ page, bouncer, skip }) => {
	await hold(page, entry(page, "It is you."));
	await page.getByRole("menuitem", { name: "Edit" }).click();
	assert.equal(await field(page).textContent(), "It is you. The coat stays.");
	await page.keyboard.press("End");
	await page.keyboard.insertText(" For ever.");
	await page.getByRole("button", { name: "Save" }).click();
	await entry(page, "The coat stays. For ever.").getByText("edited").waitFor();
	assert.equal(await field(page).evaluate(({ offsetHeight }) => offsetHeight), 44, "the empty field is as high as before");
	assert.equal(await field(page).evaluate(node => getComputedStyle(node).textAlign), "start", "the cursor is where the text begins");
	await hold(page, entry(page, "That is the cover."));
	assert.equal(await page.getByRole("menuitem", { name: "Edit" }).count(), 0);
	assert.equal(await page.getByRole("menuitem", { name: "Delete" }).count(), 0);
	await page.keyboard.press("Escape");
	await hold(page, entry(page, "The coat stays."));
	await page.getByRole("menuitem", { name: "Delete" }).click();
	await page.locator(".question").getByRole("button", { name: "Delete" }).click();
	// Nobody has answered it, so nothing is left of it.
	await wait(async () => await entry(page, "The coat stays.").count() === 0, "the line to go");
	assert.equal(await page.getByText("Deleted", { exact: true }).count(), 0);
	await write(page, "This one gets old");
	await wait(() => bouncer.done.some(({ text }) => text === "This one gets old"), "the line");
	await wait(async () => await page.locator(".pending").count() === 0, "the answer");
	await skip(20 * 60_000);
	await wait(() => bouncer.lines.size, "the connection");
	await sleep(500);
	await hold(page, entry(page, "This one gets old"));
	assert.equal(await page.getByRole("menuitem", { name: "Edit" }).count(), 0);
}));

test("formats with the row, and sends it as Wired does", using({}, async ({ page, bouncer }) => {
	await page.getByRole("button", { name: "Add", exact: true }).click();
	await page.getByRole("menuitem", { name: "Format" }).click();
	await page.getByRole("toolbar", { name: "Format" }).waitFor();
	await page.keyboard.insertText("ä plain ");
	await page.getByRole("button", { name: "Bold" }).click();
	assert.equal(await page.getByRole("button", { name: "Bold" }).getAttribute("aria-pressed"), "true");
	await page.keyboard.insertText("bold");
	await page.getByRole("button", { name: "Bold" }).click();
	await page.keyboard.insertText(" ");
	await page.getByRole("button", { name: "Color" }).click();
	await page.getByRole("menuitem", { name: "Red" }).click();
	await page.keyboard.insertText("red");
	await page.getByRole("button", { name: "Color" }).click();
	await page.getByRole("menuitem", { name: "No color" }).click();
	await page.keyboard.insertText(" ");
	await page.getByRole("button", { name: "Link", exact: true }).click();
	await page.getByRole("textbox", { name: "Address" }).fill("javascript:alert(1)");
	await page.getByRole("button", { name: "Set Link" }).click();
	await page.getByText("Only addresses with http, https or wired work here.").waitFor();
	await page.getByRole("textbox", { name: "Address" }).fill("example.org/walks");
	await page.getByRole("button", { name: "Set Link" }).click();
	await page.getByRole("button", { name: "Send", exact: true }).click();

	const { text, style } = await wait(() => bouncer.done.find(({ do: task }) => task === "say"), "the line");

	assert.equal(text, "ä plain bold red https://example.org/walks");
	assert.deepEqual(style.split(" ").sort(), ["bold:9,4", "color:14,3:red", "link:18,25:https://example.org/walks"].sort());

	const line = entry(page, "plain bold");

	assert.equal(await line.locator("b", { hasText: "bold" }).count(), 1);
	assert.equal(await line.locator('[data-color="red"]').textContent(), "red");
}));

test("lists, quotations and code", using({}, async ({ page, bouncer }) => {
	const tool = name => page.getByRole("toolbar").getByRole("button", { name, exact: true });

	await page.getByRole("button", { name: "Add", exact: true }).click();
	await page.getByRole("menuitem", { name: "Format" }).click();
	await tool("List").click();
	await page.keyboard.insertText("cake");
	await page.keyboard.press("Shift+Enter");
	await page.keyboard.press("Enter");
	await page.keyboard.insertText("tea");
	await page.getByRole("button", { name: "Send", exact: true }).click();

	const list = await wait(() => bouncer.done.find(({ do: task }) => task === "say"), "the list");

	assert.match(list.text, /^cake\n+tea$/);
	assert.equal(list.style.split(" ").filter(part => part.startsWith("item:")).length, 2);
	await tool("Code").click();
	await page.keyboard.insertText("ls -l");
	await page.getByRole("button", { name: "Send", exact: true }).click();
	await wait(() => bouncer.done.some(({ text, style }) => text === "ls -l" && style === "code:0,5"), "the code");
	await tool("Quotation").click();
	await page.keyboard.insertText("so they say");
	await page.getByRole("button", { name: "Send", exact: true }).click();
	await wait(() => bouncer.done.some(({ text, style }) => text === "so they say" && style === "quote:0,11"), "the quotation");
}));

test("changes the topic", using({}, async ({ page, bouncer, world }) => {
	await page.getByRole("button", { name: "Topic" }).click();
	await page.getByText("Set by Mira").waitFor();
	await page.getByRole("button", { name: "Change Topic" }).click();
	await page.getByRole("textbox", { name: "Topic" }).fill("Tea at five");
	await page.getByRole("button", { name: "Save" }).click();
	await page.locator(".topic", { hasText: "Tea at five" }).waitFor();
	bouncer.emit({ event: "topic", server: world.harbor.id, topic: null });
	await page.locator(".topic").waitFor({ state: "detached" });
}));

/// Safari moves the visible part for its keyboard, which Chrome doesn't.
const moveView = (page, view) => page.evaluate(view => {
	for (const [name, value] of Object.entries(view)) Object.defineProperty(visualViewport, name, { get: () => value, configurable: true });

	visualViewport.dispatchEvent(new Event("scroll"));
}, view);
const topOfPage = page => page.evaluate(() => document.querySelector(".shell").getBoundingClientRect().top);

test("the page follows the keyboard of Safari, and stays where it is without one", using({}, async ({ page }) => {
	await field(page).click();
	await moveView(page, { height: 500, offsetTop: 300 });
	assert.equal(await topOfPage(page), 300);

	// The keyboard is put away, but the field is still in use, as on an iPad.
	await moveView(page, { height: 844, offsetTop: 60 });
	assert.equal(await topOfPage(page), 0);

	// Turned while writing, so the height without a keyboard isn't known.
	await moveView(page, { width: 844, height: 180, offsetTop: 140 });
	await moveView(page, { width: 844, height: 180, offsetTop: 150 });
	assert.equal(await topOfPage(page), 150);

	await page.evaluate(() => document.activeElement.blur());
	await moveView(page, { width: 390, height: 844, offsetTop: 0 });
	assert.equal(await topOfPage(page), 0);

	// iOS 16 lets it be dragged then.
	await moveView(page, { offsetTop: 60 });
	assert.equal(await topOfPage(page), 0);
	await page.getByRole("button", { name: "More" }).click();
	await moveView(page, { offsetTop: -60 });
	assert.equal(await topOfPage(page), 0);
}));

test("the phone can be turned while the user writes", using({ device: { ...phone, viewport: { width: 375, height: 812 } } }, async ({ page }) => {
	const bottomOf = selector => page.locator(selector).evaluate(node => node.getBoundingClientRect().bottom);
	const heightOf = selector => page.locator(selector).evaluate(node => node.getBoundingClientRect().height);

	await field(page).click();
	await moveView(page, { width: 375, height: 477, offsetTop: 0 });
	assert.equal(await bottomOf(".composer"), 477);

	// The keyboard of Safari leaves the page as high as it was, so only little can be seen.
	await page.setViewportSize({ width: 812, height: 375 });
	await moveView(page, { width: 812, height: 130 });
	await page.locator(".tab-bar").waitFor({ state: "hidden" });
	assert.equal(await bottomOf(".composer"), 130);
	assert.ok(await heightOf(".transcript") > 50);

	// Turned back with the keyboard, and Safari says nothing any more after an old height.
	await page.setViewportSize({ width: 375, height: 812 });
	await moveView(page, { width: 375, height: 270 });
	await page.evaluate(() => Object.defineProperty(visualViewport, "height", { get: () => 477, configurable: true }));
	await page.clock.runFor(1_000);
	assert.equal(await bottomOf(".composer"), 477);

	// The same when the keyboard goes away with it.
	await moveView(page, { height: 270 });
	await page.evaluate(() => document.activeElement.blur());
	await page.clock.runFor(1_000);
	assert.equal(await bottomOf(".tab-bar"), 812);
}));

test("a large phone can be turned as well, where Safari says that the page is larger", using({ device: { ...phone, viewport: { width: 440, height: 894 } } }, async ({ page }) => {
	const bottomOf = selector => page.locator(selector).evaluate(node => node.getBoundingClientRect().bottom);

	// As an iPhone 17 Pro Max with iOS 27.3 says it: larger, but as wide as the page. Before it is turned, so that Chrome never says anything else.
	await moveView(page, { scale: 1.16 });
	await page.setViewportSize({ width: 956, height: 440 });
	await page.waitForFunction(() => visualViewport.width === 956);
	await moveView(page, {});
	assert.equal(await bottomOf(".composer"), 440);

	await page.setViewportSize({ width: 440, height: 894 });
	await page.waitForFunction(() => visualViewport.width === 440);
	await moveView(page, { scale: 1 });
	await field(page).click();
	await moveView(page, { width: 440, height: 500, offsetTop: 300 });
	assert.equal(await bottomOf(".composer"), 800);

	// The user really has made it larger, so nothing moves.
	await moveView(page, { width: 220, height: 250, offsetTop: 350, scale: 2 });
	assert.equal(await bottomOf(".composer"), 800);
}));

test("the keyboard is known after turning, where it makes the page lower", using({ device: { ...phone, viewport: { width: 440, height: 894 } } }, async ({ page }) => {
	await field(page).click();
	await page.setViewportSize({ width: 956, height: 148 });
	// The screen of an iPhone stays as it is when it is turned. Here, it would follow the window.
	await page.evaluate(() => Object.defineProperties(screen, { width: { get: () => 440 }, height: { get: () => 956 } }));
	await moveView(page, { width: 956, height: 148, scale: 1.16 });
	assert.ok(await page.locator("html[data-keyboard][data-low]").count());
	assert.equal(await page.locator(".composer").evaluate(node => node.getBoundingClientRect().bottom), 148);
	assert.ok(await page.locator(".transcript").evaluate(node => node.getBoundingClientRect().height) > 50);
}));

test("the field is above the keyboard, where Safari only counts the bar above it", using({ device: { ...phone, viewport: { width: 440, height: 894 } } }, async ({ page }) => {
	const bottom = () => page.locator(".composer").evaluate(node => node.getBoundingClientRect().bottom);
	const turn = () => page.evaluate(() => dispatchEvent(new Event("orientationchange")));

	await page.evaluate(() => Object.defineProperties(screen, { width: { get: () => 440 }, height: { get: () => 956 } }));
	await field(page).click();
	// Not turned, so it can be the bar of a keyboard that is not on the screen.
	await page.evaluate(() => { navigator.standalone = true; });
	await page.setViewportSize({ width: 440, height: 826 });
	await moveView(page, { width: 440, height: 826, offsetTop: 0 });
	assert.ok(await bottom() > 479);
	// Anywhere else, it is the bar of a browser without a keyboard.
	await page.evaluate(() => { navigator.standalone = false; });
	await page.setViewportSize({ width: 956, height: 372 });
	await turn();
	await moveView(page, { width: 956, height: 372 });
	assert.equal(await bottom(), 372);
	// iOS 16 leaves the page as it is.
	await page.evaluate(() => { navigator.standalone = true; });
	await page.setViewportSize({ width: 956, height: 440 });
	await moveView(page, {});
	assert.equal(await bottom(), 372);

	await page.setViewportSize({ width: 956, height: 372 });
	// The page can be dragged then, and doesn't follow.
	await moveView(page, { offsetTop: 40 });
	assert.equal(await bottom(), 148);
	assert.equal(await topOfPage(page), 0);
	assert.ok(await page.locator("html[data-keyboard][data-low]").count());

	// Now it counts all of it.
	await moveView(page, { height: 148, offsetTop: 0 });
	assert.equal(await bottom(), 148);

	await page.setViewportSize({ width: 440, height: 826 });
	await moveView(page, { width: 440, height: 826 });
	assert.equal(await bottom(), 479);

	await page.evaluate(() => document.activeElement.blur());
	await page.setViewportSize({ width: 440, height: 894 });
	await moveView(page, { height: 894 });
	assert.equal(await page.locator(".tab-bar").evaluate(node => node.getBoundingClientRect().bottom), 894);
}));

test("with a keyboard, Return sends and Shift makes a new line", using({ device: computer }, async ({ page, bouncer }) => {
	await field(page).click();
	await page.keyboard.type("one");
	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("two");
	await page.keyboard.press("Enter");
	await wait(() => bouncer.done.some(({ text }) => text === "one\ntwo"), "the line");
}));

test("keeps what was typed when another page was open", using({ device: phone }, async ({ page }) => {
	await field(page).click();
	await page.keyboard.insertText("not finished");
	await page.getByRole("button", { name: "Boards" }).click();
	await page.getByRole("heading", { name: "Boards" }).waitFor();
	await page.getByRole("button", { name: "Chat", exact: true }).click();
	assert.equal(await field(page).textContent(), "not finished");
}));

test("writes to somebody who is there", using({}, async ({ page, bouncer }) => {
	await page.getByRole("button", { name: /^People/ }).click();
	await page.getByRole("button", { name: "Message to Wren" }).click();
	await write(page, "Awake?");
	await page.locator(".message.own", { hasText: "Awake?" }).waitFor();
	await wait(() => bouncer.messages.some(({ text, person }) => text === "Awake?" && person.nick === "Wren"), "the message");
	// It is the real conversation now.
	await wait(() => page.url().endsWith("messages/harbor%20wren"), "the place");
	assert.equal(await page.locator(".message.own").count(), 1);
}));

test("where the server counts nothing, the bouncer does, and all lines count as read together", using({ change: ({ harbor }) => {
	harbor.features = harbor.features.filter(feature => feature !== "history");
	harbor.entries = [];
	["old", "It is you. The coat stays.", "new one", "new two"].forEach(text => harbor.add({ nick: "Mira", text, date: Date.now() / 1000 }));
	harbor.unread = { count: 2 };
} }, async ({ page, bouncer }) => {
	await page.locator(".marker").waitFor();
	assert.deepEqual(await page.locator("#app .lines > *").evaluateAll(nodes => nodes.map(node => node.classList.contains("marker") ? "marker" : node.querySelector(".text").textContent)), ["old", "It is you. The coat stays.", "marker", "new one", "new two"]);

	const read = await wait(() => bouncer.done.find(({ do: task }) => task === "read"), "the marker");

	assert.equal(read.upTo, undefined);
	assert.ok(bouncer.done.filter(({ do: task }) => task === "read").length === 1);
}));

test("leaves nothing behind when a page is closed, but keeps what was typed", using({}, async ({ page, context, world }) => {
	const session = await context.newCDPSession(page);
	const listeners = async () => {
		const { result: { objectId } } = await session.send("Runtime.evaluate", { expression: "document" });

		return (await session.send("DOMDebugger.getEventListeners", { objectId })).listeners.filter(({ type }) => type === "selectionchange").length;
	};
	const walks = world.harbor.boards[1];

	await field(page).click();
	await page.keyboard.insertText("half a thought");

	for (const { first } of world.harbor.topics.filter(({ board }) => board === walks.id)) {
		await go(page, `#/harbor/boards/${walks.id}/${first.id}`);
		await page.locator(".topic-title").waitFor();
	}

	assert.equal(await listeners(), 1);
	await go(page, "#/harbor/more");
	assert.equal(await listeners(), 0);
	await go(page, "#/harbor/chat");
	await field(page).getByText("half a thought").waitFor();
	assert.equal(await listeners(), 1);
}));

test("a line that disappears moves nothing that somebody reads", using({}, async ({ page, bouncer, world }) => {
	const { harbor } = world;
	const visible = () => page.locator(".transcript").evaluate(root => {
		const { top, bottom } = root.getBoundingClientRect();

		return [...root.querySelectorAll(".entry")].map(node => ({ text: node.querySelector(".text")?.textContent, top: Math.round(node.getBoundingClientRect().top), bottom: node.getBoundingClientRect().bottom })).filter(place => place.bottom > top && place.top < bottom);
	});
	const lineOf = ({ text }) => harbor.entries.find(entry => entry.text === text);
	const topOf = (places, { text }) => places.find(place => place.text === text)?.top;

	await page.locator(".transcript").evaluate(node => { node.scrollTop = -1_200; });
	await sleep(500);

	const [first, second, third, ...rest] = await visible();
	const above = harbor.entries[harbor.entries.indexOf(lineOf(first)) - 3];
	const last = harbor.entries.at(-3);

	for (const [line, what] of [[last, "below"], [above, "above"]]) {
		bouncer.delete(harbor, line);
		await sleep(300);

		const places = await visible();

		assert.deepEqual([first, second, rest.at(-1)].map(place => topOf(places, place)), [first, second, rest.at(-1)].map(({ top }) => top), `one was deleted ${what}`);
	}

	// The first that can be seen goes itself, so the next one keeps its place.
	bouncer.delete(harbor, lineOf(first));
	await sleep(300);
	assert.equal(topOf(await visible(), second), second.top);
	// One that others have answered stays, with another content.
	harbor.entries.at(-1).answered = lineOf(second).id;
	bouncer.delete(harbor, lineOf(second));
	await page.getByText("Deleted", { exact: true }).waitFor();
	assert.ok(Math.abs(topOf(await visible(), third) - third.top) < 60);
}));

/// The last lines as they are on the page, each as its text or as what has happened.
const lastLines = (page, count) => page.locator(".lines > *").evaluateAll((nodes, count) => nodes.slice(-count).map(node => (node.querySelector(".text") ?? node).textContent.trim()), count);

test("says who comes, goes and changes their name, and nothing of it is unread", using({}, async ({ page, bouncer, world: { harbor } }) => {
	const guest = { id: "pia-1", nick: "Pia", login: "guest", status: "", isMember: false, isIdle: false, isAdmin: false };

	await page.getByText("It is you. The coat stays.").waitFor();
	await wait(() => harbor.unread.count === 0, "the lines to be read");
	await go(page, "#/harbor/messages");
	bouncer.happen(harbor, "joined", guest);
	bouncer.happen(harbor, "renamed", guest, "Pip");
	bouncer.say(harbor, { nick: "Mira", text: "Hello Pip", isOwn: true });
	bouncer.happen(harbor, "left", guest);
	await sleep(300);
	assert.equal(await page.locator(".tab-bar").getByRole("button", { name: /^Chat/ }).count(), 1);
	assert.equal(await page.locator(".tab-bar").getByRole("button", { name: /^Chat/ }).locator(".badge").count(), 0, "something counts as unread");
	await go(page, "#/harbor/chat");
	await page.getByText("Pip has left").waitFor();
	assert.deepEqual(await lastLines(page, 4), ["Pia has joined", "Pia is now known as Pip", "Hello Pip", "Pip has left"]);
	assert.equal(await page.locator(".marker").count(), 0);

	// It stays on the phone, also when the bouncer doesn't know it any more.
	harbor.happenings = [];
	await page.reload();
	await page.getByText("Pip has left").waitFor();
	assert.deepEqual(await lastLines(page, 4), ["Pia has joined", "Pia is now known as Pip", "Hello Pip", "Pip has left"]);
}));

for (const features of [["history", "changes"], []]) {
	test(`what has happened while the app was closed is between the lines, ${features.length ? "with" : "without"} numbers`, using({
		change: ({ harbor }) => {
			if (!features.length) harbor.entries.forEach(entry => Object.assign(entry, { key: crypto.randomUUID(), id: undefined }));

			harbor.features = features;
		},
	}, async ({ page, bouncer, world: { harbor } }) => {
		const person = nick => ({ id: `${nick}-1`, nick, login: "guest", status: "", isMember: false, isIdle: false, isAdmin: false });
		const expected = [];
		const say = text => { bouncer.say(harbor, { nick: "Mira", text }); expected.push(text); };
		const join = nick => { bouncer.happen(harbor, "joined", person(nick)); expected.push(`${nick} has joined`); };

		join("Early");
		say("One");

		// More than the lines that are in memory.
		for (let number = 1; number <= 70; number += 1) join(`Early ${number}`);

		join("Ada");
		await page.getByText("Ada has joined").waitFor();
		// Otherwise the page opens where the user stopped reading, and not at the end.
		await wait(() => harbor.unread.count === 0, "the first line to be read");
		await allStored(page, bouncer);
		await page.goto("about:blank");

		for (let number = 1; number <= 20; number += 1) join(`Guest ${number}`);

		say("Two");
		join("Bea");
		// The phone has missed events that are gone, so it gets a snapshot.
		bouncer.events = [];
		await page.goto(`${bouncer.address}#/harbor/chat`);
		await page.getByText("Bea has joined").waitFor();
		assert.deepEqual(await lastLines(page, 45), expected.slice(-45));

		await wait(() => harbor.unread.count === 0, "the last line to be read");
		await allStored(page, bouncer);
		// The same order comes from the storage, and a second snapshot brings nothing twice.
		bouncer.epoch = crypto.randomUUID();
		await page.reload();
		await page.getByText("Bea has joined").waitFor();
		await sleep(300);
		assert.deepEqual(await lastLines(page, 45), expected.slice(-45));
	}));
}

test("who has come stays in order when the line before is deleted while the app is closed", using({}, async ({ page, bouncer, world: { harbor } }) => {
	const person = nick => ({ id: `${nick}-1`, nick, login: "guest", status: "", isMember: false, isIdle: false, isAdmin: false });
	const open = async () => {
		bouncer.epoch = crypto.randomUUID();
		await page.goto(`${bouncer.address}#/harbor/chat`);
	};

	bouncer.say(harbor, { nick: "Mira", text: "It stays." });

	const { key } = bouncer.say(harbor, { nick: "Mira", text: "It goes." });

	bouncer.happen(harbor, "joined", person("Ada"));
	await page.getByText("Ada has joined").waitFor();
	await page.goto("about:blank");
	harbor.entries = harbor.entries.filter(entry => entry.key !== key);
	harbor.happenings.forEach(happening => { happening.after = harbor.entries.at(-1).key; });
	bouncer.happen(harbor, "joined", person("Bea"));
	await open();
	await page.getByText("Bea has joined").waitFor();
	await page.getByText("It goes.").waitFor({ state: "detached" });
	assert.deepEqual(await lastLines(page, 3), ["It stays.", "Ada has joined", "Bea has joined"]);

	// One whose line this phone doesn't have is too old for it, and not the newest.
	await page.goto("about:blank");
	harbor.happenings.push({ key: crypto.randomUUID(), kind: "joined", nick: "Old", date: bouncer.now(), after: "1" });
	await open();
	await entry(page, "It stays.").waitFor();
	await sleep(300);
	assert.deepEqual(await lastLines(page, 3), ["It stays.", "Ada has joined", "Bea has joined"]);
}));

test("the newest line goes when it was deleted while the app was closed", using({
	// All of them are in a snapshot, so nothing else is missing in it.
	change: ({ harbor }) => { harbor.entries = harbor.entries.slice(-20); },
}, async ({ page, bouncer, world: { harbor } }) => {
	bouncer.say(harbor, { nick: "Mira", text: "It stays." });
	bouncer.say(harbor, { nick: "Mira", text: "It goes." });
	await page.getByText("It goes.").waitFor();
	await page.goto("about:blank");
	harbor.entries.pop();
	bouncer.epoch = crypto.randomUUID();
	await page.goto(`${bouncer.address}#/harbor/chat`);
	await page.getByText("It stays.").waitFor();
	await page.getByText("It goes.").waitFor({ state: "detached" });
	assert.deepEqual(await lastLines(page, 1), ["It stays."]);
}));

test("who comes before the first line makes no gap", using({}, async ({ page, bouncer, world: { harbor: server } }) => {
	// As on a server that was just added.
	await page.goto("about:blank");
	Object.assign(server, { entries: [], store: "another", happenings: [], unread: { count: 0 } });
	bouncer.epoch = crypto.randomUUID();
	await page.goto(`${bouncer.address}#/${server.id}/chat`);
	await page.locator(".transcript").waitFor();
	await wait(async () => await page.locator(".lines > *").count() === 0, "the lines of the old store to go");
	bouncer.happen(server, "joined", { id: "ada-1", nick: "Ada", login: "guest", status: "", isMember: false, isIdle: false, isAdmin: false });
	await page.getByText("Ada has joined").waitFor();
	bouncer.say(server, { nick: "Mira", text: "The first one" });
	await page.getByText("The first one").waitFor();
	await sleep(300);
	assert.deepEqual(await lastLines(page, 5), ["Ada has joined", "The first one"]);
}));

test("who comes and goes can be hidden, and older lines are still found", using({}, async ({ page, bouncer, world: { harbor } }) => {
	const guest = { id: "pia-1", nick: "Pia", login: "guest", status: "", isMember: false, isIdle: false, isAdmin: false };

	await page.getByText("It is you. The coat stays.").waitFor();

	for (let count = 0; count < 100; count += 1) {
		bouncer.happen(harbor, "joined", guest);
		bouncer.happen(harbor, "left", guest);
	}

	bouncer.say(harbor, { nick: "Mira", text: "It was quiet." });
	await page.getByText("It was quiet.").waitFor();
	assert.ok(await page.locator(".happening").count() > 0);
	await go(page, "#/harbor/more");
	await page.getByRole("switch", { name: /Who Comes and Goes/, checked: true }).click();
	await wait(() => page.evaluate(async () => (await (await import("/js/data/storage.js")).phoneStore.get("settings"))?.showsHappenings === false), "the setting to be stored");
	await page.reload();
	await page.getByRole("switch", { name: /Who Comes and Goes/, checked: false }).waitFor();
	await go(page, "#/harbor/chat");
	await page.getByText("It was quiet.").waitFor();
	await page.getByText("It is you. The coat stays.").waitFor();
	assert.equal(await page.locator(".happening").count(), 0);
}));
