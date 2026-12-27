import { readSettings, qualityIndex } from '../lib/settings.js';
import { download } from '../lib/actions.js';
import { extFromUrl } from '../lib/util.js';

const $ = selector => document.querySelector(selector);
const video = $('video');
const prefs = await readSettings();
const id = location.hash.slice(1);
const job = id.startsWith('player-') && (await chrome.storage.session.get(id))[id];
const prepared = new Map();

async function prepare(url) {
  const { origin, protocol } = new URL(url);
  if (!['http:', 'https:'].includes(protocol)) throw Error('Unsupported media URL');
  if (!prepared.has(origin)) {
    prepared.set(origin, chrome.runtime.sendMessage({
      type: 'prepare', url, referer: job.pageUrl,
    }).then(result => {
      if (result.error) throw Error(result.error);
    }));
  }
  await prepared.get(origin);
}

// Keep a bounded watch history locally without storing source URLs or tokens.
async function resumePosition() {
  if (!prefs.resume || chrome.extension.inIncognitoContext) return null;
  chrome.storage.local.onChanged.addListener(changes => {
    if (changes.settings) prefs.resume = changes.settings.newValue.resume;
  });
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(job.url));
  const key = 'position-' + Array.from(new Uint8Array(digest)).join('-');
  const storage = chrome.storage.local;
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

function fail(error) {
  console.error(error);
  $('#notice p').textContent = job
    ? 'Playback failed. The link may have expired, or this browser may not support the format. Reopen Watch from the original page.'
    : 'This session expired. Open Watch again from the original page.';
  $('#notice').hidden = false;
  $('#retry').hidden = !job;
}
$('#retry').onclick = () => location.reload();

async function start() {
  if (!job) throw Error('Missing player session');
  const ext = extFromUrl(job.url, job.mime);
  const format = job.kind === 'file' ? ext : job.kind;
  document.title = $('#title').textContent = job.title || 'Media Grabber';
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
  player.getNetworkingEngine().registerRequestFilter(async (type, request) => {
    if (type === shaka.net.NetworkingEngine.RequestType.LICENSE) throw Error('Protected media');
    request.allowCrossSiteCredentials = true;
    await Promise.all(request.uris.map(prepare));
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
    chrome.tabs.sendMessage(job.sourceTab, { type: 'pauseSource', url: job.url },
      { frameId: job.frameId ?? 0 }).catch(() => {});
  }, { once: true });
  video.addEventListener('play', () => document.body.classList.add('playing'));
  video.addEventListener('pause', () => document.body.classList.remove('playing'));
  if (prefs.autoplay) await video.play().catch(() => {}); // Browser autoplay policy may require a click.
}

start().catch(fail);
