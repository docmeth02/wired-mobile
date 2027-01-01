// Mobile Access: the pairing with one computer, and everything that comes from it. The pages only talk to this.

import { Admin } from "./admin.js";
import { call, Refusal } from "./link/bouncer.js";
import { base64URL } from "./link/bytes.js";
import { versions } from "./link/line.js";
import { RelayEnded } from "./link/relay-way.js";
import { AskError, Session } from "./link/session.js";
import { ways } from "./link/ways.js";
import { announce } from "./data/changes.js";
import { compare } from "./data/compare.js";
import { Gaps } from "./data/gaps.js";
import { readAnswer } from "./data/incoming.js";
import { Model } from "./data/model.js";
import { Outbox } from "./data/outbox.js";
import { Pictures, upload } from "./data/pictures.js";
import { Rests } from "./data/rests.js";
import { Writer } from "./data/writer.js";
import { canNotify, collectNotifications, subscribe } from "./push.js";

/// A bouncer that ends each way at once may have removed this phone. It is asked at most this often.
const rejectionPause = 20_000;
/// After this time, the bouncer is asked again for its ways, if it could not be. The relay may have wanted to be left alone for a minute.
const waysPause = 65_000;
const attemptLength = 16;

export class Access {
	session = undefined;
	/// The session of the model as far as it is really on this phone. Only that is confirmed.
	stored = undefined;
	/// Why nothing can be stored, as long as it can't.
	storageFailure = undefined;
	/// Which side is too old for the other one, "app" or "computer", if one is.
	outdated = undefined;
	/// The identifier of this phone among the devices, once the bouncer has said it.
	device = undefined;
	/// The epoch in which the bouncer was asked for its ways.
	askedForWays = undefined;
	/// Whether the bouncer has got the subscription for notifications since the app was started.
	isSubscribed = false;
	askedAboutRejection = 0;

	/// `number` is that of the computer on this phone, `storage` its database, and `settings` are those of the phone. `notices` are what the
	/// user sees for a moment: `problem(text)`, `undone(item, error)`, `damaged()` when something that was stored can't be read, and
	/// `removed()` when this phone was removed. `isOfOther(server)` says whether another computer has this server.
	constructor(number, storage, settings, notices) {
		Object.assign(this, { number, storage, settings, notices });
		this.pictures = new Pictures(this);
		this.writer = new Writer(storage, session => this.confirm(session), error => this.storageFailed(error));
		this.gaps = new Gaps(this);
		this.admin = new Admin(this);
		this.rests = new Rests(server => this.askAgain(server));
		this.model = new Model(storage, this.writer, {
			problem: text => notices.problem(text), named: name => this.rename(name), arrived: (...line) => this.outbox.arrived(...line), mayFill: server => this.askAgain(server),
			listChanged: (server, list) => this.admin.loadAgain(server, list), forgetPictures: (server, ids) => this.pictures.forget(server, ids),
			serverRemoved: server => this.admin.forgetServer(server), serversChanged: has => this.outbox.forgetServers(has),
		});
		this.outbox = new Outbox({
			storage, session: () => this.session, rests: this.rests, upload: (item, isWanted) => upload(this, item, isWanted), failed: (item, error) => notices.undone(item, error),
			storageFailed: error => this.storageFailed(error),
		});
	}

	/// Reads what is stored. Without a `bouncer` after it, this phone is not paired.
	async load() {
		let isDamaged = false;

		this.storage.tellDamaged = () => { isDamaged = true; };
		this.bouncer = await this.storage.getSealed("bouncer");
		// Also without a pairing, which can be the only thing that is damaged.
		await Promise.all([this.model.load(), this.outbox.load()]);
		this.stored = this.model.session;
		await this.model.forgetOlderThan(this.settings.values.keepDays);
		this.storage.tellDamaged = () => this.replaceDamaged();

		if (isDamaged) this.replaceDamaged();
	}

