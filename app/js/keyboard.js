// Keeps the app as high as what can be seen. Safari puts its keyboard over the page and only moves it, so the field would be somewhere.

/// Bars of the browser come and go as well, but none is as high as a keyboard.
const smallestKeyboard = 120;
const hasFinger = matchMedia("(pointer: coarse)");

export function followKeyboard() {
	const { documentElement: root } = document;
	const { visualViewport: view } = window;
	/// The height without a keyboard, by the width, as the phone can be turned.
	const heights = new Map();

	const update = () => {
		const { width, height, offsetTop, scale } = view;

		// The user has made a part of the page larger.
		if (scale > 1.01) return;

		const highest = Math.max(heights.get(width) ?? 0, height);

		heights.set(width, highest);
		root.style.setProperty("--height", `${height}px`);
		root.style.setProperty("--top", `${offsetTop}px`);
		root.toggleAttribute("data-keyboard", hasFinger.matches && highest - height > smallestKeyboard);
	};

	view.addEventListener("resize", update);
	view.addEventListener("scroll", update);
	update();
}
