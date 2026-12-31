// Puts together what is uploaded, in files/: the app as it was released, without what only belongs to the work on it, and the part for iroh.

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, rmSync } from "node:fs";
import { join, relative } from "node:path";

const here = import.meta.dirname;
const app = join(here, "../app"), files = join(here, "files");
/// The app finds it beside itself. It is copied with it, and built from iroh/.
const iroh = join(app, "iroh");
const others = ["tests", "release.mjs"];

// Phones only load a new version if its list of files is right.
execFileSync(process.execPath, [join(app, "release.mjs"), "--check"], { stdio: "inherit" });

if (!existsSync(iroh)) throw new Error("The part for iroh is missing. Build it first, see web/iroh/README.md.");

rmSync(files, { recursive: true, force: true });
cpSync(app, files, { recursive: true, filter: source => !others.includes(relative(app, source).split("/")[0]) && !source.endsWith(".DS_Store") });
