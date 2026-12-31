# How it works

People know it from IRC: a **bouncer** stays connected for you, and you come and go. Mobile Access is that for Wired. The code calls it "bouncer", the app never does.

```
Wired servers  <--Wired, over TLS-->  your computer  <--encrypted end to end-->  the app on your phone
                                           |
                                           +--Web Push, encrypted-->  Apple or Google  -->  your phone
```

Phones can't keep a connection open, as they suspend apps. A service that logs in to your servers for you would be easy, but then strangers would have your passwords and read what you read. So it runs on something that belongs to you.

## Parts

| Folder | What it is |
|---|---|
| `bouncer/Sources/Core` | what a session with a Wired server is, without any network |
| `bouncer/Sources/Gateway` | everything between the servers and the phones: pairing, encryption, messages, notifications |
| `bouncer/Sources/WiredConnection` | the connection to a Wired server, made with the code of the Wired Classic client |
| `bouncer/Sources/RelayWay`, `WebRTCWay`, `IrohWay` | the ways in, each of which can be left out |
| `bouncer/Sources/Bouncer` | the program for Docker |
| `bouncer/Sources/Example` | a client without a window, for the tests, and for those who build a real one |
| `app` | the app for the phone, in plain JavaScript without a framework |
| `web` | how the app is put online |
| `relay` | the relay, a Cloudflare Worker |

The core knows nothing about Docker, windows or systems. In Docker it opens its own connections. In a client it follows those that are open already, so phone and computer are one user there.

## The ways in

A computer at home has no address that a phone could simply open. So there are three ways, and none needs an account, an open port or any setting:

| In the app | What it is |
|---|---|
| **Direct** | WebRTC: both sides open their routers for each other. The fastest one, wherever the routers allow it |
| **Detour** | our relay. Both connect to it, and it passes on what it can't read. It also introduces them for the direct way |
| **Slow detour** | [iroh](https://www.iroh.computer) with its public relays, for when ours is gone |

All are open at the same time. The phone uses the best one and changes by itself, and nothing is lost or shown twice: everything that is sent has a number that belongs to the pairing, not to the way.

## Encryption

- The QR code has the public key of your computer and a secret that works once, for 10 minutes. Everything in it is after the `#` of the link, which browsers never send to a server.
- With that, each phone gets a key of its own. A removed phone is locked out at once, and the others don't notice.
- Every connection has fresh keys, whatever way it takes. Who records it today can't read it with a key stolen tomorrow.
- Relays see how much is sent, when, and the addresses on the Internet of both sides. They see no texts, names or passwords.

The exact form of all this is in [Between phone and computer](phone.md).

## What is stored where

| | |
|---|---|
| **Your computer** | your servers with their passwords, the paired phones, what you have read, and private messages until all phones have them, for 30 days at most. Encrypted, with a key that is kept apart |
| **Your phone** | chats and messages for 30 days, or as long as you choose. Encrypted, but the key is on the same phone, so the lock of the phone is what really protects them |
| **The relay** | for each computer, the hashes of the passes of its phones, so that nobody else gets in. Nothing that is said |
| **The address of the app** | only the files of the app. Nothing of you goes there |

**Private messages are only on your phones** once all of them have them, as Wired servers never store them.

**Whoever controls the address of the app controls the app.** It's the one thing you have to trust, like the maker of any app. Only released versions are put there, each with a list of the hashes of its files, and you can host it yourself.

**A paired phone acts for you.** Besides reading and writing, it can add servers, also in your home network, and so finds out what is there. It never gets the passwords that are stored, and can't send them to another server either. If you lose a phone, remove it.

## Notifications

They go from your computer right to Apple or Google, encrypted for your phone. They say who wrote and what kind of message it is, and never the text. If several come together, the first one comes at once and the rest is collected.

## Admin tasks

They are off for each phone until you allow them at your computer. You can protect them with Face ID, the unlock of the phone or a PIN. **Your computer checks the proof, not the app**, so a changed app can't get around it. Wrong PINs make the pauses longer.

## Building and testing

- **The core:** `swift test --filter GatewayTests` in `bouncer`. It needs nothing but Swift 6.2.
- **Everything, with real Wired servers:** `bouncer/tests/run.sh`. It only needs Docker. A played phone uses the code of the real app. GitHub runs it with each change, for x86_64 and ARM.
- **The app:** `npm ci` and `npm test` in `app/tests`, with Chrome, ffmpeg and ImageMagick. After each change, `node release.mjs` in `app` writes the new list of files.
- **The relay:** `npx wrangler dev` in `relay`, then `node test.mjs <address>`.
