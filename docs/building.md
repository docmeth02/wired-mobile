# Building and running it yourself

For those who want to change something, build the container from source, or have nothing of ours in between.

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

People know it from IRC: a **bouncer** stays connected for you, and you come and go. That's what the code calls the program on the computer. The app and the guides never do.

The core knows nothing about Docker, windows or systems. In Docker it opens its own connections. In a client it follows those that are open already, so phone and computer are one user there.

## Building it yourself

It builds everything from source, which takes a while. A computer with 8 GB of memory is a good idea for it.

```sh
git clone https://github.com/docmeth02/wired-mobile.git
cd wired-mobile/bouncer
docker build -t mobile-access .
```

Then use `mobile-access` instead of `ghcr.io/docmeth02/mobile-access:beta`.

## Running everything yourself

The app is a folder of files, and the relay is a small Cloudflare Worker. Both can run on your own account.

- **The app:** `app/` with the part for iroh, put together by `web/stage.mjs`. It needs HTTPS and an address that never changes, as the pairing and the notifications of your phones belong to it. Put nothing else at this address, as every page there could read the keys. On a host of another kind, send the headers of `web/secure.js` as well, so that no other page can show the app inside of itself.
- **The relay:** `npx wrangler deploy` in `relay/`, with your own address in `wrangler.jsonc`. It works with the free plan.

Then set `WIRED_MOBILE_APP` and `WIRED_MOBILE_RELAY`, and pair your phones.

## Testing

- **The core:** `swift test --filter GatewayTests` in `bouncer`. It needs nothing but Swift 6.2.
- **Everything, with real Wired servers:** `bouncer/tests/run.sh`. It only needs Docker. A played phone uses the code of the real app. GitHub runs it with each change, for x86_64 and ARM.
- **The app:** `npm ci` and `npm test` in `app/tests`, with Chrome, ffmpeg and ImageMagick. After each change, `node release.mjs` in `app` writes the new list of files.
- **The relay:** `npx wrangler dev` in `relay`, then `node test.mjs <address>`.
