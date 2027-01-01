# Wired Classic Mobile Access

**Your Wired servers in your pocket.** Your own computer stays connected, your phone joins in from anywhere, and nobody in between can read along.

**[Start with Docker](#start-with-docker)** · **[How it stays private](#how-it-stays-private)** · **[In the Mac client](#coming-to-the-clients)** · **[Wired Classic](https://github.com/docmeth02/wired)**

<picture><source media="(prefers-color-scheme: dark)" srcset="screenshots/phones-dark.png"><img src="screenshots/phones-light.png" alt="The public chat, a private conversation and a topic on a board, on a phone"></picture>

[Wired Classic](https://github.com/docmeth02/wired) is a place of your own for chat, boards, pictures and files. But a phone can't hold a connection open all day: as soon as you put it away, you are gone.

So your computer at home does that for you. **Mobile Access** keeps you on your servers, and an app for iPhone, iPad and Android shows you everything that happens there. You need no account, no open port, no address of your own and no App Store. You scan a code, and you're in.

> **This is a beta.** What works, and where it was tried, is explained [below](#what-works-today).

## Always there

- **You stay online** while your phone sleeps. Others see you in the list, and you miss nothing
- **Read what came meanwhile**, from the line where you stopped
- **Private messages wait for you.** The server doesn't store them, so your computer keeps them, encrypted, until all your phones have them, for up to 30 days
- **Write without a connection.** It is sent as soon as there is one, or waits until you decide
- **From Wi-Fi to mobile data and back**, without losing a line or seeing one twice

## All of Wired, made for touch

| | |
|---|---|
| <picture><source media="(prefers-color-scheme: dark)" srcset="screenshots/messages-dark.png"><img src="screenshots/messages-light.png" alt="The list of private messages" width="280"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="screenshots/servers-dark.png"><img src="screenshots/servers-light.png" alt="The list of servers, connected ones and bookmarks" width="280"></picture> |
| **Private messages** and private chats | **All your servers** at once, each with its own messages |

- **The public chat** with replies, reactions, pictures and formatted text, and correcting what you have just written
- **Boards** with topics, replies and unread marks
- **Pictures** from your library or right from the camera. Place, time and camera are removed before they leave your phone
- **People** with their profiles and pictures, and your own avatar for all servers
- **Look after your server** from the sofa: accounts, applications, bans and who is online. It's off until you allow it for a phone at your computer, and you can lock it with Face ID or a PIN
- **Data saver** for small data plans: pictures only load when you tap them

And on the **iPad**, there's room for everything:

<picture><source media="(prefers-color-scheme: dark)" srcset="screenshots/tablet-dark.png"><img src="screenshots/tablet-light.png" alt="The iPad with the servers at the side, the chat, and the people"></picture>

## Told when it matters

| | |
|---|---|
| <picture><source media="(prefers-color-scheme: dark)" srcset="screenshots/notifications-dark.png"><img src="screenshots/notifications-light.png" alt="The question for notifications" width="280"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="screenshots/connection-dark.png"><img src="screenshots/connection-light.png" alt="The way in use, and the others" width="280"></picture> |
| **Notifications** for messages to you, replies and your name | **Always clear** how you are connected |

- Each phone chooses what it wants to hear of, and whether several come together or each alone
- A notification says **who** wrote, and never **what**. So nobody reads along on a locked phone
- What you have read on one phone disappears from the others

## How it stays private

Your phone and your computer get to know each other by the code that you scan. From then on, **everything between them is encrypted from end to end**, with fresh keys for each connection.

They find each other in three ways, all at once, and use the best one:

| | |
|---|---|
| **Direct** | From phone to computer, nobody in between |
| **Detour** | Through our small relay, if there is no direct way. It also introduces the two |
| **Slow detour** | Through the network of [iroh](https://www.iroh.computer), if all else fails |

- **Whoever passes it on sees only noise**: how much, when, and from which address on the Internet, but no texts, names or passwords
- **The passwords of your servers stay on your computer.** They are never sent to a phone
- **Lost a phone?** Remove it at your computer or on another phone, and it's locked out at once
- **No account, no statistics, no advertising.** The app is a page without any service behind it that knows you

You don't have to take our word for it, it's all here to read. And if you want nothing of ours in between, you can run the app and the relay yourself.

## Start with Docker

For a computer that is always on. It has to be your own, as it knows the passwords of your servers.

```sh
docker run -d --name mobile-access --restart unless-stopped --network host \
  -v mobile-access-data:/data -v mobile-access-key:/key ghcr.io/docmeth02/mobile-access:beta
docker logs -f mobile-access
```

The image is for Intel, AMD and ARM. After a moment, there's a QR code in the log:

1. **Scan it** with the camera of your phone. It works once, for 10 minutes.
2. **Add the page to the Home Screen** and open it from there. That's the app now.
3. **Add your server**, and say hello.

Another phone? `docker exec mobile-access mobile-access pair` shows a new code. More, such as updates and all settings, is in [Docker](docs/docker.md).

## Coming to the clients

Docker is for those who like it. For everybody else, Mobile Access will be **a page in the settings of Wired Classic**: turn it on, scan the code, done. While you're at your computer, your phone stays quiet, and what you read there is read on the phone, too. The Mac comes first, then Windows and Linux.

<picture><source media="(prefers-color-scheme: dark)" srcset="screenshots/mac-page-dark.png"><img src="screenshots/mac-page-light.png" alt="The page Mobile Access in the settings of the Mac client, with two paired phones"></picture>

| | |
|---|---|
| <picture><source media="(prefers-color-scheme: dark)" srcset="screenshots/mac-pair-dark.png"><img src="screenshots/mac-pair-light.png" alt="The window with the code for a new phone"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="screenshots/mac-phone-dark.png"><img src="screenshots/mac-phone-light.png" alt="A paired phone with its settings"></picture> |
| **Pair a phone** with a code | **Each phone** has its own rights, and can be removed at once |

*This is how it will look. It's drawn, and gets built next.*

## What works today

| | |
|---|---|
| **iPhone** | Works, tried with iOS 27.3. Notifications need iOS 16.4 and the app on the Home Screen |
| **iPad** | The connections and notifications were tried on an iPad Pro, this version of the app only in a browser so far |
| **Android** | Only in Chrome on a computer so far. Tell me how it goes! |
| **Servers** | Wired Classic 2.1 has everything. Older ones work as well, without what they don't know |
| **Languages** | English. German, French, Italian and Japanese follow |

Files and transfers stay in the client for now.

## More

| Page | What you find there |
|---|---|
| [The app on your phone](docs/app.md) | Setting it up, every day, notifications, a lost phone |
| [Docker](docs/docker.md) | Setting up, updates, backup, settings |
| [How it stays private](docs/how-it-works.md) | Who sees what, what is stored where, and whom you have to trust |
| [Building and running it yourself](docs/building.md) | The parts, the tests, and an app and a relay of your own |
| [Between phone and computer](docs/phone.md) | What they say to each other, and how it is encrypted |
| [Mobile Access in a client](docs/client.md) | For those who build a client |

## License

The same as [Wired Classic](https://github.com/docmeth02/wired), see [LICENSE](LICENSE).
