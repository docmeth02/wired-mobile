// What others write is only text, whatever they write.

import assert from "node:assert/strict";
import test from "node:test";
import { entry, go, phone, using, wait } from "./setup.mjs";

const html = "<img src=x onerror=\"window.broken = true\"><script>window.broken = true</script>";
const isWhole = page => page.evaluate(() => window.broken === undefined);
const isWide = page => page.evaluate(() => [...document.querySelectorAll("#app *")].filter(node => node.getBoundingClientRect().right > innerWidth + 1 && getComputedStyle(node).position !== "absolute").map(node => node.className).slice(0, 5));

test("HTML stays text everywhere", using({ device: phone, change: ({ harbor, owls }) => {
	harbor.people.push({ id: "bad-1", nick: html, login: html, status: html, isIdle: false, isMember: false });
	harbor.topic = { text: html, nick: html, date: 0 };
	harbor.name = html;
	harbor.about = html;
	owls.state = { kind: "refused", reason: html };
	harbor.add({ nick: html, text: html, date: Date.now() / 1000 });

	const board = harbor.addBoard(html, html);

	harbor.addTopic(board, html, { nick: html, text: html, date: 0 }, [{ nick: html, text: html, date: 0 }], 1);
} }, async ({ page, bouncer, world }) => {
	const [board] = world.harbor.boards.slice(-1);

	await entry(page, "<img src=x").waitFor();
	bouncer.message(world.harbor, world.harbor.people.at(-1), { text: html });
	bouncer.emit({ event: "problem", text: html });
	await page.locator("#notice", { hasText: "<img" }).waitFor();
	await page.getByRole("button", { name: /^People/ }).click();
	await page.keyboard.press("Escape");

	for (const place of ["messages", `messages/${encodeURIComponent(world.harbor.conversationOf(world.harbor.people.at(-1)))}`, "boards", `boards/${board.id}`, `boards/${board.id}/${world.harbor.topics.at(-1).first.id}`, "more"]) {
		await go(page, `#/harbor/${place}`);
		await page.locator(".page").getByText("<img src=x").first().waitFor();
		assert.deepEqual(await isWide(page), [], `something is too wide in ${place}`);
	}

	assert.ok(await isWhole(page));
}));

test("only opens what Wired allows, and says where it leads", using({ change: ({ harbor }) => {
	const add = (text, style) => harbor.add({ nick: "Bo", text, style, date: Date.now() / 1000 });

	add("click here please", "link:0,17:javascript:window.broken=true");
	add("or here please", "link:0,14:data:text/html,<script>window.broken=true</script>");
	add("https://bank.example/login", "link:0,26:https://evil.example/");
	add("see https://walks.example/map. javascript:alert(1)");
	add("our other server wired://owls.example/");
} }, async ({ page, context }) => {
	assert.equal(await entry(page, "click here please").locator("a").count(), 0);
	assert.equal(await entry(page, "or here please").locator("a").count(), 0);
	assert.equal(await entry(page, "javascript:alert(1)").locator("a").count(), 1);
	await context.route("**/*.example/**", route => route.fulfill({ body: "", contentType: "text/html" }));
	await entry(page, "https://bank.example/login").locator("a").click();
	await page.getByRole("heading", { name: "Open evil.example?" }).waitFor();
	await page.getByRole("button", { name: "Cancel" }).click();

	const [opened] = await Promise.all([context.waitForEvent("page"), entry(page, "see https://walks.example").locator("a").click()]);

	assert.equal(opened.url(), "https://walks.example/map");
	assert.equal(await opened.evaluate(() => window.opener), null);
	await opened.close();
	await entry(page, "our other server").locator("a").click();
	await page.getByRole("button", { name: "Add Server" }).click();
	assert.equal(await page.getByRole("textbox", { name: "Address" }).inputValue(), "owls.example");
	assert.ok(await isWhole(page));
}));

