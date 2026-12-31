// A lasting connection to the bouncer over several ways at once. What arrives and what is asked belongs to it, not to a way.

import { Line } from "./line.js";
import { WayMissing } from "./way-missing.js";

const lookInterval = 1_000;
/// How often a way is asked whether it still answers. Each question costs the relay something, so those that only wait are asked less.
const pingInterval = 2_000;
const waitingPingInterval = 15_000;
/// For the way in use when the user wants to save data and nobody waits for an answer. Asking is most of what an open app needs.
const sparingPingInterval = 10_000;
/// So long a way may give no answer.
const maximumSilence = 3_500;
/// The same after the app has come back, as somebody is waiting then.
const silenceAfterReturn = 1_500;
/// So long everything before a question may take to go out. The parts of pictures need a second each.
const maximumJam = 15_000;
/// If nothing has run for so long, the system had stopped the app, and its connections are most likely dead.
const stoppedTime = 20_000;
const openTime = 10_000;
const firstPause = 500;
const maximumPause = 5_000;
/// While another way is in use, nobody waits for this one.
const maximumPauseInUse = 60_000;
/// So long it may take to find a way before the app says that there is none.
const patience = 8_000;
/// So long somebody waits for an answer, with or without a way.
const answerTime = 45_000;
/// So long the bouncer may take for something that is asked until there is an answer, while the way is alive. A server gets a minute.
const workTime = 120_000;

/// Why something was not answered as it should. The codes are those of docs/phone.md, and three of the app: "noConnection", "noAnswer" of
/// a bouncer that is there, and "mayNotSend" when it shall not go out, or not again.
export class AskError extends Error {
	constructor({ code, text, number, retryAfter, count }) {
		super(text ?? code);
		Object.assign(this, { code, text, number, retryAfter, count });
	}
}

/// Keeps all ways open and uses the first of them that works.
export class Session {
	lines = new Map();
	/// What the bouncer has not answered yet, by identifier.
	asks = new Map();
	/// All lines that have not ended, also those that are still greeting.
	open = new Set();
	/// Ends all pauses.
	wakes = new Set();
	/// The names of ways that don't exist here.
	missing = new Set();
	/// The way in use.
	used = undefined;
	lostAt = Date.now();
	lastLook = Date.now();
	returnedAt = 0;

	/// `ways` have a `name`, `open(bouncer)` for a wire, and a `delay`, the best one first. `have` is the epoch and the number of the last
	/// event that the app has. The handlers: `snapshot(body)` and `event(body)`, each with the epoch and number that belong to it, `admin(body)`,
	/// `welcomed(message)`, `outdated(versions)` with those of a bouncer that this app has none in common with, `rejected()` when a bouncer
	/// ends a way in place of a greeting, `changed()`, and `savesData()`, which returns whether the user wants that.
	constructor(bouncer, ways, have, handlers) {
		Object.assign(this, { bouncer, ways, have, handlers });
		ways.forEach(way => this.keepOpen(way));
		this.timer = setInterval(() => this.look(), lookInterval);
		addEventListener("online", this.wake);
	}

	/// The epoch of the bouncer, as long as a way is open.
	get epoch() {
		return this.used?.epoch;
	}

	/// The name of the way in use, "connecting" or "none".
	get state() {
		return this.used?.name ?? (Date.now() - this.lostAt < patience ? "connecting" : "none");
	}

	/// The network is there again, so nobody has to wait for the next try, or for one that began without it.
	wake = () => {
		this.wakes.forEach(wake => wake());
	};

	/// Until the time is over or the network comes back.
	pause(time) {
		return new Promise(resolve => {
			const wake = () => {
				clearTimeout(timer);
				this.wakes.delete(wake);
				resolve();
			};
			const timer = setTimeout(wake, time);

			this.wakes.add(wake);
		});
	}

	close() {
		this.isClosed = true;
		clearInterval(this.timer);
		removeEventListener("online", this.wake);
		this.wake();
		this.open.forEach(line => line.end("It is not needed any more."));
		[...this.asks.keys()].forEach(id => this.giveUp(id, "noConnection"));
	}

	// MARK: Ways

