import { fetchDash } from '../lib/dash.js';
import { fetchPlaylist } from '../lib/hls.js';
import {
  h, formatBytes, formatDuration, formatBitrate, safeName, fileNameFromUrl, extFromUrl,
} from '../lib/util.js';

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const listEl = document.getElementById('list');
const bannerEl = document.getElementById('banner');

const analysis = new Map();   // url -> {status:'loading'|'ok'|'error', pl?, error?}
const selected = new Map();   // master url -> variant index
let state = { items: {}, elements: {}, drm: null };
let lastSig = '';

document.getElementById('clear').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'clear', tabId: tab.id });
  analysis.clear();
  selected.clear();
  refresh(true);
});

async function prepare(url, referer) {
  const result = await chrome.runtime.sendMessage({ type: 'prepare', url, referer: referer || tab.url });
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
      if (pl.type === 'master' && pl.variants.length) await analyzeVariant(item, 0);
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
async function downloadFile(item) {
  const ext = extFromUrl(item.url, item.mime);
  try {
    await chrome.downloads.download({
      url: item.url,
      filename: `${safeName(tab.title)}.${ext}`,
      conflictAction: 'uniquify',
    });
    window.close();
  } catch (e) {
    showBanner(`Download failed: ${e.message}`, 'error');
  }
}

async function downloadStream(item) {
  const a = analysis.get(item.url);
  const pl = a && a.pl;
  const tracks = [];
  let quality = '';
  if (pl?.type === 'dash') {
    const index = selected.get(item.url) || 0;
    const v = pl.variants[index];
    quality = v.resolution ? v.resolution.split('x').pop() + 'p' : '';
    tracks.push({ url: item.url, label: 'video', dashIndex: index });
  } else if (pl && pl.type === 'master') {
    const v = pl.variants[selected.get(item.url) || 0];
    tracks.push({ url: v.url, label: 'video' });
    quality = v.resolution ? v.resolution.split('x')[1] + 'p' : '';
    const group = v.audio && pl.audioGroups[v.audio];
    if (group && group.length) {
      const r = group.find(x => x.default) || group[0];
      if (r.url !== v.url) tracks.push({ url: r.url, label: 'audio' });
    }
  } else {
    tracks.push({ url: item.url, label: 'video' });
  }
  const id = `job-${Date.now()}`;
  await chrome.storage.session.set({
    [id]: {
      tracks,
      title: safeName(tab.title) + (quality ? ` ${quality}` : ''),
      pageUrl: item.pageUrl || tab.url,
    },
  });
  await chrome.tabs.create({ url: chrome.runtime.getURL(`downloader/downloader.html#${id}`), index: tab.index + 1 });
  window.close();
}

async function record(el, action) {
  try {
    const r = await chrome.tabs.sendMessage(tab.id, { type: 'record', action, id: el.id }, { frameId: el.frameId });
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
    const idx = pl.variants[selected.get(item.url)] ? selected.get(item.url) : 0;
    const v = pl.variants[idx];
    const select = h('select', {
      onchange: e => { selected.set(item.url, +e.target.value); analyzeVariant(item, +e.target.value); render(); },
    }, pl.variants.map((x, i) => h('option', { value: i, selected: i === idx },
      [x.resolution, formatBitrate(x.bandwidth)].filter(Boolean).join(' · ') || `Variant ${i + 1}`)));
    const m = v.media;
    const parts = [`${pl.variants.length} qualities`];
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

function itemRow(item) {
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
    h('div', { class: 'row' },
      h('span', { class: `badge ${item.kind}` }, kindLabel(item)),
      h('span', { class: 'name', title: item.url }, fileNameFromUrl(item.url))),
    h('div', { class: 'meta' }, meta),
    select && h('div', { class: 'row' }, select),
    h('div', { class: 'actions' },
      h('button', {
        class: 'primary',
        disabled: !canDownload,
        onclick: () => (item.kind !== 'file' ? downloadStream(item) : downloadFile(item)),
      }, 'Download'),
      copyBtn));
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
  return h('li', { class: 'item' }, h('div', { class: 'meta strong' }, desc), h('div', { class: 'actions' }, action));
}

function render() {
  const hidden = childUrls();
  const items = Object.values(state.items)
    .filter(i => !hidden.has(i.url) && !(i.kind === 'file' &&
      [...analysis.values()].some(a => a.fragments?.has(i.url))))
    .sort((a, b) => Number(a.kind === 'file') - Number(b.kind === 'file') || b.found - a.found);
  const elements = Object.entries(state.elements)
    .flatMap(([frameId, list]) => list.map(e => ({ ...e, frameId: +frameId })));

  if (state.drm) {
    showBanner('This page uses DRM-protected playback. Protected videos can\'t be saved.', 'warn');
  } else if (bannerEl.classList.contains('warn')) {
    bannerEl.hidden = true;
  }

  listEl.replaceChildren();
  if (items.length) {
    listEl.append(h('h2', {}, 'Found media'), h('ul', {}, items.map(itemRow)));
  }
  if (elements.length) {
    listEl.append(
      h('h2', {}, 'Players on this page'),
      h('p', { class: 'hint' }, 'If a video isn\'t listed above, record it while it plays. Recording runs in real time and saves a .webm.'),
      h('ul', {}, elements.map(elementRow)));
  }
  if (!items.length && !elements.length) {
    listEl.append(h('p', { class: 'empty' }, 'No media found yet. Start playing the video, then open this again.'));
  }
}

async function refresh(force = false) {
  state = await chrome.runtime.sendMessage({ type: 'getTab', tabId: tab.id });
  const sig = JSON.stringify(state) + (Object.values(state.elements).flat().some(e => e.recording) ? Date.now() : '');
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
