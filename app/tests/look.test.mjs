// Pictures of all pages, to compare them with the design. They are written to tests/shots.

import { mkdirSync } from "node:fs";
import test from "node:test";
import { computer, entry, field, go, iPad, phone, using, wait, write } from "./setup.mjs";

const target = new URL("./shots/", import.meta.url).pathname;
const devices = { phone, iPad };
/// As on an iPhone with a notch.
const edges = { top: 47, bottom: 34 };

mkdirSync(target, { recursive: true });

function photographer(page, context, name, scheme) {
	return {
		prepare: async () => {
			if (name === "phone") await (await context.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets: edges });
		},
		take: async title => {
			// Until pictures are there and nothing moves any more.
			await wait(() => page.evaluate(() => [...document.images].every(({ complete }) => complete) && !document.getAnimations().length), "the page to rest");
			await page.waitForTimeout(150);
			await page.screenshot({ path: `${target}${title}-${name}-${scheme}.png` });
		},
	};
}

const closed = async page => {
	await page.keyboard.press("Escape");
	await page.locator("dialog").waitFor({ state: "detached" });
};

for (const [name, device] of Object.entries(devices)) {
	for (const scheme of ["light", "dark"]) {
		test(`first start: ${name}, ${scheme}`, using({ device, isPaired: false, options: { colorScheme: scheme }, worker: "allow", script: 'Object.defineProperty(Notification, "permission", { get: () => "default" });' }, async ({ page, context, bouncer }) => {
			const { prepare, take } = photographer(page, context, name, scheme);

			await prepare();
			await page.getByRole("button", { name: "Scan with the Camera" }).waitFor();
			await take("02-pairing");
			await page.goto(bouncer.code());
			await page.getByRole("button", { name: "Pair This Phone" }).waitFor();
			await take("02-code-read");
			await page.getByRole("button", { name: "Pair This Phone" }).click();
			await page.getByRole("button", { name: "Allow Notifications" }).waitFor();
			await take("03-notifications");
		}));

		test(`all pages: ${name}, ${scheme}`, using({ device, options: { colorScheme: scheme } }, async ({ page, context, bouncer, world, skip }) => {
			const { prepare, take } = photographer(page, context, name, scheme);
			const [, walks] = world.harbor.boards;
			const topic = world.harbor.topics.find(({ title }) => title.startsWith("Saturday"));

			await prepare();
			bouncer.message(world.harbor, world.harbor.people.find(({ nick }) => nick === "Noor"), { text: "Did you see the picture of the walk?", date: bouncer.now() - 600 });
			bouncer.message(world.harbor, world.harbor.people.find(({ nick }) => nick === "Tomás"), { text: "Can you bring the long cable tomorrow? Mine is with Okapi, and he is on the other shore.", date: bouncer.now() - 300 });
			await take("05-chat");
			await page.getByRole("button", { name: /^Connection to/ }).first().click();
			await take("12-connection");
			await closed(page);

			if (name === "phone") {
				await page.getByRole("button", { name: /^Harbor Lights/ }).click();
				await take("06-servers");
				await closed(page);
				await page.getByRole("button", { name: /^People/ }).click();
				await take("08-people");
				await closed(page);
			}

			await entry(page, "Is that me").dispatchEvent("contextmenu", { bubbles: true, clientX: 200, clientY: 500 });
			await take("09-menu");
			await closed(page);
			await page.getByRole("button", { name: "Add", exact: true }).click();
			await take("10-add");
			await page.getByRole("menuitem", { name: "Format" }).click();
			await page.keyboard.insertText("I have it in ");
			await page.getByRole("button", { name: "Bold" }).click();
			await page.keyboard.insertText("bold");
			await take("11-format");
			await field(page).evaluate(node => node.blur());

			for (const [title, place] of [["14-messages", "messages"], ["15-conversation", `messages/${encodeURIComponent("harbor tomas")}`], ["16-boards", "boards"], ["17-topics", `boards/${walks.id}`], ["18-topic", `boards/${walks.id}/${topic.first.id}`], ["19-more", "more"], ["20-mobile-access", "more/access"]]) {
				await go(page, `#/harbor/${place}`);
				await page.waitForTimeout(300);
				await take(title);
			}
		}));

		test(`no connection: ${name}, ${scheme}`, using({ device, options: { colorScheme: scheme } }, async ({ page, context, bouncer, skip }) => {
			const { prepare, take } = photographer(page, context, name, scheme);

			await prepare();
			// The faces come after the lines.
			await page.waitForTimeout(500);
			bouncer.setReachable(false);
			await write(page, "Too late for the ferry, I’ll come by bike.");
			await skip(12 * 60_000);
			await write(page, "And I bring cake.");
			await page.getByText("Mac mini can't be reached").waitFor();
			await take("13-unsent");
		}));

		test(`what the user has to decide: ${name}, ${scheme}`, using({ device, options: { colorScheme: scheme } }, async ({ page, context, bouncer, world }) => {
			const { prepare, take } = photographer(page, context, name, scheme);

			await prepare();
			bouncer.broken.add("history");
			Object.assign(bouncer, { lostAnswers: 1, forgetsWithAnswer: true });
			bouncer.setReachable(false);

			for (let index = 0; index < 60; index += 1) world.harbor.add({ nick: "Noor", text: "The tide is still coming in.", date: bouncer.now() });

			world.harbor.entries.at(-52).text = "The last one before the gap.";
			bouncer.setReachable(true);
			bouncer.forget();
			await write(page, "Is the pier open?");
			await entry(page, "It may have been sent already.").waitFor({ timeout: 15_000 });
			bouncer.setState(world.harbor, { kind: "refused", reason: "The certificate has changed", fingerprint: Array.from({ length: 32 }, (_, index) => (index * 37 % 256).toString(16).padStart(2, "0").toUpperCase()).join(":") });
			await page.locator(".banner").getByText("another certificate").waitFor();
			await take("21-other-certificate");
			await page.getByRole("button", { name: "Check…" }).first().click();
			await take("22-certificate-question");
			await closed(page);

			for (let step = 0; step < 60 && !await page.getByRole("button", { name: "Load Missing Lines" }).count(); step += 1) {
				await page.locator(".transcript").evaluate(node => { node.scrollTop -= 400; });
				await page.waitForTimeout(50);
			}

			await page.getByRole("button", { name: "Load Missing Lines" }).scrollIntoViewIfNeeded();
			await take("23-gap");
		}));
	}
}

test("Home Screen", using({ isPaired: false, script: () => {
	Object.defineProperty(Navigator.prototype, "standalone", { value: false });
	Object.defineProperty(Navigator.prototype, "maxTouchPoints", { value: 5 });
} }, async ({ page, context }) => {
	const { prepare, take } = photographer(page, context, "phone", "light");

	await prepare();
	await page.getByRole("heading", { name: "Add it to your Home Screen first" }).waitFor();
	await take("01-home-screen");
}));

test("computer", using({ device: computer }, async ({ page, context }) => {
	await photographer(page, context, "computer", "light").take("05-chat");
}));