	/// Uses what the bouncer has said about its ways from now on.
	learn(bouncer) {
		const missing = this.ways.filter(({ name }) => this.missing.has(name));

		this.bouncer = bouncer;
		this.missing.clear();
		missing.forEach(way => this.keepOpen(way));
	}

	async keepOpen(way) {
		let pause = firstPause;

		if (way.delay) {
			await this.pause(way.delay);
		}

		while (!this.isClosed) {
			try {
				await this.run(way, () => { pause = firstPause; });
			} catch (error) {
				if (error instanceof WayMissing) {
					this.missing.add(way.name);
					this.handlers.changed();

					return;
				}

				console.info(`${way.name}: ${error.message}`);
			}

			await this.pause(pause);
			pause = Math.min(pause * 2, this.used ? maximumPauseInUse : maximumPause);
		}
	}

	/// Until this way ends.
	async run({ name, open }, welcomed) {
		let isLate = false;
		const opening = open(this.bouncer);
		const limit = this.pause(openTime).then(() => {
			isLate = true;

			throw new Error("could not be opened in time");
		});

		// It comes too late for this try.
		opening.then(wire => isLate && wire.close(), () => {});

		// Nobody waits for the limit any more when the wire is there.
		limit.catch(() => {});

		const wire = await Promise.race([opening, limit]);

		if (this.isClosed) {
			wire.close();

			return;
		}

		await new Promise(resolve => {
			const line = new Line(name, wire, this.bouncer, {
				received: (line, message) => {
					if (message.kind === "welcome" && message.version === undefined) {
						// The bouncer ends this way now.
						line.isRefused = true;
						this.handlers.outdated(message.versions);
					} else if (message.kind === "welcome") {
						welcomed();
						this.welcome(line, message);
					} else {
						this.receive(line, message);
					}
				},
				ended: (line, reason) => {
					console.info(`${name}: ${reason}`);

					this.open.delete(line);

					if (this.lines.get(name) === line) {
						this.lines.delete(name);
					}

					if (!line.epoch && !line.isRefused && !this.isClosed) {
						this.handlers.rejected();
					}

					this.choose();
					resolve();
				},
			});

			this.open.add(line);
			line.greet().catch(error => line.end(error.message));
			// Only its greeting shows that it is there. From then on, `look` sees to it.
			setTimeout(() => line.epoch || line.end("the bouncer does not answer"), openTime);
		});
	}

	welcome(line, message) {
		line.epoch = message.epoch;
		this.handlers.welcomed(message);
		this.lines.set(line.name, line);

		// The bouncer has begun anew, so ways from before lead nowhere.
		for (const other of [...this.lines.values()]) {
			if (other.epoch !== line.epoch) {
				other.end("the bouncer has begun anew");
			}
		}

		this.choose();
	}

	/// Takes the first way that works. All that may be lost goes over it again.
	choose() {
		const best = this.ways.map(({ name }) => this.lines.get(name)).find(Boolean);

		if (this.isClosed) return;

		if (best !== this.used) {
			this.used = best;

			if (best) {
				this.askForMissing(best);
				best.ping(this.have.number);
				this.sendAgain(best);
			} else {
				this.lostAt = Date.now();
				this.wake();
				// Nobody can answer now, so the time begins again with the next way.
				this.asks.forEach(ask => ask.isLasting && clearTimeout(ask.timer));
			}
		}

		this.handlers.changed();
	}

	askForMissing(line) {
		line.send({ kind: "use", epoch: this.have.epoch, number: this.have.number });
	}

	look() {
		const wasStopped = Date.now() - this.lastLook > stoppedTime;

		this.lastLook = Date.now();

		if (wasStopped && document.visibilityState === "visible") {
			this.comeBack(true);

			return;
		}

		for (const line of [...this.lines.values()]) {
			// In the background, browsers let this run once a minute. That says nothing about the way.
			if (wasStopped) {
				line.forgetQuestion();
			}

			const isUsed = line === this.used;
			const interval = !isUsed ? waitingPingInterval : this.handlers.savesData() && !this.asks.size ? sparingPingInterval : pingInterval;

			if (line.silence > maximumSilence || line.jam > maximumJam) {
				line.end("it does not answer any more");
			} else if (performance.now() - line.lastPing > interval) {
				line.ping(isUsed ? this.have.number : undefined);
			}
		}

		if (this.state !== this.lastState) {
			this.lastState = this.state;
			this.handlers.changed();
		}
	}

