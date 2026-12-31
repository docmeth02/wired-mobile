// Lines on this phone can have changed on the server or be deleted there, which only comes as an event if the bouncer remembers it.

/// The most that a question gets.
const maximumLength = 100;
/// So many questions at once. What is older is compared when somebody comes there.
const maximumParts = 2;

/// The same for both, in whatever order the fields came.
const canonical = value => JSON.stringify(value, (_, part) => part && typeof part === "object" && !Array.isArray(part) ? Object.fromEntries(Object.entries(part).sort()) : part);

/// Takes over what the server says now about `lines`, which follow each other. Returns whether it could be asked.
export async function compare(access, server, lines) {
	const numbered = lines.filter(({ id }) => id !== undefined);
	let before = numbered.at(-1)?.id + 1;

	if (!numbered.length) return true;

	if (!access.session?.used) return false;

	try {
		for (let count = 0; count < maximumParts && before > numbered[0].id; count += 1) {
			const { entries, older } = await access.ask({ do: "history", server, before, limit: maximumLength });
			// What is before the first one is kept no longer by the server, which is no reason to delete it here.
			const start = older ?? entries[0]?.id;

			takeOver(access.model, server, numbered.filter(({ id }) => id >= start && id < before), entries);

			if (older === undefined) break;

			before = older;
		}

		return true;
	} catch (error) {
		console.info(`Lines could not be compared with the server: ${error.message}`);

		return false;
	}
}

function takeOver(model, server, lines, entries) {
	const known = new Map(lines.map(({ order, ...line }) => [line.key, canonical(line)]));
	const present = new Set(entries.map(({ key }) => key));
	const changed = entries.filter(entry => known.has(entry.key) && known.get(entry.key) !== canonical(entry));
	const gone = lines.filter(({ key }) => !present.has(key)).map(({ key }) => key);

	if (changed.length) model.replaceLines(server, changed);
	if (gone.length) model.removeLines(server, gone);
}
