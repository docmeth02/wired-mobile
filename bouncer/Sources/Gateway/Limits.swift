/// How much phones and servers can make the bouncer keep or do. The sizes are bytes.
public enum Limits {
	/// A message between phone and bouncer, before it is encrypted.
	public static let message = 4 * 1024 * 1024

	/// A single request, and also all that a stranger can send before it is known which phone it is.
	public static let request = 64 * 1024

	// MARK: Phones

	static let devices = 20
	/// How many connections a phone can have at once by one way in, and as many that have not proven yet to be this phone. The oldest makes room.
	static let connections = 6
	/// The connections of a phone that are being made at the same time.
	static let connecting = 2
	/// The same for all strangers together, and how long each may take to prove that it is a paired phone.
	static let strangers = 4
	public static let strangerTime = Duration.seconds(15)
	/// What waits for a phone that doesn't take it, or for this side to read it, on one connection.
	public static let waiting = 12 * 1024 * 1024
	/// The same for all of its connections together, in each direction.
	static let waitingForPhone = 2 * waiting
	/// Small ones need more memory than they have bytes.
	static let waitingMessages = 10_000
	/// How long a phone may take for what waits when there is too much of it. Then it has to come back.
	static let drainTime = Duration.seconds(2 * 60)
	/// How many snapshots a phone gets at once, and how long it waits for each more. One that comes back asks for one on each way at most.
	static let snapshots = 10
	static let snapshotPause = Duration.seconds(3)
	/// The questions of a phone that have no answer yet.
	static let questions = 64
	static let questionBytes = 8 * 1024 * 1024
	/// Answers that are remembered for each phone, and for how long.
	static let answers = 4_000
	static let answerTime = Duration.seconds(60 * 60)

	// MARK: What is kept for them

	static let events = 5_000
	static let eventBytes = 32 * 1024 * 1024
	/// Private messages, which all have to fit into a snapshot. 1.5 MB are left for everything else, of which 20 servers need 1.2 MB at most.
	static let messageBytes = 5 * 1024 * 1024 / 2
	static let messageAge = 30.0 * 24 * 60 * 60
	static let lines = 50
	/// Who has come and gone between these lines, for each server.
	static let happenings = 50
	/// The conversations of which is known what was read.
	static let conversations = 1_000
	/// The private chats in which the user can be at once, on all servers together. A server allows 16. With who is in them, they count as
	/// messages, but don't go when those are too many. So this is less than half of the room.
	static let chats = 40
	/// Those of whom is known that they are in a private chat, and how many can be invited at once.
	static let peopleInChat = 50
	/// For each server.
	static let invitations = 10

	// MARK: What phones send

	static let servers = 20
	/// A client can have more, most of which are not connected.
	static let serversOfClient = 100
	static let name = 100
	static let address = 300
	static let word = 1_000
	static let text = 128 * 1024
	static let picturesAtOnce = 16
	static let listLength = 100
	static let accountsAtOnce = 50

	// MARK: Pictures

	static let part = 192 * 1024
	static let upload = 8 * 1024 * 1024
	static let uploadsAtOnce = 3
	/// How long an unfinished one waits for its next part.
	static let uploadTime = Duration.seconds(10 * 60)
	/// Of all phones together.
	static let allUploads = 32 * 1024 * 1024
	/// Larger ones exist, but nobody wants to load them on a phone.
	static let picture = 20 * 1024 * 1024
	/// What is loaded at the same time for one phone, and for all together.
	static let loading = picture
	static let allLoading = 30 * 1024 * 1024
	static let pictureCache = 24 * 1024 * 1024
	static let knownPictures = 10_000
	static let iconCache = 8 * 1024 * 1024
	/// That of the user. The app makes it this small.
	static let ownPicture = 48 * 1024

	// MARK: What servers send

	/// What a server says about itself, and the topic of its chat. With as many servers as there can be, all of them fit into a snapshot.
	static let about = 16 * 1024
	static let people = 5_000
	static let boards = 1_000
	/// So all boards fit into one message.
	static let boardAbout = 2_500
	static let reactions = 100
	/// Those of whom the icon is known, for each server.
	static let authors = 2_000
	/// Each looks for the authors of some lines, one after the other.
	static let profileSearches = 8
	static let unreadLines = 10_000
	/// Bans, accounts, applications and pages. All names of accounts fit into one message with it.
	static let adminList = 10_000
	static let accountName = 300
}
