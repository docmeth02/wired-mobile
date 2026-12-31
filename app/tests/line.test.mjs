// The connection itself with a bouncer in the page, for moments that a real one hardly ever has.

import assert from "node:assert/strict";
import test from "node:test";
import { using } from "./setup.mjs";

/// Runs in the page. Returns what went right.
async function check() {
	const { Session } = await import("/js/link/session.js");
	const { base64URL, bytes, decode, join } = await import("/js/link/bytes.js");
	const curve = { name: "ECDH", namedCurve: "P-256" };
	const sleep = time => new Promise(resolve => setTimeout(resolve, time));
	const fixed = await crypto.subtle.generateKey(curve, false, ["deriveBits"]);
	const token = base64URL(crypto.getRandomValues(new Uint8Array(32)));
	const bouncer = { key: base64URL(await crypto.subtle.exportKey("raw", fixed.publicKey)), token };
	const welcome = epoch => ({ kind: "welcome", epoch, version: 1 });
	const event = (number, text) => ({ kind: "event", number, body: text });

	/// Opens a wire to a bouncer that agrees on keys and then does what `act(wire, say)` says.
	const opens = act => async () => {
		const wire = { close: () => { wire.isClosed = true; } };
		let [up, down, sent, received] = [undefined, undefined, 0n, 0n];

		const nonce = count => {
			const iv = new Uint8Array(12);

			new DataView(iv.buffer).setBigUint64(4, count);

			return { name: "AES-GCM", iv };
		};
		const say = async message => {
			const iv = nonce(sent);

			sent += 1n;
			wire.received(new Uint8Array(await crypto.subtle.encrypt(iv, down, bytes(JSON.stringify(message)))));
		};
		const agree = async sender => {
			const own = await crypto.subtle.generateKey(curve, false, ["deriveBits"]);
			const phone = await crypto.subtle.importKey("raw", sender, curve, false, []);
			const answer = new Uint8Array(await crypto.subtle.exportKey("raw", own.publicKey));
			const secrets = await Promise.all([own, fixed].map(({ privateKey }) => crypto.subtle.deriveBits({ name: "ECDH", public: phone }, privateKey, 256)));
			const material = await crypto.subtle.importKey("raw", join(...secrets, decode(token)), "HKDF", false, ["deriveKey"]);
			const derive = (direction, use) => crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: join(sender, answer), info: bytes(`wired-mobile ${direction}`) }, material, { name: "AES-GCM", length: 256 }, false, [use]);

			[up, down] = [await derive("up", "decrypt"), await derive("down", "encrypt")];
			wire.received(answer);
		};

		wire.asked = [];
		wire.sent = async () => {};
		wire.send = async data => {
			if (!down) {
				await agree(data.slice(0, 65));
				await act(wire, say);

				return;
			}

			const iv = nonce(received);

			received += 1n;

			const message = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt(iv, up, data)));

			wire.asked.push(message);

			if (message.kind === "ping" && !wire.isSilent) await say({ kind: "pong" });
		};

		return wire;
	};
	const begin = (ways, handlers = {}, have = {}) => new Session(bouncer, ways.map(([name, open]) => ({ name, open })), { number: 0, ...have }, { snapshot() {}, event() {}, welcomed() {}, rejected() {}, changed() {}, savesData: () => false, ...handlers });

	async function silentBeforeItsGreeting() {
		let count = 0;
		const session = begin([["way", () => { count += 1; return opens(async () => {})(); }]]);

		await sleep(11_500);
		session.close();

		return [count > 1, "a way that goes silent before its greeting is opened again"];
	}

	async function asksLessToSaveData() {
		const count = async (savesData, isWaiting) => {
			let used;
			const session = begin([["way", opens(async (wire, say) => {
				used = wire;
				await say(welcome("1"));
			})]], { savesData: () => savesData });

			await sleep(500);

			// This one has no answer yet.
			if (isWaiting) session.ask({ do: "nothing" }).catch(() => {});

			await sleep(8_500);
			session.close();

			return used.asked.filter(({ kind }) => kind === "ping").length;
		};
		const [usual, sparing, waiting] = await Promise.all([count(false, false), count(true, false), count(true, true)]);

		return [usual >= 3 && sparing === 1 && waiting >= 3, `the way is asked less to save data, unless somebody waits: ${usual}, ${sparing}, ${waiting}`];
	}

	async function endedWhileItsGreetingWasRead() {
		const session = begin([["way", opens(async (wire, say) => {
			await say(welcome("1"));
			wire.closed("cut");
		})]]);

		await sleep(400);

		const isRight = !session.used && !session.lines.size;

		session.close();

		return [isRight, "a way that ended while its greeting was read is not used"];
	}

	async function bouncerBeginsAnew() {
		const texts = [];
		let sayBefore;
		const session = begin([
			["after", opens(async (_, say) => {
				await sleep(500);
				await say(welcome("2"));
				await say({ kind: "snapshot", number: 0, body: "all" });
				await say(event(1, "new 1"));
				await sayBefore(event(2, "old 2"));
				await sleep(200);
				await say(event(2, "new 2"));
			})],
			["before", opens(async (_, say) => {
				sayBefore = say;
				await say(welcome("1"));
				await say(event(1, "old 1"));
			})],
		], { event: text => texts.push(text), snapshot: text => texts.push(text) }, { epoch: "1" });

		await sleep(1_200);
		session.close();

		return [texts.join() === "old 1,all,new 1,new 2", `nothing from before a new start of the bouncer gets in between: ${texts.join(", ")}`];
	}

	async function twoWays() {
		const texts = [];
		const wires = {};
		const both = name => opens(async (wire, say) => {
			wires[name] = { wire, say };
			await sleep(name === "best" ? 400 : 0);
			await say(welcome("1"));
		});
		const session = begin([["best", both("best")], ["other", both("other")]], { event: text => texts.push(text) }, { epoch: "1" });

		await sleep(200);

		const first = session.state;

		await wires.other.say(event(1, "one"));
		await sleep(400);

		const second = session.state;

		// The same comes on both ways while they change, and one is late.
		await wires.best.say(event(1, "one"));
		await wires.best.say(event(2, "two"));
		await wires.other.say(event(2, "two"));
		await wires.best.say(event(4, "four"));
		await sleep(100);

		const hasAsked = wires.best.wire.asked.filter(({ kind }) => kind === "use").at(-1)?.number === 2;

		await wires.best.say(event(3, "three"));
		await wires.best.say(event(4, "four"));
		await sleep(50);
		wires.best.wire.closed("cut");
		await sleep(100);

		const third = session.state;

		await wires.other.say(event(5, "five"));
		await sleep(100);
		session.close();

		return [[first, second, third].join() === "other,best,other" && hasAsked && texts.join() === "one,two,three,four,five", `ways change without a loss or a double: ${[first, second, third, hasAsked, ...texts].join(", ")}`];
	}

	async function silentWay() {
		const wires = [];
		const session = begin([["way", opens(async (wire, say) => {
			wires.push(wire);
			await say(welcome("1"));
			wire.isSilent = true;
		})]]);

		await sleep(8_000);

		const isGivenUp = wires[0].isClosed && wires.length > 1;

		session.close();

		return [isGivenUp, "a way that says nothing any more is given up"];
	}

	async function openedAfterTheEnd() {
		let wire;
		const session = begin([["way", async () => {
			await sleep(300);
			wire = await opens(async (_, say) => say(welcome("1")))();

			return wire;
		}]]);

		await sleep(50);
		session.close();
		await sleep(700);

		return [wire.isClosed && !session.lines.size, "a way that opens after the end is closed"];
	}

	async function slowGreeting() {
		let count = 0;
		const session = begin([["way", () => {
			count += 1;

			return opens(async (_, say) => {
				await sleep(5_000);
				await say(welcome("1"));
			})();
		}]]);

		await sleep(8_000);

		const isRight = count === 1 && session.used?.name === "way";

		session.close();

		return [isRight, "a way whose greeting took long is used, and not ended for its silence before"];
	}

	async function behindSomethingLarge() {
		let leave, wire;
		const session = begin([["way", opens(async (own, say) => {
			wire = own;
			await say(welcome("1"));
			// From now on, everything waits for a picture, as on a slow way.
			wire.sent = () => new Promise(resolve => { leave = resolve; });
			wire.isSilent = true;
		})]]);

		await sleep(9_000);

		const isKept = !wire.isClosed && Boolean(leave);

		wire.sent = async () => {};
		wire.isSilent = false;
		leave?.();
		await sleep(3_000);

		const isUsed = session.used?.name === "way";

		// The question has left, so from now on its silence counts.
		wire.isSilent = true;
		await sleep(7_000);
		session.close();

		return [isKept && isUsed && wire.isClosed, `a way is judged by what has left the phone: ${isKept}, ${isUsed}, ${Boolean(wire.isClosed)}`];
	}

	async function jammedForEver() {
		let count = 0;
		const session = begin([["way", opens(async (wire, say) => {
			count += 1;
			await say(welcome("1"));
			wire.sent = () => new Promise(() => {});
			wire.isSilent = true;
		})]]);

		await sleep(22_000);
		session.close();

		return [count === 2, `a way on which nothing leaves is given up at last: ${count}`];
	}

	async function closedWhileItGreets() {
		const wires = [];
		const session = begin([["way", opens(async (wire, say) => { wires.push(wire); await say(welcome("1")); })], ["late", opens(async wire => { wires.push(wire); })]]);

		await sleep(400);

		const end = session.ask({ do: "say" }, { id: "1", maySend: () => true }).then(() => "answered", ({ code }) => code);

		await sleep(100);
		session.close();

		const code = await Promise.race([end, sleep(500)]);

		return [wires.length === 2 && wires.every(wire => wire.isClosed) && code === "noConnection", `the end closes all ways and answers all questions: ${wires.map(wire => wire.isClosed)}, ${code}`];
	}

	async function noCommonVersion() {
		const heard = [];
		let count = 0;
		const session = begin([["way", opens(async (wire, say) => {
			count += 1;
			await say({ kind: "welcome", versions: [7] });
			wire.closed("cut");
		})]], { outdated: versions => heard.push(...versions), welcomed: () => heard.push("welcomed") });

		await sleep(400);

		const isRight = heard.join() === "7" && !session.used && count === 1;

		session.close();

		return [isRight, `a bouncer of another version is not used: ${heard}, ${count}`];
	}

	async function pauseBeginsAnew() {
		const wires = [];
		let isReachable = false, tries = 0;
		const session = begin([["way", async () => {
			tries += 1;

			if (!isReachable) throw new Error("not now");

			return opens(async (wire, say) => { wires.push(wire); await say(welcome("1")); })();
		}]]);

		await sleep(6_000);
		isReachable = true;

		const before = tries;

		while (!session.used) await sleep(50);

		wires[0].closed("cut");

		const cutAt = performance.now();

		while (!session.used) await sleep(20);

		const time = performance.now() - cutAt;

		session.close();

		return [before < 6 && time < 1_000, `after a way was open, the next try comes soon again: ${before} tries, ${Math.round(time)} ms`];
	}

	async function neverAnswered() {
		const asked = [];
		let wire;
		const session = begin([["way", opens(async (own, say) => { wire = own; await say(welcome("1")); })]]);
		const code = promise => promise.then(() => "answered", error => error.code);

		await sleep(300);

		const [first, second] = ["1", "2"].map(id => code(session.ask({ do: "say" }, { id, maySend: () => true })));

		await sleep(100);
		session.giveUp("1", "mayNotSend");
		asked.push(await Promise.race([first, sleep(200)]), await Promise.race([second, sleep(200)]));
		session.close();

		return [asked[0] === "mayNotSend" && asked[1] === undefined && wire.asked.filter(({ kind }) => kind === "ask").length === 2, `one question can be taken back: ${asked}`];
	}

	async function framing() {
		const { framed, unframe } = await import("/js/link/framing.js");
		const got = [];
		const messages = [new Uint8Array(0), bytes("one"), new Uint8Array(300_000).fill(7)];
		const all = join(...messages.map(framed));

		for (const size of [1, 3, 4, 5, 16_384, all.length]) {
			const receive = unframe(message => got.push(message));

			for (let start = 0; start < all.length; start += size) receive(all.subarray(start, start + size));
		}

		const areWhole = got.length === 18 && got.every((message, index) => message.length === messages[index % 3].length && message.every((byte, place) => byte === messages[index % 3][place]));
		let isRefused = false;

		try {
			unframe(() => {})(new Uint8Array([0x7f, 0xff, 0xff, 0xff]));
		} catch {
			isRefused = true;
		}

		return [areWhole && isRefused, `messages come whole from parts of any size, and none is too large: ${areWhole}, ${isRefused}`];
	}

	return Promise.all([
		silentBeforeItsGreeting(), asksLessToSaveData(), endedWhileItsGreetingWasRead(), bouncerBeginsAnew(), twoWays(), silentWay(), openedAfterTheEnd(), slowGreeting(), behindSomethingLarge(), jammedForEver(), closedWhileItGreets(),
		noCommonVersion(), pauseBeginsAnew(), neverAnswered(), framing(),
	]);
}

