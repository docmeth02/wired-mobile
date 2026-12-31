// Keeps the app as high as what can be seen. Safari puts its keyboard over the page and only moves it, so the field would be somewhere.

/// Bars of the browser come and go as well, but none is as high as a keyboard.
const smallestKeyboard = 120;
const hasFinger = matchMedia("(pointer: coarse)");
const isWriting = () => document.activeElement?.matches("input, textarea, [contenteditable]") ?? false;

export function followKeyboard() {
	const { documentElement: root } = document;
	const { visualViewport: view } = window;
	/// The height without a keyboard, by the width, as the phone can be turned.
	const heights = new Map();

	const update = () => {
		const { width, height, offsetTop, scale } = view;

		// The user has made a part of the page larger.
		if (scale > 1.01) return;

		const known = heights.get(width);
		const highest = Math.max(known ?? 0, height);
		const hidden = highest - height;

		// Turned while writing, the height is the one with a keyboard.
		if (known || !isWriting()) heights.set(width, highest);

		root.style.setProperty("--height", `${height}px`);
		// Safari of iOS 16 lets the page be dragged after the keyboard is gone. Following that would move it against the finger.
		root.style.setProperty("--top", `${isWriting() && (hidden || !known) ? offsetTop : 0}px`);
		root.toggleAttribute("data-keyboard", hasFinger.matches && hidden > smallestKeyboard);
	};

	view.addEventListener("resize", update);
	view.addEventListener("scroll", update);
	update();
}
