# Media Grabber (personal)

A small Manifest V3 Chrome extension, built for personal use, that finds the video and audio on the page you're on and saves it. It works along the same lines as FetchV: it watches network traffic and does all the downloading and merging locally in your browser.

## What it does

- **Finds media on the page.** It watches the tab's network requests (media, XHR/fetch) for:
  - direct files: MP4, WebM, MKV, MOV, MP3, M4A, AAC, OGG, Opus, WAV, FLAC
  - HLS playlists (`.m3u8`)
  - DASH manifests (`.mpd`)
  It also reads `<video>`/`<audio>` elements in every frame. The toolbar badge shows how many items it found on the tab.
- **Downloads direct files** through Chrome's download manager, named after the page title. It shows the size when the server reports one.
- **Downloads on-demand DASH** as MP4. Choose a video quality from a single-period manifest. The extension picks the highest-bitrate audio when available. It supports common SegmentTemplate, SegmentTimeline, SegmentList and single-file layouts.
- **Downloads HLS streams:**
  - lets you pick a quality from a master playlist (resolution and bitrate, with an estimated size)
  - fetches segments in parallel (1–16 at once, 6 by default) with retries
  - decrypts **AES-128** segments (the standard HLS encryption where the playlist gives the key; this isn't DRM)
  - remuxes MPEG-TS to **MP4** with the vendored mux.js, or keeps it as `.ts` if you choose
  - joins **fMP4** streams (`EXT-X-MAP`) straight into an `.mp4`, and supports byte-range segments
  - **live streams:** keeps recording new segments until you press *Stop & save*
  - combines separate video and audio playlists into one MP4 using the default audio rendition
  - *Stop & save* on a normal video saves the part downloaded so far
  - the download page shows progress, segment count, size, speed and elapsed time, and you can rename the file
- **Recording fallback.** For players whose source is a `blob:` URL (MediaSource) with no direct link to find, *Players on this page → Record* captures the playing element in real time with `captureStream()` + `MediaRecorder` and saves a `.webm` when you stop or the video ends.
- **Sends Referer/Origin.** For its own requests it sends the page's Referer and Origin (a session rule through `declarativeNetRequest`), so CDNs that check those still serve the stream.

## What it doesn't do

- **No DRM.** Widevine, PlayReady and FairPlay (EME) streams, and HLS `SAMPLE-AES` or vendor key formats, are detected and marked *Protected (DRM). This stream can't be saved.* There's no attempt to get around them, and recording is refused on protected players.
- **DASH limits.** Live and multi-period DASH are unsupported. Manifests with ContentProtection are refused. MP4 export copies encoded samples, so codec support depends on the container and player.
- **No site-specific adapters.** YouTube and similar sites, which split audio and video into ranged requests, aren't handled specially.
- **Direct-file downloads don't send a Referer.** That's a limit of `chrome.downloads`, so a site that requires one may refuse. Use *Copy link* or *Record* in that case.
- **Large HLS and DASH downloads live in memory** until they're saved. Several GB at once may be too much for the tab.

## Install (load unpacked)

1. Keep this project folder somewhere permanent. Chrome loads it from that folder each time.
2. Open `chrome://extensions` (on Chromium, Brave or Edge, the same page works).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the `video-downloader-extension` folder (the one with `manifest.json` in it).
5. Pin the extension from the puzzle-piece menu so the icon stays visible.

After editing the code, press the reload ↻ button on the extension's card. You need Chrome 116 or newer.

## How to use

1. Open the page and **start playing** the video. Most players only request the stream once playback starts.
2. Click the extension icon.
   - **Found media:** pick a quality if one is offered, then **Download**. A direct file goes to Downloads; an HLS or DASH stream opens a download tab that fetches, merges and saves it.
   - **Players on this page:** use **Record** when nothing usable appears above, then **Stop & save**.
3. Keep the download tab open until it says *Done*.

## Settings and website rules

Open the sliders button in the popup. Changes save locally. The rule applies to the top-level hostname and its subdomains, including media loaded through embedded players and CDNs. A more specific rule takes precedence.

- **Automatic** detects media as you browse. This is the default.
- **Manual** waits for you. For a busy feed, add `x.com` as Manual and open the post you want. Select **Enable for 5 minutes** or **Detect on this tab** and play the video. Reload the post if the player already fetched the playlist. Temporary access survives a reload on the same hostname and ends when you pause detection, close the tab, or change hosts. Other tabs keep their own rules.
- **Blocked** clears detected media and prevents new detections until the rule changes. This controls the extension, not the site's network traffic.

Where Chrome offers its video context menu, **Detect this video** adds just the direct URL on Manual sites. For a blob player, this starts a five-minute detection window on a paused Manual tab. A blob URL alone does not identify a playlist. Use **Pause detection** to keep existing results without collecting more.

**Current** shows visible players and associated media. The association between a blob player and the newest stream in its frame is approximate. **All detected** shows recent results. By default, up to 50 unpinned items stay in a tab and inactive items expire after five minutes. **Pin** protects an item until you clear the list or navigate. Pausing detection preserves items subject to expiry. Thumbnails use a video frame when available or the page's poster image.

**Detection** also controls minimum known file size, audio and animated previews. The preview filter identifies muted looping videos of up to 30 seconds, so it can miss some previews or hide short clips. **Player** controls resume, speed, quality, autoplay and pausing the source. **Downloads** controls quality, parallel requests, TS conversion and filename patterns. For example, use `{site} - {title} {quality} {date}` without a file extension.

## Watch in a clean tab

Choose **Watch** beside a detected video. Media Grabber opens the media in a separate extension tab and tries to pause the source player once playback starts. If autoplay is blocked, press Play. Keep the original page open if the site requires an active session.

The player streams the media directly. Page overlays and pop-ups stay on the original page. Ads embedded in the stream still play. Expiring links, unsupported codecs and server restrictions can prevent playback.

Use the gear for speed, available qualities and audio languages. Captions appear when the stream supplies supported tracks. Fullscreen and picture-in-picture depend on browser support. **Download** uses the displayed resolution when it matches an available option, otherwise the popup selection. Downloads use the default audio track.

Resume works on seekable videos with the same media URL. The extension saves up to 100 recent positions in local extension storage, keyed by a hash of the exact URL. Private windows skip resume. Player links are session-specific.

## Server rate limits

If a stream server returns HTTP 429, the downloader pauses requests across that job's audio and video tracks. It honors Retry-After or increases the delay when the server gives no time. It then spaces requests and reduces parallelism. Watch also delays retries for streaming requests. A server can still refuse playback or downloads.

If limits persist, pause other playback, wait for the server to allow requests again, then set **Settings → Downloads → Parallel downloads** to **1** before starting another job. A separate Watch tab and the original page can both generate additional traffic.

## Permissions and why

| Permission | Used for |
|---|---|
| `webRequest` + `<all_urls>` host access | Seeing media requests and their content type and size, and fetching playlists and segments across origins |
| `declarativeNetRequestWithHostAccess` | Setting Referer/Origin on the extension's own requests only |
| `downloads` | Saving files |
| `storage` | Session media lists and playback jobs, plus local preferences and resume positions |
| `contextMenus` | Detect a video from the browser context menu |
| `alarms` | Expire old detections and temporary sessions |
| `tabs` | Reading the active tab's title and URL for file names and Referer |

Nothing leaves your browser except requests to the sites the media comes from.

## Files

```
manifest.json
background.js            service worker: request watching, per-tab list, Referer rules
content/main-hook.js     page-world hook that notices EME/DRM use
content/content.js       lists <video>/<audio> elements, runs the Record fallback
popup/                   toolbar popup UI
settings/                settings page and site rules
lib/settings.js          preferences, hostname matching and quality selection
player/                  standalone Watch tab
lib/actions.js           shared Watch and Download actions
vendor/shaka-player.ui.js  Shaka Player 5.4.0 (Apache-2.0, see vendor/shaka-LICENSE)
vendor/shaka-controls.css  Shaka controls with the remote font removed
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

Run `node browser-test.cjs` from this folder with playwright-core available to Node and FFmpeg and FFprobe on PATH. Set CHROME to a Chromium executable if needed. The test creates temporary local fixtures and a fresh profile, opens an embedded player, checks website rules, limits and filters, exercises both popup and player downloads, playback, pause handoff and resume, simulates HTTP 429 with a Retry-After header, checks the protected DASH warning, decodes each output and compares direct files byte for byte. It does not contact a streaming service.

The bundled Mediabunny module is unmodified. [Source package](https://www.npmjs.com/package/mediabunny/v/1.66.8).

Only save media you have the right to keep.