test("the connection", using({ isPaired: false, replaced: file => file === "/empty.html" ? "<!DOCTYPE html>" : undefined }, async ({ page, bouncer }) => {
	await page.goto(`${bouncer.address}empty.html`);

	const results = await page.evaluate(check);

	assert.deepEqual(results.filter(([isRight]) => !isRight).map(([, what]) => what), []);
	assert.equal(results.length, 15);
}));

/// Runs in the page: what is written goes into the list at once, whatever has to be done with it first.
async function addTogether() {
	const { Outbox } = await import("/js/data/outbox.js");
	const { phoneStore: storage } = await import("/js/data/storage.js");
	const outbox = new Outbox({ storage, session: () => undefined, rests: { left: () => 0 }, upload: async () => [], failed() {}, storageFailed(error) { throw error; } });
	const marker = upTo => outbox.add({ do: "read", server: "harbor", place: "chat", upTo });

	outbox.add({ do: "say", server: "harbor", text: "with a picture" }, [{ data: new ArrayBuffer(3_000_000) }]);
	outbox.add({ do: "say", server: "harbor", text: "after it" });
	[1, 2, 3].forEach(marker);
	await new Promise(resolve => setTimeout(resolve, 500));

	const again = new Outbox({ storage, session: () => undefined });

	await again.load();

	return [outbox, again].map(({ items }) => items.map(({ body }) => body.text ?? body.upTo));
}

