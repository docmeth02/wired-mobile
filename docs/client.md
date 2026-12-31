# Mobile Access in a client

How a client becomes the computer that phones connect to. It is written for the Mac client, which comes first; Windows and Linux use the same code. How it works is in [`how-it-works.md`](how-it-works.md), and what phone and computer say to each other in [`phone.md`](phone.md), which nobody who works on a client needs.

The core does the pairing, the ways in, the encryption, the messages for phones and the notifications. **The client keeps what it has: the servers, their passwords and the open sessions.** It tells the core about them, and the core asks it for what a phone wants. Phone and client are one user: what is written or read on one side counts on the other.

`bouncer/Sources/Example` is a complete client without a window, with the `AppModel` of the Mac client. `ClientServers.swift` there is what a client needs, and can be taken over. The other files only serve the tests.

## Parts

All are in `bouncer/`, for macOS 14 and Linux.

| Module | What it does | Needs |
|---|---|---|
| `Core` | what a session with a server is, without any network | |
| `Gateway` | everything between the servers and the phones | `swift-crypto` |
| `WiredConnection` | `FollowedSession`: follows an open `Session` of the client | the model of the client |
| `RTC`, `RelayWay` | the way over our relay | `libdatachannel` |
| `WebRTCWay` | the direct way, which phones find by one of the others | `libdatachannel` |
| `IrohWay` | the last way, which can be left out | `iroh-ffi` |

- **`WiredConnection` and the example import the model as `WiredCore`**, its name in the package for Linux. In the Mac client it is `WiredMacKit`, so these imports have to change there. This is the first thing to try, as nobody has built it on a Mac yet.
- They import it with `@testable`, as most of the model is internal. In a build for a release, this needs `-enable-testing` for that module, or the names that are used have to become `package` or `public`. That is up to the client.
- `libdatachannel` uses the OpenSSL of the client's framework. That has to keep `SSL_alert_desc_string_long`.
- The versions of both libraries and how they are built are in `bouncer/Dockerfile`. For the Mac, build them for both processors with `MACOSX_DEPLOYMENT_TARGET=14.0`. `bouncer/Libraries/Iroh` is the package around iroh. On Windows, it takes the ready-made `iroh.lib` of the same version, from `libiroh-windows-x86_64.zip`.
- `bouncer/Package.swift` gets the folders from outside: `WIRED_CLIENT`, `WIRED_BUILD`, `WIRED_DATACHANNEL` and `WIRED_IROH`. What isn't given is left out.

## Starting

```swift
let storage = Storage(folder: folder, key: key)
let servers = ClientServers(model)
let gateway = try Gateway(settings: .init(app: app, relay: relay, name: "Mac mini"), storage: storage, owner: servers) { log($0) }

await gateway.start()
Task { await servers.tell(gateway) }
let relayWay = RelayWay(relay: relay, gateway: gateway)
Task { await relayWay.run {} }
await WebRTCWay(server: stun, gateway: gateway).open()
Task { await IrohWay(relays: [], gateway: gateway).run() }
```

- **`folder`** is one of its own, only for the user. Two programs must never use it at once. `Storage.isUsed(folder)` says whether something is in it.
- **`key`** has 32 random bytes and is kept in the keychain. Without it, nothing in the folder can be read and every phone has to be paired again. So if the keychain can't be read, say so, and never make another one in its place.
- **The order** matters: the gateway, `start()`, the servers, the ways in.
- **The end:** `await gateway.close()`, then cancel the tasks, and only then close the sessions. Otherwise phones see how the user leaves each server. `close()` writes what is still to be written, ends all connections of phones and lets nobody in any more.
- **Turning it off** is the same without closing the sessions, which stay as they are. The folder and the key stay as well, so the phones are still paired. Until it is turned on again, phones say that the computer can't be reached, and go on trying by themselves. A closed gateway stays closed: turning it on makes a new one, after `close()` has returned. What a phone has asked for just before may still be done.
- With the feature off, nothing of this is made: no file, no key, no connection.

## The servers

The client calls two functions, one after the other from one task, the list first:

- **`setServers(_:)`** gets all servers, in the order of the client, at the start and after each change. **A server that is missing was removed by the user, and phones lose all of it.** So the first call has to wait until the bookmarks were read. Until then, phones see the list of the last time.
- **`setSession(_:of:)`** gets `FollowedSession(session)` when there is a session, and `nil` when the user has closed it. A session that has lost its connection stays, as it tries again.

What to take care of:

