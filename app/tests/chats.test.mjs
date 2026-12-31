// Private chats with several people. They end with the connection, but what was written in them stays on the phone.

import assert from "node:assert/strict";
import test from "node:test";
import { begin, entry, go, iPad, using, wait, write } from "./setup.mjs";

const personOf = (server, nick) => server.people.find(person => person.nick === nick);
const people = (server, ...nicks) => nicks.map(nick => personOf(server, nick));
const rows = page => page.locator(".row.conversation");
const tab = page => page.locator(".tab-bar").getByRole("button", { name: /Messages/ });
const confirmedLines = bouncer => [...bouncer.devices.values()][0].confirmedLines;
const openPeople = page => page.getByRole("button", { name: "People in this chat" }).click();

test("begin with the people who are chosen, and show who comes", using({}, async ({ page, bouncer, world }) => {
	const { harbor } = world;

	await tab(page).click();
	await page.getByRole("button", { name: "New Message" }).click();
	await page.getByRole("button", { name: "New Private Chat…" }).click();
	assert.equal(await page.getByRole("button", { name: "Invite", exact: true }).isDisabled(), true);
	assert.equal(await page.getByRole("checkbox", { name: /Alex/ }).count(), 0);
	await page.getByRole("checkbox", { name: /Mira/ }).click();
	await page.getByRole("checkbox", { name: /Noor/ }).click();
	await page.getByRole("checkbox", { name: /Okapi/ }).click();
	await page.getByRole("checkbox", { name: /Noor/ }).click();
	await page.getByRole("button", { name: "Invite 2" }).click();
	await page.getByText("Private chat · 1 person").waitFor();
	assert.deepEqual(bouncer.done.filter(({ do: task }) => task === "beginChat").map(body => body.people), [["mira-1", "okapi-1"]]);

	const [chat] = bouncer.chats.keys();

	await openPeople(page);
	await page.getByText("Invited · 2").waitFor();
	bouncer.joinChat(harbor, chat, personOf(harbor, "Mira"));
	await page.getByText("Invited · 1").waitFor();
	await page.getByText("In this chat · 2").waitFor();
	bouncer.chatLine(harbor, chat, personOf(harbor, "Okapi"), { kind: "declined" });
	await wait(async () => await page.getByText(/^Invited/).count() === 0, "the one who has declined to go");
	await page.getByRole("button", { name: "Done" }).click();
	await page.getByText("Okapi has declined the invitation").waitFor();
	await page.getByRole("heading", { name: "Mira", exact: true }).waitFor();
}));

test("take lines, actions and pictures once", using({}, async ({ page, bouncer, world }) => {
	const { harbor } = world;
	const { id } = bouncer.beginChat(harbor, people(harbor, "Mira", "Okapi"));

	await go(page, `#/harbor/chats/${id}`);
	await page.getByRole("heading", { name: "Mira, Okapi" }).waitFor();
	bouncer.chatLine(harbor, id, personOf(harbor, "Mira"), { text: "Not a word in the public chat!", pictures: [harbor.pictureNamed("harbor.jpg", "Harbor.jpg")] });
	await entry(page, "Not a word").getByRole("img", { name: "Harbor.jpg" }).waitFor();
	await write(page, "My lips are sealed.");
	await write(page, "/me hides the cake");
	await wait(() => bouncer.chatLines.length === 3, "the lines");
	await wait(async () => await page.locator(".entry .unsent").count() === 0, "the lines to be sent");
	assert.equal(await entry(page, "My lips are sealed.").count(), 1);
	assert.equal(await page.locator(".entry.action", { hasText: "hides the cake" }).count(), 1);
	assert.deepEqual(bouncer.chatLines.map(({ kind }) => kind), ["said", "said", "action"]);
	assert.equal(await entry(page, "It is you. The coat stays.").count(), 0);
	assert.equal(bouncer.messages.length, 0);
}));

