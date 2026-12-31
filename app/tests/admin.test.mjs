// The admin tasks and what protects them. What the bouncer itself checks has its tests there.

import assert from "node:assert/strict";
import { test } from "node:test";
import { go, sleep, using, wait } from "./setup.mjs";

const button = (page, name, exact = true) => page.getByRole("button", { name, exact });
const more = "#/harbor/more";

async function type(page, pin, action = "OK") {
	for (const digit of pin) await button(page, digit).click();

	await button(page, action).click();
}

/// The phone may do admin tasks, and `pin` is their protection, if there is one.
const allow = ({ bouncer }, pin) => {
	if (pin) Object.assign(bouncer.adminLock, { protection: "pin", pin });

	bouncer.allowAdmin();
};

const done = ({ bouncer }, task) => bouncer.done.filter(body => body.do === task);

async function openBan({ page }) {
	await go(page, `${more}/people`);
	await page.locator(".online-person", { hasText: "Bo" }).click();
	await button(page, "Ban…").click();
	await page.getByLabel("Message").last().fill("Spam");
	await button(page, "Ban Bo").click();
}

/// Chrome gets a finger or a face that is always right, or never.
async function addAuthenticator({ context, page }, isUserVerified = true) {
	const session = await context.newCDPSession(page);

	await session.send("WebAuthn.enable");

	const { authenticatorId } = await session.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified } });

	return { fail: () => session.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified: false }) };
}

/// The next tap can ask for Face ID without waiting for the network, as iOS wants it: there is a challenge that was not used.
const isPrepared = ({ bouncer }) => wait(() => bouncer.adminLock.challenges.some(({ purpose }) => purpose === "admin"), "a challenge");

test("Admin tasks are only shown when the computer allows them", using({ place: more }, async t => {
	const { page, bouncer } = t;

	await page.getByText("Server Info").waitFor();
	assert.equal(await page.getByText("Admin Tasks").count(), 0);
	allow(t);
	await page.getByText("Admin Tasks").waitFor();
	await page.getByRole("button", { name: /People 8 online/ }).waitFor();
	await page.getByRole("button", { name: /Accounts 12/ }).waitFor();
	await page.getByRole("img", { name: "3 are waiting" }).waitFor();
	// Without a protection, nothing is locked.
	assert.equal(await page.getByText("Locked", { exact: true }).count(), 0);
	await button(page, "Accounts", false).click();
	await page.getByText("okapi").waitFor();
	bouncer.allowAdmin(false);
	await page.getByText("Admin tasks are off for this phone.").waitFor();
	assert.equal(await page.getByText("okapi").count(), 0);
}));

test("A server on which the user may do nothing shows none", using({ change: ({ harbor }) => { harbor.desk.may = ["personDetails", "kick"]; } }, async t => {
	const { page } = t;

	allow(t);
	await go(page, more);
	await button(page, "People", false).click();
	await page.locator(".online-person", { hasText: "Bo" }).click();
	await button(page, "Kick…").waitFor();
	assert.equal(await button(page, "Ban…").count(), 0);
	assert.equal(await page.getByRole("group", { name: "People" }).count(), 0);
	await button(page, "Done").click();
	await go(page, more);
	assert.equal(await button(page, "Accounts", false).count(), 0);
	await go(page, "#/owls/more");
	await page.getByText("Admin Tasks").waitFor();
	assert.equal(await button(page, "People", false).count(), 0);
}));

test("A PIN is asked for once, and opens the tasks until they are locked", using({}, async t => {
	const { page, world } = t;

	allow(t, "24680");
	await openBan(t);
	await page.getByText("To ban Bo from Harbor Lights").waitFor();
	await type(page, "1111");
	await page.getByText("The PIN is wrong.").waitFor();
	assert.equal(done(t, "ban").length, 0);
	// A keyboard works as well.
	await page.keyboard.type("24680");
	await page.keyboard.press("Enter");
	await page.getByText("Admin tasks are open for").waitFor();
	await wait(async () => await page.locator("dialog").count() === 0, "the end of the sheets");
	assert.deepEqual(done(t, "ban").map(({ text }) => text), ["Spam"]);
	await button(page, /^Bans/).click();
	await button(page, "Lift the ban of 198.51.100.90").click();
	await button(page, "Lift the Ban").click();
	await wait(() => world.harbor.desk.bans.length === 1, "the end of the ban");
	await button(page, "Lock Now").click();
	await page.getByText("Admin tasks are open for").waitFor({ state: "detached" });
	await button(page, "Lift the ban of 198.51.100.23").click();
	await button(page, "Lift the Ban").click();
	await page.getByText("PIN for Admin Tasks").waitFor();
	await button(page, "Cancel").click();
	assert.equal(world.harbor.desk.bans.length, 1);
}));

