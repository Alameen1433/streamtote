# Repository Guidelines

## Project Structure

Streamtote is a Manifest V3 extension for Chromium and Firefox. `manifest.json` defines the Chromium extension. `build.py` adapts it for Firefox. `background.js` tracks media and site rules per tab, while `content/` discovers players and handles recording.

Each interface has its own HTML, CSS, and JavaScript in `popup/`, `settings/`, `player/`, or `downloader/`. Keep shared streaming, settings, and browser API logic in `lib/`. Icons live in `icons/`. Keep bundled libraries and their licenses together in `vendor/`. Treat `dist/` as generated output.

## Build and Local Development

Use Node.js 24, Python 3, FFmpeg, and FFprobe. Run commands from the repository root.

- `npm ci --ignore-scripts` installs the locked test dependencies.
- `npx --no-install playwright-core install --no-shell chromium firefox` installs the matching browsers.
- `npm run build` builds both extensions, verifies manifests and ZIP contents, and generates `dist/SHA256SUMS`.

In Chromium, use **Load unpacked** at `chrome://extensions` and select `dist/chromium/`. In Firefox, open `about:debugging#/runtime/this-firefox` and load `dist/firefox/manifest.json` as a temporary add-on. After edits, rebuild, reload the extension, and refresh open video tabs.

## Coding Style

Use two spaces, single quotes, and semicolons in JavaScript. Use camelCase for functions and variables and PascalCase for classes. Use four spaces and snake_case in Python. Import `api` from `lib/api.js` in extension modules. CI checks JavaScript syntax with `node --check`. No formatter is configured.

## Testing

Run `npm test` for Node's rate-limit tests. Name new unit files `*-test.mjs` and include them in the explicit test script in `package.json`.

After building, run `npm run test:chromium` and `npm run test:firefox`. Extend the local FFmpeg fixtures in `browser-test.cjs` and Firefox checks in `firefox-test.cjs` for browser-specific regressions. Use synthetic media and keep signed URLs out of logs.

## Commits and Pull Requests

Keep commits focused. Follow the history’s imperative style, such as `fix: honor server cooldowns in Watch`. Describe the user-visible change, link relevant issues, and report browser test results. Include screenshots for interface changes.
