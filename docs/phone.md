# Between phone and bouncer

Version 1, for the first version for Docker: pairing, the envelope for single requests, the encrypted line, and several ways at once. How the keys are made and what the bytes of an envelope and a line are is in the code: `Envelope.swift` and `LineKeys.swift` of the bouncer, `bouncer.js` and `line.js` of the app.

## Two kinds of traffic

- **Single requests** in an envelope, each encrypted for the key in the QR code, over any way: `pair`, `ways` and `connect` (the offer for WebRTC). They work before a line is open.
- **The line**, a lasting encrypted connection with keys of its own, over each way that is open. Everything else goes over it. All messages are JSON, with a length of 4 MB at most.

In the network of iroh, a connection for single requests is called `wired-mobile/1` and has a stream for each of them. One for a line is called `wired-mobile/line/1` and has a single stream, on which each message begins with its length, four bytes.

## Pairing

The code is a link to the web app with everything after the `#`: `1~<secret>~<key of the bouncer>~<its signing key>~<address of the relay>`. The 1 is the version. An app that doesn't know it says that it has to be updated.

`pair` has `secret`, `name` (of the phone) and `attempt` (16 random bytes in Base64URL, made once for each code), and gets `token`, `signingKey`, `relay`, `pass` (for the relay, see below) and `bouncer`, the name that the user gave it. A code lets in one phone. With the same `attempt`, the same code gets the same answer once more for as long as it would be valid, so a lost answer doesn't use it up.

## At the relay

The bouncer connects to `/bouncer/<key>`, and a phone to `/phone/<key>/<pass>`, or to `/phone/<key>` as long as it has no pass. `<key>` is the signing key of the bouncer.

