import { api } from '../lib/api.js';
import { RequestGate } from '../lib/rate-limit.js';
import { readSettings, qualityIndex } from '../lib/settings.js';
import { download } from '../lib/actions.js';
import { extFromUrl } from '../lib/util.js';

const $ = selector => document.querySelector(selector);
const video = $('video');
const prefs = await readSettings();
const id = location.hash.slice(1);
const job = id.startsWith('player-') && (await api.storage.session.get(id))[id];
const prepared = new Map();

async function prepare(url) {
  const { origin, protocol } = new URL(url);
  if (!['http:', 'https:'].includes(protocol)) throw Error('Unsupported media URL');
  if (!prepared.has(origin)) {
    prepared.set(origin, api.runtime.sendMessage({
      type: 'prepare', url, referer: job.pageUrl,
    }).then(result => {
      if (result.error) throw Error(result.error);
    }));
  }
  await prepared.get(origin);
}

// Keep a bounded watch history locally without storing source URLs or tokens.
async function resumePosition() {
  if (!prefs.resume || api.extension.inIncognitoContext) return null;
  api.storage.local.onChanged.addListener(changes => {
    if (changes.settings) prefs.resume = changes.settings.newValue.resume;
  });
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(job.url));
  const key = 'position-' + Array.from(new Uint8Array(digest)).join('-');
  const storage = api.storage.local;
  const history = await storage.get(null);
  const keys = Object.keys(history).filter(k => k.startsWith('position-') && k !== key);
  if (keys.length >= 100) {
    await storage.remove(keys.sort((a,b) => history[b].date - history[a].date).slice(99));
  }
  let last = 0;
  function save() {
    if (!prefs.resume || !Number.isFinite(video.duration) || !video.played.length) return;
    const time = video.currentTime;
    last = Date.now();
    if (video.ended || time < 1 || video.duration - time < Math.min(5, video.duration / 10)) {
      storage.remove(key);
    } else {
      storage.set({ [key]: { time, date: last } });
    }
  }
  video.addEventListener('timeupdate', () => { if (Date.now() - last > 5000) save(); });
  video.addEventListener('pause', save);
  video.addEventListener('ended', save);
  window.addEventListener('pagehide', save);
  return history[key]?.time ?? null;
}

const gate = new RequestGate(delay => {
  const message = 'Server rate limit (HTTP 429). Retrying in ' + Math.ceil(delay / 1000) + 's…';
  $('#notice p').textContent = message;
  $('#rate').textContent = message;
  $('#rate').hidden = !$('#notice').hidden;
});

function fail(error) {
  const status = error.code === shaka.util.Error.Code.BAD_HTTP_STATUS ? error.data[1] : null;
  const code = status ? 'HTTP ' + status : error.code ? 'Shaka ' + error.code : '';
  $('#rate').hidden = true;
  let message = 'Playback failed. Reopen Watch from the original page.';
  if (status === 429) message = 'The server is still limiting requests. Pause other streams and try again later.';
  if (status === 403 || status === 410) message = 'Access denied or link expired. Refresh the original page and open Watch again.';
  if (!job) message = 'This session expired. Open Watch again from the original page.';
  $('#notice p').textContent = code ? code + ' · ' + message : message;
  $('#notice').hidden = false;
  $('#retry').hidden = !job;
}
$('#retry').onclick = () => location.reload();

async function start() {
  if (!job) throw Error('Missing player session');
  const ext = extFromUrl(job.url, job.mime);
  const format = job.kind === 'file' ? ext : job.kind;
  $('#title').textContent = job.title || 'Streamtote';
  document.title = job.title ? job.title + ' · Streamtote' : 'Streamtote';
  $('#source').textContent = new URL(job.pageUrl).hostname + ' · ' + format.toUpperCase();
  shaka.polyfill.installAll();
  const player = new shaka.Player();
  await player.attach(video);
  const ui = new shaka.ui.Overlay(player, $('#stage'), video);
  ui.configure({
    controlPanelElements: ['play_pause', 'mute_volume', 'time_and_duration', 'spacer',
      'captions', 'picture_in_picture', 'overflow_menu', 'fullscreen'],
    topControlPanelElements: [],
    overflowMenuButtons: ['quality', 'playback_rate', 'language'],
    seekBarColors: { played: '#85baff' },
  });
  player.addEventListener('error', event => {
    if (event.detail.severity === shaka.util.Error.Severity.CRITICAL) fail(event.detail);
  });
  const retryParameters = { maxAttempts: 5, baseDelay: 1000, backoffFactor: 2 };
  player.configure({
    manifest: { retryParameters },
    streaming: { retryParameters, bufferingGoal: 10 },
  });
  const network = player.getNetworkingEngine();
  let limited = 0;
  network.addEventListener('retry', event => {
    const error = event.error;
    if (error?.code === shaka.util.Error.Code.BAD_HTTP_STATUS && error.data[1] === 429) {
      gate.pause(error.data[3]?.['retry-after'], limited++);
    }
  });
  network.registerRequestFilter(async (type, request) => {
    if (type === shaka.net.NetworkingEngine.RequestType.LICENSE) throw Error('Protected media');
    request.allowCrossSiteCredentials = true;
    await Promise.all(request.uris.map(prepare));
    await gate.wait();
    $('#rate').hidden = true;
    if (!$('#notice').hidden && $('#retry').hidden) $('#notice p').textContent = 'Opening video…';
  });
  await prepare(job.url);
  const mime = { dash: 'application/dash+xml', hls: 'application/x-mpegurl' }[job.kind]
    || (/^video\//i.test(job.mime) ? job.mime : { mp4: 'video/mp4', webm: 'video/webm' }[ext]);
  await player.load(job.url, await resumePosition(), mime);
  video.playbackRate = prefs.speed;
  const choice = job.manual ? job.choice : qualityIndex(job.options, prefs.quality);
  const height = job.options[choice]?.height;
  if ((job.manual || prefs.quality !== 'auto') && height) {
    const track = player.getVideoTracks().find(t => t.height === height);
    if (track) {
      player.configure('abr.enabled', false);
      player.selectVideoTrack(track, true);
    }
  }
  $('#notice').hidden = true;
  $('#download').disabled = false;
  $('#download').onclick = async () => {
    const index = job.options.findIndex(o => o.height && o.height === video.videoHeight);
    try {
      await download(job, index < 0 ? job.choice : index);
    } catch (error) {
      alert('Could not start download. ' + error.message);
    }
  };
  if (prefs.pause) video.addEventListener('playing', () => {
    api.tabs.sendMessage(job.sourceTab, { type: 'pauseSource', url: job.url },
      { frameId: job.frameId ?? 0 }).catch(() => {});
  }, { once: true });
  video.addEventListener('play', () => document.body.classList.add('playing'));
  video.addEventListener('pause', () => document.body.classList.remove('playing'));
  if (prefs.autoplay) await video.play().catch(() => {}); // Browser autoplay policy may require a click.
}

start().catch(fail);
