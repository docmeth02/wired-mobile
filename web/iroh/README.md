# iroh for the app

The part of [iroh](https://github.com/n0-computer/iroh) that the app needs in the browser, in Rust. It is large, so the result is not part of the repository. The app works without it, but then lacks its last way to the bouncer.

```
docker build --output ../../app/iroh .
```

`node stage.mjs` in `web` wants it there before the app is published. Phones keep it as long as the version of the app stays the same: when something changes here, the app needs a new version as well.