	/// The damaged part is deleted. Most of it comes again when the bouncer says how everything is.
	replaceDamaged() {
		this.model.startAnew();
		this.notices.damaged();
	}

	/// `code` is what `parseCode` returns, `name` that of this phone.
	async pair({ secret, version, ...bouncer }, name) {
		const request = { secret, name, attempt: await this.attemptFor(secret) };
		const { bouncer: bouncerName, ...paired } = await call(bouncer, "pair", request).catch(error => {
			if (!(error instanceof RelayEnded)) throw error;

			return call(bouncer, "pair", request);
		});

		this.bouncer = { ...bouncer, ...paired, name: bouncerName };
		await this.storage.setSealed("bouncer", this.bouncer);
		await this.storage.set("attempt", undefined);
	}

	/// By this, the bouncer knows that the same phone comes once more with a code, and gives the same answer again. It is stored, as the
	/// user may open the app anew when no answer came.
	async attemptFor(secret) {
		const known = await this.storage.getSealed("attempt");

		if (known?.secret === secret) return known.attempt;

		const attempt = base64URL(crypto.getRandomValues(new Uint8Array(attemptLength)));

		await this.storage.setSealed("attempt", { secret, attempt });

		return attempt;
	}

	/// By which a page of this computer is found.
	get id() {
		return `${this.number}`;
	}

	get name() {
		return this.bouncer.name;
	}

	async rename(name) {
		this.bouncer = { ...this.bouncer, name };
		announce("way", "servers");
		await this.keepBouncer();
	}

	async keepBouncer() {
		try {
			await this.storage.setSealed("bouncer", this.bouncer);
		} catch (error) {
			this.storageFailed(error);
		}
	}

	// MARK: Connection

	connect() {
		const { epoch, number } = this.model.session;

		this.session = new Session(this.bouncer, ways, { epoch, number }, {
			welcomed: message => this.welcomed(message),
			outdated: theirs => this.setOutdated(Math.max(...theirs) > Math.max(...versions) ? "app" : "computer"),
			snapshot: (body, have) => {
				this.take(() => this.model.takeSnapshot(body, have));
				this.admin.take(body.admin);
			},
			admin: body => this.admin.take(body),
			event: (body, have) => this.take(() => this.model.takeEvent(body, have)),
			rejected: () => this.askAboutRejection(),
			changed: () => this.wayChanged(),
			savesData: () => this.settings.values.savesData,
		});
	}

	/// What can't be read must not end the connection, as it would come again on the next one.
	take(work) {
		try {
			work();
		} catch (error) {
			console.error(error);
			this.notices.problem(error.message);
		}
	}

	welcomed({ bouncer, device }) {
		this.device = device;
		this.setOutdated(undefined);

		if (bouncer.name !== this.name) {
			this.rename(bouncer.name);
		}
	}

	setOutdated(side) {
		this.outdated = side;
		announce("way");
	}

	wayChanged() {
		const { used } = this.session;

		if (used && used !== this.lastUsed) {
			this.outbox.send();
			this.pictures.tryAgain();
			this.confirmAgain();
			this.learnWays();
			this.model.servers.forEach(({ id }) => this.complete(id));

			// One must not keep the other from being done. What fails comes again with the next way.
			collectNotifications(this).catch(console.warn);
			this.allowNotifications().catch(console.warn);
		} else if (!used && this.lastUsed) {
			this.model.touch();
		}

		this.lastUsed = used;
		announce("way");
	}

	/// Asks a server for the lines that this phone has missed.
	async complete(server) {
		await this.gaps.fillAll(server);

		if (this.model.servers.get(server)?.hasDoubts) {
			// First, so that nobody asks twice.
			this.model.changeServer(server, { hasDoubts: false });

			if (!await compare(this, server, this.model.tailOf(server))) this.model.changeServer(server, { hasDoubts: true });
		}
	}

	/// What had to wait for a server, as it was not there or wanted to be left alone.
	askAgain(server) {
		this.outbox.send();
		this.pictures.tryAgain();
		this.admin.noteReturn(server);
		this.complete(server);
	}

