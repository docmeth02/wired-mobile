// Tests a relay from outside, with keys of its own: node test.mjs <ws://address/>. Takes a minute.

const relay = process.argv[2];
const algorithm = { name: "ECDSA", namedCurve: "P-256" };
const timeout = 5_000;

let failures = 0;

function check(isRight, what) {
	console.log(isRight ? "ok  " : "FAIL", what);
	failures += isRight ? 0 : 1;
}

/// A connection whose messages can be waited for one by one. The end is one as well.
function connect(path, address) {
	// Only a relay on this computer believes who somebody says they are.
	const socket = new WebSocket(new URL(path, relay), { headers: address ? { "CF-Connecting-IP": address } : {} });
	const events = [];
	let wake = () => {};
	const add = event => { events.push(event); wake(); };

	socket.binaryType = "arraybuffer";
	socket.onmessage = ({ data }) => add(typeof data === "string" ? data : [...new Uint8Array(data)]);
	socket.onclose = ({ code }) => add({ code });

	return {
		send: data => socket.send(typeof data === "string" ? data : new Uint8Array(data)),
		close: () => socket.close(),
		opened: new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; }),
		async next() {
			const deadline = Date.now() + timeout;

			while (!events.length) {
				if (Date.now() > deadline) return "nothing";

				await new Promise(resolve => { wake = resolve; setTimeout(resolve, 100); });
			}

			return events.shift();
		},
	};
}

async function makeBouncer() {
	const { privateKey, publicKey } = await crypto.subtle.generateKey(algorithm, false, ["sign", "verify"]);
	const name = Buffer.from(await crypto.subtle.exportKey("raw", publicKey)).toString("base64url");

	return { name, async connect(key = privateKey) {
		const connection = connect(`bouncer/${name}`);
		const challenge = await connection.next();
		const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new Uint8Array([...Buffer.from("wired-relay "), ...challenge]));

		connection.send(new Uint8Array(signature));

		return connection;
	} };
}

const same = (one, other) => JSON.stringify(one) === JSON.stringify(other);
const [mine, others] = await Promise.all([makeBouncer(), makeBouncer()]);

check((await connect(`phone/${mine.name}`).next()).code === 4404, "a phone without a bouncer is told so");

const { privateKey: wrong } = await crypto.subtle.generateKey(algorithm, false, ["sign", "verify"]);
check((await (await mine.connect(wrong)).next()).code === 4401, "a wrong key is refused");

const bouncer = await mine.connect();
check(await bouncer.next() === "ready", "the right key is taken");

const [one, two] = [connect(`phone/${mine.name}`), connect(`phone/${mine.name}`)];
await Promise.all([one.opened, two.opened]);
one.send([1, 2, 3]);
const first = await bouncer.next();
two.send([4, 5]);
const second = await bouncer.next();
check(same(first.slice(4), [1, 2, 3]) && same(second.slice(4), [4, 5]) && !same(first.slice(0, 4), second.slice(0, 4)), "the bouncer gets the messages of both phones with their numbers");

bouncer.send([...second.slice(0, 4), 9]);
check(same(await two.next(), [9]), "the answer reaches the right phone");
one.send("ping");
two.send("ping");
check(await one.next() === "pong" && await two.next() === "pong", "the relay itself answers a ping, and no phone hears what is for the other");

const thief = await others.connect();
await thief.next();
thief.send([...first.slice(0, 4), 6]);
one.send("ping");
check(await one.next() === "pong", "another bouncer does not reach the phones of this one");

const large = new Uint8Array(4 * 1024 * 1024).fill(7);
one.send(large);
check((await bouncer.next()).length === large.length + 4, "4 MB go through");

two.close();
check(same(await bouncer.next(), second.slice(0, 4)), "the bouncer hears that a phone has gone");

const fake = await mine.connect(wrong);
await fake.next();
one.send("ping");
check(await one.next() === "pong", "somebody with a wrong key does not drive the bouncer away");

const again = await mine.connect();
check(await again.next() === "ready" && (await bouncer.next()).code === 4409, "a new connection of the bouncer takes the place of the old one");
check((await one.next()).code === 4404, "its phones have to connect again");

const greedy = connect(`phone/${mine.name}`);
await greedy.opened;
Array.from({ length: 220 }, () => greedy.send([1]));
check((await greedy.next()).code === 4429, "a phone that sends too much is sent away");

// The bouncer takes no message that is larger, and would lose its connection.
const huge = connect(`phone/${mine.name}`);
await huge.opened;
huge.send(new Uint8Array(4.5 * 1024 * 1024));
check((await huge.next()).code === 4429, "a message that is too large for the bouncer does not get through");

// Passes.
const newPass = () => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url");
const listOf = async passes => JSON.stringify({ passes: await Promise.all(passes.map(async pass =>
	Buffer.from(await crypto.subtle.digest("SHA-256", Buffer.from(pass))).toString("base64url"))) });

