<img src="icons/icon128.png" alt="" width="72" height="72">

# Streamtote

[![CI](https://github.com/Alameen1433/streamtote/actions/workflows/ci.yml/badge.svg)](https://github.com/Alameen1433/streamtote/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/Alameen1433/streamtote)](https://github.com/Alameen1433/streamtote/releases/latest)
[![GPL-3.0 license](https://img.shields.io/badge/license-GPL--3.0-blue)](LICENSE)

**Watch clean. Save anywhere.**

Streamtote finds the video and audio on a page, plays it in a clean tab, and saves it as a file. It works in Chromium browsers, Firefox and Firefox for Android. Everything runs in your browser, with no account and no tracking.

<a href="https://addons.mozilla.org/firefox/addon/streamtote-video-downloader/"><img src="docs/firefox.svg" width="240" alt="Get Streamtote for Firefox"></a>

<img src="docs/screenshots/watch.png" width="820" alt="Streamtote Watch tab with playback controls and a Download button">

<sub>Video frame from <a href="https://peach.blender.org/about/">Big Buck Bunny</a> © 2008 Blender Foundation / www.bigbuckbunny.org · <a href="https://creativecommons.org/licenses/by/3.0/">CC BY 3.0</a></sub>

## Features

- **Finds media as you browse:** MP4, WebM and other direct files, HLS (`.m3u8`) and DASH (`.mpd`) streams.
- **Saves streams as MP4:** pick a quality, and Streamtote downloads the segments and joins video and audio.
- **Records live HLS streams** until you press **Stop & save**.
- **Watches in a clean tab** with speed, quality, captions and resume, away from the page's overlays and pop-ups.
- **Records playback** when no direct link can be found.
- **Per-site rules:** detect automatically, only when you ask, or never.

## Install

### Firefox

[Install Streamtote from Firefox Add-ons](https://addons.mozilla.org/firefox/addon/streamtote-video-downloader/) on Firefox desktop 140+ or Firefox for Android 142+.

### Chrome, Edge, Brave and other Chromium browsers (116+)

1. [Download the Chromium ZIP](https://github.com/Alameen1433/streamtote/releases/latest/download/streamtote-chromium.zip) and extract it.
2. Open your browser’s extensions page (`chrome://extensions` in Chrome) and enable **Developer mode**.
3. Choose **Load unpacked** and select the extracted folder.

To build it yourself, see [Development](docs/DEVELOPMENT.md).

## Use

1. Open a page and **start playing** the video. Most players only request the stream once playback starts.
2. Open Streamtote from the toolbar. On Android, use the Firefox menu, then **Extensions**.
3. Choose a quality if one is offered, then **Download** or **Watch**.
4. If a download tab opens, keep it open until the file is saved.

<img src="docs/screenshots/detect.png" width="380" alt="Streamtote popup with three HLS quality options, two WebM files and Watch and Download buttons">

If nothing useful appears, use **Record** under *Players on this page*. It captures playback in real time and saves a `.webm`.

**On Android**, Firefox asks you to confirm each save. **Save file** shows that prompt again if you dismiss it. Keep Firefox open while downloading, because Android can suspend background tabs.

### Record a live stream

Choose **Download** on a live HLS stream. The download tab shows the number of segments recorded, file size and elapsed time. Choose **Stop & save** to keep the recording.

<img src="docs/screenshots/record.png" width="700" alt="Live HLS recording in progress with the Stop and save button">

## Settings

Open the sliders button in the popup. Changes save locally. A site rule covers the hostname and its subdomains, including media loaded through embedded players and CDNs. A more specific rule takes precedence.

- **Automatic** detects media as you browse. This is the default.
- **Manual** waits for you. For a busy feed, add `x.com` as Manual and open the post you want. Select **Enable for 5 minutes** or **Detect on this tab** and play the video. Reload the post if the player already fetched the playlist. Temporary access survives a reload on the same hostname and ends when you pause detection, close the tab, or change hosts. Other tabs keep their own rules.
- **Blocked** clears detected media and prevents new detections until the rule changes. This controls the extension, not the site's network traffic.

Where the browser offers its video context menu, **Detect this video** adds just the direct URL on Manual sites. For a blob player, this starts a five-minute detection window on a paused Manual tab. A blob URL alone does not identify a playlist. Use **Pause detection** to keep existing results without collecting more.

<img src="docs/screenshots/sites.png" width="760" alt="Website rules with automatic detection by default and manual detection for selected sites">

**Current** shows visible players and associated media. The association between a blob player and the newest stream in its frame is approximate. **All detected** shows recent results. By default, up to 50 unpinned items stay in a tab and inactive items expire after five minutes. **Pin** protects an item until you clear the list or navigate. Pausing detection preserves items subject to expiry. Thumbnails use a video frame when available or the page's poster image.

**Detection** controls minimum known file size, audio and animated previews. The preview filter identifies muted looping videos of up to 30 seconds, so it can miss some previews or hide short clips. **Player** controls resume, speed, quality, autoplay and pausing the source. **Downloads** controls quality, parallel requests, TS conversion and filename patterns. For example, use `{site} - {title} {quality} {date}` without a file extension.

### Watch tab

Choose **Watch** beside a detected video. Streamtote opens the media in a separate extension tab and tries to pause the source player once playback starts. If autoplay is blocked, press Play. Keep the original page open if the site requires an active session.

The player streams the media directly. Page overlays and pop-ups stay on the original page. Ads embedded in the stream still play. Expiring links, unsupported codecs and server restrictions can prevent playback.

Use the gear for speed, available qualities and audio languages. Captions appear when the stream supplies supported tracks. Fullscreen and picture-in-picture depend on browser support. **Download** uses the displayed resolution when it matches an available option, otherwise the popup selection. Downloads use the default audio track.

Resume works on seekable videos with the same media URL. The extension saves up to 100 recent positions in local extension storage, keyed by a hash of the exact URL. Private windows skip resume. Player links are session-specific.

### Server rate limits

If a stream server returns HTTP 429, the downloader pauses requests across that job's audio and video tracks. It honors Retry-After or increases the delay when the server gives no time. It then spaces requests and reduces parallelism. Watch also delays retries for streaming requests. A server can still refuse playback or downloads.

If limits persist, pause other playback, wait for the server to allow requests again, then set **Settings → Downloads → Parallel downloads** to **1** before starting another job. A separate Watch tab and the original page can both generate additional traffic.

## Limitations

- **DRM is not supported.** Widevine, PlayReady, FairPlay and similar protected streams are detected and refused. Streamtote does not try to bypass them, and it won't record players it detects as protected. Standard AES-128 HLS, where the playlist itself supplies the key, isn't DRM and is supported.
- **No site-specific support.** YouTube and similar sites that split playback into ranged requests aren't handled.
- **DASH** works for on-demand, single-period manifests only.
- **Long HLS and DASH videos are held in memory** until saved. Several GB may be too much for a tab, and phones run out sooner.
- **Direct files on desktop are downloaded without a Referer**, so some sites refuse them. Try **Copy link** or **Record** instead.

## Privacy

Streamtote has no servers, analytics or accounts. Settings, detected media and resume positions stay in your browser. It only makes requests to the sites and servers the media comes from.

| Permission | Why it's needed |
|---|---|
| `webRequest` + `<all_urls>` host access | Seeing media requests and their content type and size, and fetching playlists and segments across origins |
| `declarativeNetRequestWithHostAccess` | Setting Referer/Origin on the extension's own requests only |
| `downloads` | Saving files |
| `storage` | Session media lists and playback jobs, plus local preferences and resume positions |
| `contextMenus` | Detect a video from the browser context menu |
| `alarms` | Expire old detections and temporary sessions |
| `tabs` | Reading the active tab's title and URL for file names and Referer |

## Disclaimer

Streamtote is a general-purpose tool for media you own, media in the public domain or under a license that allows copying, and media you otherwise have permission or a legal right to save.

- **You are responsible for how you use it.** Copyright law and website terms differ by place and service. Check that you're allowed to save something before you do.
- **Don't use it to infringe copyright**, redistribute other people's work without permission, or get around DRM, paywalls or other access controls.
- **It hosts and supplies no content.** Streamtote only handles media that your browser can already reach.
- **It is not affiliated with or endorsed by** any website, streaming service or browser vendor. Names and trademarks belong to their owners.
- **It comes with no warranty.** To the extent the law allows, the authors and contributors aren't liable for claims, damages or losses arising from its use. See the [license](LICENSE).

This section is general information, not legal advice.

## License

Copyright (C) 2026 Al Ameen

Streamtote is free software: you can redistribute it and modify it under the terms of the [GNU General Public License](LICENSE), version 3 or (at your option) any later version. If you distribute a modified version, you must share its source under the same license.

Bundled libraries keep their own licenses:

| Library | License |
|---|---|
| [Shaka Player](https://github.com/shaka-project/shaka-player) 5.4.0 | [Apache-2.0](vendor/shaka-LICENSE) |
| [mux.js](https://github.com/videojs/mux.js) 6.3.0 | [Apache-2.0](vendor/mux.js-LICENSE) |
| [Mediabunny](https://www.npmjs.com/package/mediabunny/v/1.66.8) 1.66.8 | [MPL-2.0](vendor/mediabunny-LICENSE) |
