// What the user can do with an entry of the chat or of a board. The bouncer and the server have the last word on all of it.

import { formatLine } from "../format.js";
import { texts } from "../texts.js";
import { ask } from "./layers.js";

const reactable = ["said", "post"];

/// `items()` are those of the page. `reply`, `edit` and `show` get an entry. `changed(work, entry)` is called with the promise of each change,
/// `deleted(entry)` after the user has deleted one, and `deletesAll(entry)` says whether the replies go as well.
export function entryActions(app, server, { items, reply, edit, show, isOnBoard = false, changed = () => {}, deleted = () => {}, deletesAll = () => false, formatDate = formatLine }) {
	const info = () => app.access.model.servers.get(server);
	const can = feature => Boolean(info()?.features?.includes(feature));
	const find = id => items().find(entry => entry.id === id);
	// On boards, users can change their own entries at any time.
	const isStillOpen = ({ date }) => isOnBoard || Date.now() / 1000 - date < (info()?.limits?.editSeconds ?? 0);
	const canChange = entry => entry.isOwn && entry.id !== undefined && entry.kind !== "topic" && can("changes") && isStillOpen(entry);

	return {
		reply, edit, find, formatDate, canChange, canDelete: canChange,
		canReply: entry => entry.id !== undefined && reactable.includes(entry.kind),
		canReact: entry => entry.id !== undefined && reactable.includes(entry.kind) && can("reactions"),
		react: (entry, emoji, isAdded) => changed(app.perform({ do: "react", server, entry: entry.id, emoji, isAdded }), entry),
		showAnswered: id => show(find(id)),
		delete: entry => {
			const isAll = deletesAll(entry);

			ask(isAll ? texts.deleteTopicQuestion : texts.deleteQuestion, isAll ? texts.deleteTopicNote : texts.deleteNote, texts.delete, () => {
				changed(app.perform({ do: "delete", server, entry: entry.id, withReplies: isAll || undefined }), entry);
				deleted(entry);
			});
		},
	};
}
