// Writes files.js, the list of all files of the app with their hashes, and the version into sw.js. The worker loads a new version when they
// have changed, so this runs before each release: node release.mjs. With "--check", it only says whether they are up to date.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const app = import.meta.dirname;
/// What only belongs to the work on the app, and what the browser gets itself.
const others = ["tests", "iroh", "release.mjs", "files.js", "sw.js"];

const files = readdirSync(app, { recursive: true, withFileTypes: true })
	.filter(entry => entry.isFile() && !entry.name.startsWith("."))
	.map(entry => relative(app, join(entry.parentPath, entry.name)))
	.filter(path => !others.includes(path.split("/")[0])).sort();
const hash = content => createHash("sha256").update(content).digest("base64");
const list = Object.fromEntries(files.map(path => [path, hash(readFileSync(join(app, path)))]));
const [, ...worker] = readFileSync(join(app, "sw.js"), "utf8").split("\n");
// The worker itself is a part of the version.
const version = hash(JSON.stringify(list) + worker.join("\n")).slice(0, 12);
const results = {
	"files.js": `// Made by release.mjs. Not to be changed by hand.\n\nexport const version = "${version}";\nexport const files = ${JSON.stringify(list, undefined, "\t")};\n`,
	// Not every browser is known to look into what a worker imports when it looks for a new one, so the worker itself changes as well.
	"sw.js": [`// Version ${version}, written by release.mjs.`, ...worker].join("\n"),
};
const old = Object.entries(results).filter(([path, content]) => !existsSync(join(app, path)) || readFileSync(join(app, path), "utf8") !== content);

if (process.argv.includes("--check")) {
	console.log(old.length ? "The version is out of date. Run: node release.mjs" : "The version is up to date.");
	process.exitCode = old.length ? 1 : 0;
} else {
	old.forEach(([path, content]) => writeFileSync(join(app, path), content));
	console.log(`Version ${version}, ${files.length} files.`);
}
