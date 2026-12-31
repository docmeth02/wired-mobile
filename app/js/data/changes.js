// Tells the pages what has changed, at most once for each picture on the screen.

const watchers = new Set();
let changed = new Set();
let isPlanned = false;

/// `topic` is a word such as "servers". Those who watch get all that came together.
export function announce(...topics) {
	topics.forEach(topic => changed.add(topic));

	if (!isPlanned) {
		isPlanned = true;
		requestAnimationFrame(tell);
	}
}

function tell() {
	const topics = changed;

	changed = new Set();
	isPlanned = false;
	[...watchers].forEach(watcher => watcher(topics));
}

/// Returns a function that ends it.
export function watch(watcher) {
	watchers.add(watcher);

	return () => watchers.delete(watcher);
}
