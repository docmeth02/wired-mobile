// Keeps the app as high as what can be seen. Safari puts its keyboard over the page and only moves it, so the field would be somewhere.

/// Bars of the browser come and go as well, but none is as high as a keyboard.
const smallestKeyboard = 120;
/// Below this, there is only room for the field and a few lines, as on a phone that lies on its side.
const smallestPage = 260;
/// In milliseconds. After the phone was turned, Safari of iOS 16 says the old height first, and nothing when it has the new one.
const looksAgain = [100, 400, 1000];
const hasFinger = matchMedia("(pointer: coarse)");
/// How high the page is about without a keyboard, for a phone that was laid on its side while the user writes. Upright, a window as wide as
/// the screen can still be only a part of it.
const heightOnItsSide = width => Math.abs(Math.max(screen.width, screen.height) - width) < 1 ? Math.min(screen.width, screen.height) : undefined;
const isWriting = () => document.activeElement?.matches("input, textarea, [contenteditable]") ?? false;

export function followKeyboard() {
	const { documentElement: root } = document;
	const { visualViewport: view } = window;
	/// The height without a keyboard, by the width, as the phone can be turned.
	const heights = new Map();
	let timers = [];

	const update = () => {
		const { width, height, offsetTop, scale } = view;

		// The user has made a part of the page larger. After a phone was turned, Safari of iOS 27 also says so when all of it can be seen.
		if (scale > 1.01 && width < root.clientWidth - 1) return;

		// The keyboard leaves the height of the page as it is in some versions of Safari, and not in others and Chrome.
		const full = Math.max(isWriting() && (heights.get(width) ?? (hasFinger.matches && heightOnItsSide(width))) || root.clientHeight, height);
		const hidden = isWriting() ? full - height : 0;
		const hasKeyboard = hasFinger.matches && hidden > smallestKeyboard;

		if (!isWriting()) heights.set(width, full);

		// Without a field in use there is no keyboard, whatever Safari says.
		root.style.setProperty("--height", `${isWriting() ? height : full}px`);
		// Safari of iOS 16 lets the page be dragged after the keyboard is gone. Following that would move it against the finger.
		root.style.setProperty("--top", `${hidden ? offsetTop : 0}px`);
		root.toggleAttribute("data-keyboard", hasKeyboard);
		root.toggleAttribute("data-low", hasKeyboard && height < smallestPage);
	};
	const updateSoon = () => {
		timers.forEach(clearTimeout);
		timers = looksAgain.map(time => setTimeout(update, time));
	};

	view.addEventListener("resize", update);
	view.addEventListener("scroll", update);
	addEventListener("resize", updateSoon);
	addEventListener("orientationchange", updateSoon);
	// Not at once, as the next field can get the focus.
	addEventListener("focusout", updateSoon);
	update();
}
