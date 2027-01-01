// Removing a conversation or a private chat that has ended, from the list or from its own page.

import { texts } from "../texts.js";
import { symbolButton } from "./dom.js";
import { ask } from "./layers.js";

/// `removed()` is called when the user has said so, before it is gone.
export const askToRemove = (app, server, id, removed = () => {}) => ask(texts.removeConversationQuestion, texts.removeConversationNote, texts.remove, () => {
	const { access } = app;

	removed();
	access.removeConversation(server, id);
});

/// For the page of the conversation, which has nothing to show after it.
export const removeButton = (app, server, id) => symbolButton("trash", texts.removeConversation, () => askToRemove(app, server, id, () => app.goBack([server, "messages"])));