test("The five minutes end by themselves", using({ place: `${more}/people` }, async t => {
	const { page, bouncer, skip } = t;

	allow(t, "24680");
	Object.assign(bouncer.adminLock, { openUntil: t.now() + 300 });
	bouncer.allowAdmin();
	Object.assign(bouncer.adminLock, { openUntil: t.now() + 300 });
	bouncer.devices.forEach((_, device) => bouncer.tellAdmin(device));
	await page.getByText("Admin tasks are open for").waitFor();
	await skip(301_000);
	await page.getByText("Admin tasks are open for").waitFor({ state: "detached" });
}));

test("After five wrong PINs there is a pause", using({}, async t => {
	const { page, bouncer, skip } = t;

	allow(t, "24680");
	await openBan(t);

	for (let count = 1; count <= 5; count += 1) {
		await type(page, "0000");
		await wait(() => bouncer.adminLock.wrongPINs === count, "the next wrong PIN");
	}

	await page.getByText("Try again in").waitFor();
	assert.equal(await button(page, "1").count(), 0);
	await button(page, "I Forgot the PIN").click();
	await page.locator("dialog").last().getByText("Turn the protection off on Mac mini").waitFor();
	await page.locator("dialog").last().getByRole("button", { name: "Done" }).click();
	await skip(301_000);
	await type(page, "24680");
	await page.getByText("Admin tasks are open for").waitFor();
	await wait(() => done(t, "ban").length === 1, "the ban");
}));

test("A PIN is chosen by typing it twice, and is nowhere on the phone", using({ place: `${more}/protection` }, async t => {
	const { page, bouncer } = t;

	allow(t);
	await page.getByRole("radio", { name: /PIN/ }).click();
	await type(page, "24680", "Next");
	await page.getByText("The same PIN once more").waitFor();
	await type(page, "24681", "Next");
	await page.getByText("That was another PIN").waitFor();
	await type(page, "24680", "Next");
	await type(page, "24680", "Next");
	await page.getByRole("radio", { name: /PIN/, checked: true }).waitFor();
	assert.equal(bouncer.adminLock.pin, "24680");

	// The old one is needed for another one.
	await page.getByRole("radio", { name: /Nothing/ }).click();
	await button(page, "Turn Off").click();
	await page.getByText("To change the protection").waitFor();
	await type(page, "24680");
	await page.getByRole("radio", { name: /Nothing/, checked: true }).waitFor();
	assert.equal(bouncer.adminLock.protection, "none");

	const stored = await page.evaluate(async () => {
		const found = [];

		for (const { name } of await indexedDB.databases()) {
			const database = await new Promise(resolve => { const request = indexedDB.open(name); request.onsuccess = () => resolve(request.result); });

			for (const store of database.objectStoreNames) {
				found.push(await new Promise(resolve => { const request = database.transaction(store).objectStore(store).getAll(); request.onsuccess = () => resolve(JSON.stringify(request.result)); }));
			}

			database.close();
		}

		return JSON.stringify([found, { ...localStorage }, { ...sessionStorage }]);
	});

	assert.ok(stored.length > 1_000 && !stored.includes("24680"));
}));

test("Face ID protects the tasks, and each challenge is only used once", using({ place: more }, async t => {
	const { page, bouncer, world } = t;
	const authenticator = await addAuthenticator(t);

	allow(t);
	await button(page, "Protection", false).click();
	await page.getByRole("radio", { name: /Face ID|Unlock/ }).click();
	await page.getByRole("radio", { name: /Face ID|Unlock/, checked: true }).waitFor();
	assert.equal(bouncer.adminLock.protection, "passkey");
	await openBan(t);
	await page.getByText("Admin tasks are open for").waitFor();
	await wait(() => done(t, "ban").length === 1, "the ban");
	await button(page, "Lock Now").click();
	await page.getByText("Admin tasks are open for").waitFor({ state: "detached" });
	await go(page, "#/harbor/applications");
	await isPrepared(t);
	await button(page, /^Accept/).first().click();
	await wait(() => world.harbor.desk.applications.length === 1, "the decision");

	// Somebody else holds the phone.
	await button(page, "Lock Now").click();
	await page.getByText("Admin tasks are open for").waitFor({ state: "detached" });
	await isPrepared(t);
	await authenticator.fail();
	await button(page, /^Accept/).first().click();
	await page.getByText("It was not confirmed").waitFor();
	await isPrepared(t);
	assert.equal(world.harbor.desk.applications.length, 1);
}));

