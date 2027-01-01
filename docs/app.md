# The app on your phone

For everybody who uses Wired Classic on an iPhone, iPad or Android phone. You need a computer on which Mobile Access is running, and the code that it shows. How you get there is in the guides for [the clients](https://github.com/docmeth02/wired/blob/main/docs/mobile-access.md) and for [Docker](docker.md).

## Setting it up

**On an iPhone or iPad:**

1. Point the camera at the code and open the link in Safari.
2. Tap **Share**, then **Add to Home Screen**.
3. Open **Wired Classic** from the Home Screen. From now on, that's the app.
4. Tap **Scan with the Camera** and scan the code once more, then **Pair This Phone**.
5. Allow notifications, if you want them.

Safari keeps what a page stores apart from the app on the Home Screen. So nothing can be set up in Safari itself.

**On Android:** open the link in Chrome, pair the phone, and choose **Add to Home screen** in the menu of Chrome.

**The camera doesn't work?** Take a photo of the code and tap **Choose a Photo of the Code**, or paste the link that is below the code. A code works once and for 10 minutes. If it is too old, ask your computer for a new one.

Then add a server, if there is none yet: its address, and your login and password if you have an account there. The password goes to your computer, encrypted, and stays there. Only while your computer can't be reached does it wait on the phone.

## Every day

There are four tabs: **Chat**, **Messages**, **Boards** and **More**. The name at the top leads to your other servers.

- **Where you stopped reading** is marked with "New" in the chat, and topics with new replies are marked as well. What you have read on one device counts on all of them.
- **Answer a line** by pulling it to the right. **Hold it** for everything else, such as reacting or copying. What you have just written yourself can be changed or deleted there. Private messages can only be copied or removed from your phone with the whole conversation.
- **Write to somebody** by tapping them in the list of people. There you can also begin a private chat with several.
- **Pictures** come from your library or right from the camera. Place, time and camera are removed before they leave the phone.
- **Remove a conversation** by pulling it to the left in the list, or by holding it. Its messages are then gone from this phone for good. Private chats can be removed once they have ended.
- **Who comes and goes** is shown between the lines of the chat. You can turn that off under More.

**Without a connection**, you can read on and write. What you write waits on the phone and is sent by itself. After 10 minutes without a connection, the app asks you instead, as the talk may have moved on.

What a server offers depends on its version. Wired Classic Server 2.1 has everything. Older ones have no boards or pictures, for example.

## Notifications

Under **More › Notifications** you choose for each phone what it tells you: private messages, private chats, your name and replies in the chat or on boards, and messages to everybody. Who looks after a server also hears of pages and applications.

- **Grouping:** the first one always comes at once. What follows in the same conversation is collected for the time that you choose.
- **A notification says who wrote, and never what.** So nobody reads along on a locked phone.
- **On an iPhone or iPad** they need iOS 16.4 or later, and the app on the Home Screen.

None arrive? Look into the settings of the phone, whether they are on for Wired Classic.

## Settings of this phone

All of them are under **More**.

- **Profile**, the first row with your name: your nick and status for this server, and your picture, which is the same on all servers.
- **Keep Messages:** how long chats and private messages stay on this phone, 30 days if you change nothing. Wired servers don't store private messages, so what is deleted here is gone.
- **Data Saver:** pictures only load when you tap them.

## Direct, Detour and Slow detour

The app always shows how it reaches your computer. **Direct** is the fastest way, with nothing in between. **Detour** goes through our relay, and **Slow detour** through the network of iroh, where pictures take long. The app changes between them by itself, and nobody on the way can read along. More about it is in [How it stays private](how-it-works.md).

**"Can't be reached"** means that your computer is off or asleep, that Mobile Access isn't running there, or that the phone has no network.

## Several phones, several computers

**Another phone or tablet** is paired with a new code, which your computer shows. All of them are the same user on your servers.

**Another computer**, such as Docker on a server beside your Mac, is added under **More › Mobile Access › Add Another Computer**. Each computer stays connected to servers of its own. Don't put the same server on two of them, as you would be there twice.

## Looking after a server

If your account may do it, you can see who is online, kick and ban, decide on applications, read pages to the sysop, and change accounts, all from the phone. This is **off for each phone until you allow it at your computer**, in Mobile Access.

Once it's allowed, there is **Protection** under More. There you choose what has to be shown before anything is changed: Face ID or Touch ID, on Android the unlock of the phone, or a PIN of its own. That opens these tasks for 5 minutes. Looking at the lists needs no proof. After five wrong PINs there is a pause. If you forget the PIN, you can turn the protection off at your computer.

## A lost phone, a new phone, and the end

- **Lost:** remove the phone at your computer, or on another phone under **More › Mobile Access**. It's locked out at once, and deletes what it has stored when it next tries to connect.
- **New:** pair it with a new code, then remove the old one. Private messages that the old phone already has don't move to the new one.
- **The end:** tap **Remove This Phone** under **More › Mobile Access**, which deletes everything that came from this computer. If you use several, do it for each. Then delete the app from the Home Screen.

## What works where

| | |
|---|---|
| **iPhone** | Works. Tried on an iPhone X and on newer ones up to iOS 27 |
| **iPad** | The connections and notifications were tried on an iPad Pro, the app itself only in a browser so far |
| **Android** | Only tried in Chrome on a computer so far. [Tell us](https://github.com/docmeth02/wired-mobile/issues) how it goes |
| **Files and transfers** | Not in the app for now. They stay in the client |
| **Languages** | English. Others follow |

A new version is offered in the app: tap **Restart**. Send what you are just writing before that.
