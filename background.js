import { api } from './lib/api.js';
import { removeTemporary } from './lib/temporary.js';
import { defaults, readSettings, hostname, modeFor } from './lib/settings.js';
// Service worker: watches network traffic for media, keeps a per-tab list,
// and sets Referer/Origin headers for the extension's own fetches so that
// CDNs that check them still serve playlists and segments.

const MEDIA_EXT = /\.(mp4|m4v|webm|mkv|mov|ogv|flv|avi|mp3|m4a|aac|ogg|oga|opus|wav|flac)(?:$|[?#])/i;
const SEGMENT_EXT = /\.(ts|m4s|cmfv|cmfa|m4f|m4i)(?:$|[?#])/i;
let tabs = {};
let settings;
const ready = Promise.all([
  api.storage.session.get('tabs'), readSettings(), api.tabs.query({}),
]).then(([session, prefs, open]) => {
  settings = prefs;
  for (const tab of open) {
    const host = hostname(tab.url || '');
    if (!host) continue;
    const saved = session.tabs?.[tab.id];
    tabs[tab.id] = saved?.host === host ? saved : fresh(host);
  }
  api.alarms.create('prune', { periodInMinutes: 1 });
});

let saveTimer;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    api.storage.session.set({ tabs });
  }, 200);
}

function fresh(host, until = 0) {
  return { host, until, items: {}, elements: {}, drm: null, excluded: [] };
}

function enabled(t) {
  const mode = modeFor(t?.host, settings);
  return mode === 'automatic' || (mode === 'manual' && (t.until === -1 || t.until > Date.now()));
}

function updateBadge(tabId) {
  const t = tabs[tabId];
  const n = Object.keys(t?.items || {}).length;
  api.action.setBadgeBackgroundColor({ tabId, color: t?.drm ? '#b3261e' : '#1a73e8' }).catch(() => {});
  api.action.setBadgeText({ tabId, text: n ? String(n) : '' }).catch(() => {});
}

function syncPage(id) {
  api.tabs.sendMessage(Number(id), { type: 'detection', enabled: enabled(tabs[id]) }).catch(() => {});
}

function allowed(item) {
  if (!settings.audio && (item.tag === 'audio' || /^audio\//i.test(item.mime) ||
    /\.(mp3|m4a|aac|oga|opus|wav|flac)(?:[?#]|$)/i.test(item.url))) return false;
  if (!settings.animated && item.animated) return false;
  return !item.size || item.size >= settings.minSize * 1024;
}

function pauseDetection(id) {
  const t = tabs[id];
  t.until = 0;
  for (const item of Object.values(t.items)) {
    if (item.active) item.last = Date.now();
    item.active = false;
  }
  t.elements = {};
  syncPage(id);
  save();
}

function prune(id) {
  const t = tabs[id];
  if (!t) return;
  const now = Date.now();
  if (t.until > 0 && t.until <= now) {
    pauseDetection(id);
  }
  // A MediaSource player exposes only a blob URL. Keep the newest manifest
  // in each playing frame fresh without retaining the whole scroll history.
  const playingStreams = new Set();
  for (const [frameId, elements] of Object.entries(t.elements)) {
    if (!elements.some(el => el.isBlob && el.playing)) continue;
    const stream = Object.values(t.items).filter(i => i.kind !== 'file' && i.frameId === Number(frameId))
      .sort((a,b) => b.found - a.found)[0];
    if (stream) playingStreams.add(stream);
  }
  let count = 0;
  let changed = false;
  for (const item of Object.values(t.items).sort((a,b) => b.last - a.last || b.found - a.found)) {
    if (item.kind !== 'file' && playingStreams.has(item)) item.last = now;
    const pinned = settings.keepPinned && item.pinned;
    const expired = settings.expiry && !item.active && now - item.last >= settings.expiry * 60000;
    if (!allowed(item) || (!pinned && (expired || ++count > settings.limit))) {
      delete t.items[item.url];
      changed = true;
    }
  }
  if (changed) { save(); updateBadge(Number(id)); }
}

function addItem(id, item) {
  const t = tabs[id];
  if (!t) return;
  if (item.kind === 'file' && item.xhr) {
    const url = new URL(item.url);
    if (/[_-]\d+k[_-](?:\d+|init)\.m4[av]$/i.test(url.pathname) &&
        Object.values(t.items).some(other => other.kind === 'dash' &&
          other.frameId === item.frameId && new URL(other.url).origin === url.origin)) return;
  }
  const old = t.items[item.url];
  const now = Date.now();
  const next = { found: now, ...old, ...item, last: now };
  if (item.source === 'page' && old?.source === 'network') {
    Object.assign(next, { kind: old.kind, mime: old.mime, source: old.source });
  }
  next.size = item.size || old?.size || 0;
  const element = t.elements[item.frameId]?.find(el => el.src === item.url);
  if (element) next.animated = element.animated;
  if (item.source === 'network' && next.size) {
    t.excluded = t.excluded.filter(url => url !== item.url);
    if (next.size < settings.minSize * 1024) {
      if (element) t.elements[item.frameId] = t.elements[item.frameId].filter(el => el !== element);
      t.excluded = [...t.excluded.slice(-199), item.url];
    }
  }
  if (!allowed(next) || t.excluded.includes(item.url)) {
    delete t.items[item.url];
  } else {
    t.items[item.url] = next;
    prune(id);
  }
  save();
  if (!old || !t.items[item.url]) updateBadge(id);
}

function reportElements(id, sender, list) {
  const t = tabs[id];
  const frame = sender.frameId;
  const previous = t.elements[frame] || [];
  for (const el of list) {
    if (!settings.animated && el.animated && !t.excluded.includes(el.src)) {
      t.excluded = [...t.excluded.slice(-199), el.src];
    }
  }
  const current = list.filter(el => allowed({ ...el, url: el.src }) && !t.excluded.includes(el.src));
  t.elements[frame] = current.sort((a,b) => Number(b.recording > 0) - Number(a.recording > 0) ||
    Number(b.visible) - Number(a.visible)).slice(0, settings.limit);
  for (const item of Object.values(t.items)) {
    if (item.frameId !== frame) continue;
    const player = current.find(el => el.src === item.url);
    const active = !!player?.playing;
    if (active || item.active) item.last = Date.now();
    item.active = active;
    if (!settings.animated && list.some(el => el.animated && el.src === item.url)) delete t.items[item.url];
  }
  for (const el of [...t.elements[frame]].reverse()) {
    if (!/^https?:/i.test(el.src)) continue;
    const prior = previous.find(p => p.src === el.src);
    if (prior && prior.visible === el.visible && prior.playing === el.playing) continue;
    addItem(id, { url: el.src, frameId: frame, kind: classify(el.src, '') || 'file',
      tag: el.tag, animated: el.animated, active: el.playing, pageUrl: sender.url, source: 'page' });
  }
  updateBadge(id);
  save();
}

api.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === 'prune') ready.then(() => Object.keys(tabs).forEach(prune));
});

async function changeSettings(msg) {
  const next = { ...settings, rules: { ...settings.rules } };
  if (msg.host) {
    if (msg.mode === 'inherit') delete next.rules[msg.host];
    else if (['automatic','manual','blocked'].includes(msg.mode)) next.rules[msg.host] = msg.mode;
  } else if (msg.key !== 'rules' && Object.hasOwn(defaults, msg.key)) {
    next[msg.key] = msg.value;
  }
  await api.storage.local.set({ settings: next });
  const old = settings;
  settings = next;
  if (old.resume && !next.resume) {
    const all = await api.storage.local.get(null);
    await api.storage.local.remove(Object.keys(all).filter(key => key.startsWith('position-')));
  }
  for (const [id,t] of Object.entries(tabs)) {
    const mode = modeFor(t.host, next);
    const changed = modeFor(t.host, old) !== mode;
    if (changed) {
      tabs[id] = fresh(t.host);
      updateBadge(Number(id));
    }
    if (changed || ['audio','animated','minSize','limit'].includes(msg.key)) {
      if (msg.key === 'minSize' || msg.key === 'animated') {
        tabs[id].excluded = [];
        for (const item of Object.values(tabs[id].items)) {
          if (!allowed(item)) tabs[id].excluded.push(item.url);
        }
      }
      syncPage(id);
    }
    prune(id);
  }
  save();
}

// Firefox for Android has no context menus.
if (api.contextMenus) api.runtime.onInstalled.addListener(() => {
  const create = () => api.contextMenus.create({
    id: 'detect-video', title: 'Detect this video', contexts: ['video'], documentUrlPatterns: ['http://*/*','https://*/*'],
  });
  if (globalThis.browser) api.contextMenus.removeAll().then(create);
  else api.contextMenus.removeAll(create);
});
api.contextMenus?.onClicked.addListener((info, tab) => ready.then(() => {
  const t = tabs[tab.id];
  if (!t || modeFor(t.host, settings) === 'blocked' || info.menuItemId !== 'detect-video') return;
  if (/^https?:/i.test(info.srcUrl)) {
    addItem(tab.id, { url: info.srcUrl, frameId: info.frameId || 0, pageUrl: info.frameUrl || tab.url,
      kind: classify(info.srcUrl, '') || 'file', source: 'context' });
  } else if (!enabled(t)) {
    t.until = Date.now() + 300000;
    syncPage(tab.id);
    save();
  }
}));

// ---- classification -----------------------------------------------------
function header(headers, name) {
  const h = headers.find(x => x.name.toLowerCase() === name);
  return h ? h.value : '';
}

function classify(url, contentType) {
  const ct = (contentType || '').toLowerCase().split(';')[0].trim();
  let path = url;
  try { path = new URL(url).pathname; } catch {}
  if (ct.includes('mpegurl') || /\.m3u8$/i.test(path)) return 'hls';
  if (ct === 'application/dash+xml' || /\.mpd$/i.test(path)) return 'dash';
  if (ct === 'video/mp2t' || ct === 'video/iso.segment' || SEGMENT_EXT.test(path)) return null;
  if (ct.startsWith('video/') || ct.startsWith('audio/') || MEDIA_EXT.test(path)) return 'file';
  return null;
}

function totalSize(details) {
  const headers = details.responseHeaders || [];
  const range = header(headers, 'content-range'); // "bytes 0-1023/123456"
  const m = range.match(/\/(\d+)\s*$/);
  if (m) return parseInt(m[1], 10);
  if (details.statusCode === 200) {
    const len = parseInt(header(headers, 'content-length'), 10);
    if (len > 0) return len;
  }
  return 0;
}

// ---- network watching (listeners registered synchronously) ---------------
api.webRequest.onBeforeRequest.addListener(
  d => { if (d.tabId >= 0) ready.then(() => {
    const host = hostname(d.url);
    const old = tabs[d.tabId];
    tabs[d.tabId] = fresh(host, old?.host === host ? old.until : 0);
    save();
    updateBadge(d.tabId);
  }); },
  { urls: ['<all_urls>'], types: ['main_frame'] }
);

api.webRequest.onHeadersReceived.addListener(
  details => {
    if (details.tabId < 0) return;
    const source = details.initiator || details.documentUrl || details.originUrl || '';
    if (/^(chrome|moz)-extension:/.test(source)) return;
    if (details.statusCode !== 304 && (details.statusCode < 200 || details.statusCode >= 300)) return;
    const ct = header(details.responseHeaders || [], 'content-type');
    const kind = classify(details.url, ct);
    if (!kind) return;
    const size = kind === 'file' ? totalSize(details) : 0;
    ready.then(() => enabled(tabs[details.tabId]) && addItem(details.tabId, {
      url: details.url,
      frameId: details.frameId,
      xhr: details.type === 'xmlhttprequest',
      kind,
      mime: ct.split(';')[0],
      size,
      pageUrl: /^https?:/.test(source) ? new URL(source).origin + '/' : '',
      source: 'network',
    }));
  },
  { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'object', 'other', 'main_frame', 'sub_frame'] },
  ['responseHeaders']
);

api.tabs.onRemoved.addListener(tabId => ready.then(async () => {
  delete tabs[tabId];
  save();
  const key = 'media-tab-' + tabId;
  const id = (await api.storage.session.get(key))[key];
  if (id) {
    await api.storage.session.remove([key, id]);
    if (id.startsWith('downloader-')) await removeTemporary(id).catch(() => {});
  }
}));

// ---- Referer/Origin for our own requests --------------------------------
function ruleId(host) {
  let h = 0;
  for (const c of host) h = (h * 31 + c.charCodeAt(0)) | 0;
  return (Math.abs(h) % 2000000000) + 1;
}

async function prepareHeaders(url, referer) {
  let host, origin;
  try {
    host = new URL(url).hostname;
    origin = new URL(referer).origin;
  } catch { return; }
  const id = ruleId(host);
  await api.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [id],
    addRules: [{
      id,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'Referer', operation: 'set', value: referer },
          { header: 'Origin', operation: 'set', value: origin },
        ],
      },
      condition: {
        requestDomains: [host],
        initiatorDomains: [new URL(api.runtime.getURL('/')).hostname],
        resourceTypes: ['xmlhttprequest', 'media', 'other'],
      },
    }],
  });
}