test("keep their order and faces, also when all was at the same moment and the server is gone", using({}, async ({ page, bouncer, world, now }) => {
	const { harbor } = world;
	const { id } = bouncer.beginChat(harbor, people(harbor, "Mira", "Okapi"));
	const texts = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`);
	const date = now();

	texts.forEach(text => bouncer.chatLine(harbor, id, personOf(harbor, "Mira"), { text, date }));
	await wait(() => confirmedLines(bouncer) === bouncer.mail, "the confirmation");
	bouncer.setState(harbor, { kind: "lost" });
	await tab(page).click();
	await wait(async () => await rows(page).filter({ hasText: "Ended" }).locator(".avatar.drawn").count() === 2, "the faces");
	await rows(page).filter({ hasText: "Ended" }).click();
	await entry(page, "line 12").waitFor();
	assert.deepEqual(await page.locator(".entry .text").allTextContents(), texts);
}));

test("ask the user to come", using({}, async ({ page, bouncer, world }) => {
	const { harbor } = world;

	bouncer.invite(harbor, personOf(harbor, "Mira"));
	await tab(page).getByText("1").waitFor();
	await tab(page).click();
	await page.getByRole("article", { name: "Mira invites you" }).getByRole("button", { name: "Decline" }).click();
	await wait(async () => await page.locator(".invitation").count() === 0, "the invitation to go");
	assert.equal(bouncer.chats.size, 0);

	const id = bouncer.invite(harbor, personOf(harbor, "Okapi"));

	await page.getByRole("button", { name: "Join" }).click();
	await page.getByRole("heading", { name: "Okapi", exact: true }).waitFor();
	assert.equal(await page.evaluate(() => location.hash), `#/harbor/chats/${id}`);
	await wait(async () => await tab(page).locator(".badge").count() === 0, "the badge to go");
}));

test("say so when an invitation is of no use any more", using({}, async ({ page, bouncer, world }) => {
	const { harbor } = world;

	bouncer.invite(harbor, personOf(harbor, "Mira"));
	await tab(page).click();
	await page.getByRole("button", { name: "Join" }).waitFor();
	// The news is still on its way.
	harbor.invitations = [];
	await page.getByRole("button", { name: "Join" }).click();
	await page.getByText("Joining a private chat on Harbor Lights: The private chat has ended.").waitFor();
}));

test("stand above the messages until they end", using({}, async ({ page, bouncer, world }) => {
	const { harbor } = world;
	const { id } = bouncer.beginChat(harbor, people(harbor, "Mira", "Okapi"));

	bouncer.message(harbor, personOf(harbor, "Noor"), { text: "Then it is decided." });
	bouncer.chatLine(harbor, id, personOf(harbor, "Mira"), { text: "Cake or a boat trip?" });
	bouncer.chatLine(harbor, id, personOf(harbor, "Okapi"), { text: "I vote for cake first." });
	bouncer.quitChat(harbor, id, personOf(harbor, "Mira"));
	bouncer.message(harbor, personOf(harbor, "Tomás"), { text: "Can you bring the long cable?" });
	await tab(page).getByText("4").waitFor();
	await tab(page).click();
	await page.getByText("Active Private Chats · 1").waitFor();
	assert.match(await rows(page).first().innerText(), /(^|\n)Okapi\s+2\s[^]*Okapi: I vote for cake first\.\s+2$/);
	await rows(page).first().click();
	await wait(() => bouncer.readMessages[id], "the marker");
	await tab(page).getByText("2").waitFor();
	await page.getByRole("button", { name: "Messages" }).first().click();
	bouncer.setState(harbor, { kind: "lost", reason: "Can't be reached" });
	await wait(async () => await page.getByText(/^Active Private Chats/).count() === 0, "the chat to move");
	await rows(page).filter({ hasText: "Ended" }).click();
	await page.getByText("This chat ended when the connection to Harbor Lights was lost.").waitFor();
	assert.equal(await page.getByRole("textbox").count(), 0);
	await entry(page, "I vote for cake first.").waitFor();
}));

test("can be begun again with the same people", using({}, async ({ page, bouncer, world }) => {
	const { harbor } = world;
	const { id } = bouncer.beginChat(harbor, people(harbor, "Mira", "Bo", "Okapi"));

	await go(page, `#/harbor/chats/${id}`);
	await page.getByRole("heading", { name: "Mira, Bo, Okapi" }).waitFor();
	bouncer.setState(harbor, { kind: "lost" });
	await page.getByRole("button", { name: "Start Again with the Same People" }).click();
	await page.getByText("None of them is here right now.").waitFor();
	// All have other identifiers now, and one is gone.
	harbor.people = harbor.people.filter(({ nick }) => nick !== "Okapi");
	// The bouncer has begun anew as well, so somebody else has got the identifier of Okapi.
	personOf(harbor, "Wren").id = "okapi-0";
	bouncer.setState(harbor, { kind: "connected" });
	// It comes after everything else.
	bouncer.message(harbor, personOf(harbor, "Noor"), { text: "Back again" });
	await tab(page).getByText("1").waitFor();
	await page.getByRole("button", { name: "Start Again with the Same People" }).click();
	await wait(() => bouncer.chats.size === 2, "the new chat");
	assert.deepEqual(bouncer.done.findLast(({ do: task }) => task === "beginChat").people, people(harbor, "Mira", "Bo").map(person => person.id));
	await page.getByText("Private chat · 1 person").waitFor();
}));

