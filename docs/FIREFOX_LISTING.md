# Mozilla Add-ons listing

Text for submitting `dist/streamtote-firefox.zip` at https://addons.mozilla.org/developers/.

## Listing

**Name:** Streamtote — Video Downloader & Player

**Summary**

> Find video and audio on the page, watch it in a clean tab, and save it as a file. Supports MP4, WebM, HLS and on-demand DASH. No account, no tracking, and no DRM bypass.

**Description**

> Streamtote finds the video and audio on a page, plays it in a clean tab, and saves it as a file. It works on Firefox for desktop and Android.
>
> - Finds MP4, WebM and other direct files, plus HLS and DASH streams
> - Lets you pick a quality and saves streams as MP4 with audio
> - Records live HLS streams until you stop
> - Plays videos in a separate tab with speed, quality, captions and resume
> - Lets you choose automatic, manual or blocked detection for each site
>
> Start playing a video, open Streamtote, then choose Download or Watch. On Android, open it from the Firefox menu under Extensions and confirm the save when Firefox asks.
>
> DRM-protected video is not supported, and Streamtote does not try to bypass it. YouTube and similar sites are not supported.
>
> Everything runs in your browser. Streamtote has no servers, accounts or analytics.
>
> Only save media you own or have permission to save. You are responsible for following copyright law and each site's terms.

**License:** GNU General Public License v3.0

**Support site:** https://github.com/Alameen1433/streamtote/issues

**Works on:** Firefox and Firefox for Android

**Data collection:** none

## Notes for reviewers

> Source: https://github.com/Alameen1433/streamtote. Our own code is not minified, bundled or transpiled. `python3 build.py` copies the source files and generates the Firefox manifest.
>
> Bundled third-party libraries are unmodified release files:
> - vendor/shaka-player.ui.js and vendor/shaka-controls.css: Shaka Player 5.4.0, https://github.com/shaka-project/shaka-player/tree/v5.4.0 (npm package shaka-player@5.4.0, dist/shaka-player.ui.js and dist/controls.css)
> - vendor/mux.min.js: mux.js 6.3.0, https://github.com/videojs/mux.js/tree/v6.3.0 (npm package mux.js@6.3.0, dist/mux.min.js)
> - vendor/mediabunny.min.mjs: Mediabunny 1.66.8, https://github.com/Vanilagy/mediabunny/tree/v1.66.8 (npm package mediabunny@1.66.8, dist/bundles/mediabunny.min.mjs)
>
> Shaka contains an optional Google Cast loader and a remote font reference. Streamtote does not use Cast, and player/player.html blocks remote fonts with a Content Security Policy.
>
> Permissions:
> - webRequest and access to all sites: detect media requests on the pages the user visits and fetch the chosen playlist and segments
> - declarativeNetRequestWithHostAccess: set Referer and Origin on the extension's own media requests only
> - downloads: save files on desktop
> - storage: settings, detected media and resume positions, kept locally
> - tabs: page title and address, used for file names and site rules
> - alarms: expire old detections
> - contextMenus: "Detect this video" on desktop. Firefox for Android does not support this permission, and the code checks for it.
>
> To test: open a page with an MP4 or an unencrypted HLS video, start playback, open Streamtote and choose Watch or Download. No account is needed.
