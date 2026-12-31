// The web app and the relay on one port, so that the test needs nothing else. The way through the relay is as in relay/relay.js.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { accept } from "./socket.mjs";

const app = new URL("../..", import.meta.url).pathname;
const types = {
	".css": "text/css", ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml",
	".wasm": "application/wasm", ".webmanifest": "application/manifest+json",
};

/// `replaced(path)` can return another content for a file. `connected(wire, pass)` is called for each phone that comes. Those for another
/// bouncer go to what `others` has for its key, as several can be at the same relay.
export async function startServer({ replaced = () => undefined, connected }) {
	const sockets = new Set(), others = new Map();
	const server = createServer(async (request, response) => {
		const path = normalize(new URL(request.url, "http://localhost").pathname);
		// As Cloudflare does it. Browsers don't open a page from an answer that was led there.
		if (path.endsWith("/index.html")) return response.writeHead(307, { Location: path.slice(0, -"index.html".length) }).end();

		const file = path.endsWith("/") ? `${path}index.html` : path;

		try {
			const content = replaced(file) ?? await readFile(join(app, file));

			response.writeHead(200, { "Content-Type": types[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store" }).end(content);
		} catch {
			response.writeHead(404).end();
		}
	});

	server.on("connection", socket => {
		sockets.add(socket);
		socket.on("close", () => sockets.delete(socket));
	});
	server.on("upgrade", (request, socket) => {
		const [key, pass] = new URL(request.url, "http://localhost").pathname.split("/").slice(3);

		(others.get(key) ?? connected)(accept(request, socket), pass);
	});
	// Port 0 is one that is free, far away from those of the servers on this Mac.
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

	const { port } = server.address();

	return {
		others, address: `http://localhost:${port}/`, relay: `ws://localhost:${port}/relay/`,
		close: () => {
			sockets.forEach(socket => socket.destroy());

			return new Promise(resolve => server.close(resolve));
		},
	};
}
