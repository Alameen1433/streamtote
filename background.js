// Service worker: watches network traffic for media, keeps a per-tab list,
// and sets Referer/Origin headers for the extension's own fetches so that
// CDNs that check them still serve playlists and segments.

const MEDIA_EXT = /\.(mp4|m4v|webm|mkv|mov|ogv|flv|avi|mp3|m4a|aac|ogg|oga|opus|wav|flac)(?:$|[?#])/i;
const SEGMENT_EXT = /\.(ts|m4s|cmfv|cmfa|m4f|m4i)(?:$|[?#])/i;
const MIN_FILE_SIZE = 64 * 1024; // ignore tiny media (beacons, UI sounds)

// ---- state --------------------------------------------------------------
// tabs[tabId] = { items: {url: item}, elements: {frameId: [...]}, drm: string|null }
let tabs = {};
const ready = chrome.storage.session.get('tabs').then(r => { tabs = r.tabs || {}; });
let saveTimer = null;

function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => chrome.storage.session.set({ tabs }), 250);
}

function tabState(tabId) {
  return (tabs[tabId] ||= { items: {}, elements: {}, drm: null });
}

function updateBadge(tabId) {
  const t = tabs[tabId];
  const n = t ? Object.keys(t.items).length : 0;
  chrome.action.setBadgeBackgroundColor({ tabId, color: t && t.drm ? '#b3261e' : '#1a73e8' }).catch(() => {});
  chrome.action.setBadgeText({ tabId, text: n ? String(n) : '' }).catch(() => {});
}

function resetTab(tabId) {
  delete tabs[tabId];
  save();
  updateBadge(tabId);
}

function addItem(tabId, item) {
  const t = tabState(tabId);
  // Some DASH players fetch fragments named e.g. bbb_3840x2160_12000k_19.m4v.
  // Avoid growing tab storage on every request, while keeping standalone M4V files.
  if (item.kind === 'file' && item.xhr) {
    const url = new URL(item.url);
    if (/[_-]\d+k[_-](?:\d+|init)\.m4[av]$/i.test(url.pathname) &&
        Object.values(t.items).some(other => other.kind === 'dash' &&
          other.frameId === item.frameId && new URL(other.url).origin === url.origin)) return;
  }
  const existing = t.items[item.url];
  if (existing) {
    // A player can report an extensionless src before the response arrives.
    if (item.source === 'network') {
      Object.assign(existing, item, {
        size: item.size || existing.size,
        pageUrl: item.pageUrl || existing.pageUrl,
      });
      save();
    }
    return;
  }
  t.items[item.url] = { ...item, found: Date.now() };
  save();
  updateBadge(tabId);
}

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
chrome.webRequest.onBeforeRequest.addListener(
  d => { if (d.tabId >= 0) ready.then(() => resetTab(d.tabId)); },
  { urls: ['<all_urls>'], types: ['main_frame'] }
);

chrome.webRequest.onHeadersReceived.addListener(
  details => {
    if (details.tabId < 0) return;
    if (details.initiator && details.initiator.startsWith('chrome-extension://')) return;
    if (details.statusCode !== 304 && (details.statusCode < 200 || details.statusCode >= 300)) return;
    const ct = header(details.responseHeaders || [], 'content-type');
    const kind = classify(details.url, ct);
    if (!kind) return;
    const size = kind === 'file' ? totalSize(details) : 0;
    if (kind === 'file' && size && size < MIN_FILE_SIZE) return;
    ready.then(() => addItem(details.tabId, {
      url: details.url,
      frameId: details.frameId,
      xhr: details.type === 'xmlhttprequest',
      kind,
      mime: ct.split(';')[0],
      size,
      pageUrl: /^https?:/.test(details.initiator) ? details.initiator + '/' : '',
      source: 'network',
    }));
  },
  { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'object', 'other', 'main_frame', 'sub_frame'] },
  ['responseHeaders']
);

chrome.tabs.onRemoved.addListener(tabId => ready.then(async () => {
  delete tabs[tabId];
  save();
  const key = 'media-tab-' + tabId;
  const id = (await chrome.storage.session.get(key))[key];
  if (id) await chrome.storage.session.remove([key, id]);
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
  await chrome.declarativeNetRequest.updateSessionRules({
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
        initiatorDomains: [chrome.runtime.id],
        resourceTypes: ['xmlhttprequest', 'media', 'other'],
      },
    }],
  });
}

// ---- messages -----------------------------------------------------------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    await ready;
    const tabId = sender.url === chrome.runtime.getURL('popup/popup.html') ? msg.tabId : sender.tab?.id;
    switch (msg.type) {
      case 'elements': {
        // from content script: <video>/<audio> elements in one frame
        const t = tabState(tabId);
        t.elements[sender.frameId] = msg.list;
        for (const el of msg.list) {
          if (/^https?:/i.test(el.src)) {
            const kind = classify(el.src, '') || 'file';
            addItem(tabId, { url: el.src, frameId: sender.frameId, kind, mime: '', size: 0, pageUrl: sender.url || '', source: 'page' });
          }
        }
        save();
        return {};
      }
      case 'drm': {
        const t = tabState(tabId);
        t.drm = msg.keySystem || 'unknown';
        save();
        updateBadge(tabId);
        return {};
      }
      case 'getTab':
        return tabs[tabId] || { items: {}, elements: {}, drm: null };
      case 'clear':
        resetTab(tabId);
        return {};
      case 'prepare':
        await prepareHeaders(msg.url, msg.referer);
        return {};
      default:
        return {};
    }
  })().then(sendResponse, e => sendResponse({ error: e.message }));
  return true; // async response
});
