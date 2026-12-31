const dialog = document.querySelector('#install');
const browser = dialog.querySelector('select');
const installLink = document.querySelector('#install-link');

function updateInstall() {
  for (const option of browser.options) {
    document.getElementById(option.value).hidden = option.value !== browser.value;
  }
  const chromium = browser.value === 'chromium';
  installLink.textContent = chromium ? 'Download ZIP' : 'Get Streamtote for Firefox';
  installLink.href = chromium
    ? 'https://github.com/Alameen1433/streamtote/releases/latest/download/streamtote-chromium.zip'
    : 'https://addons.mozilla.org/firefox/addon/streamtote-video-downloader/';
}

if (/Firefox/.test(navigator.userAgent)) {
  browser.value = /Android/.test(navigator.userAgent) ? 'android' : 'firefox';
}
updateInstall();
browser.onchange = updateInstall;
for (const button of document.querySelectorAll('button.install')) {
  button.onclick = () => {
    if (button.dataset.browser) {
      browser.value = button.dataset.browser;
      updateInstall();
    }
    dialog.showModal();
  };
}

const preview = document.querySelector('.movie video');
const cinema = document.querySelector('#cinema');
let video = cinema.querySelector('video');
const motion = matchMedia('(prefers-reduced-motion: no-preference)');

function startPreview() {
  if (motion.matches && !navigator.connection?.saveData) {
    preview.play().catch(() => {});
  }
}

startPreview();
document.querySelector('#play').onclick = () => {
  const from = preview.getBoundingClientRect();
  preview.pause();
  cinema.showModal();
  if (motion.matches) {
    const to = cinema.getBoundingClientRect();
    const x = from.left - to.left + (from.width - to.width) / 2;
    const y = from.top - to.top + (from.height - to.height) / 2;
    cinema.animate([
      { transform: `translate(${x}px, ${y}px) scale(${from.width / to.width}) perspective(1300px) rotateY(-10deg) rotateX(4deg) rotateZ(2deg)` },
      { transform: 'none' }
    ], { duration: 420, easing: 'cubic-bezier(.2,.7,.25,1)' });
  }
  switchFormat(selected);
};

const formats = {
  mp4: ['shaka-demo.mp4', 'Direct MP4 · Open Streamtote to save the file.'],
  webm: ['shaka-demo.webm', 'Direct WebM · Open Streamtote to save the file.'],
  hls: ['streams/demo.m3u8', 'HLS · Choose a quality in Streamtote to save as MP4.'],
  dash: ['streams/demo.mpd', 'DASH · Streamtote combines separate video and audio tracks.'],
  live: ['live/live.m3u8', 'Live HLS · Record the looping feed in Streamtote, then press Stop & save.'],
};
const statusLine = cinema.querySelector('[role=status]');
const quality = cinema.querySelector('select');
const buttons = cinema.querySelectorAll('[data-format]');
let selected = 'webm';
let player;
let library;
let position = 0;

function loadLibrary() {
  if (!library) {
    library = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'vendor/shaka-player.ui.js';
      script.onload = () => {
        shaka.polyfill.installAll();
        resolve();
      };
      script.onerror = () => {
        library = null;
        reject(new Error('Could not load player'));
      };
      document.head.append(script);
    });
  }
  return library;
}

function resetPlayer() {
  if (selected !== 'live' && video.currentTime) position = video.ended ? 0 : video.currentTime;
  video.pause();
  const previous = video;
  video = previous.cloneNode(false);
  video.removeAttribute('src');
  video.volume = previous.volume;
  video.muted = previous.muted;
  previous.replaceWith(video);
  if (player) {
    player.destroy();
    player = null;
  } else {
    previous.removeAttribute('src');
    previous.load();
  }
  quality.hidden = true;
}

function setupQuality(stream) {
  const tracks = stream.getVariantTracks().sort((a, b) => b.height - a.height);
  if (tracks.length < 2) return;
  quality.replaceChildren(new Option('Auto', ''), ...tracks.map(t => new Option(t.height + 'p', t.id)));
  quality.hidden = false;
  quality.onchange = () => {
    stream.configure({ abr: { enabled: !quality.value } });
    if (quality.value) stream.selectVariantTrack(tracks.find(t => t.id === Number(quality.value)), true);
  };
}

async function switchFormat(format) {
  resetPlayer();
  selected = format;
  const current = video;
  const [path, hint] = formats[format];
  const url = new URL('media/' + path, document.baseURI).href;
  for (const button of buttons) button.setAttribute('aria-pressed', button.dataset.format === format);
  statusLine.textContent = hint;
  const failed = () => {
    if (video === current) statusLine.textContent = 'Playback failed. Retry this format or choose another.';
  };
  current.onerror = failed;
  try {
    if (format === 'mp4' || format === 'webm') {
      current.src = url;
      if (position) current.currentTime = position;
    } else {
      await loadLibrary();
      if (video !== current) return;
      const stream = player = new shaka.Player();
      await stream.attach(current);
      if (video !== current) return;
      stream.addEventListener('error', failed);
      if (format === 'live') {
        const { liveWindow } = await import('./live.mjs');
        if (video !== current) return;
        stream.getNetworkingEngine().registerResponseFilter((type, response) => {
          if (type !== shaka.net.NetworkingEngine.RequestType.MANIFEST) return;
          const playlist = new TextDecoder().decode(response.data);
          if (playlist.includes('#EXT-X-ENDLIST')) {
            response.data = new TextEncoder().encode(liveWindow(playlist)).buffer;
            if (video === current) statusLine.textContent = 'Simulated live playback · Static hosting offers only the complete recording to Streamtote.';
          }
        });
      }
      await stream.load(url, format === 'live' ? undefined : position,
        format === 'dash' ? 'application/dash+xml' : 'application/x-mpegurl');
      if (video !== current) return;
      setupQuality(stream);
    }
    await current.play();
  } catch (error) {
    if (error.name === 'NotAllowedError' && video === current) statusLine.textContent = 'Press Play to start this format.';
    else failed();
  }
}

for (const button of buttons) button.onclick = () => switchFormat(button.dataset.format);
cinema.onclose = () => {
  resetPlayer();
  startPreview();
};
