// HLS download engine: fetches a media playlist's segments in parallel,
// decrypts AES-128 segments, and joins them in order into one file.
// MPEG-TS segments are remuxed to MP4 with mux.js when it is available;
// fMP4 (EXT-X-MAP) segments are joined as-is into an .mp4.
// Works in any environment with fetch + WebCrypto (extension page or Node).

import { RequestGate, sleep } from './rate-limit.js';
import { parsePlaylist } from './m3u8.js';

export class DrmError extends Error {}

function checkResponse(res) {
  if (res.ok) return;
  const error = new Error(res.status === 429
    ? 'HTTP 429. The server is still limiting requests. Wait before trying again.'
    : 'HTTP ' + res.status);
  error.status = res.status;
  error.retryAfter = res.headers.get('Retry-After');
  throw error;
}

export async function fetchPlaylist(url, signal) {
  const res = await fetch(url, { signal, credentials: 'include' });
  checkResponse(res);
  return parsePlaylist(await res.text(), res.url || url);
}

export async function fetchBytes(url, byteRange, signal) {
  const headers = {};
  if (byteRange) {
    headers.Range = `bytes=${byteRange.offset}-${byteRange.offset + byteRange.length - 1}`;
  }
  const res = await fetch(url, { signal, headers, credentials: 'include' });
  checkResponse(res);
  if (/^text\/html/i.test(res.headers.get('content-type'))) throw new Error('Received HTML instead of media');
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!bytes.length) throw new Error('Empty media response');
  if (!byteRange) return bytes;
  const { offset, length } = byteRange;
  if (res.status === 200 && bytes.length >= offset + length) return bytes.slice(offset, offset + length);
  const range = res.headers.get('content-range');
  if (res.status !== 206 || bytes.length !== length ||
      (range && !range.startsWith(`bytes ${offset}-${offset + length - 1}/`))) {
    throw new Error('Incorrect media byte range');
  }
  return bytes;
}

function hexToBytes(hex) {
  const h = hex.replace(/^0x/i, '').padStart(32, '0');
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
  return out;
}

// Default IV is the segment's media sequence number as a 128-bit big-endian int.
function seqToIv(seq) {
  const iv = new Uint8Array(16);
  let n = seq;
  for (let i = 15; i >= 8 && n > 0; i--) { iv[i] = n & 0xff; n = Math.floor(n / 256); }
  return iv;
}

function looksLikeTs(bytes) {
  return bytes.length >= 188 && bytes[0] === 0x47 && bytes[188 % bytes.length] === 0x47;
}

export class HlsDownload {
  /**
   * @param {object} o
   * @param {string} o.url         media playlist URL (not a master)
   * @param {number} [o.threads]   parallel segment fetches
   * @param {object} [o.muxjs]     mux.js global; omit to keep raw .ts
   * @param {boolean} [o.remux]    remux TS to MP4 (default true when muxjs given)
   * @param {(url:string)=>Promise<void>} [o.prepareUrl] hook run before each new host is fetched
   * @param {(p:object)=>void} [o.onProgress]
   * @param {(msg:string)=>void} [o.onLog]
   */
  constructor(o) {
    this.gate = o.gate || new RequestGate();
    this.url = o.url;
    this.playlist = o.playlist;
    this.threads = Math.max(1, Math.min(16, o.threads || 6));
    this.muxjs = o.muxjs || null;
    this.remux = o.remux !== false && !!this.muxjs;
    this.prepareUrl = o.prepareUrl || (async () => {});
    this.onProgress = o.onProgress || (() => {});
    this.onLog = o.onLog || (() => {});

    this.queue = [];        // segments, in playlist order
    this.next = 0;          // next queue index to fetch
    this.written = 0;       // next queue index to append to output
    this.results = new Map();
    this.parts = [];        // output chunks
    this.bytesIn = 0;
    this.live = false;
    this.endList = false;
    this.stopRequested = false;
    this.abort = new AbortController();
    this.keyCache = new Map();
    this.initCache = new Map();
    this.lastInit = null;
    this.waiters = [];
    this.mode = null;       // 'fmp4' | 'ts-mp4' | 'ts' | 'raw'
    this.rawExt = 'ts';
    this.preparedHosts = new Map();
  }

  // Finish early: keep what's downloaded so far (used for live streams).
  stop() {
    this.stopRequested = true;
    this.queue.length = Math.min(this.queue.length, this.next);
    this.wake();
  }

