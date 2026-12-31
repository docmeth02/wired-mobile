import { openIrohWire } from "./iroh-way.js";
import { openRelayWire } from "./relay-way.js";
import { openWebRTCWire } from "./webrtc-way.js";

/// The ways to a bouncer, the best one first. iroh is large and slow, and the relay is there within a second if it can be reached at
/// all, so it gets a start.
export const ways = [
	{ name: "direct", open: openWebRTCWire },
	{ name: "detour", open: openRelayWire },
	{ name: "slowDetour", open: openIrohWire, delay: 3_000 },
];