test("the outbox keeps the order, also on the phone", using({ isPaired: false, replaced: file => file === "/empty.html" ? "<!DOCTYPE html>" : undefined }, async ({ page, bouncer }) => {
	await page.goto(`${bouncer.address}empty.html`);
	assert.deepEqual(await page.evaluate(addTogether), Array(2).fill(["with a picture", "after it", 3]));
}));

/// Runs in the page: the first message to a guest is for the person, and makes the conversation that the next one is for.
async function sendToGuest() {
	const { Outbox } = await import("/js/data/outbox.js");
	const { phoneStore: storage } = await import("/js/data/storage.js");
	const sleep = time => new Promise(resolve => setTimeout(resolve, time));
	const asked = [];
	const session = { epoch: "now", ask: async ({ text }) => { asked.push(text); return {}; } };
	const outbox = new Outbox({
		storage, session: () => session, rests: { left: () => 0 }, failed() {}, storageFailed(error) { throw error; },
		upload: async ({ files }) => { await sleep(500); return files.map(file => ({ ...file, picture: 1 })); },
	});
	const send = (text, receiver, pictures) => outbox.add({ do: "send", server: "harbor", text, ...receiver }, pictures);

	await Promise.all([
		send("with a picture", { person: "bo-1" }, [{ data: new ArrayBuffer(3) }]), send("after it", { conversation: "guest bo", person: "bo-1" }),
		send("and after that", { conversation: "guest bo" }), send("to somebody else", { conversation: "harbor mira", person: "mira-1" }),
	]);

	return asked;
}

test("nothing overtakes the first message to a guest", using({ isPaired: false, replaced: file => file === "/empty.html" ? "<!DOCTYPE html>" : undefined }, async ({ page, bouncer }) => {
	await page.goto(`${bouncer.address}empty.html`);
	assert.deepEqual(await page.evaluate(sendToGuest), ["to somebody else", "with a picture", "after it", "and after that"]);
}));