- **The id is that of the bookmark**, or that of the session if there is none. All that phones know of a server belongs to it. **When the user makes a bookmark of an open session, it has to get the id of the session** (`saveBookmark(for:)` in the Mac client makes a new one now). Otherwise phones lose the private messages of this server and see it as another one.
- The same is true when a phone adds a server where the user already is without a bookmark. The example does it.
- **An address is always written the same way**, as another text is another server.
- **Passwords stay in the client.** The gateway never gets, stores or logs them. The one exception is on the way: a password that somebody types on the phone goes to `addServer` or `changeServer` of the client. The gateway refuses another address without a password, so that a phone can't have the stored one sent to a server of its own.
- `FollowedSession` listens to `report` and `messages.didShow` of the session. Both have to be set before, and stay as they are until it is closed. Closing it leaves the session open. The gateway closes the old one before it begins with the next.

## What phones want

The client implements `ServerOwner`. Each function returns when it is done, or throws `SessionError` with a reason that the user reads on the phone.

- `connect` waits for the login, and throws why there is none. `addServer` and `changeServer` don't wait for it.
- A phone waits for a minute. Then it hears that nobody knows, and the task is cancelled.
- What comes of it is told by `setServers` and `setSession`, no matter whether before or after the end of the function.
- `disconnect` and `removeServer` can stop transfers and lose what was typed. The user is not at the computer, so nobody can answer a question there. While transfers are running, better throw, with a reason such as "2 transfers are running".

## The user is there

`noteUser(isThere:)` tells whether somebody is at the computer. While they are, phones get no notifications. When they leave, each phone hears once for each place of what is still unread.

**Sleep:** before it, call `noteUser(isThere: false)` and then wait for `finishNotices(within:)`, as each notification waits for a second before it is sent. After it, call `connectAgain()` of the `RelayWay` on which `run` was called. Otherwise it can take a minute until the lost connection is noticed.

- "When I'm away from this Mac" is the default: `true` while the Mac was used in the last minutes and is not locked, `false` otherwise and before it sleeps.
- "Always": never call it, or `false` once when the user chooses it.
- Reading in the client counts by itself, and takes the notification away from the phones that show it.

## The page

- **`overviews()`** gives everything for the page, now and after each change: the name, the phones (connected, by which way, last use, notifications, admin tasks and their protection), the state of each way in, the time until which a code is valid, and the bytes sent and received since the start. It looks once a second, so only listen while the page is open.
- **`makeCode()`** returns the link for the QR code and the time when it ends, 10 minutes later. It works once. A new one takes the place of the last one. **`endCode()`** ends it, such as when its window is closed.
- `removePhone(_:)`, `allowAdmin(_:for:)` and `removeProtection(of:)` are for one phone, by its id.
- `rename(_:)` changes the name. Phones can do it as well.
- **A scanned code is not noticed.** It only opens the app on the phone, and the computer hears nothing before the phone pairs, which is done at once. So the page waits until there is one more phone.
- A way that is `lost` is tried again by itself. It was `unreachable`, as without a network, or has `ended` after it was open. The log may say more.
- What these functions throw is a `Problem`, for which the client has texts of its own. If the files can't be read at the start, `Storage.Failure` says whether they are damaged, missing, or from another version.

The client also does what depends on the system: keeping the computer awake, noticing that somebody is there, starting with the login, and the question before it quits.

## Rules

- **The log has nothing secret.** Keep it so: no link of a code, no texts, no passwords.
- The link of a code lets in one phone, so it is only shown when the user asks for it.
- Users never read "bouncer", but "Mobile Access" or the name of the computer.
- Nothing of this is in a public branch until the owner says so.

## Limits

- Phones get at most 100 servers.
- A new order of the servers reaches a phone only when it connects anew.
- Two bookmarks with the same address and login share one session in the Mac client, so the second one stays "off". The example refuses to add such a one from a phone.
- An own address behind a proxy and an own certificate are not built yet.
- A certificate that has changed can only be accepted in the client.
- Details of a person come to the phone only if the client gives `userInfo` to an exchange as well, see below.

## What would help in the client

None of it is needed to begin.

1. An exchange also gets `userInfo`, which now only goes to the person whose info is open. Then details of a person work on the phone.
2. A function that marks a conversation as read. Now the core sets what is selected and sets it back.
3. The session says whether the user was removed, why the last try has failed and when the next one is.
4. A private chat can be opened without going to its page. Now a click of the user in just that moment can get lost.

## Testing

`bouncer/tests/test_example.py` plays a phone against the example, with real servers: both sides as one user, reading, servers that come and go, a new start, notifications when the user leaves, and the own password. The same phone (`tests/phone/phone.mjs`) can be used against a real client, with `makeCode()` and a relay on this computer. Never use the ports 2000 to 2002, 2100 and 2101 for it.

Not tried yet: all of this in a real Mac client, its keychain, sleep, and a phone that is paired with one.
