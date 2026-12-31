// Shows a text with its formatting.

import { texts } from "../texts.js";
import { cut, findLinks, hostOf, readStyle } from "../data/style.js";
import { element } from "./dom.js";
import { askAboutLink } from "./links.js";

/// Longer texts are cut until somebody wants to see the rest, as a single one could fill the chat for minutes.
const maximumLength = 2_000;
const maximumLines = 30;

const tags = { bold: "b", italic: "i", strike: "s", code: "code" };

export function styled({ text = "", style }) {
	const end = endOfPart(text);
	const ranges = readStyle(text, style);

	if (end === text.length) return element("div", { class: "text", dir: "auto" }, build(text, ranges));

	const host = element("div", { class: "text", dir: "auto" }, build(text.slice(0, end), cut(ranges, 0, end)), element("button", {
		class: "text-button", type: "button",
		onclick: () => host.replaceChildren(...build(text, ranges)),
	}, texts.showWholeText));

	return host;
}

function endOfPart(text) {
	const lines = text.split("\n", maximumLines + 1);
	const end = lines.length > maximumLines ? lines.slice(0, maximumLines).join("\n").length : text.length;

	// Not for a few letters more.
	return Math.min(end, text.length > maximumLength * 1.2 ? maximumLength : end);
}

/// One line with the formatting of characters only, for example for a topic.
export const styledLine = ({ text = "", style }) => build(text, readStyle(text, style).filter(({ kind }) => tags[kind] || kind === "color"));

function build(text, ranges) {
	const all = [...ranges, ...findLinks(text, ranges)];
	const blocks = all.filter(({ kind }) => ["quote", "item", "number", "pre"].includes(kind));
	const characters = all.filter(range => !blocks.includes(range));

	if (!blocks.length) return buildCharacters(text, 0, text.length, characters);

	numberItems(text, blocks);

	return buildBlocks(text, linesOf(text), blocks, characters, 0);
}

function linesOf(text) {
	let start = 0;

	return text.split("\n").map(line => {
		const result = { start, end: start + line.length };

		start = result.end + 1;

		return result;
	});
}

/// Each number follows on the last one of the same depth, see section 6.3.
function numberItems(text, blocks) {
	const items = blocks.filter(({ kind }) => kind === "item" || kind === "number");
	const last = [];

	for (const line of linesOf(text)) {
		const item = items.find(({ start, end }) => start <= line.start && end >= line.end);

		if (!item) {
			last.length = 0;
		} else if (item.start === line.start) {
			const depth = Number(item.argument ?? 1);

			last.length = Math.min(last.length, depth + 1);
			last[depth] = item.kind === "number" ? (last[depth] ?? 0) + 1 : 0;
			item.count = last[depth];
		}
	}
}

/// Lines that belong to the same block come into one element, which can have others within it.
function buildBlocks(text, lines, blocks, characters, level) {
	const result = [];

	for (let index = 0; index < lines.length;) {
		const block = blockOf(lines[index], blocks, level);
		let next = index + 1;

		while (next < lines.length && blockOf(lines[next], blocks, level) === block) {
			next += 1;
		}

		const part = lines.slice(index, next);

		if (block) {
			result.push(buildBlock(block, buildBlocks(text, part, blocks, characters, level + 1)));
		} else {
			result.push(element("div", {}, buildCharacters(text, part[0].start, part.at(-1).end, characters)));
		}

		index = next;
	}

	return result;
}

/// The blocks of a line from the outside to the inside.
function blockOf(line, blocks, level) {
	return blocks.filter(({ start, end }) => start <= line.start && end >= line.end)
		.sort((one, other) => (other.end - other.start) - (one.end - one.start))[level];
}

function buildBlock({ kind, argument, count }, content) {
	switch (kind) {
	case "quote": return element("blockquote", {}, content);
	case "pre": return element("pre", {}, content);
	default: return element("div", { class: "item", style: { "--depth": argument ?? "1" } }, element("span", { class: "bullet" }, kind === "number" ? `${count}.` : "•"), element("div", {}, content));
	}
}

function buildCharacters(text, start, end, ranges) {
	const own = ranges.filter(range => range.start < end && range.end > start);
	const places = [...new Set([start, end, ...own.flatMap(range => [Math.max(range.start, start), Math.min(range.end, end)])])].sort((one, other) => one - other);
	const result = [];
	let link;

	for (let index = 0; index + 1 < places.length; index += 1) {
		const [from, to] = [places[index], places[index + 1]];
		const here = own.filter(range => range.start <= from && range.end >= to);
		const address = here.find(({ kind }) => kind === "link");
		let piece = text.slice(from, to);

		for (const { kind, argument } of here) {
			if (tags[kind]) {
				piece = element(tags[kind], {}, piece);
			} else if (kind === "color") {
				piece = element("span", { class: "colored", "data-color": argument }, piece);
			}
		}

		if (!address) {
			result.push(piece);
		} else if (link?.address === address) {
			link.anchor.append(piece);
		} else {
			link = { address, anchor: buildLink(address.argument, text.slice(address.start, address.end)) };
			link.anchor.append(piece);
			result.push(link.anchor);
		}
	}

	return result;
}

/// The text says nothing about where a link leads. So it is only opened at once if the text has the same host.
function buildLink(address, text) {
	const isPlain = !address.startsWith("wired:") && hostOf(text) === hostOf(address);

	return element("a", {
		href: address, target: "_blank", rel: "noopener noreferrer", title: address,
		onclick: event => {
			if (!isPlain) {
				event.preventDefault();
				askAboutLink(address);
			}
		},
	});
}
