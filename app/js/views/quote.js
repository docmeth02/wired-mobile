import { texts } from "../texts.js";

/// An entry in one line, for example where it is answered.
export function plainLine({ kind, text, pictures }) {
	if (kind === "deleted") return texts.deletedEntry;

	return text?.replace(/\s+/g, " ").trim().slice(0, 200) || (pictures?.length ? texts.picture : "");
}
