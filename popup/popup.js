import { api, isFirefoxAndroid } from '../lib/api.js';
import { qualityIndex } from '../lib/settings.js';
import { mediaJob, watch, download } from '../lib/actions.js';
import { fetchDash } from '../lib/dash.js';
import { fetchPlaylist } from '../lib/hls.js';
import {
  h, formatBytes, formatDuration, formatBitrate, fileNameFromUrl, extFromUrl,
} from '../lib/util.js';

const [tab] = await api.tabs.query({ active: true, currentWindow: true });
document.documentElement.classList.toggle('android', await isFirefoxAndroid());
const listEl = document.getElementById('list');
const bannerEl = document.getElementById('banner');

const analysis = new Map();   // url -> {status:'loading'|'ok'|'error', pl?, error?}
const selected = new Map();   // master url -> variant index
let state = { items: {}, elements: {}, drm: null };
let lastSig = '';
const $ = id => document.getElementById(id);
let currentOnly = false;
const previews = new Map();
$('settings').onclick = () => api.runtime.openOptionsPage();
async function command(type, args = {}) {
  const result = await api.runtime.sendMessage({ type, tabId: tab.id, ...args });
  if (result?.error) showBanner(result.error, 'error');
  await refresh(true);
}
$('mode').onchange = e => command('settings', { host: state.host, mode: e.target.value });
for (const button of document.querySelectorAll('[data-duration]')) {
  button.onclick = () => command('temporary', { duration: button.dataset.duration });
}
for (const id of ['all', 'current']) {
  $(id).onclick = () => { currentOnly = id === 'current'; render(); };
}

function siteControls() {
  $('site').hidden = false;
  $('host').textContent = state.host;
  $('mode').options[0].text = 'Default · ' + state.inherited;
  $('mode').value = state.rule;
  const manual = state.mode === 'manual';
  const blocked = state.mode === 'blocked';
  const left = Math.max(1, Math.ceil((state.until - Date.now()) / 60000));
  $('notice').textContent = blocked ? 'Detection is blocked on this site.' :
    !manual ? '' : state.enabled ?
      (state.until < 0 ? 'Detecting on this tab until you pause or leave this site.' :
       'Detecting on this tab for up to ' + left + ' more min. Replay the video if needed.') :
      api.contextMenus ? 'Detection paused. Right-click a direct video to detect it, or enable this tab and replay the video.' :
        'Detection paused. Enable this tab and replay the video.';
  $('temporary').hidden = !manual;
  for (const button of document.querySelectorAll('[data-duration]')) {
    button.hidden = (button.dataset.duration === 'stop') !== state.enabled;
  }
  $('clear').disabled = !Object.keys(state.items).length;
  $('filter').hidden = blocked || (!state.enabled && !Object.keys(state.items).length);
  $('all').setAttribute('aria-pressed', !currentOnly);
  $('current').setAttribute('aria-pressed', currentOnly);
}

function preview(el) {
  if (!state.prefs.previews || !el || el.drm || el.tag !== 'video') return null;
  const key = el.frameId + ':' + el.id + ':' + el.src;
  const img = h('img', { class: 'preview', alt: '', hidden: true, referrerpolicy: 'no-referrer',
    onload: () => { img.hidden = false; } });
  if (!previews.has(key)) {
    if (previews.size >= 50) previews.delete(previews.keys().next().value);
    previews.set(key, api.tabs.sendMessage(tab.id, { type: 'preview', id: el.id },
      { frameId: el.frameId }).then(r => r?.image).catch(() => null));
  }
  previews.get(key).then(frame => {
    if (frame || el.poster) img.src = frame || el.poster;
    else previews.delete(key);
  });
  return img;
}


document.getElementById('clear').addEventListener('click', async () => {
  await api.runtime.sendMessage({ type: 'clear', tabId: tab.id });
  previews.clear();
  analysis.clear();
  selected.clear();
  refresh(true);
});

async function prepare(url, referer) {
  const result = await api.runtime.sendMessage({ type: 'prepare', url, referer: referer || tab.url });
  if (result.error) throw new Error(result.error);
}

// ---- HLS / DASH analysis -------------------------------------------------
async function analyze(item) {
  if (analysis.has(item.url)) return;
  analysis.set(item.url, { status: 'loading' });
  try {
    await prepare(item.url, item.pageUrl);
    if (item.kind === 'dash') {
      const pl = await fetchDash(item.url);
      const fragments = new Set();
      if (!pl.drm) {
        for (const track of [...pl.variants, ...pl.audioTracks]) {
          for (const segment of track.media.segments) {
            fragments.add(segment.url);
            if (segment.map) fragments.add(segment.map.url);
          }
        }
      }
      analysis.set(item.url, { status: 'ok', pl, fragments });
    } else {
      const pl = await fetchPlaylist(item.url);
      analysis.set(item.url, { status: 'ok', pl });
      if (pl.type === 'master' && pl.variants.length) await analyzeVariant(item, selected.get(item.url) ?? qualityIndex(pl.variants, state.prefs.downloadQuality));
    }
  } catch (e) {
    analysis.set(item.url, { status: 'error', error: e.message });
  }
  render();
}

