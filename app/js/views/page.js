import { element } from "./dom.js";

/// What the pages that scroll as a whole have in common: a header, room for the banner, and the content.
export class Page {
	/// `title` is the large one, if there is any.
	constructor(app, title) {
		this.app = app;
		this.header = element("div", {});
		this.banner = element("div", {});
		this.content = element("main", { class: "scroller", tabindex: "-1" });
		this.root = element("div", { class: "page" }, element("div", { class: "column" }, this.header, this.banner, title, this.content));
	}
}

/// The same with a list, and something below it.
export class ListPage extends Page {
	constructor(app, title) {
		super(app, title);
		this.rows = element("div", { class: "rows" });
		this.foot = element("div", {});
		this.content.append(this.rows, this.foot);
	}
}