test("very long words, texts and lists don't break the page", using({ change: ({ harbor }) => {
	const add = (text, more) => harbor.add({ nick: "Bo", text, date: Date.now() / 1000, ...more });

	add("W".repeat(3_000));
	add(`${"many lines\n".repeat(5_000)}the end`);
	add("a".repeat(400_000));
	add("styles", { style: Array.from({ length: 5_000 }, () => "bold:0,6").join(" ") });
	add("\u202Eright to left\u202C and Z̷͍̈a̸̰͝l̵̞̈́g̶̙̈o̸͎͗");
	add("many reactions", { reactions: Array.from({ length: 60 }, (_, index) => ({ emoji: String.fromCodePoint(0x1f600 + index), count: index + 1, isOwn: false })) });
	add("strange", { nick: "N".repeat(300), answered: 1, pictures: [{ id: 1, width: 1, height: 100_000 }, { id: 2, width: -5, height: 0 }], reactions: undefined, kind: "unheard of" });
	harbor.people[0].status = "S".repeat(500);
	harbor.topic = { text: "T".repeat(2_000), nick: "Mira" };
} }, async ({ page }) => {
	await entry(page, "strange").waitFor();
	assert.deepEqual(await isWide(page), []);

	const long = entry(page, "many lines");

	assert.ok((await long.boundingBox()).height < 1_000);
	await long.getByRole("button", { name: "Show All" }).click();
	await long.getByText("the end").waitFor();
	await page.getByRole("button", { name: /^People/ }).click();
	await page.getByRole("button", { name: "Message to Mira" }).waitFor();
	assert.deepEqual(await isWide(page), []);
}));

test("events that nobody knows don't end the connection", using({}, async ({ page, bouncer, world }) => {
	bouncer.emit({ event: "somethingNew", server: "harbor", content: [1, 2] });
	bouncer.emit({ event: "joined", server: "gone", person: { id: "x", nick: "X" } });
	bouncer.say(world.harbor, { nick: "Mira", text: "Still here" });
	await page.getByText("Still here").waitFor();
	assert.equal(bouncer.lines.size, 1);
}));

test("the policy of the page forbids foreign scripts", using({}, async ({ page, errors }) => {
	await page.evaluate(html => {
		document.body.insertAdjacentHTML("beforeend", html);
		document.body.append(Object.assign(document.createElement("script"), { textContent: "window.broken = true" }));
	}, html);
	await wait(() => errors.length, "the policy");
	assert.ok(await isWhole(page));
	assert.ok(errors.every(text => /Content Security Policy/.test(text)), errors.join("\n"));
	errors.length = 0;
}));

test("wrong values of a server stop no page", using({ change: ({ harbor }) => {
	harbor.people.push({ id: "broken", isIdle: false });
	harbor.topic = { text: "Whenever", nick: "Mira", date: 1e300 };
	harbor.unread = { count: 0 };
	harbor.add({ text: "no nick and no date", nick: "Bo", date: 0 });
	Object.assign(harbor.entries.at(-1), { nick: undefined, login: undefined, date: undefined });
	harbor.add({ text: "a strange date", nick: "Bo", date: "yesterday" });
	harbor.add({ text: "a last word", nick: "Bo", date: Date.now() / 1000, reactions: [{ count: 2 }], pictures: null });
} }, async ({ page, bouncer, world }) => {
	await page.getByText("a last word").waitFor();
	await page.getByText("a strange date").waitFor();
	await page.getByText("no nick and no date").waitFor();
	await page.getByRole("button", { name: /^People/ }).click();
	await page.getByRole("dialog").getByRole("button", { name: /Mira/ }).first().waitFor();
	await page.keyboard.press("Escape");
	bouncer.emit({ event: "message", message: { server: "harbor", id: "m1", mail: 1, conversation: "harbor nobody", kind: "message", date: "never", text: "from nobody", person: { id: "x" } } });
	bouncer.emit({ event: "personChanged", server: "harbor", person: { id: "broken", nick: null } });
	bouncer.say(world.harbor, { nick: "Bo", text: "still here" });
	await page.getByText("still here").waitFor();
	await page.locator(".tab-bar").getByRole("button", { name: /Messages/ }).click();
	await page.getByText("from nobody").waitFor();
	await page.reload();
	await page.getByText("from nobody").waitFor();
}));