	/// The app is in front again. Ways that the system has cut meanwhile don't say so, and nobody wants to wait for that.
	comeBack(wasStopped = Date.now() - this.lastLook > stoppedTime) {
		// The timer and the system may both say so. The tries that have begun after the first time shall go on.
		if (Date.now() - this.returnedAt < silenceAfterReturn) return;

		this.returnedAt = this.lastLook = Date.now();

		if (!this.used) {
			this.lostAt = Date.now();
		}

		for (const line of [...this.lines.values()]) {
			if (wasStopped) {
				line.end("the app was stopped");
			} else {
				line.forgetQuestion();
				line.ping(line === this.used ? this.have.number : undefined).then(() => {
					setTimeout(() => line.silence >= silenceAfterReturn && line.end("it does not answer after the return"), silenceAfterReturn);
				});
			}
		}

		this.wake();
	}

	// MARK: What arrives

	receive(line, message) {
		const { kind, number, body } = message;

		if (kind === "pong") {
			line.pong();
			this.handlers.changed();
		} else if (kind === "answer") {
			this.finish(message);
		} else if (kind === "snapshot") {
			// An older one can arrive on a way that is not used any more.
			if (line !== this.used || line.epoch === this.have.epoch && number < this.have.number) return;

			this.have = { epoch: line.epoch, number };
			this.handlers.snapshot(body, this.have);
		} else if (kind === "admin") {
			// It has no number, so only the way in use says what is right now.
			if (line === this.used) this.handlers.admin(body);
		} else if (kind === "event" && line.epoch === this.have.epoch) {
			// Numbers from before the bouncer has begun anew mean something else.
			if (number === this.have.number + 1) {
				this.have = { epoch: line.epoch, number };
				this.handlers.event(body, this.have);
			} else if (number > this.have.number && line === this.used) {
				// It can't be, as each way begins with what is missing. Should it be, it is asked for again.
				this.askForMissing(line);
			}
		}
	}

	// MARK: Questions

	/// Returns the answer of the bouncer, or throws an `AskError`. It is sent again on the next way until there is one.
	///
	/// `maySend(epoch)` says whether it may be sent, now or again. With `isLasting`, there is time without a way. Without it, somebody waits
	/// for the answer.
	ask(body, { id = crypto.randomUUID(), maySend = () => true, isLasting = false } = {}) {
		return new Promise((resolve, reject) => {
			const ask = { body, resolve, reject, maySend, isLasting };

			if (this.isClosed) {
				reject(new AskError({ code: "noConnection" }));

				return;
			}

			this.asks.set(id, ask);

			if (!ask.isLasting) {
				ask.timer = setTimeout(() => this.giveUp(id, this.used ? "noAnswer" : "noConnection"), answerTime);
			}

			if (this.used) {
				this.sendAsk(this.used, id, ask);
			}
		});
	}

	sendAsk(line, id, ask) {
		if (!ask.maySend(line.epoch)) {
			this.giveUp(id, "mayNotSend");

			return;
		}

		if (ask.isLasting) {
			clearTimeout(ask.timer);
			ask.timer = setTimeout(() => this.giveUp(id, "noAnswer"), workTime);
		}

		line.send({ kind: "ask", id, body: ask.body });
	}

	sendAgain(line) {
		[...this.asks].forEach(([id, ask]) => this.sendAsk(line, id, ask));
	}

	/// Nobody waits for the answer any more, should one come.
	giveUp(id, code) {
		const ask = this.asks.get(id);

		if (!ask) return;

		clearTimeout(ask.timer);
		this.asks.delete(id);
		ask.reject(new AskError({ code }));
	}

	finish({ id, body, error }) {
		const ask = this.asks.get(id);

		// It has come before on another way.
		if (!ask) return;

		clearTimeout(ask.timer);
		this.asks.delete(id);

		if (error) {
			ask.reject(new AskError(error));
		} else {
			ask.resolve(body ?? {});
		}
	}
}