// Loads one variant's media playlist to learn duration / live / DRM.
async function analyzeVariant(item, index) {
  const a = analysis.get(item.url);
  const v = a.pl.variants[index];
  if (!v || v.media) return;
  try {
    await prepare(v.url, item.pageUrl);
    v.media = await fetchPlaylist(v.url);
    if (v.media.type !== 'media') throw new Error('Nested master playlist');
  } catch (e) {
    v.media = { error: e.message };
  }
  render();
}

// Keep manifest children out of the list even as playback fetches more chunks.
function childUrls() {
  const set = new Set();
  for (const a of analysis.values()) {
    if (a.pl && a.pl.type === 'master') {
      a.pl.variants.forEach(v => set.add(v.url));
      Object.values(a.pl.audioGroups).flat().forEach(r => set.add(r.url));
    }
  }
  return set;
}

// ---- actions ---------------------------------------------------------------
async function launch(item, action) {
  try {
    const pl = analysis.get(item.url)?.pl;
    const choice = selected.get(item.url) ?? (action === download ? qualityIndex(pl?.variants, state.prefs.downloadQuality) : undefined);
    await action(mediaJob(item, pl, choice, tab));
    window.close();
  } catch (error) {
    showBanner(error.message, 'error');
  }
}

async function record(el, action) {
  try {
    const r = await api.tabs.sendMessage(tab.id, { type: 'record', action, id: el.id }, { frameId: el.frameId });
    if (r && r.error) showBanner(r.error, 'error');
  } catch (e) {
    showBanner(`Couldn't reach the page: ${e.message}`, 'error');
  }
  setTimeout(() => refresh(true), 300);
}

function copy(url, btn) {
  navigator.clipboard.writeText(url).then(() => {
    btn.textContent = 'Copied';
    setTimeout(() => { btn.textContent = 'Copy link'; }, 1200);
  });
}

// ---- rendering ---------------------------------------------------------------
function showBanner(text, kind = 'info') {
  bannerEl.textContent = text;
  bannerEl.className = `banner ${kind}`;
  bannerEl.hidden = false;
}

function kindLabel(item) {
  if (item.kind === 'hls') return 'HLS';
  if (item.kind === 'dash') return 'DASH';
  return extFromUrl(item.url, item.mime).toUpperCase();
}

function streamDetails(item) {
  const a = analysis.get(item.url);
  if (!a || a.status === 'loading') return { meta: 'Reading playlist…', ok: false };
  if (a.status === 'error') return { meta: `Couldn't read playlist: ${a.error}`, ok: false };
  const pl = a.pl;
  if (pl.drm) return { meta: 'Protected (DRM). This stream can\'t be saved.', ok: false, drm: true };

  if (pl.type === 'master' || pl.type === 'dash') {
    const idx = selected.get(item.url) ?? qualityIndex(pl.variants, state.prefs.downloadQuality);
    const v = pl.variants[idx];
    const select = h('select', {
      onchange: e => { selected.set(item.url, +e.target.value); analyzeVariant(item, +e.target.value); render(); },
    }, pl.variants.map((x, i) => h('option', { value: i, selected: i === idx },
      [x.resolution, formatBitrate(x.bandwidth)].filter(Boolean).join(' · ') || `Variant ${i + 1}`)));
    const m = v.media;
    const parts = [pl.variants.length === 1 ? '1 quality' : `${pl.variants.length} qualities`];
    if (!m || m.error) return { meta: m?.error || 'Checking quality…', ok: false, select };
    if (m.drm) return { meta: 'Protected (DRM). This stream can\'t be saved.', ok: false, drm: true, select };
    if (m && !m.error) {
      if (!m.endList) parts.push('live');
      else {
        parts.push(formatDuration(m.totalDuration));
        if (v.bandwidth) parts.push(`~${formatBytes(v.bandwidth * m.totalDuration / 8)}`);
      }
      if (m.segments.some(s => s.key)) parts.push('AES-128');
    }
    if (pl.audio || (v.audio && pl.audioGroups[v.audio])) parts.push('audio included');
    return { meta: parts.join(' · '), ok: true, select };
  }

  const parts = [`${pl.segments.length} segments`];
  parts.push(pl.endList ? formatDuration(pl.totalDuration) : 'live');
  if (pl.segments.some(s => s.key)) parts.push('AES-128');
  if (pl.segments.some(s => s.map)) parts.push('fMP4');
  return { meta: parts.join(' · '), ok: true };
}