	/// Tells the bouncer where to send notifications, if the user wants any. Once after each start, as the subscription can vanish.
	async allowNotifications() {
		if (this.isSubscribed || !canNotify || Notification.permission !== "granted") return;

		await subscribe(this);
		this.isSubscribed = true;
	}

	/// The app is in front again.
	comeBack() {
		this.session?.comeBack();

		if (this.session?.used) {
			collectNotifications(this).catch(console.warn);
		}
	}

	/// The bouncer can have got or lost a way since the last time, so it is asked once in each epoch.
	async learnWays() {
		const { epoch } = this.session;

		if (!epoch || this.askedForWays === epoch) return;

		this.askedForWays = epoch;

		try {
			const { iroh, irohRelays, relay, webRTC } = await call(this.bouncer, "ways");

			this.bouncer = { ...this.bouncer, iroh, irohRelays, relay: relay ?? this.bouncer.relay, webRTC };
			this.session.learn(this.bouncer);
			await this.keepBouncer();
		} catch (error) {
			this.askedForWays = undefined;
			this.checkRefusal(error);
			// Or as soon as another way is used.
			setTimeout(() => this.learnWays(), waysPause);
		}
	}

	async askAboutRejection() {
		if (Date.now() - this.askedAboutRejection < rejectionPause) return;

		this.askedAboutRejection = Date.now();

		try {
			await call(this.bouncer, "ways");
		} catch (error) {
			this.checkRefusal(error);
		}
	}

	checkRefusal(error) {
		if (error instanceof Refusal && error.reason === "unknownDevice") {
			this.notices.removed();
		} else {
			console.info(`The bouncer could not be asked: ${error.message}`);
		}
	}

	// MARK: Questions and tasks

	/// Something that changes nothing, or for which it doesn't matter if it is done twice. `options` are those of the session.
	async ask(body, options) {
		if (!this.session) throw new AskError({ code: "noConnection" });

		this.rests.check(body);

		try {
			return readAnswer(await this.session.ask(body, options));
		} catch (error) {
			this.rests.note(body, error);

			throw error;
		}
	}

	/// Deletes a conversation from this phone. Nothing of it is unread any more, for other phones and notifications as well.
	removeConversation(server, id) {
		const { unread, mail, person } = this.model.conversationsOf(server).get(id) ?? {};
		const people = [person, ...this.model.peopleOf(server).filter(({ conversation }) => conversation === id)];

		if (unread?.length) this.perform({ do: "readMessages", server, conversation: id, upTo: mail });

		this.outbox.forgetConversation(server, id, people.filter(Boolean).map(person => person.id));
		this.model.removeConversation(server, id);
	}

	/// Something that the user wants done. It is stored until the bouncer has confirmed it.
	perform(body, files) {
		return this.outbox.add(body, files);
	}

	// MARK: Storage

	/// Everything up to this session is on this phone, so the bouncer doesn't have to keep it.
	confirm(session) {
		if (this.storageFailure) {
			this.storageFailure = undefined;
			announce("storage");
		}

		// Before the bouncer has said something, changes are written without one.
		if (session) this.stored = session;

		this.confirmAgain();
	}

	/// The confirmation is not stored itself. If it gets lost, it comes again on the next way.
	confirmAgain() {
		const { mail, hasChats: withChats } = this.stored;
		const epoch = this.session?.epoch;

		// A bouncer that has begun anew doesn't know it any more.
		if (!mail || !epoch || this.confirmed?.epoch === epoch && this.confirmed.mail >= mail && this.confirmed.withChats === withChats) return;

		this.confirmed = { epoch, mail, withChats };
		this.ask({ do: "stored", upTo: mail, withChats }).catch(error => {
			this.confirmed = undefined;
			console.info(`What is stored could not be confirmed: ${error.message}`);
		});
	}

	storageFailed(error) {
		console.error(error);
		this.storageFailure = error;
		announce("storage");
	}
}
