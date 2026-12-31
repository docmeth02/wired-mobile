// The formatting of Wired 1.2: the attribute "style" beside a plain text. See section 6 of docs/protocol/rfc4.txt in `wired`.

const inline = ["bold", "italic", "strike", "code", "color", "link"];
const blocks = ["quote", "item", "number", "pre"];
export const colors = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"].flatMap(color => [color, `bright-${color}`]);
/// Nobody writes that much by hand, and each one costs time.
const maximumRanges = 1000;
const maximumAddress = 2048;
const maximumHost = 253;
const address = /^(https?|wired):\/\/([\w.-]+|\[[\da-fA-F:.]+\])(:\d{0,5})?([/?#](?:[\w.~:/?#[\]@!$&'()*+,;=-]|%[\da-fA-F]{2})*)?$/;
/// What looks like an address in a plain text.
const found = /\b(?:https?|wired):\/\/[^\s<>"“”„«»]+/gi;
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/// The host of an address, or `undefined` for what Wired doesn't allow, such as "javascript:" or a user name before the host.
export function hostOf(text) {
	const [, , host] = text.length <= maximumAddress && address.exec(text) || [];

	return host && host.length <= maximumHost ? host.toLowerCase() : undefined;
}

/// What the user has typed as an address, for example without a scheme or with other characters. `undefined` if it can't be one.
export function toAddress(typed) {
	try {
		const { href } = new URL(/^[a-z]+:\/\//i.test(typed.trim()) ? typed.trim() : `https://${typed.trim()}`);

		return hostOf(href) && href;
	} catch {
		return undefined;
	}
}

// MARK: Reading

/// What can be applied to the text, sorted by the start: `kind`, `argument`, and `start` and `end` as places in the string.
export function readStyle(text, style) {
	const ranges = [];

	for (const part of (style ?? "").split(" ").slice(0, maximumRanges)) {
		const [, kind, start, length, argument] = /^([a-z]+):(\d{1,7}),(\d{1,7})(?::(.+))?$/.exec(part) ?? [];

		if (kind && isArgument(kind, argument) && Number(length)) {
			ranges.push({ kind, argument, start: Number(start), end: Number(start) + Number(length) });
		}
	}

	if (!ranges.length) return [];

	const places = placesOf(text, ranges);
	const result = [];

	for (const range of ranges) {
		const [start, end] = [places.get(range.start), places.get(range.end)];

		if (start === undefined || end === undefined) continue;

		const whole = { ...range, start: wholeCharacter(text, start).start, end: wholeCharacter(text, end).end };

		if (!blocks.includes(whole.kind) || coversLines(text, whole)) {
			result.push(whole);
		}
	}

	result.sort((one, other) => one.start - other.start);

	return withoutOverlaps(result);
}

function isArgument(kind, argument) {
	switch (kind) {
	case "color": return colors.includes(argument);
	case "link": return hostOf(argument ?? "") !== undefined;
	case "item":
	case "number": return argument === undefined || /^[1-4]$/.test(argument);
	default: return argument === undefined && (inline.includes(kind) || blocks.includes(kind));
	}
}

/// The places in the string for bytes in UTF-8. Those within a character are missing.
function placesOf(text, ranges) {
	const wanted = new Set(ranges.flatMap(({ start, end }) => [start, end]));
	const places = new Map([[0, 0]]);
	let [bytes, place] = [0, 0];

	for (const character of text) {
		const code = character.codePointAt(0);

		bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
		place += character.length;

		if (wanted.has(bytes)) {
			places.set(bytes, place);
		}
	}

	return places;
}

/// An emoji can consist of several characters, and is never cut.
function wholeCharacter(text, place) {
	const { index, segment } = segmenter.segment(text).containing(place) ?? { index: place, segment: "" };

	return index === place ? { start: place, end: place } : { start: index, end: index + segment.length };
}

const coversLines = (text, { start, end }) => (start === 0 || text[start - 1] === "\n") && (end === text.length || text[end] === "\n");

/// Of two that must not overlap, the later one is left out.
function withoutOverlaps(ranges) {
	const kept = [];
	/// Only those that reach further than the start of the next one can be in the way.
	let open = [];

	for (const range of ranges) {
		open = open.filter(({ end }) => end > range.start);

		if (!open.some(other => excludes(other, range))) {
			kept.push(range);
			open.push(range);
		}
	}

	return kept;
}

function excludes(one, other) {
	const slot = ({ kind }) => kind === "number" ? "item" : kind;

	if (slot(one) === slot(other) || one.kind === "pre" || other.kind === "pre") return true;

	const [first, second] = [inline.includes(one.kind), inline.includes(other.kind)];

	if (first && second) {
		return (one.kind === "code" || other.kind === "code") && one.kind !== "link" && other.kind !== "link";
	}

	// A quotation and an item can be within each other, but not cover a part.
	return !first && !second && !(one.start <= other.start && one.end >= other.end || other.start <= one.start && other.end >= one.end);
}

/// Addresses in the plain text, as links. Those in a link or in code stay as they are.
export function findLinks(text, ranges) {
	const taken = ranges.filter(({ kind }) => ["link", "code", "pre"].includes(kind));
	const links = [];

	for (const { index, 0: match } of text.matchAll(found)) {
		// What ends the sentence doesn't belong to it, nor does a bracket that was opened before.
		const written = match.replace(/[.,;:!?'’]+$/, "").replace(/^([^(]*)\)+$/, "$1");
		const argument = toAddress(written);
		const [start, end] = [index, index + written.length];

		if (argument && !taken.some(other => other.start < end && other.end > start)) {
			links.push({ kind: "link", argument, start, end });
		}
	}

	return links;
}

// MARK: Writing

/// The attribute for a text. `ranges` are as `readStyle` returns them, in any order.
export function writeStyle(text, ranges) {
	const encoder = new TextEncoder();
	const count = place => encoder.encode(text.slice(0, place)).length;

	return ranges.filter(({ start, end }) => end > start).sort((one, other) => one.start - other.start)
		.map(({ kind, argument, start, end }) => `${kind}:${count(start)},${count(end) - count(start)}${argument === undefined ? "" : `:${argument}`}`).join(" ");
}

/// The same formatting for a part of the text.
export function cut(ranges, start, end) {
	return ranges.map(range => ({ ...range, start: Math.max(range.start, start) - start, end: Math.min(range.end, end) - start }))
		.filter(range => range.end > range.start);
}
