// A phone for the tests: the connection of the app as it is, driven by lines of JSON. Each has a `task` and gets an `answer` or an
// `error` with the same `number`. What happens comes in between.

import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { createInterface } from "node:readline";
import { cut, openChannel } from "./browser.mjs";

const { APP } = process.env;
const { call, parseCode } = await import(`${APP}/js/link/bouncer.js`);
const { Session } = await import(`${APP}/js/link/session.js`);
const { ways } = await import(`${APP}/js/link/ways.js`);

const tell = value => process.stdout.write(`${JSON.stringify(value)}\n`);
/// The output is only for what the test reads.
console.info = console.warn = console.log = (...all) => process.stderr.write(`${all.join(" ")}\n`);

let bouncer, session, passkey;

const tasks = {
	async pair({ link, name, attempt }) {
		const { secret, version, ...code } = parseCode(link);

		bouncer = { ...code, ...await call(code, "pair", { secret, name, attempt }) };

		return bouncer;
	},
	/// As after a new start of the app: `have` is what it has stored.
	connect({ bouncer: known, have = {}, only, savesData = false }) {
		bouncer = known;
		session = new Session(bouncer, ways.filter(({ name }) => only.includes(name)), have, {
			welcomed: message => tell({ welcome: message }),
			outdated: versions => tell({ outdated: versions }),
			snapshot: (body, { epoch, number }) => tell({ snapshot: body, epoch, at: number }),
			event: (body, { epoch, number }) => tell({ event: body, epoch, at: number }),
			admin: body => tell({ admin: body }),
			rejected: () => tell({ rejected: true }),
			changed: () => tell({ way: session?.state ?? "connecting" }),
			savesData: () => savesData,
		});
	},
	learn({ bouncer: known }) {
		bouncer = known;
		session.learn(bouncer);
	},
	call: ({ kind, content, as = bouncer }) => call(as, kind, content),
	ask: ({ body, id }) => session.ask(body, { id, maySend: () => true }),
	/// Without waiting for an answer, on the way in use.
	say: ({ message }) => session.used.send(message),
	/// What only somebody who doesn't keep to the protocol does.
	raw: ({ text }) => session.used.wire.send(Buffer.from(text, "base64")),
	/// Whether the bouncer leaves one more channel open.
	openChannel: async ({ name }) => ({ isOpen: await openChannel(name) }),
	/// As a phone makes one for the page.
	makePasskey() {
		passkey = generateKeyPairSync("ec", { namedCurve: "P-256" });

		return { id: "AQID", publicKey: passkey.publicKey.export({ type: "spki", format: "der" }).toString("base64url") };
	},
	/// What a phone answers when its user has shown Face ID on the page at `origin`.
	usePasskey({ challenge, origin }) {
		const hash = data => createHash("sha256").update(data).digest();
		const clientData = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin, crossOrigin: false }));
		const authenticatorData = Buffer.concat([hash(new URL(origin).hostname), Buffer.from([0b101, 0, 0, 0, 0])]);
		const signature = sign("sha256", Buffer.concat([authenticatorData, hash(clientData)]), passkey.privateKey);
		const [client, authenticator, signed] = [clientData, authenticatorData, signature].map(data => data.toString("base64url"));

		return { passkey: { id: "AQID", clientData: client, authenticatorData: authenticator, signature: signed } };
	},
	cut,
	close: () => session.close(),
};

for await (const line of createInterface({ input: process.stdin })) {
	const { number, task, ...content } = JSON.parse(line);

	Promise.resolve().then(() => tasks[task](content)).then(
		answer => tell({ number, answer: answer ?? {} }),
		({ message, code, reason, ...more }) => tell({ number, error: { text: message, code: code ?? reason, ...more } }),
	);
}

process.exit();
