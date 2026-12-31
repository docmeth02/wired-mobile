// How large the parts of pictures are, so that each needs about a second. With larger ones, everything else would wait behind them.

/// The largest of docs/phone.md.
const maximumSize = 192 * 1024;
const minimumSize = 8 * 1024;
/// As long as nothing is known. A slow way takes it in about a second.
const firstSize = 32 * 1024;
const wantedTime = 1_000;

/// One for each direction.
export class Pace {
	/// By the name of the way.
	sizes = new Map();

	sizeOn(way) {
		return this.sizes.get(way) ?? firstSize;
	}

	/// `size` bytes took `time` milliseconds, with everything that was on its way at the same moment.
	note(way, size, time) {
		const fitting = Math.min(maximumSize, Math.max(minimumSize, Math.round(size * wantedTime / Math.max(time, 1))));

		// A small rest that was quick doesn't say that more would have been slow.
		if (time > wantedTime || fitting > this.sizeOn(way)) this.sizes.set(way, fitting);
	}
}