test("Without Face ID, it can't be chosen", using({ place: `${more}/protection`, script: () => { PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = async () => false; } }, async t => {
	allow(t);
	await t.page.getByRole("radio", { name: /PIN/ }).waitFor();
	await sleep(300);
	assert.equal(await t.page.getByRole("radio").count(), 2);
}));

test("A PIN is not sent again to a computer that has begun anew", using({}, async t => {
	const { page, bouncer } = t;

	allow(t, "24680");
	await openBan(t);
	bouncer.lostAnswers = 1;
	bouncer.forgetsWithAnswer = true;
	await type(page, "24680");
	await page.locator("dialog").last().locator(".problem", { hasText: /\w/ }).waitFor();
	await sleep(500);
	assert.equal(done(t, "unlock").length, 1);
	assert.equal(done(t, "ban").length, 0);
}));

test("Kicking says what the server answers", using({}, async t => {
	const { page, bouncer } = t;

	allow(t);
	bouncer.broken.add("kick");
	await go(page, `${more}/people`);
	await page.locator(".online-person", { hasText: "Bo" }).click();
	await page.getByText("198.51.100.23").waitFor();
	await button(page, "Kick…").click();
	await button(page, "Kick Bo").click();
	await page.getByText("It did not work.").waitFor();
	bouncer.broken.clear();
	await button(page, "Kick Bo").click();
	await page.getByText("Online · 7").waitFor();
	assert.equal(await page.locator(".online-person", { hasText: "Bo" }).count(), 0);
}));

test("New applications come by themselves, and a notification leads to them", using({ place: "#/harbor/applications" }, async t => {
	const { page, bouncer, world } = t;

	allow(t);
	await page.getByText("Applications · 2").waitFor();
	world.harbor.desk.applications.push({ login: "petrel", date: t.now(), text: "Hello there", address: "" });
	bouncer.emit({ event: "listChanged", server: "harbor", list: "applications" });
	await page.getByText("Hello there").waitFor();
	await page.getByRole("article", { name: "petrel" }).getByRole("button", { name: "Decline petrel" }).click();
	await button(page, "Decline").click();
	await page.getByText("Hello there").waitFor({ state: "detached" });
	assert.deepEqual(done(t, "decideApplication").map(({ login, isAccepted }) => [login, isAccepted]), [["petrel", false]]);
	await button(page, "Delete for Everybody: page of Wren").click();
	await button(page, "Delete for Everybody").click();
	await page.getByText("Sysop Pages · 0").waitFor();
	assert.equal(await page.locator(".tab-bar [aria-current]").innerText(), "More");
}));

test("An account is searched for, changed and saved", using({ place: `${more}/accounts` }, async t => {
	const { page, world } = t;
	const { desk } = world.harbor;

	allow(t);
	await page.getByText("Group: crew · online").first().waitFor();
	await page.getByRole("searchbox").fill("OKA");
	assert.equal(await page.locator(".account").count(), 1);
	await page.locator(".account").click();
	assert.ok(await button(page, "Save").isDisabled());
	await button(page, "Users and Groups", false).click();
	await page.getByRole("switch", { name: "Edit Accounts" }).click();
	await button(page, "Done").click();
	// It follows the privilege.
	await page.locator(".select-row", { hasText: "Delete Entries of Others" }).getByText("Automatic: Yes").waitFor({ state: "attached" });
	await page.getByLabel("Send Pictures").selectOption("automatic");
	await page.getByLabel("Download, KB per second").fill("250");
	await page.keyboard.press("Tab");
	// What was begun is still there after a look at the chat.
	await go(page, "#/harbor/chat");
	await go(page, `${more}/accounts/user/okapi`);
	await button(page, "Save").click();
	await page.getByText("The account was saved.").waitFor();
	assert.deepEqual(done(t, "changeAccount").map(({ changes }) => changes), [{ privileges: { editAccounts: true }, rights: { "send-pictures": "automatic" }, limits: { downloadSpeed: 250 } }]);
	assert.equal(desk.find({ kind: "user", name: "okapi" }).limits.downloadSpeed, 250);
	await wait(() => button(page, "Save").isDisabled(), "nothing to save");
}));

