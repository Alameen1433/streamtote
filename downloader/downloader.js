import { api } from '../lib/api.js';
import { RequestGate } from '../lib/rate-limit.js';
import { readSettings } from '../lib/settings.js';
import { fetchDash } from '../lib/dash.js';
import { combineMp4 } from '../lib/mp4.js';
import { HlsDownload, DrmError } from '../lib/hls.js';
import { formatBytes, formatDuration, safeName } from '../lib/util.js';

const $ = id => document.getElementById(id);
const jobId = location.hash.slice(1);
const job = (await api.storage.session.get(jobId))[jobId];

const ui = {
  title: $('title'), threads: $('threads'), format: $('format'),
  bar: $('bar'), stats: $('stats'), status: $('status'), log: $('log'),
  stop: $('stop'), cancel: $('cancel'), again: $('again'),
};

let controller;
const active = new Set();
const dash = job?.tracks[0]?.dashIndex !== undefined;
const combined = dash || job?.tracks.length > 1;
const prefs = await readSettings();
ui.threads.value = prefs.threads;
ui.format.value = combined ? 'mp4' : prefs.format;
let running = false;

function log(msg) {
  const line = document.createElement('div');
  line.textContent = `${new Date().toLocaleTimeString()}  ${msg}`;
  ui.log.prepend(line);
}

function setStatus(text, kind = '') {
  ui.status.textContent = text;
  ui.status.className = `status ${kind}`;
}

function setRunning(on) {
  running = on;
  ui.stop.disabled = !on;
  ui.cancel.disabled = !on;
  ui.again.hidden = on;
  ui.threads.disabled = on;
  ui.format.disabled = on || combined;
}

async function prepareUrl(url) {
  const result = await api.runtime.sendMessage({ type: 'prepare', url, referer: job.pageUrl });
  if (result.error) throw new Error(result.error);
}

async function saveFile(parts, mime, filename) {
  const blob = new Blob(parts, { type: mime });
  const url = URL.createObjectURL(blob);
  ui.stop.disabled = ui.cancel.disabled = true;
  let onChanged;
  try {
    const id = await api.downloads.download({ url, filename, conflictAction: 'uniquify' });
    await new Promise((resolve, reject) => {
      function check(state, error) {
        if (state === 'complete') resolve();
        if (state === 'interrupted') reject(new Error(error || 'Save interrupted'));
      }
      onChanged = d => {
        if (d.id === id) check(d.state?.current, d.error?.current);
      };
      api.downloads.onChanged.addListener(onChanged);
      // A small download may already be complete before listener registration.
      api.downloads.search({ id }).then(([file]) => {
        if (!file) reject(new Error('Download removed'));
        else check(file.state, file.error);
      }, reject);
    });
    return blob.size;
  } finally {
    if (onChanged) api.downloads.onChanged.removeListener(onChanged);
    URL.revokeObjectURL(url);
  }
}

async function runTrack(track, index, progress, gate) {
  const count = progress.length;
  ui.stop.disabled = ui.cancel.disabled = false;
  const prefix = count > 1 ? `${track.label}: ` : '';
  const started = Date.now();
  const current = new HlsDownload({
    gate,
    playlist: track.playlist,
    url: track.url,
    threads: Math.ceil(+ui.threads.value / count),
    muxjs: globalThis.muxjs,
    remux: ui.format.value === 'mp4',
    prepareUrl,
    onLog: m => log(prefix + m),
    onProgress: report => {
      progress[index] = report;
      const p = progress.reduce((sum, part) => ({
        live: sum.live || part.live,
        done: sum.done + part.done,
        total: sum.total + part.total,
        bytes: sum.bytes + part.bytes,
        speed: sum.speed + part.speed,
      }));
      const pct = p.live ? 100 : Math.round((p.done / Math.max(1, p.total)) * 100);
      ui.bar.value = pct;
      ui.bar.classList.toggle('live', p.live);
      const elapsed = formatDuration((Date.now() - started) / 1000) || '0:00';
      ui.stats.textContent = [
        p.live ? `${p.done} segments recorded` : `${p.done} / ${p.total} segments`,
        formatBytes(p.bytes),
        p.speed ? `${formatBytes(p.speed)}/s` : '',
        elapsed,
      ].filter(Boolean).join(' · ');
      if (gate.until > Date.now()) return;
      if (gate.spacing && !p.live) setStatus('Downloading at a reduced rate after HTTP 429…');
      if (p.live) setStatus(`${prefix}Recording live stream… press Stop & save when you're done.`);
    },
  });
  active.add(current);
  try { return await current.run(); }
  finally { active.delete(current); }
}

async function start() {
  setRunning(true);
  ui.log.replaceChildren();
  ui.bar.value = 0;
  controller = new AbortController();
  const { signal } = controller;
  try {
    setStatus("Reading playlist…");
    let tracks = job.tracks;
    if (dash) {
      const { url, dashIndex } = tracks[0];
      await prepareUrl(url);
      const pl = await fetchDash(url, signal);
      if (pl.drm) throw new DrmError('Protected DASH stream');
      if (!pl.variants[dashIndex]) throw new Error('Quality changed. Reopen the extension.');
      tracks = [{ label: 'video', playlist: pl.variants[dashIndex].media }];
      if (pl.audio) tracks.push({ label: 'audio', playlist: pl.audio.media });
    }
    const progress = tracks.map(() => ({ live: false, done: 0, total: 1, bytes: 0, speed: 0 }));
    setStatus(combined ? 'Downloading media tracks…' : 'Downloading…');
    const gate = new RequestGate(delay => {
      const message = `Server rate limit (HTTP 429). Retrying in ${Math.ceil(delay / 1000)}s at a slower rate…`;
      setStatus(message);
      log(message);
    });
    const files = await Promise.all(tracks.map((track, i) => runTrack(track, i, progress, gate)));
    ui.stop.disabled = true;
    setStatus('Preparing file…');
    const out = combined ? await combineMp4(files, signal) : files[0];
    signal.throwIfAborted();
    const name = safeName(ui.title.value) + '.' + out.ext;
    setStatus('Saving ' + name + '…');
    const size = await saveFile(out.parts, out.mime, name);
    log('Saved ' + name + ' (' + formatBytes(size) + ')');
    setStatus('Done. Saved ' + name + ' to your Downloads folder.', 'ok');
  } catch (e) {
    active.forEach(worker => worker.cancel());
    if (signal.aborted) setStatus('Cancelled. Nothing was saved.', 'error');
    else if (e instanceof DrmError) setStatus(e.message, 'error');
    else if (e.message === 'Cancelled') setStatus('Cancelled. Nothing was saved.', 'error');
    else setStatus(`Failed: ${e.message}`, 'error');
    log(e.message);
  } finally {
    controller = null;
    setRunning(false);
  }
}

if (!job) {
  setStatus('This download has expired. Open the extension again on the video\'s page.', 'error');
  ui.again.hidden = true;
  ui.stop.disabled = ui.cancel.disabled = true;
} else {
  ui.title.value = job.title;
  document.title = `Downloading ${job.title} · Streamtote`;
  $('source').textContent = job.tracks.map(t => t.url).join('\n');
  ui.stop.addEventListener('click', () => active.forEach(worker => worker.stop()));
  ui.cancel.addEventListener('click', () => {
    controller?.abort();
    active.forEach(worker => worker.cancel());
  });
  ui.again.addEventListener('click', start);
  window.addEventListener('beforeunload', e => { if (running) e.preventDefault(); });
  start();
}