- **The pass** is made by the bouncer for each phone, 16 random bytes in Base64URL. It only opens the door of the relay: it proves nothing to the bouncer and decrypts nothing.
- **After `ready`, and whenever a phone is added or removed,** the bouncer sends the text `{"passes": […]}` with the SHA-256 of each pass in Base64URL without padding. All of them each time, 64 at most. For a new phone, it does so before it answers `pair`. The hash is that of the text of the pass, not of its bytes.
- **Until the bouncer has named passes for the first time,** all phones share 32 places without other limits.
- **Without a pass that the bouncer has named,** a phone is a stranger. All strangers together have 4 places, and each has one minute and 20 messages of 64 KB at most. That is enough for pairing, and for a removed phone to hear that it was removed. The oldest makes room for a new one, and one network has only 2 of them. So strangers can't take the places of paired phones, and one alone can't disturb a pairing.
- **With a pass,** a phone has 6 connections at most, and the oldest makes room.
- **In 10 seconds,** a phone may send 200 messages and 20 MB over all its connections, and the bouncer 5,000 messages and 200 MB.
- **In a minute,** 60 connections from one network to the same bouncer are possible, and 300 to all.
- The relay ends a connection with 4401 (wrong key), 4404 (the bouncer isn't there), 4409 (replaced by a newer one), 4429 (too much), 4400 (sent away by the bouncer) or 4408 (the time of a stranger is over). After 4429, the app waits a minute. The same code comes when too many connections were opened from one network.
- **More than 32 requests at once,** from all phones together, are refused with `failed`. A phone whose request is far beyond that is sent away.

## The line

After the keys are agreed on, each side begins. `epoch` changes when the bouncer has lost its memory, and all numbers with it.

| Kind | From | Fields |
|---|---|---|
| `welcome` | bouncer | `epoch`, `version` (the highest that both know; the phone sends its `versions` in the hello), `bouncer` (`id`, `name`), `device` (the id of this phone among the `devices`). If they have none in common, only `versions`, and the bouncer ends the line. The app then says which of the two has to be updated |
| `use` | phone | `epoch` and `number` of the last event it has. This way is used from now on |
| `snapshot` | bouncer | `number`, `body`. Everything as it is now, in place of the events that the phone has missed. Comes after `use` if the epoch is another one, or the bouncer doesn't have all events since then any more. Who asks for more than ten in a row waits up to 3 seconds for each, and gets no events until then |
| `event` | bouncer | `number`, `body`. The numbers have no gaps |
| `admin` | bouncer | `body`, see "Admin tasks and their protection". Only for this phone and without a number: each one takes the place of the last. Comes after `use` when no snapshot comes, and after each change |
| `ask` | phone | `id` (a UUID), `body` |
| `answer` | bouncer | `id`, and either `body` or `error` |
| `ping`, `pong` | phone, bouncer | `ping` has `number` if this way is used |

- **Events are the same for all phones** and numbered once for the whole bouncer. It keeps the last 5,000 in memory.
- **An `ask` without an answer is sent again** on the next way, with the same `id`. The bouncer remembers the answers of those that change something for an hour, and gives the same one again without doing it twice. One that is still being worked on doesn't begin a second time. If the epoch has changed since it was sent, nobody knows whether it was done: the app then doesn't send it again by itself, but asks the user.
- **What only marks something** (`read`, `readMessages`, `stored`, `seen`) may come again, also in a new epoch, and does no harm then.
- **A phone that was removed** gets the refusal `unknownDevice` when it opens a line, and deletes its data.
- **Unsent for more than 10 minutes:** the app doesn't send it by itself any more, but shows "Send" and "Delete".

`error` has `code` and `text`. The codes: `notConnected`, `unanswered`, `notPossible`, `personIsGone`, `refused` (with `number` of the protocol and `retryAfter` in seconds, if known), `failed`, `unknown` (something that this bouncer doesn't know), `tooLarge`, `needsPassword`, and those of the admin tasks: `adminOff`, `locked`, `wrongPIN`, `pause`, `proofRefused`.

The names in the derivation of all keys begin with `wired-mobile`.

## What there is

Fields that are missing are not known. Dates are seconds since 1970, with fractions. An entry number is that of the server.

- **Server:** `id` (a UUID of the bouncer), `name`, `address`, `login`, `state`, and when it is connected `about`, `user` (the id of the own person), `features` (`history`, `changes`, `reactions`, `styles`, `boards`, `pictures`), `store`, `limits` (`textBytes`, `lines`, `pictures`, `historySeconds`, `editSeconds`), `may` (what the user may do there, see "Admin tasks"), `topic`, `people`, `unread`, `boards`, `invitations`.
- **State:** `kind` is `off`, `connecting`, `connected`, `lost`, `refused` or `kicked`, with `reason`, and `nextTry` for `lost`, unless it is only tried again with `connect`. If the server shows another certificate than before, it is `refused` with the `fingerprint` of the new one.
- **Text:** `text`, and `style` as in the attribute "style" of Wired 1.2.
- **Person:** `id` (a string, good as long as the person stays), `nick`, `login`, `status`, `isMember`, `isIdle`, `isAdmin`, `icon` (changes with the picture, to be asked for with `icon`), `conversation` (for members, and for guests as soon as there is one; until then the app sends to the `person`).
- **Entry:** `key` (a string from the bouncer that never changes, also for lines that the server doesn't store), `id`, `kind` (`said`, `action`, `topic`, `post`, `deleted`), `nick`, `login`, `icon`, `date`, `text`, `style`, `isMember`, `isOwn`, `isForUser` (it answers the user or says the nick), `isEdited`, `answered`, `pictures`, `reactions` (`emoji`, `count`, `isOwn`). `icon` is only there if the bouncer knows one: that of somebody who is or was there, or of the profile of a member.
- **Happening:** somebody who has come or gone, or has another name: `key` (a UUID), `kind` (`joined`, `left`, `renamed`), `nick`, `newNick` (only for `renamed`), `date`, `after` (the `key` of the line of the public chat before it, missing if there was none). Servers don't store it, so the bouncer keeps the last 50 of each server, as long as it has the line before them. The app keeps the last 200. It never counts as unread, and there is no notification for it. Who is there after a login has not joined.
- **Picture:** `id`, `format`, `size`, `name`, `width`, `height`.
- **Message:** `server`, `id` (a UUID), `mail` (always ascending), `kind` (`message`, `broadcast`, `page`), `conversation`, `person`, `isOwn`, `date`, `text`, `style`, `pictures`.
- **Conversation:** a string from the bouncer. For a member it stays the same for ever, for a guest only as long as the guest is there, as anybody could take the same name. When the bouncer itself has connected again, it recognises guests only on servers that show it their addresses. Otherwise they get a new conversation, and `send` to the old one fails with `personIsGone`.
- **Invitation** to a private chat: `id` (a UUID, also that of the chat if the user joins it), `person` (a participant) and `date` (when it has come). 10 for each server at most. It goes when it has an answer, when the person leaves the server, and with the connection. Servers don't say that the chat has ended meanwhile: then `joinChat` fails.
- **Private chat:** `id` (a UUID that is never used again), `server`, `begun`, `people` (participants, the user is one of them; after the end, those who were in it last), `count` (of all of them, as only 50 are named), and after its end `ended` with `reason` and `date`. The reasons are `left` (by the user), `lost` (the connection to the server has ended, for whatever reason) and `restarted` (the bouncer has begun anew).
- **Participant:** `id`, `nick`, `login`, `isMember`, `conversation` as those of a person, and `isOwn` for the user. After the end of the chat, `id` says nothing any more: a member is found among the `people` of the server by `conversation`, and a guest only by `nick` and `login`.
- **Line of a private chat:** the fields of a message, with the `id` of the chat as its `conversation`. `kind` is `said` or `action`, or without a text `joined`, `left`, `declined` or `ended`. `person` is whoever has said or done it. Only `ended` has none, but the `reason`. It is always the last line.
- **Board:** `id`, `name`, `about`, `isClosed` (only told to those who may manage boards), `isPublic`, `canBeginTopics`, `canReply`, `topicCount`, `lastEntry`, `unreadCount`.
- **Topic of a board:** `board`, `title`, `first` (an entry, whose `id` is that of the topic), `replyCount`, `lastEntry`, `unreadCount`.

## Snapshot

`servers`, each with the last 50 lines of its public chat in `lines` and who came and went between them in `happenings`, `messages` and `chatLines` (those that this phone has not confirmed yet), `chats` (all private chats that are open, and those that have ended if there are lines of them in `chatLines`) and `readMessages` (an object with the last `mail` that was read for each conversation, also for each private chat), and `admin` as in the message `admin`. A private chat that is open for the phone but not among `chats` has ended. A server has all its fields here, also `people` and `boards`. When `store` of a server is another one than the phone knows, it deletes its entries of this server.

## Events

Each has `event`, and `server` if it belongs to one.

| Event | Fields |
|---|---|
| `server` | `server` as above without `people`, `boards`, `lines` and `happenings`: a new one, or one whose name, address or state has changed, or what the user `may` do there |
| `serverRemoved` | |
| `people` | `people`, all of them after a login |
| `joined`, `personChanged` | `person` |
| `left` | `person` (only the id) |
| `happened` | `happening`. Comes after `joined`, `personChanged` or `left`, which change the list of people. It belongs after all lines that came before this event |
| `topic` | `topic` (`text`, `style`, `nick`, `date`) or `null` |
| `said` | `entries`, new lines |
| `edited` | `entries`, which take the place of those with the same `key` |
| `removed` | `keys`. So goes a deleted line that nobody has answered. One with answers stays and comes as `edited`, with the kind `deleted` |
| `unread` | `count`, `first`. For the public chat, also on servers that store nothing |
| `message` | `message` |
| `messagesRead` | `conversation`, `upTo` (a `mail`). Without `server`, as no two conversations have the same name |
| `invitations` | `invitations`, all that have no answer yet, after each change |
| `chat` | `chat`: a new private chat, or one whose people have changed or that has ended |
| `chatLine` | `line` |
| `boards` | `boards`, all of them |
| `posted` | `board`, `topic` (missing if it was not found), `entry`, `summary`. Edits, deletions and reactions on boards don't come as events: the app loads a topic again when it is opened |
| `listChanged` | `list` (`bans`, `accounts`, `applications` or `pages`): whoever shows it asks for it again. Comes for what was changed with Mobile Access, and for new applications and pages. Servers don't tell what others have changed |
| `problem` | `text` |
| `bouncer` | `name` |
| `devices` | `devices` |

## Questions

Each has `do`, and `server` if it belongs to one. An answer without fields is `{}`.

| `do` | Fields | Answer |
|---|---|---|
| `addServer` | `address`, `login`, `password`, `nick` | `server` (the id). It connects at once |
| `changeServer` | the same, only what changes. Another `address` needs the `password` again, or an empty one, as the stored one is not given to another server | |
| `removeServer`, `connect`, `disconnect` | | |
| `say` | `text`, `style`, `isAction`, `answering`, `pictures` (ids) | `entry`, if the server stores it |
| `acceptCertificate` | `fingerprint`, as in the state. Only after the user has said so | |
| `setTopic` | `text`, `style` | |
| `history` | `before`, `limit` (100 at most) | `entries` ascending, `older`. There can be fewer than asked for, so only a missing `older` means that this was the beginning |
| `edit` | `entry`, `text`, `style`, `title` | |
| `delete` | `entry`, `withReplies` | |
| `react` | `entry`, `emoji`, `isAdded` | |
| `read` | `place` (`chat`, `board`, `topic`), `id` (of the board or topic), `upTo`. For a chat that the server doesn't store, without `upTo`: everything was read | |
| `send` | `person` or `conversation` or both, `text`, `style`, `pictures`. Or `chat` in place of both for a private chat. There, `isAction` is possible as well, but an action has no `pictures`. A member can be there several times, with one conversation: `person` says which one gets it. If they are gone or not named, another one gets it, rather one that is not idle. The answer comes when the message is stored, after 10 seconds at the latest | |
| `readMessages` | `conversation` (also the `id` of a private chat), `upTo` | |
| `stored` | `upTo` (a `mail`): this phone has written all messages up to it to its storage. With `withChats`, a boolean, also all lines of private chats | |
| `beginChat` | `people` (ids, 50 at most). Whoever is gone is left out, and if all are, it fails with `personIsGone`. If somebody can't be invited, a `problem` says so | `chat` (the id), when the user is in it. The event `chat` can come before |
| `invite` | `chat`, `people`. The others are invited also if it fails for one | |
| `joinChat`, `declineInvitation` | `invitation` (the id). `notPossible` if there is no such invitation any more | |
| `leaveChat` | `chat` | |
| `topics` | `board`, `before`, `limit` | `topics`, `older` |
| `replies` | `topic`, `before`, `limit` | `entries`, `older` |
| `beginTopic` | `board`, `title`, `text`, `style`, `pictures` | `entry` |
| `reply` | `topic`, `text`, `style`, `answering`, `pictures` | `entry` |
| `upload` | `upload` (a UUID of the phone), `offset`, `total`, `data` | after the last part `picture` |
| `picture` | `id`, `offset`, `length` (of the part, if it shall be smaller than 192 KB), `size` (of the picture, as in its entry, so that the bouncer can also load one that it hasn't seen since it began) | `data`, `total`, `format` |
| `icon` | `icon` | `data`, `format` |
| `setNick`, `setStatus` | `text` | |
| `setIcon` | `data`, a PNG or JPEG in Base64, of at most 256 pixels on each side and 48 KB before Base64. The app makes it square. Without it, the picture is removed. It has no `server`, as it is the same on all of them, also on those that are added later. The profile of a member stays as it is | |
| `devices` | | `devices` (`id`, `name`, `paired`, `lastUse`, `isThis`) |
| `removeDevice` | `id` | |
| `rename` | `name`, that of the bouncer | |
| `subscribe` | `subscription` (`endpoint`, `p256dh`, `auth`), `key` (the private key of the sender in Base64URL). The address needs `https`, port 443 and the full name of a host, or it is `failed`. Nothing is sent if the name leads to something else than public addresses, and no redirect is followed | |
| `seen` | `ids` of pushes that have arrived | |
| `notifications` | | `off` (the kinds that this phone doesn't want: `message`, `broadcast`, `page`, `chat`, `board`, `privateChat`, `application`), `minutes` |
| `setNotifications` | `off`, `minutes` (0 to 60). For this phone only | |

- **`data` is Base64 in parts of 192 KB at most, counted before Base64**, so that a picture doesn't hold up the chat. The app asks for the next part when it has the last one, and takes smaller parts on a slow way, so that each needs about a second. Otherwise a `pong` that waits behind one comes too late, and the way counts as dead. Before it sends a picture, the app makes it at most 2,048 pixels wide and high.
- **Only the phone that asks gets the answer.** What the question has changed comes to all phones as an event.
- **Passwords** go to the bouncer and never come back.

## Admin tasks and their protection

Each phone has a permission and a protection of its own. The permission is given at the bouncer, with `mobile-access admin <id> on`, and is off before that. The protection is chosen on the phone, with or without the permission.

`admin` in the snapshot and in the message of this name says how it is for this phone:

| Field | |
|---|---|
| `isAllowed` | whether the bouncer allows it admin tasks |
| `protection` | `none`, `passkey` or `pin` |
| `passkey` | the id of the passkey in Base64URL, if this is the protection |
| `isOpen` | whether admin tasks can be done now. Without a protection, always when they are allowed |
| `openFor` | for how many seconds from now, only with a protection. The app counts them itself, as nothing is sent when they are over |
| `wrongPINs` | how many wrong ones there were since the last right one |
| `pauseFor` | for how many seconds from now no PIN is taken, if there is a pause |

Seconds and not dates, as the clocks of the two can differ.

| `do` | Fields | Answer |
|---|---|---|
| `challenge` | `purpose`: `admin` for `unlock`, `protection` for `setProtection` | `challenge` (32 bytes in Base64URL, which the passkey signs), `expiresIn` (seconds) |
| `unlock` | `proof` | |
| `lock` | | |
| `setProtection` | `protection`, for `pin` the new `pin` (4 to 8 digits), for `passkey` the new `passkey` (`id` and `publicKey` in Base64URL, the key as `getPublicKey()` returns it, ES256 only). `proof` of the present protection, if there is one, also while the tasks are open | |

- **`proof`** is either `{"pin": "…"}` or `{"passkey": {"id", "clientData", "authenticatorData", "signature"}}`, all in Base64URL. The bouncer checks the kind, the challenge, the origin and host of the web app, that the user was verified, and the signature.
- **A challenge** is good for one proof of this phone for this purpose, for five minutes. The app asks for it in advance, as iOS may refuse to ask for Face ID after waiting for the network. A phone has four at most, then the oldest goes. After a new start of the bouncer there are none.
- **A right proof with `unlock`** opens all admin tasks of this phone for five minutes. Using them doesn't make it longer, another proof does. `lock`, a new start of the bouncer and each change of the protection end it.
- **A wrong PIN** counts, whatever it is for. After the fifth in a row there is a pause of 5 minutes, and after each one that follows 15, 30, 60, and then always 60. During a pause nothing is checked and nothing counts. A right one begins anew. A PIN that is not 4 to 8 digits is `failed` and doesn't count.
- **The message `admin` comes before the answer** if both go over the same way.
- **After a new `epoch`** the app doesn't send `unlock` and `setProtection` again by itself, as each could count once more.
- **A forgotten PIN** can only be removed at the bouncer, with `mobile-access protection <id> off`.

The codes:

| Code | |
|---|---|
| `adminOff` | the bouncer doesn't allow this phone admin tasks |
| `locked` | a proof is needed: the tasks are not open, or `setProtection` has none |
| `wrongPIN` | with `count`, the wrong ones in a row, and `retryAfter` in seconds if a pause begins with it |
| `pause` | nothing was checked. With `count` and `retryAfter` |
| `proofRefused` | the passkey, the challenge or what was signed is not right, or it is another kind of proof than the protection |

## Admin tasks

They need the permission, and those that change something also have to be open. `may` of a server says what the user can do there, by the privileges, the rights and what the server knows. It comes again with `server` when it changes. These are the words:

| Word | For |
|---|---|
| `peopleDetails` | `peopleDetails`. Only with 1.2 |
| `personDetails` | `personDetails` |
| `kick`, `ban` | the questions of these names |
| `bans` | `bans` and `liftBan`. Only with 1.2 |
| `accounts` | `accounts`, `accountGroups`, `account`, `changeAccount`, and `draftAccount` for one that exists |
| `createAccount` | `createAccount`, and `draftAccount` for a new one |
| `deleteAccount` | the question of this name |
| `deleteEntries` | `deleteAccount` with `withEntries`. Only with 1.2 |
| `applications` | `applications` and `decideApplication`. Only with 1.2 |
| `pages` | `pages` and `deletePage`. Only with 1.2 |

What is not among them is `notPossible`. What the server refuses is `refused` with its text. All questions have `server`. In the column "Open" are those that need an open lock.

| `do` | Open | Fields | Answer |
|---|---|---|---|
| `peopleDetails` | | | `people`: each `person` (the id), `client`, `onlineSince`, `activeSince` |
| `personDetails` | | `person` | the same fields for one, and `address` and `host` |
| `kick` | yes | `person`, `text` (can be empty) | |
| `ban` | yes | `person`, `text` | `isBanned`: `false` if the server has only disconnected them, as the user has the same address. Missing if the server doesn't say it |
| `bans` | | | `bans`, the latest first: `id`, `date`, `end`, `nick`, `login`, `isMember`, `byNick`, `byLogin`, `reason`, `address`. `isCut` if there are more |
| `liftBan` | yes | `ban` (the id) | |
| `accounts` | | | `users` and `groups`, only their names, sorted. `isCut` if there are more than 10,000 |
| `accountGroups` | | `names` of users, 50 at most | `groups`, an object with the group of each user, or an empty text for none. Whoever is gone is missing |
| `account` | | `kind` (`user` or `group`), `name` | `account` |
| `draftAccount` | | `kind`, `name` (missing for a new one), `changes` | `account` as it would be with these changes, and `obstacle` if the server would refuse it: `privileges`, `rights` (with `rights`, their names), `limits` or `group`, for what the user doesn't have either. Nothing is saved |
| `createAccount` | yes | `kind`, `name`, `changes` | |
| `changeAccount` | yes | `kind`, `name`, `changes` | |
| `deleteAccount` | yes | `kind`, `name`, `withEntries` | |
| `applications` | | | `applications`, the oldest first: `login`, `date`, `text`, `address`. `isCut` |
| `decideApplication` | yes | `login`, `isAccepted` | |
| `pages` | | | `pages`, the latest first: `id`, `date`, `nick`, `login`, `isMember`, `text`, `icon`, `conversation` (of members, for `send`). `isCut` |
| `deletePage` | yes | `page` (the id). For everybody | |

- **Account:** `kind`, `name`, `group` (empty for none), `hasPassword`, `inviter`, `privileges` (an object with a boolean for each), `limits` (`downloadSpeed` and `uploadSpeed` in KB per second, `downloads` and `uploads` at the same time, 0 for no limit), `rights` (missing if the server knows none; otherwise an object with `setting` and `automatic` for each that it knows) and `mayGive` (`privileges` and `rights`, the names of those that the user of this server can give, and `limits`, a boolean).
- **With a group,** its privileges, limits and rights count, and those of the user mean nothing. The app shows those of the group, which it asks for with `account`.
- **`setting`** is `automatic`, `given` or `denied`. `automatic` beside it says what the first one means for this account. It depends on the privileges and on whether there is a password, so after a change of these the app asks for a `draftAccount`.
- **`changes`** has only what shall be different: `password` (an empty one removes it), `group`, `privileges`, `limits` and `rights` (such as `{"invite": "given"}`, with one of the words for `setting`), with only those that change. The bouncer reads the account and writes it back with these changes, so nothing gets lost that the phone doesn't know. For a `group`, there is neither `password` nor `group`.
- **The names of the privileges:** `getUserInfo`, `broadcast`, `postNews`, `clearNews`, `setTopic`, `download`, `upload`, `uploadAnywhere`, `createFolders`, `alterFiles`, `deleteFiles`, `viewDropBoxes`, `createAccounts`, `editAccounts`, `deleteAccounts`, `elevatePrivileges`, `kickUsers`, `banUsers`, `cannotBeKicked`.
- **The names of the rights** are those of Wired 1.2, such as `approve-accounts`. A right that the server doesn't know is `notPossible`, and a privilege or limit that the bouncer doesn't know is `unknown`. Nothing is saved then.
- **What somebody else has done already** is no error: `liftBan`, `decideApplication` and `deletePage` are then answered as if they had done it.

## Private messages

No server stores them. The bouncer keeps each one on its disk, encrypted, until all paired phones have confirmed it with `stored`, for 30 days at most, also when it begins anew. If they need more than 2.5 MB, the oldest one of the fullest conversation goes earlier. A new phone begins without older ones. An own message comes back as an event `message`, also to the phone that has sent it. `mail` only ever rises, also when the bouncer has begun anew, so an old number can never mean a new message. A phone recognises what it has by `id`.

## Private chats

With one or several people. They only exist as long as the connection to the server: when it ends, or the bouncer begins anew, all of them have ended and can only be begun once more, as others. Servers for Wired 1.1 have them as well, but without formatting and pictures there, and what has several lines comes back as several.

- **Their lines are kept like private messages,** in the same 2.5 MB and with the same numbers in `mail`. The end is a line as well, so each phone hears of it, also later. When all phones have confirmed the lines of a chat that has ended, the bouncer forgets it, and only the phones still know who was in it.
- **`withChats` in `stored`** comes from every app that knows private chats. Without it, the lines are kept for the time when the app is newer, for 30 days at most.
- **What counts as unread** are the lines `said` and `action` of others after the number in `readMessages`.
- **Limits:** 40 open private chats at once on all servers together, and 16 on one server, which the server itself decides.

## Notifications

Each has a link to what it is about in `url`: `#/<server>/chat`, `#/<server>/messages/<conversation>`, `#/<server>/chats/<chat>`, `#/<server>/boards/<board>/<topic>` or `#/<server>/applications`. For an invitation, it is that of the chat, which there is only when the user joins it. By default for private messages, for lines of others in private chats and for invitations to them, and in the public chat and on boards when somebody says the nick of the user or replies to them. Also when somebody wants an account, for phones with admin tasks. Each phone chooses what it wants to hear of, and how.

- **Together:** the first about a conversation, the chat or a topic comes at once. What follows is collected for `minutes`, and then one comes with the number of all that is unread there. It takes the place of the older one.
- **Alone,** with 0 `minutes`: one for each, and `data` has `isAlone`, so the older ones stay. After ten within a minute, the next ones come together. After fifty about different things within a minute, nothing more comes until it is over.
