// A long list of lines, of which only those around the place where the user reads are on the page.
//
// The scroller begins at its end (`column-reverse` in the style sheet). So what is added above changes nothing for whoever reads below,
// also while it still moves after a touch. Safari doesn't keep the place by itself otherwise.

import { element } from "./dom.js";
import { failure, waiting } from "./parts.js";

/// How many lines are built at once, and the most that are on the page.
const partLength = 40;
const maximumLength = 160;
/// So close to an end the next part comes, in heights of the page.
const margin = 1.5;
/// Whoever is so close to the end sees the newest lines, in pixels.
const endDistance = 40;

export class Transcript {
	/// The part of the items that is on the page. `end` is `undefined` as long as it follows the newest.
	start;
	end;
	nodes = new Map();
	isLoading = false;
	problem = undefined;
	/// Where the user was when loading has added nothing. It stops there, as it would do the same again without end.
	stalledAt = undefined;

	/// `source` has `items`, `hasOlder` and `loadOlder()`. `keyOf(item)` tells items apart, `stateOf(item, previous)` is what else an item
	/// looks like, and `build(item, previous)` makes its element. `explain(error)` says why no older ones came. `atEnd()` is called when the
	/// newest can be seen.
	constructor({ source, keyOf, stateOf, build, explain, atEnd = () => {}, isFromStart = false }) {
		Object.assign(this, { source, keyOf, stateOf, build, explain, atEnd, isFromStart });
		this.top = element("div", {});
		this.list = element("div", { class: "lines" });
		this.foot = element("div", { class: "foot" });
		this.root = element("main", { class: `transcript ${isFromStart ? "from-start" : ""}`, tabindex: "-1", onscroll: () => this.scrolled() }, element("div", { class: "transcript-content" }, this.top, this.list, this.foot));
		this.begin();
	}

	/// The newest part, or the first one where the user reads from the start.
	begin() {
		this.items = this.source.items;
		this.start = this.isFromStart ? 0 : Math.max(0, this.items.length - partLength);
		this.end = this.isFromStart && this.items.length > partLength ? partLength : undefined;
	}

	get isAtEnd() {
		return this.end === undefined && -this.root.scrollTop < endDistance;
	}

	scrolled() {
		// Only once for each picture on the screen.
		this.frame ??= requestAnimationFrame(() => {
			this.frame = undefined;

			if (this.root.scrollTop !== this.stalledAt) this.stalledAt = undefined;

			this.fill();

			if (this.isAtEnd) this.atEnd();
		});
	}

	scrollToEnd() {
		this.end = undefined;
		this.start = Math.max(0, this.items.length - partLength);
		this.draw();
		this.root.scrollTop = 0;
	}

	/// Shows an item in the middle, and returns its element if it is there.
	showItem(key) {
		const index = this.items.findIndex(item => this.keyOf(item) === key);

		if (index < 0) return undefined;

		if (!this.nodes.has(key)) {
			this.start = Math.max(0, index - partLength / 2);
			this.end = Math.min(this.items.length, index + partLength / 2);
			this.draw();
		}

		const node = this.nodes.get(key).node;

		node.scrollIntoView({ block: "center" });
		this.fill();

		return node;
	}

	/// Takes over what has changed in the source.
	update() {
		if (!this.items.length) {
			this.begin();
			this.draw();
			this.root.scrollTop = this.isFromStart ? -this.root.scrollHeight : 0;
			this.fill();

			return;
		}

		const wasAtEnd = this.isAtEnd;
		const [first, last] = [this.items[this.start], this.items[(this.end ?? this.items.length) - 1]].map(item => item && this.keyOf(item));

		this.items = this.source.items;

		const places = new Map(this.items.map((item, index) => [this.keyOf(item), index]));

		// The same lines stay on the page, wherever they are in the list now.
		this.start = places.get(first) ?? Math.max(0, this.items.length - partLength);

		if (this.end !== undefined) {
			this.end = places.has(last) ? places.get(last) + 1 : undefined;
		}

		if (wasAtEnd) {
			this.end = undefined;
			this.start = Math.max(this.start, this.items.length - maximumLength);
			this.draw();
		} else {
			this.keepPlace(() => this.draw());
		}

		this.fill();
	}

