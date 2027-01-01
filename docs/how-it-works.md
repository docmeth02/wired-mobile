# How it stays private

For everybody who wants to know who can read along before they pair a phone. In short: **nobody in between.** What you write and read is encrypted between your computer and your phone, your passwords stay on your computer, and there is no account and no service that knows you. On your Wired servers, everything stays as it was: who is there reads what you write there.

## Why it runs on your own computer

Phones can't keep a connection open, as they suspend apps. So something else has to stay connected to your servers for you. A service that does that would be easy, but then strangers would have your passwords and read what you read. So it runs on something that belongs to you: your Mac or PC, or a small computer that is always on.

```
Wired servers  <--encrypted-->  your computer  <--encrypted end to end-->  the app on your phone
                                     |
                                     +--encrypted-->  Apple or Google  -->  a notification on your phone
```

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

## Who sees what

| | |
|---|---|
| **Your Wired server** | the same as always: the address of your computer, and what you write there. It never gets the address of your phone. If you added the server on the phone, your status there is "mobile" until you change it |
| **Our relay**, which runs at Cloudflare, **and the relays of iroh** | how much is sent, when, and the addresses on the Internet of both sides. They know your computer by a key that stays the same, but get no texts, names or passwords |
| **The directory of iroh** | a random name for your computer and which relay of iroh it uses. Whoever knows the name can look that up, but not the address of your computer |
| **Cloudflare** | also tells both sides their own address on the Internet, for the direct way |
| **Apple or Google** | that your phone gets a notification of this app, when, and from which address on the Internet. The content is encrypted for your phone |
| **The host of the app** | that somebody loads the app, and from which address on the Internet |

## What is stored where

| | |
|---|---|
| **Your computer** | your servers with their passwords, the paired phones, what you have read, and private messages until all phones have them, for 30 days at most. Encrypted, with a key that is kept apart |
| **Your phone** | chats and messages for 30 days, or as long as you choose. Encrypted, but the key is on the same phone, so the lock of the phone is what really protects them |
| **The relay** | for each computer, the hashes of the passes of its phones, so that nobody else gets in. Nothing that is said |
| **The address of the app** | only the files of the app. Nothing of you goes there |

**Private messages are only on your phones** once all of them have them, as Wired servers never store them.

## Notifications

They go from your computer right to Apple or Google, encrypted for your phone. They say who wrote and what kind of message it is, and never the text. If several come together, the first one comes at once and the rest is collected.

## Admin tasks

They are off for each phone until you allow them at your computer. You can protect everything that changes something with Face ID, the unlock of the phone or a PIN. Looking at the lists needs no proof. **Your computer checks the proof, not the app**, so a changed app can't get around it. Wrong PINs make the pauses longer.

## Whom you have to trust

**Us, for the app.** Whoever controls the address of the app controls the app and everything in it, like the maker of any app. So only what is public in [this repository](https://github.com/docmeth02/wired-mobile) and has passed all tests is put there, with a list of the hashes of its files. If that isn't enough for you, [host it yourself](building.md#running-everything-yourself).

**Whoever can use your computer.** It knows the passwords of your servers.

**Your phones.** A paired phone acts for you. Besides reading and writing, it can add servers, also in your home network, and so finds out what is there. It never gets the passwords that are stored on the computer, and can't send them to another server either. If you lose a phone, remove it.

## The details

How phone and computer talk to each other, down to the last byte, is in [Between phone and computer](phone.md). What it is made of and how to build it is in [Building and running it yourself](building.md).
