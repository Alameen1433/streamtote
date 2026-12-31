# Development

## Build

Run `python3 build.py` from the repository root. It uses only the Python standard library and the bundled media libraries. Generated files in `dist/` are ignored by Git. Rebuild after changing the source.

| Target | Unpacked folder | Unsigned archive |
|---|---|---|
| Chromium 116+ | `dist/chromium/` | `dist/streamtote-chromium.zip` |
| Firefox desktop 140+ and Android 142+ | `dist/firefox/` | `dist/streamtote-firefox.zip` |

Both builds use the same source files. The Firefox manifest uses a background script and a stable add-on ID.

After rebuilding, click **Reload** on the extension and refresh open video pages so the updated scripts run.

### Firefox for Android

Turn on **Remote debugging via USB** in Firefox Nightly's settings, connect the phone with ADB and run:

```bash
npx web-ext run --target=firefox-android --source-dir dist/firefox --firefox-apk org.mozilla.fenix
```

Firefox for Android exposes `downloads.download`, but the call never settles. Every download there goes through the downloader page and ends with Firefox's own save prompt. Direct files stream to temporary browser storage, which is cleared when the downloader tab closes.

## Files

```
manifest.json            Chromium source manifest
build.py                 builds both unpacked folders and ZIPs
lib/api.js               promise-based browser API selection, Android check
lib/temporary.js         disk-backed storage for direct files on Android
background.js            service worker: request watching, per-tab list, Referer rules
content/main-hook.js     page-world hook that notices EME/DRM use
content/content.js       lists <video>/<audio> elements, runs the Record fallback
popup/                   toolbar popup UI
settings/                settings page and site rules
lib/settings.js          preferences, hostname matching and quality selection
player/                  standalone Watch tab
lib/actions.js           shared Watch and Download actions
vendor/shaka-player.ui.js  Shaka Player 5.4.0 (Apache-2.0, see vendor/shaka-LICENSE)
vendor/shaka-controls.css  Shaka controls, unmodified (the player page blocks its remote font)
downloader/              HLS and DASH download page (progress, stop, save)
lib/dash.js              on-demand DASH parser
lib/mp4.js               joins encoded video and audio
vendor/mediabunny.min.mjs  Mediabunny 1.66.8 (MPL-2.0, see vendor/mediabunny-LICENSE)
lib/m3u8.js              HLS playlist parser
lib/rate-limit.js        shared cooldown and request pacing within a job
lib/hls.js               HLS download engine (parallel fetch, AES-128, remux, live)
lib/util.js              formatting and DOM helpers
vendor/mux.min.js        mux.js 6.3.0 (Apache-2.0), TS → MP4 remuxing
icons/
```

## Tests

Run `node --test rate-limit-test.mjs` to check retry delays, shared cooldowns and cancellation.

Use Node.js 24, Python 3, FFmpeg and FFprobe. Install the pinned test dependency and its browser binaries, then build the test packages.

```bash
npm ci --ignore-scripts
npx --no-install playwright-core install --no-shell chromium firefox
npm run build
```

- Run `node browser-test.cjs` for the Chromium build. Set `CHROME` to a Chromium executable if needed.
- Run `node browser-test.cjs --firefox` for the Firefox build. Set `FIREFOX` to a Playwright Firefox binary if needed. The test uses WebDriver BiDi on loopback and opts into Firefox system access for extension pages only in a disposable test profile. It checks detection, settings, site blocking, playback and file downloads.

The test creates temporary local fixtures and a fresh profile, opens an embedded player, checks website rules, limits and filters, exercises both popup and player downloads, playback, pause handoff and resume, simulates HTTP 429 with a Retry-After header, checks the protected DASH warning, decodes each output and compares direct files byte for byte. It does not contact a streaming service.

The bundled Mediabunny module is unmodified. [Source package](https://www.npmjs.com/package/mediabunny/v/1.66.8).

## CI and releases

GitHub Actions runs CI on branch pushes and pull requests. It checks JavaScript syntax, builds and validates both browser packages, runs unit and browser tests, and uploads the two ZIPs and `SHA256SUMS` as a seven-day artifact.

To release a new version, update the `version` in `manifest.json`, commit it and push the commit. Once CI passes, tag that commit and push the tag.

```bash
version=$(node -p "require('./manifest.json').version")
git tag -a "v$version" -m "Streamtote v$version"
git push origin "v$version"
```

The **Release** workflow accepts stable `vX.Y.Z` tags matching the manifest. It reruns CI, verifies the tested archives, then publishes a GitHub release with generated notes, both ZIPs and SHA-256 checksums. Browser store submission and signing remain manual.

For a rehearsal, choose **Actions → Release → Run workflow** on the desired branch. Manual runs test the packages and artifact handoff and skip publication.

## Website demo

Run `node demo-server.mjs` from the repository root and open
[the local demo](http://127.0.0.1:4175/). Click the tilted preview, switch
formats, then open Streamtote. The preview is a separate short WebM and may
also appear in All detected.

- MP4 and WebM play directly. HLS and DASH share fragmented MP4 tracks under
  `docs/media/streams`, with separate audio and 360p, 480p and 720p video.
- Live serves a rolling eight-segment window of the 480p transport stream.
  Choose Download in Streamtote, wait for new segments and use Stop & save.
- GitHub Pages can serve `docs/` directly. On static hosts the website simulates
  the rolling playlist inside Shaka Player. Extension requests still receive
  the complete on-demand playlist. Use the local server for live recording.
- The site loads the bundled Shaka Player only for streaming formats.
  Keep `docs/vendor/shaka-player.ui.js` and its license in sync with `vendor/`.