test("What is changed while an account is saved is not lost", using({ place: `${more}/accounts/user/okapi` }, async t => {
	const { page, bouncer } = t;

	allow(t);
	await page.getByLabel("Uploads at once").fill("3");
	await page.keyboard.press("Tab");
	await wait(() => button(page, "Save").isEnabled(), "something to save");
	bouncer.holdsAnswers = true;
	await button(page, "Save").click();
	await wait(() => done(t, "changeAccount").length === 1, "the change");
	await page.getByLabel("Send Pictures").selectOption("given");
	bouncer.holdsAnswers = false;
	bouncer.releaseAnswers();
	await page.getByText("The account was saved.").waitFor();
	await button(page, "Save").click();
	await wait(() => done(t, "changeAccount").length === 2, "the second change");
	assert.deepEqual(done(t, "changeAccount").map(({ changes }) => changes), [{ limits: { uploads: 3 } }, { rights: { "send-pictures": "given" } }]);
}));

test("What somebody types stays when something else changes meanwhile", using({ place: `${more}/accounts/user/okapi` }, async t => {
	const { page, bouncer, world } = t;

	allow(t);
	await page.getByLabel("Uploads at once").click();
	await page.keyboard.type("2");
	world.harbor.desk.add("group", "sailors");
	bouncer.emit({ event: "listChanged", server: "harbor", list: "accounts" });
	await wait(() => bouncer.asked.filter(body => body.do === "accounts").length === 2, "the new list");
	await sleep(200);
	await page.keyboard.type("5x");
	await page.keyboard.press("Tab");
	assert.equal(await page.getByLabel("Uploads at once").inputValue(), "25");
	await page.getByLabel("Group").locator("option", { hasText: "sailors" }).waitFor({ state: "attached" });
	await button(page, "Save").click();
	await page.getByText("The account was saved.").waitFor();
	assert.deepEqual(done(t, "changeAccount")[0].changes, { limits: { uploads: 25 } });
}));

test("An account whose group is gone can get another one", using({ place: `${more}/accounts/user/mira`, change: ({ harbor }) => { harbor.desk.accounts = harbor.desk.accounts.filter(({ name }) => name !== "crew"); } }, async t => {
	const { page } = t;

	allow(t);
	await page.getByText("Account not found").waitFor();
	await page.getByLabel("Group").selectOption("walkers");
	await page.getByText("The group walkers decides the rights.").waitFor();
	await page.getByText("1 of 7").waitFor();
	await button(page, "Save").click();
	await page.getByText("The account was saved.").waitFor();
}));

test("What is as before is no change, and changes can be discarded", using({ place: `${more}/accounts/user/okapi` }, async t => {
	const { page } = t;

	allow(t);
	await page.getByLabel("Group").selectOption("crew");
	await page.getByText("The group crew decides the rights.").waitFor();
	await page.getByText("4 of 7").waitFor();
	assert.ok(await page.getByLabel("Send Pictures").isDisabled());
	await page.getByLabel("Group").selectOption("");
	await wait(() => button(page, "Save").isDisabled(), "nothing to save");
	await button(page, "Password", false).click();
	await page.getByLabel("New password").fill("lighthouse");
	await button(page, "Use This Password").click();
	await page.getByText("New one, not saved yet").waitFor();
	await button(page, "Discard Changes").click();
	await page.getByText("New one, not saved yet").waitFor({ state: "detached" });
	assert.equal(done(t, "changeAccount").length, 0);
}));

test("Nobody can give what they don't have", using({ place: `${more}/accounts/user/okapi`, change: ({ harbor }) => { harbor.desk.missing = { privileges: ["elevatePrivileges"], rights: ["moderate"], limits: true }; } }, async t => {
	const { page } = t;

	allow(t);
	await button(page, "Users and Groups", false).click();
	assert.ok(await page.getByRole("switch", { name: "Elevate Privileges" }).isDisabled());
	await page.getByRole("switch", { name: "Edit Accounts" }).click();
	await button(page, "Done").click();
	await page.getByText("You can't save this, as you don't have these rights yourself: Delete Entries of Others.").waitFor();
	assert.ok(await button(page, "Save").isDisabled());
	assert.ok(await page.getByLabel("Uploads at once").isDisabled());
	assert.ok(await page.getByLabel("Delete Entries of Others").locator("option", { hasText: /^Yes$/ }).evaluate(option => option.disabled));
	await page.getByLabel("Delete Entries of Others").selectOption("denied");
	await wait(() => button(page, "Save").isEnabled(), "an account that can be saved");
}));

