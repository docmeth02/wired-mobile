// The formatting of Wired 1.2 without a browser. Places in the attribute count bytes in UTF-8.

import assert from "node:assert/strict";
import test from "node:test";
import { findLinks, hostOf, readStyle, toAddress, writeStyle } from "../js/data/style.js";

test("reads ranges, and skips what is wrong", () => {
	assert.deepEqual(readStyle("Read this now", "bold:5,4 italic:10,3").map(({ kind, start, end }) => [kind, start, end]), [["bold", 5, 9], ["italic", 10, 13]]);
	assert.deepEqual(readStyle("Read", "bold:0,40 blink:0,2 color:0,2:url(x) link:0,4:javascript:alert(1)"), []);
	assert.deepEqual(readStyle("Read", undefined), []);
});

test("never cuts a character", () => {
	const family = "👨‍👩‍👧";
	const [range] = readStyle(`a${family}b`, "bold:1,4");

	assert.equal(`a${family}b`.slice(range.start, range.end), family);
});

test("blocks cover whole lines", () => {
	assert.deepEqual(readStyle("one\ntwo", "quote:0,2"), []);
	assert.equal(readStyle("one\ntwo", "quote:0,3")[0].kind, "quote");
});

test("only takes addresses that Wired allows", () => {
	assert.deepEqual(["javascript:alert(1)", "https://user@example.org/", "https://example.org", "wired://example.org/%zz", "data:text/html,x", "file:///etc/passwd"].map(hostOf), [undefined, undefined, "example.org", undefined, undefined, undefined]);
	assert.equal(toAddress("example.org/a b"), "https://example.org/a%20b");
	assert.equal(toAddress("mailto:x@example.org"), undefined);
});

test("finds addresses in a text", () => {
	assert.deepEqual(findLinks("see (https://a.example/c). javascript://x", []).map(({ argument }) => argument), ["https://a.example/c"]);
});

test("writes what it reads", () => {
	const text = "ä 👍 bold";
	const style = writeStyle(text, [{ kind: "bold", start: text.indexOf("bold"), end: text.length }]);

	assert.equal(style, "bold:8,4");
	assert.equal(text.slice(readStyle(text, style)[0].start), "bold");
});
