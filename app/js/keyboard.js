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
/// After an iPhone was turned, the app in the Home Screen of iOS 27 often only hears of the bar above the keyboard, also for the next ones.
/// This is the rest of it on the largest iPhone, on its side and upright.
const uncounted = { lying: 224, upright: 347 };
/// In the Home Screen. Only Safari has `standalone`, and an iPad is larger.
const isIPhone = () => navigator.standalone === true && Math.min(screen.width, screen.height) < 500;
const isWriting = () => document.activeElement?.matches("input, textarea, [contenteditable]") ?? false;

export function followKeyboard() {
	const { documentElement: root } = document;
	const { visualViewport: view } = window;
	/// The height without a keyboard, by the width, as the phone can be turned.
	const heights = new Map();
	let timers = [], wasTurned = false;

	const update = () => {
		const { width, height, offsetTop, scale } = view;

		// The user has made a part of the page larger. After a phone was turned, Safari of iOS 27 also says so when all of it can be seen.
		if (scale > 1.01 && width < root.clientWidth - 1) return;

		// The keyboard leaves the height of the page as it is in some versions of Safari, and not in others and Chrome.
		const full = Math.max(isWriting() && (heights.get(width) ?? (hasFinger.matches && heightOnItsSide(width))) || root.clientHeight, height);
		const counted = isWriting() ? full - height : 0;
		// Older versions leave the page as it is, and count right.
		const isMissing = wasTurned && isIPhone() && root.clientHeight < full && counted > 0 && counted <= smallestKeyboard;
		const visible = isMissing ? height - (width > full ? uncounted.lying : uncounted.upright) : height;
		const hasKeyboard = hasFinger.matches && (isMissing || counted > smallestKeyboard);

		if (!isWriting()) heights.set(width, full);

		// Without a field in use there is no keyboard, whatever Safari says.
		root.style.setProperty("--height", `${isWriting() ? visible : full}px`);
		// Safari also lets the page be dragged where it knows of no keyboard. Following that would move it against the finger.
		root.style.setProperty("--top", `${counted > smallestKeyboard ? offsetTop : 0}px`);
		root.toggleAttribute("data-keyboard", hasKeyboard);
		root.toggleAttribute("data-low", hasKeyboard && visible < smallestPage);
	};
	const updateSoon = () => {
		timers.forEach(clearTimeout);
		timers = looksAgain.map(time => setTimeout(update, time));
	};

	view.addEventListener("resize", update);
	view.addEventListener("scroll", update);
	addEventListener("resize", updateSoon);
	addEventListener("orientationchange", () => {
		wasTurned = true;
		updateSoon();
	});
	// Not at once, as the next field can get the focus.
	addEventListener("focusout", updateSoon);
	update();
}