// ---- messages -----------------------------------------------------------
let changes = Promise.resolve();
api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    await ready;
    const internal = sender.url?.startsWith(api.runtime.getURL(''));
    const tabId = internal ? msg.tabId : sender.tab?.id;
    if (!internal) {
      if (!sender.tab || !['elements','drm','detectionStatus'].includes(msg.type)) return {};
      tabs[tabId] ||= fresh(hostname(sender.tab.url || ''));
      if (msg.type === 'detectionStatus') return { enabled: enabled(tabs[tabId]) };
      if (!enabled(tabs[tabId])) return {};
      if (msg.type === 'elements') reportElements(tabId, sender, msg.list);
      else {
        tabs[tabId].drm = msg.keySystem || 'unknown';
        save();
        updateBadge(tabId);
      }
      return {};
    }
    if (msg.type === 'prepare') {
      await prepareHeaders(msg.url, msg.referer);
      return {};
    }
    if (msg.type === 'settings') {
      changes = changes.catch(() => {}).then(() => changeSettings(msg));
      await changes;
      return {};
    }
    if (!tabs[tabId]) tabs[tabId] = fresh(hostname((await api.tabs.get(tabId)).url || ''));
    const t = tabs[tabId];
    const mode = modeFor(t.host, settings);
    prune(tabId);
    switch (msg.type) {
      case 'getTab': {
        const { host, until, elements, drm } = t;
        const items = Object.fromEntries(Object.entries(t.items).map(([url, { last, ...item }]) => [url, item]));
        const { rules, ...prefs } = settings;
        const inherited = { ...rules };
        delete inherited[host];
        return { items, elements, drm, host, mode, until, prefs, inherited: modeFor(host, { ...settings, rules: inherited }), enabled: enabled(t), rule: rules[host] || 'inherit' };
      }
      case 'temporary':
        if (mode !== 'manual') return {};
        t.until = msg.duration === 'tab' ? -1 : msg.duration === 'five' ? Date.now() + 300000 : 0;
        if (!t.until) pauseDetection(tabId);
        else syncPage(tabId);
        break;
      case 'pin':
        if (t.items[msg.url]) t.items[msg.url].pinned = !t.items[msg.url].pinned;
        prune(tabId);
        break;
      case 'clear':
        t.items = {};
        updateBadge(tabId);
        break;
    }
    save();
    return {};
  })().then(sendResponse, e => sendResponse({ error: e.message }));
  return true;
});
