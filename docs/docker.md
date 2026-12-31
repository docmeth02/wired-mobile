# Mobile Access with Docker

For a computer that is always on: a small server, a NAS, or a Mac or PC that doesn't sleep. **It has to be your own.** It knows the passwords of your Wired servers and keeps your connections open.

One container belongs to one person, with as many phones as you like. For two people, start two.

## Setting up

```sh
docker run -d --name mobile-access --restart unless-stopped --network host \
  -v mobile-access-data:/data -v mobile-access-key:/key ghcr.io/docmeth02/mobile-access:beta
docker logs -f mobile-access
```

As long as no phone is paired, each start shows a QR code in the log. It lets in one phone and ends after 10 minutes.

- **iPhone and iPad:** open the link in Safari, add the page to the Home Screen, open it from there, and pair it in the app. Safari and the app don't share anything, so a phone that was only paired in Safari has to be paired again.
- **The camera doesn't work?** Take a photo of the code and choose it in the app, or paste the link that is below the code.

You don't have to open a port. `--network host` lets phones in your own network connect directly. Without it, it works as well, but often takes a detour. On a Mac or with Docker Desktop, leave it out if it isn't available there.

## Commands

```sh
docker exec mobile-access mobile-access pair                  # a code for another phone
docker exec mobile-access mobile-access devices               # all paired phones
docker exec mobile-access mobile-access remove <id>           # locks out a phone at once
docker exec mobile-access mobile-access admin <id> on         # this phone may do admin tasks, or "off"
docker exec mobile-access mobile-access protection <id> off   # removes a forgotten PIN or Face ID
```

The beginning of an id is enough. Admin tasks are off for every phone until you allow them here.

## Updates

```sh
docker pull ghcr.io/docmeth02/mobile-access:beta
docker stop mobile-access && docker rm mobile-access
docker run -d ...   # the same as above
```

Your phones stay paired, and nothing is lost, as everything is in the two volumes.

## Backup

There are two volumes: `mobile-access-data` has everything, encrypted, and `mobile-access-key` has the key for it. **You need both, and should keep them apart.** Whoever has both has the passwords of your servers. Without the key, nothing can be read any more, and you begin anew.

Never start two containers with the same data.

## Settings

All of them are optional. Give them to `docker run` with `-e`.

| Name | What it is | Without it |
|---|---|---|
| `WIRED_MOBILE_NAME` | the name that your phones show for this computer. You can change it in the app as well | Mobile Access |
| `WIRED_MOBILE_WAYS` | the ways in: `webrtc` (Direct), `relay` (Detour) and `iroh` (Slow detour), with commas | all three |
| `WIRED_MOBILE_APP` | the address of the app | ours |
| `WIRED_MOBILE_RELAY` | the address of the relay | ours |
| `WIRED_MOBILE_STUN` | the server that tells both sides their addresses for the direct way | `stun:stun.cloudflare.com:3478` |
| `WIRED_MOBILE_IROH_RELAYS` | relays of iroh, with commas | the public ones |

**The relay introduces your phone and your computer to each other**, also for the direct way. Without it, only iroh is left for that.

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

## If something doesn't work

`docker logs mobile-access` says what happens, and never has texts, codes or passwords in it, except for the QR code of the first start, which is worthless once it was used.

- **"There is no connection to the relay":** the computer has no way to the Internet, or something blocks WebSockets. It tries again by itself.
- **The phone always takes a detour:** some routers and mobile networks don't allow a direct connection. Everything works, only pictures take longer.
- **A file is damaged or was encrypted with another key:** the two volumes don't belong together. Nothing was changed. Bring back the right one.
- **A file was written by another version:** an older version was started after a newer one. Nothing was changed. Use the newer one again.