test("can be left, and others invited", using({}, async ({ page, bouncer, world }) => {
	const { harbor } = world;
	const { id } = bouncer.beginChat(harbor, people(harbor, "Mira"));

	await go(page, `#/harbor/chats/${id}`);
	await openPeople(page);
	await page.getByRole("button", { name: "Invite Someone…" }).click();
	await page.getByRole("checkbox", { name: /Tomás/ }).waitFor();
	assert.equal(await page.getByRole("checkbox", { name: /Mira/ }).count(), 0);
	await page.getByRole("checkbox", { name: /Tomás/ }).click();
	await page.getByRole("button", { name: "Invite 1" }).click();
	await wait(() => bouncer.done.some(({ do: task, people }) => task === "invite" && people[0] === "tomas-1"), "the invitation");
	await openPeople(page);
	await page.getByText("Has not answered yet").waitFor();
	await page.getByRole("button", { name: "Leave the Chat…" }).click();
	await page.getByRole("button", { name: "Leave", exact: true }).click();
	await rows(page).filter({ hasText: "Ended" }).click();
	await page.getByText("You have left this chat.").waitFor();
}));

test("are kept on the phone before they are confirmed, and end when the bouncer doesn't know them any more", using({}, async ({ page, bouncer, world }) => {
	const { harbor } = world;
	const { id } = bouncer.beginChat(harbor, people(harbor, "Mira"));

	bouncer.chatLine(harbor, id, personOf(harbor, "Mira"), { text: "Keep this one" });
	await wait(() => confirmedLines(bouncer) === bouncer.mail, "the confirmation");
	bouncer.forget();
	await go(page, `#/harbor/chats/${id}`);
	await page.getByText("This chat has ended.").waitFor({ timeout: 15_000 });
	bouncer.setReachable(false);
	await page.reload();
	await entry(page, "Keep this one").waitFor();
	await page.getByText("This chat has ended.").waitFor();
}));

test("come from the time before the app knew them, and are not confirmed unseen", async () => {
	const { page, bouncer, world, end } = await begin();
	const { harbor } = world;
	const isNew = ({ do: task }) => task === "stored";

	bouncer.message(harbor, personOf(harbor, "Noor"), { text: "one" });
	await wait(() => bouncer.asked.some(isNew), "the confirmation");
	bouncer.setReachable(false);
	// What a version before private chats has left behind.
	await page.evaluate(() => new Promise((resolve, reject) => {
		const request = indexedDB.open("wired-classic");

		request.onsuccess = () => {
			const transaction = request.result.transaction("values", "readwrite");
			const values = transaction.objectStore("values");
			const session = values.get("session");

			session.onsuccess = () => {
				const { hasChats, ...rest } = session.result;

				values.put(rest, "session");
			};
			transaction.oncomplete = () => { request.result.close(); resolve(); };
			transaction.onerror = reject;
		};
	}));

	const { id } = bouncer.beginChat(harbor, people(harbor, "Mira"));

	bouncer.chatLine(harbor, id, personOf(harbor, "Mira"), { text: "Did you see this?" });
	// The old one has confirmed this number, without the lines before it.
	bouncer.message(harbor, personOf(harbor, "Noor"), { text: "two" });
	bouncer.asked = [];
	bouncer.setReachable(true);
	await page.reload();
	await go(page, `#/harbor/chats/${id}`);
	await entry(page, "Did you see this?").waitFor({ timeout: 15_000 });
	await wait(() => confirmedLines(bouncer) === bouncer.mail, "the confirmation");
	assert.ok(bouncer.asked.filter(isNew).every(({ upTo, withChats }) => !withChats || upTo === bouncer.mail));
	await end();
});

test("open from a notification, also when the news of them comes later", using({}, async ({ page, bouncer, world }) => {
	const { harbor } = world;
	const id = crypto.randomUUID();

	await go(page, `#/harbor/chats/${id}`);
	await page.getByRole("heading", { name: "Messages" }).waitFor();
	bouncer.beginChat(harbor, people(harbor, "Wren"), id);
	await page.getByRole("heading", { name: "Wren", exact: true }).waitFor();
}));

test("stand in the sidebar of an iPad", using({ device: iPad }, async ({ page, bouncer, world }) => {
	const { harbor } = world;
	const { id } = bouncer.beginChat(harbor, people(harbor, "Mira", "Okapi"));

	bouncer.chatLine(harbor, id, personOf(harbor, "Mira"), { text: "Here?" });

	const row = page.locator(".sidebar").getByRole("button", { name: /Mira, Okapi/ });

	await row.getByText("1").waitFor();
	await row.click();
	await entry(page, "Here?").waitFor();
	assert.equal(await row.getAttribute("aria-current"), "page");
	assert.equal(await page.locator(".sidebar [aria-current]").count(), 1);
}));