function itemRow(item, el) {
  let meta = [formatBytes(item.size)].filter(Boolean).join(' · ');
  let canDownload = true;
  let select = null;
  let drm = false;

  if (item.kind !== 'file') {
    analyze(item);
    const d = streamDetails(item);
    meta = d.meta; canDownload = d.ok; select = d.select; drm = d.drm;
  }

  const copyBtn = h('button', { class: 'ghost', onclick: e => copy(item.url, e.target) }, 'Copy link');
  return h('li', { class: `item${drm ? ' drm' : ''}` },
    preview(el),
    h('div', { class: 'row' },
      h('span', { class: `badge ${item.kind}` }, kindLabel(item)),
      h('span', { class: 'name', title: item.url }, fileNameFromUrl(item.url))),
    h('div', { class: 'meta' }, meta),
    select && h('div', { class: 'row' }, select),
    h('div', { class: 'actions' },
      h('button', {
        class: 'primary',
        disabled: !canDownload,
        onclick: () => launch(item, download),
      }, 'Download'),
      !drm && !state.drm && !/^audio\//i.test(item.mime) && h('button', {
        disabled: !canDownload,
        onclick: () => launch(item, watch),
      }, 'Watch'),
      copyBtn,
      h('button', { class: 'pin', 'aria-pressed': String(!!item.pinned),
        onclick: () => command('pin', { url: item.url }) }, item.pinned ? 'Unpin' : 'Pin')));
}

function elementRow(el) {
  const desc = [
    el.tag === 'audio' ? 'Audio player' : 'Video player',
    el.width ? `${el.width}×${el.height}` : '',
    formatDuration(el.duration),
    el.isBlob ? 'stream source' : '',
  ].filter(Boolean).join(' · ');
  let action;
  if (el.drm) {
    action = h('span', { class: 'meta' }, 'Protected (DRM), can\'t be recorded');
  } else if (el.recording) {
    const secs = (Date.now() - el.recording) / 1000;
    action = h('button', { class: 'danger', onclick: () => record(el, 'stop') }, `Stop & save (${formatDuration(secs) || '0:00'})`);
  } else {
    action = h('button', { onclick: () => record(el, 'start') }, 'Record');
  }
  return h('li', { class: 'item' }, preview(el), h('div', { class: 'meta strong' }, desc), h('div', { class: 'actions' }, action));
}

function render() {
  siteControls();
  const hidden = childUrls();
  const players = Object.entries(state.elements)
    .flatMap(([frameId, list]) => list.map(e => ({ ...e, frameId: +frameId })));
  const elements = players.filter(el => !currentOnly || el.visible || el.recording);
  const matches = new Map();
  const fragments = [...analysis.values()].filter(a => a.fragments);
  const streams = new Set();
  const items = Object.values(state.items)
    .filter(i => !hidden.has(i.url) && !(i.kind === 'file' && fragments.some(a => a.fragments.has(i.url))))
    .sort((a,b) => b.found - a.found);
  for (const item of items) {
    let el = players.find(p => p.src === item.url);
    // A blob has no manifest URL. Associate only the newest stream per frame.
    if (!el && item.kind !== 'file' && !streams.has(item.frameId)) {
      const blobs = players.filter(p => p.isBlob && p.frameId === item.frameId);
      el = blobs.find(p => p.playing && p.visible) || blobs.find(p => p.visible) || blobs[0];
      streams.add(item.frameId);
    }
    matches.set(item, el);
  }
  const rank = i => (i.pinned ? 4 : 0) + (state.prefs.prioritize && matches.get(i)?.visible ? 2 : 0)
    + (i.kind !== 'file' ? 1 : 0);
  const shown = items.filter(i => !currentOnly || matches.get(i)?.visible).sort((a,b) => rank(b) - rank(a));

  if (state.drm) {
    showBanner('This page uses DRM-protected playback. Protected videos can\'t be saved.', 'warn');
  } else if (bannerEl.classList.contains('warn')) {
    bannerEl.hidden = true;
  }

  listEl.replaceChildren();
  if (shown.length) {
    listEl.append(h('h2', {}, 'Found media'), h('ul', {}, shown.map(i => itemRow(i, matches.get(i)))));
  }
  if (elements.length) {
    listEl.append(
      h('h2', {}, 'Players on this page'),
      h('p', { class: 'hint' }, 'If a video isn\'t listed above, record it while it plays. Recording runs in real time and saves a .webm.'),
      h('ul', {}, elements.map(elementRow)));
  }
  if (state.enabled && !shown.length && !elements.length) {
    listEl.append(h('p', { class: 'empty' }, currentOnly ? 'No visible players found. Try All detected.' : 'Start playing a video to detect media.'));
  }
}

async function refresh(force = false) {
  state = await api.runtime.sendMessage({ type: 'getTab', tabId: tab.id });
  if (state.error) return showBanner(state.error, 'error');
  for (const url of analysis.keys()) if (!state.items[url]) {
    analysis.delete(url);
    selected.delete(url);
  }
  const sig = JSON.stringify(state) + (state.until > 0 ? Math.floor(Date.now()/60000) : '') + (Object.values(state.elements).flat().some(e => e.recording) ? Date.now() : '');
  if (force || sig !== lastSig) {
    lastSig = sig;
    render();
  }
}

if (!/^https?:/i.test(tab.url || '')) {
  listEl.replaceChildren(h('p', { class: 'empty' }, 'This page can\'t be scanned. Open a normal web page.'));
} else {
  await refresh(true);
  setInterval(refresh, 1000);
}