  cancel() {
    this.cancelled = true;
    this.abort.abort();
    this.wake();
  }

  wake() { this.waiters.splice(0).forEach(r => r()); }

  async prep(url) {
    let host;
    try { host = new URL(url).host; } catch { return; }
    if (!this.preparedHosts.has(host)) {
      this.preparedHosts.set(host, this.prepareUrl(url));
    }
    await this.preparedHosts.get(host);
  }

  async loadPlaylist() {
    await this.prep(this.url);
    const pl = await this.withRetry(() => fetchPlaylist(this.url, this.abort.signal), 1);
    if (pl.type !== 'media') throw new Error('Expected a media playlist, got a master playlist');
    if (pl.drm) throw new DrmError('This stream is DRM-protected and cannot be saved.');
    return pl;
  }

  addSegments(pl) {
    const lastSeq = this.queue.length ? this.queue[this.queue.length - 1].seq : -1;
    let added = 0;
    for (const s of pl.segments) {
      if (s.seq > lastSeq) { this.queue.push(s); added++; }
    }
    if (pl.endList) this.endList = true;
    if (added || this.endList) this.wake();
    return added;
  }

  async run() {
    const pl = this.playlist || await this.loadPlaylist();
    this.live = !pl.endList;
    this.targetDuration = pl.targetDuration || 6;
    this.addSegments(pl);
    if (!this.queue.length) throw new Error('Playlist has no segments');
    this.started = Date.now();
    this.speedSamples = [];
    if (this.live) this.onLog('Live stream: recording until you press Stop & save.');

    const refresher = this.live ? this.refreshLoop() : null;
    const workers = Array.from({ length: this.threads }, () => this.worker().catch(error => {
      this.cancel();
      throw error;
    }));
    const results = await Promise.allSettled(workers);
    this.stopRequested = true;
    this.wake();
    if (refresher) await refresher.catch(() => {});

    if (this.fatal) throw this.fatal;
    const failed = results.find(r => r.status === 'rejected');
    if (failed) throw failed.reason;
    if (this.cancelled) throw new Error('Cancelled');
    this.drain();
    if (!this.parts.length) throw new Error('Nothing was downloaded');
    return this.output();
  }

  liveFinished() {
    return !this.live || this.stopRequested || this.endList;
  }

  async refreshLoop() {
    while (!this.liveFinished() && !this.cancelled) {
      await sleep(Math.max(2000, this.targetDuration * 1000 * 0.75));
      if (this.liveFinished() || this.cancelled) break;
      try {
        const pl = await this.loadPlaylist();
        if (this.stopRequested || this.cancelled) return;
        this.addSegments(pl);
        this.report();
      } catch (e) {
        if (e instanceof DrmError) { this.fatal = e; this.cancel(); return; }
        this.onLog(`Playlist refresh failed: ${e.message}`);
      }
    }
  }

  async worker() {
    let owner = false;
    while (!this.cancelled) {
      // Retire spare workers after throttling, preserving any assigned segments.
      if (this.gate.spacing && !owner) {
        if (this.slowWorker) return;
        this.slowWorker = owner = true;
      }
      if (this.next >= this.queue.length) {
        if (this.liveFinished()) return;
        await new Promise(r => this.waiters.push(r));
        continue;
      }
      const i = this.next++;
      const seg = this.queue[i];
      let data;
      try {
        data = await this.fetchSegment(seg);
      } catch (e) {
        if (this.cancelled) return;
        if (this.live) {
          this.onLog(`Skipped segment ${seg.seq}: ${e.message}`);
          data = new Uint8Array(0);
        } else {
          this.cancel();
          throw new Error(`Segment ${i + 1} failed: ${e.message}`);
        }
      }
      this.results.set(i, data);
      this.drain();
      this.report();
    }
  }

  async withRetry(fn, tries = 4) {
    const signal = this.abort.signal;
    let limited = 0;
    let failures = 0;
    for (;;) {
      await this.gate.wait(signal);
      try {
        return await fn();
      } catch (e) {
        signal.throwIfAborted();
        if (e.status === 429) {
          this.gate.pause(e.retryAfter, limited);
          if (++limited > 4) throw e;
          continue;
        }
        if (++failures >= tries) throw e;
        await sleep(500 * 2 ** (failures - 1), signal);
      }
    }
  }