/// The relay ends a connection that has never said anything only after ten seconds. Each phone says something first.
async function visit(path, address) {
	const phone = connect(path, address);

	await phone.opened;
	phone.send("ping");
	await phone.next();

	return phone;
}

/// Whether the bouncer gets this, after whatever else it hears.
async function hears(bouncer, content) {
	for (;;) {
		const message = await bouncer.next();

		if (message === "nothing" || message.code) return false;
		if (same(message.slice(4), content)) return true;
	}
}

const [guarded, patient] = await Promise.all([makeBouncer(), makeBouncer()]);
const [mineOnly, removed] = [newPass(), newPass()];
const door = await guarded.connect();
await door.next();
const early = await visit(`phone/${guarded.name}`);
door.send(await listOf([mineOnly, removed]));
check((await early.next()).code === 4400, "a phone from before the first passes has to come again");

const paired = await visit(`phone/${guarded.name}/${mineOnly}`);
const crowd = [];
for (const end of ["", `/${newPass()}`, ""]) crowd.push(await visit(`phone/${guarded.name}${end}`));
check((await crowd[0].next()).code === 4409, "the oldest stranger of a network makes room");
paired.send([1]);
check(await hears(door, [1]), "a paired phone keeps its place while strangers come");
crowd[1].send([2]);
check(await hears(door, [2]), "a stranger can talk to the bouncer, also with a wrong pass");
crowd[1].send(new Uint8Array(65 * 1024));
check((await crowd[1].next()).code === 4429, "a stranger sends nothing large");
Array.from({ length: 21 }, () => crowd[2].send([3]));
check((await crowd[2].next()).code === 4429, "a stranger has only a few messages");

const more = [];
for (let count = 0; count < 6; count += 1) more.push(await visit(`phone/${guarded.name}/${mineOnly}`));
check((await paired.next()).code === 4409, "the oldest connection of a phone makes room for its next one");
Array.from({ length: 220 }, (_, index) => more[index % 6].send([4]));
check((await Promise.all(more.map(phone => phone.next()))).some(({ code }) => code === 4429), "all connections of a phone count together");

const gone = await visit(`phone/${guarded.name}/${removed}`);
door.send(await listOf([mineOnly]));
check((await gone.next()).code === 4400, "a removed phone is sent away at once");

const back = await guarded.connect();
await back.next();
const known = await visit(`phone/${guarded.name}/${mineOnly}`);
for (let count = 0; count < 5; count += 1) await visit(`phone/${guarded.name}`);
known.send("ping");
check(await known.next() === "pong", "the passes are still known when the bouncer has connected again");
const unknown = await visit(`phone/${guarded.name}`);
unknown.send(new Uint8Array(65 * 1024));
check((await unknown.next()).code === 4429, "and strangers are still strangers");

const confused = await others.connect();
await confused.next();
confused.send("nonsense");
check((await confused.next()).code === 4429, "a text that is no list of passes ends the connection");

// One that keeps coming, from addresses of the same network, while somebody else is being paired.
const pairing = await visit(`phone/${guarded.name}`, "2001:db8:1::1");
for (let count = 1; count < 7; count += 1) await visit(`phone/${guarded.name}`, `2001:db8:2:0:${count}::1`);
pairing.send("ping");
check(await pairing.next() === "pong", "one network can't send away a phone that is being paired");

// Somebody who doesn't have the key keeps others of the network busy, but not a bouncer from elsewhere.
const slowBouncer = connect(`bouncer/${others.name}`, "2001:db8:1::1");
await slowBouncer.next();
for (let count = 0; count < 6; count += 1) await connect(`bouncer/${others.name}`, "2001:db8:2::1").next();
slowBouncer.send("ping");
check(await slowBouncer.next() === "pong", "one network can't send away a bouncer that is proving its key");

const waiting = await patient.connect();
await waiting.next();
waiting.send(await listOf([]));
const slow = await visit(`phone/${patient.name}`);
const silent = await visit(`phone/${patient.name}`);
silent.send([7]);
const silentNumber = (await waiting.next()).slice(0, 4);
const minute = new Promise(resolve => setTimeout(resolve, 61_000));

const nobody = await makeBouncer();
const ends = await Promise.all(Array.from({ length: 80 }, () => connect(`phone/${nobody.name}`).next()));
check(ends.filter(({ code }) => code === 4404).length === 60 && ends.filter(({ code }) => code === 4429).length === 20,
	"too many connections from one network to the same bouncer are refused, and hear why");

await minute;
slow.send([5]);
silent.send("ping");
await silent.next();
waiting.send([...silentNumber, 6]);
check((await slow.next()).code === 4408 && (await silent.next()).code === 4408, "a stranger has only one minute, also if only the bouncer says something");

for (const connection of [again, back, waiting]) {
	connection.close();
}

console.log(failures ? `${failures} failed` : "all passed");
process.exit(failures ? 1 : 0);
