// Builds elements. Texts are always text nodes, so nothing that somebody has written can become a part of the page.

const svg = "http://www.w3.org/2000/svg";
const symbols = new URL("../../symbols.svg", import.meta.url).href;

/// `properties` are attributes, functions for events such as `onclick`, and `style` with values of CSS. `undefined` and `false` leave one
/// out. Children are elements, texts, or nothing.
export function element(name, properties = {}, ...children) {
	const result = document.createElement(name);

	for (const [key, value] of Object.entries(properties)) {
		if (value === undefined || value === false) continue;

		if (typeof value === "function") {
			result.addEventListener(key.slice(2), value);
		} else if (key === "style") {
			Object.entries(value).forEach(([property, text]) => result.style.setProperty(property, text));
		} else {
			result.setAttribute(key, value === true ? "" : value);
		}
	}

	result.append(...children.flat().filter(child => child !== undefined && child !== null && child !== false));

	return result;
}

/// One of `symbols.svg`. It says nothing to a screen reader, so whatever it is in needs a name.
export function symbol(name, look = "") {
	const [image, use] = [document.createElementNS(svg, "svg"), document.createElementNS(svg, "use")];

	image.setAttribute("class", `symbol ${look}`);
	image.setAttribute("aria-hidden", "true");
	use.setAttribute("href", `${symbols}#${name}`);
	image.append(use);

	return image;
}

/// A button that only shows a symbol.
export const symbolButton = (name, label, onclick, properties = {}) => element("button", { class: "symbol-button", type: "button", "aria-label": label, onclick, ...properties }, symbol(name));

const states = new WeakMap();

/// Fills an element, but only if what it shows has changed. So the focus stays, and a touch that has begun. Returns whether it was filled.
export function show(host, state, build) {
	const text = JSON.stringify(state);

	if (states.get(host) === text) return false;

	host.replaceChildren(...[build()].flat().filter(Boolean));
	states.set(host, text);

	return true;
}

/// The same for a list: each item has a `key`, and only the elements of those that have changed are built anew.
export function showList(host, items, build) {
	const wanted = new Set(items.map(({ key }) => key));

	[...host.children].filter(child => !wanted.has(states.get(child)?.key)).forEach(child => child.remove());

	const known = new Map([...host.children].map(child => [states.get(child).key, child]));
	let next = host.firstElementChild;

	for (const item of items) {
		const text = JSON.stringify(item);
		let child = known.get(item.key);

		if (states.get(child)?.text !== text) {
			const built = build(item);

			states.set(built, { key: item.key, text });

			if (child) {
				if (child === next) {
					next = built;
				}

				child.replaceWith(built);
			}

			child = built;
		}

		if (child === next) {
			next = next.nextElementSibling;
		} else {
			host.insertBefore(child, next);
		}
	}
}
