// A push service for the tests, for one phone: it opens and checks each push as the service and the phone would. It writes the
// subscription first, and then what has come. Its certificate and key are the arguments.

import { createServer } from "node:https";
import { readFileSync } from "node:fs";

const [certificate, key] = process.argv.slice(2).map(file => readFileSync(file));
const { subtle } = crypto;
const tell = value => process.stdout.write(`${JSON.stringify(value)}\n`);
const base64URL = data => Buffer.from(data).toString("base64url");
const bytes = text => new TextEncoder().encode(text);
const join = (...parts) => Buffer.concat(parts.map(part => Buffer.from(part)));

const receiver = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
const receiverKey = await subtle.exportKey("raw", receiver.publicKey);
const auth = crypto.getRandomValues(new Uint8Array(16));
const sender = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
const senderKey = base64URL(await subtle.exportKey("raw", sender.publicKey));
/// What the next pushes are answered with, and then always 201. After a 200, more comes without an end, until the other side goes.
const statuses = [];

async function derive(material, salt, info, count) {
	const key = await subtle.importKey("raw", material, "HKDF", false, ["deriveBits"]);

	return subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, count * 8);
}

/// RFC 8291 with one record, from the side of the phone.
async function open(body) {
	const salt = body.subarray(0, 16), length = body[20], other = body.subarray(21, 21 + length);
	const secret = await subtle.deriveBits({ name: "ECDH", public: await subtle.importKey("raw", other, { name: "ECDH", namedCurve: "P-256" }, false, []) }, receiver.privateKey, 256);
	const input = await derive(secret, auth, join(bytes("WebPush: info\0"), receiverKey, other), 32);
	const key = await subtle.importKey("raw", await derive(input, salt, bytes("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["decrypt"]);
	const nonce = await derive(input, salt, bytes("Content-Encoding: nonce\0"), 12);
	const opened = Buffer.from(await subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, body.subarray(21 + length)));

	if (opened.at(-1) !== 2) throw new Error("The end of the record is missing.");

	return JSON.parse(opened.subarray(0, -1));
}

/// RFC 8292.
async function check(authorization, address) {
	const [, token, given] = /^vapid t=([^,]+), k=(.+)$/.exec(authorization);
	const [header, claims, signature] = token.split(".");
	const key = await subtle.importKey("raw", Buffer.from(given, "base64url"), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
	const { aud, exp, sub } = JSON.parse(Buffer.from(claims, "base64url"));
	const hours = (exp - Date.now() / 1000) / 3600;

	if (given !== senderKey) throw new Error("The key of the sender is another one.");
	if (!await subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, Buffer.from(signature, "base64url"), bytes(`${header}.${claims}`))) throw new Error("The signature is wrong.");
	if (aud !== address || hours <= 0 || hours > 24 || !/^(https:|mailto:)/.test(sub)) throw new Error(`The claims are wrong: ${JSON.stringify({ aud, hours, sub })}`);
}

async function writeForEver(response) {
	const part = Buffer.alloc(1024 * 1024);
	let count = 0;

	while (!response.destroyed) {
		response.write(part);
		count += 1;
		await new Promise(resolve => {
			response.once("drain", resolve);
			response.once("close", resolve);
		});
	}

	tell({ gone: count });
}

const server = createServer({ cert: certificate, key }, async (request, response) => {
	const parts = [];

	for await (const part of request) parts.push(part);

	try {
		await check(request.headers.authorization, address);
		tell({ push: await open(Buffer.concat(parts)), ttl: request.headers.ttl, encoding: request.headers["content-encoding"] });

		const status = statuses.shift() ?? 201;

		response.writeHead(status);

		if (status === 200) await writeForEver(response); else response.end();
	} catch (error) {
		tell({ wrong: error.message });
		response.writeHead(400).end();
	}
});

await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

const address = `https://localhost:${server.address().port}`;
const { d } = await subtle.exportKey("jwk", sender.privateKey);

tell({ subscription: { endpoint: `${address}/secret-address`, p256dh: base64URL(receiverKey), auth: base64URL(auth) }, key: d });
process.stdin.on("data", data => statuses.push(...String(data).trim().split(/\s+/).map(Number)));
process.stdin.on("end", () => process.exit());