	/// Changes the page without moving what the user reads. Whoever is at the end stays there, also when new lines come with the change.
	keepPlace(change) {
		if (this.isAtEnd) {
			change();

			return;
		}

		const { top, bottom } = this.root.getBoundingClientRect();
		const visible = [...this.nodes].map(([key, { node }]) => ({ key, place: node.getBoundingClientRect() })).filter(({ place }) => place.bottom > top && place.top < bottom).sort((one, other) => one.place.top - other.place.top);

		change();

		// By its key, as one that has changed has another element. The first can also be deleted.
		const anchor = visible.find(({ key }) => this.nodes.has(key));

		if (anchor) {
			const moved = this.nodes.get(anchor.key).node.getBoundingClientRect().top - anchor.place.top;

			// Each change ends a movement on iOS, so only if it is necessary.
			if (Math.abs(moved) > 0.5) {
				this.root.scrollTop += moved;
			}
		}
	}

	draw() {
		const visible = this.items.slice(this.start, this.end);
		const wanted = new Set(visible.map(this.keyOf));
		let previous = this.items[this.start - 1];

		for (const [key, { node }] of this.nodes) {
			if (!wanted.has(key)) {
				node.remove();
				this.nodes.delete(key);
			}
		}

		let next = this.list.firstElementChild;

		for (const item of visible) {
			const key = this.keyOf(item);
			const known = this.nodes.get(key);
			const state = JSON.stringify(this.stateOf(item, previous));
			let node = known?.node;

			if (!known || known.item !== item || known.state !== state) {
				node = this.build(item, previous);
				this.nodes.set(key, { item, state, node });

				if (known) {
					next = next === known.node ? node : next;
					known.node.replaceWith(node);
				}
			}

			if (node === next) {
				next = next.nextElementSibling;
			} else {
				this.list.insertBefore(node, next);
			}

			previous = item;
		}

		this.top.replaceChildren(...this.isLoading ? [waiting()] : this.problem ? [failure(this.explain(this.problem), () => { this.problem = undefined; this.fill(); })] : []);
	}

	/// Builds or loads more where the user comes close to an end, and removes what is far away.
	fill() {
		const { scrollTop, scrollHeight, clientHeight } = this.root;

		// It is not on the page yet.
		if (!clientHeight) return;

		const below = -scrollTop;
		const above = scrollHeight - clientHeight - below;
		const near = clientHeight * margin;

		if (above < near && this.start > 0) {
			this.change(Math.max(0, this.start - partLength), this.length > maximumLength && below > near * 2 ? this.last - partLength : this.end);
		} else if (above < near && this.source.hasOlder && !this.isLoading && !this.problem && this.stalledAt === undefined) {
			this.loadOlder();
		} else if (below < near && this.end !== undefined) {
			const end = this.end + partLength;

			this.change(this.length > maximumLength && above > near * 2 ? this.start + partLength : this.start, end < this.items.length ? end : undefined);
		}
	}

	get last() {
		return this.end ?? this.items.length;
	}

	get length() {
		return this.last - this.start;
	}

	change(start, end) {
		this.keepPlace(() => {
			[this.start, this.end] = [start, end];
			this.draw();
		});
		this.fill();
	}

	async loadOlder() {
		this.isLoading = true;
		this.keepPlace(() => this.draw());

		try {
			await this.source.loadOlder();
		} catch (error) {
			this.problem = error;
		}

		this.isLoading = false;

		const [first] = this.items;
		const { items } = this.source;
		const added = first ? items.findIndex(item => this.keyOf(item) === this.keyOf(first)) : items.length;

		this.keepPlace(() => {
			this.items = items;

			// Those that were on the page have another place now, and the next ones are built.
			if (added > 0) {
				this.start = first ? Math.max(0, this.start + added - partLength) : Math.max(0, items.length - partLength);
				this.end = first && this.end !== undefined ? this.end + added : undefined;
			}

			this.draw();
		});

		const hasStalled = first ? items.length > 0 && this.keyOf(items[0]) === this.keyOf(first) : !items.length;

		this.stalledAt = hasStalled ? this.root.scrollTop : undefined;
		this.fill();
	}
}