  async getKey(url) {
    if (!this.keyCache.has(url)) {
      this.keyCache.set(url, (async () => {
        await this.prep(url);
        const raw = await this.withRetry(() => fetchBytes(url, null, this.abort.signal));
        if (raw.length !== 16) throw new Error(`AES key has ${raw.length} bytes, expected 16`);
        return crypto.subtle.importKey('raw', raw, { name: 'AES-CBC' }, false, ['decrypt']);
      })());
    }
    return this.keyCache.get(url);
  }

  async getInit(map) {
    const id = map.url + (map.byteRange ? `@${map.byteRange.offset}` : '');
    if (!this.initCache.has(id)) {
      this.initCache.set(id, (async () => {
        await this.prep(map.url);
        return this.withRetry(() => fetchBytes(map.url, map.byteRange, this.abort.signal));
      })());
    }
    return { id, bytes: await this.initCache.get(id) };
  }

  async fetchSegment(seg) {
    await this.prep(seg.url);
    let bytes = await this.withRetry(() => fetchBytes(seg.url, seg.byteRange, this.abort.signal));
    this.bytesIn += bytes.length;
    this.speedSamples.push([Date.now(), bytes.length]);
    if (seg.key) {
      const key = await this.getKey(seg.key.url);
      const iv = seg.key.iv ? hexToBytes(seg.key.iv) : seqToIv(seg.seq);
      bytes = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, bytes));
    }
    const init = seg.map ? await this.getInit(seg.map) : null;
    return { bytes, init };
  }

  // Append finished segments to the output strictly in playlist order.
  drain() {
    while (this.results.has(this.written)) {
      const r = this.results.get(this.written);
      this.results.delete(this.written);
      this.written++;
      if (r.bytes && r.bytes.length) this.append(r);
    }
  }

  append({ bytes, init }) {
    if (!this.mode) {
      if (init) this.mode = 'fmp4';
      else if (looksLikeTs(bytes)) this.mode = this.remux ? 'ts-mp4' : 'ts';
      else {
        this.mode = 'raw';
        const m = this.queue[0].url.match(/\.([a-z0-9]{2,4})(?:[?#]|$)/i);
        this.rawExt = m ? m[1].toLowerCase() : 'bin';
      }
      if (this.mode === 'ts-mp4') this.setupTransmuxer();
    }

    if (this.mode === 'fmp4') {
      if (init && init.id !== this.lastInit) {
        this.parts.push(init.bytes);
        this.lastInit = init.id;
      }
      this.parts.push(bytes);
    } else if (this.mode === 'ts-mp4') {
      try {
        this.tm.push(bytes);
        this.tm.flush();
      } catch (e) {
        throw new Error(`MP4 remux failed (${e.message}). Try again with "Keep as .ts".`);
      }
      if (!this.gotMuxOutput) {
        // mux.js produced nothing for the first segment: fall back to raw TS.
        this.onLog('MP4 remux produced no output; saving as .ts instead.');
        this.mode = 'ts';
        this.parts = [bytes];
      }
    } else {
      this.parts.push(bytes);
    }
  }

  setupTransmuxer() {
    this.tm = new this.muxjs.mp4.Transmuxer();
    this.gotMuxOutput = false;
    this.tm.on('data', seg => {
      if (!this.gotMuxOutput) {
        this.parts.push(new Uint8Array(seg.initSegment));
        this.gotMuxOutput = true;
      }
      this.parts.push(new Uint8Array(seg.data));
    });
  }

  report() {
    const now = Date.now();
    this.speedSamples = this.speedSamples.filter(([t]) => now - t < 5000);
    const recent = this.speedSamples.reduce((s, [, n]) => s + n, 0);
    const window = Math.min(5000, now - this.started) || 1;
    this.onProgress({
      done: this.written,
      total: this.queue.length,
      live: this.live && !this.endList,
      bytes: this.bytesIn,
      speed: recent / (window / 1000),
    });
  }

  output() {
    switch (this.mode) {
      case 'fmp4':
      case 'ts-mp4': return { parts: this.parts, ext: 'mp4', mime: 'video/mp4' };
      case 'ts': return { parts: this.parts, ext: 'ts', mime: 'video/mp2t' };
      default: return { parts: this.parts, ext: this.rawExt, mime: 'application/octet-stream' };
    }
  }
}