test("Accounts are created and deleted", using({ place: `${more}/accounts` }, async t => {
	const { page, world } = t;
	const { desk } = world.harbor;

	allow(t);
	await button(page, "New Account").click();
	await page.getByLabel("Name").fill("#heron");
	await button(page, "Create").click();
	assert.equal(done(t, "createAccount").length, 0);
	await page.getByLabel("Name").fill("okapi");
	await button(page, "Create").click();
	await page.getByText("Account already exists").waitFor();
	await page.getByLabel("Name").fill("heron");
	await page.getByLabel("Password").fill("lighthouse");
	await page.locator("dialog").getByLabel("Group").selectOption("crew");
	await button(page, "Create").click();
	await page.locator(".account", { hasText: "heron" }).click();
	assert.deepEqual(done(t, "createAccount").at(-1).changes, { password: "lighthouse", group: "crew" });
	await button(page, "Delete Account…").click();
	await page.getByRole("switch", { name: /Delete all entries/ }).click();
	await button(page, "Delete Account").click();
	await page.getByText("Users · 12").waitFor();
	assert.deepEqual(done(t, "deleteAccount").map(({ name, withEntries }) => [name, withEntries]), [["heron", true]]);
	assert.equal(desk.find({ kind: "user", name: "heron" }), undefined);
}));

test("A server with thousands of accounts shows a part of them", using({ place: `${more}/accounts`, change: ({ harbor }) => { for (let index = 0; index < 3_000; index += 1) harbor.desk.add("user", `user${String(index).padStart(4, "0")}`); } }, async t => {
	const { page, bouncer } = t;

	allow(t);
	await page.getByText("Users · 3012").waitFor();
	assert.equal(await page.locator(".account").count(), 100);
	await button(page, "Show More").click();
	await wait(async () => await page.locator(".account").count() === 200, "the next part");
	await page.getByRole("searchbox").fill("user2999");
	await wait(async () => await page.locator(".account").count() === 1, "the only one");
	assert.ok(bouncer.asked.filter(body => body.do === "accountGroups").every(({ names }) => names.length <= 50));
}));

test("The lists are loaded again when the server was away", using({ place: `${more}/people` }, async t => {
	const { page, bouncer, world } = t;
	const { harbor } = world;

	allow(t);
	await page.getByText("Bans · 1").waitFor();
	bouncer.setState(harbor, { kind: "lost", nextTry: t.now() + 60 });
	await page.getByText("The server is not connected.").waitFor();
	harbor.desk.bans = [];
	bouncer.setState(harbor, { kind: "connected" });
	await page.getByText("Bans · 0").waitFor();
}));

test("Changes of an account don't go to another server that takes the place of this one", using({ place: `${more}/accounts/user/okapi` }, async t => {
	const { page, bouncer, world } = t;
	const { harbor } = world;

	allow(t);
	await page.getByLabel("Uploads at once").fill("3");
	await page.keyboard.press("Tab");
	await wait(() => button(page, "Save").isEnabled(), "something to save");
	harbor.address = "other.example";
	bouncer.setState(harbor, { kind: "lost", nextTry: t.now() + 60 });
	await page.getByText("The server is not connected.").waitFor();
	bouncer.setState(harbor, { kind: "connected" });
	await wait(async () => await page.getByLabel("Uploads at once").inputValue() === "", "the account without changes");
	assert.ok(await button(page, "Save").isDisabled());
}));

test("The counts under More are right after the server was away, also when the rights come later", using({ place: more }, async t => {
	const { page, bouncer, world } = t;
	const { harbor } = world;
	const { may } = harbor.desk;

	allow(t);
	await page.getByRole("img", { name: "3 are waiting" }).waitFor();
	bouncer.setState(harbor, { kind: "lost", nextTry: t.now() + 60 });
	harbor.desk.pages = [];
	harbor.desk.may = [];
	bouncer.setState(harbor, { kind: "connected" });
	await button(page, "Applications and Pages", false).waitFor({ state: "detached" });
	harbor.desk.may = may;
	bouncer.setState(harbor, { kind: "connected" });
	await page.getByRole("img", { name: "2 are waiting" }).waitFor();
}));
