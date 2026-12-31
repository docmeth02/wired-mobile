/// Keeps what was used lately, up to a limit for all of it together.
struct Recent<Key: Hashable, Value> {
	private struct Item {
		var value: Value
		var cost: Int
		var lastUse: Int
	}

	private let limit: Int
	private var items: [Key: Item] = [:]
	private var cost = 0
	private var uses = 0

	init(limit: Int) {
		self.limit = limit
	}

	/// Reading counts as a use.
	subscript(key: Key) -> Value? {
		mutating get {
			uses += 1
			items[key]?.lastUse = uses

			return items[key]?.value
		}
	}

	/// Not a use.
	func contains(_ key: Key) -> Bool {
		items[key] != nil
	}

	mutating func set(_ value: Value, for key: Key, cost added: Int = 1) {
		remove(key)

		guard added <= limit else { return }

		uses += 1
		items[key] = Item(value: value, cost: added, lastUse: uses)
		cost += added

		while cost > limit, let oldest = items.min(by: { $0.value.lastUse < $1.value.lastUse }) {
			remove(oldest.key)
		}
	}

	mutating func remove(_ key: Key) {
		cost -= items.removeValue(forKey: key)?.cost ?? 0
	}

	mutating func removeAll(where matches: (Key) -> Bool) {
		items.keys.filter(matches).forEach { remove($0) }
	}
}
