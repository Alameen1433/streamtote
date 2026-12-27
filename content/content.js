// Isolated-world content script (every frame): reports <video>/<audio>
// elements to the service worker and records an element on request
// (the fallback for players whose real source is a blob: URL).
(() => {
  let enabled = false;
  const api = globalThis.browser ?? globalThis.chrome;
  let nextId = 1;
  let lastReport = '';
  const recorders = new Map(); // element id -> { rec, chunks, started }

  window.addEventListener('message', e => {
    if (enabled && e.source === window && e.data && e.data.__streamtote === 'eme') {
      api.runtime.sendMessage({ type: 'drm', keySystem: e.data.keySystem }).catch(() => {});
      scheduleScan();
    }
  });

  function idOf(el) {
    if (!el.dataset.streamtoteId) el.dataset.streamtoteId = `m${nextId++}`;
    return el.dataset.streamtoteId;
  }

  function isProtected(el) {
    return el.hasAttribute('data-streamtote-drm') || !!el.mediaKeys;
  }

  const visible = new WeakSet();
  const visibility = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting && entry.intersectionRect.width && entry.intersectionRect.height)
        visible.add(entry.target);
      else visible.delete(entry.target);
    }
    scheduleScan();
  });
  const observed = new Set();

  function scan() {
    if (!enabled) return;
    for (const el of observed) {
      if (!el.isConnected) {
        observed.delete(el);
        visibility.unobserve(el);
      }
    }
    const list = [];
    for (const el of document.querySelectorAll('video, audio')) {
      if (!observed.has(el)) {
        observed.add(el);
        visibility.observe(el);
      }
      const src = el.currentSrc || el.src || '';
      if (!src && !el.srcObject && !recorders.has(el.dataset.streamtoteId)) continue;
      const id = idOf(el);
      list.push({
        id,
        tag: el.tagName.toLowerCase(),
        src,
        isBlob: src.startsWith('blob:') || (!src && !!el.srcObject),
        duration: Number.isFinite(el.duration) ? Math.round(el.duration) : 0,
        width: el.videoWidth || 0,
        height: el.videoHeight || 0,
        drm: isProtected(el),
        recording: recorders.has(id) ? recorders.get(id).started : 0,
        visible: visible.has(el),
        playing: !el.paused && !el.ended,
        animated: el.loop && el.muted && el.duration > 0 && el.duration <= 30,
        poster: /^https?:/i.test(el.poster) ? el.poster : '',
      });
    }
    const json = JSON.stringify(list);
    if (json === lastReport) return;
    lastReport = json;
    api.runtime.sendMessage({ type: 'elements', list }).catch(() => {});
  }

  let scanTimer = null;
  function scheduleScan() {
    if (enabled && !scanTimer) scanTimer = setTimeout(() => {
      scanTimer = null;
      scan();
    }, 400);
  }

  for (const ev of ['loadedmetadata', 'play', 'pause', 'volumechange', 'emptied', 'durationchange']) {
    document.addEventListener(ev, scheduleScan, true);
  }
  const observer = new MutationObserver(scheduleScan);
  function setDetection(on) {
    enabled = on;
    lastReport = '';
    observer.disconnect();
    visibility.disconnect();
    observed.clear();
    if (!enabled) return;
    observer.observe(document, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['src', 'loop', 'poster'] });
    scan();
  }
  let initialized = false;
  api.runtime.sendMessage({ type: 'detectionStatus' }).then(result => {
    if (!initialized) setDetection(result.enabled);
  }).catch(() => {});

  // ---- recording fallback ----------------------------------------------
  function pickMime() {
    const options = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
    return options.find(m => MediaRecorder.isTypeSupported(m)) || '';
  }

  function safeName(s) {
    return (s || 'recording').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'recording';
  }

  function startRecording(el) {
    const id = idOf(el);
    if (recorders.has(id)) return { ok: true };
    if (isProtected(el)) return { error: 'This video is DRM-protected, so it can\'t be recorded.' };
    let stream;
    try {
      stream = el.captureStream ? el.captureStream() : el.mozCaptureStream();
    } catch (e) {
      return { error: `The page doesn't allow capturing this video (${e.name}).` };
    }
    const mimeType = el.tagName === 'AUDIO' ? 'audio/webm' : pickMime();
    let rec;
    try {
      rec = new MediaRecorder(stream, mimeType ? { mimeType } : {});
    } catch (e) {
      return { error: `Recording isn't possible here (${e.message}).` };
    }
    const entry = { rec, chunks: [], started: Date.now() };
    rec.ondataavailable = e => { if (e.data && e.data.size) entry.chunks.push(e.data); };
    rec.onstop = () => {
      recorders.delete(id);
      el.removeEventListener('ended', onEnded);
      const blob = new Blob(entry.chunks, { type: rec.mimeType || 'video/webm' });
      if (blob.size) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${safeName(document.title)}.webm`;
        document.documentElement.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      }
      scheduleScan();
    };
    rec.onerror = () => { try { rec.stop(); } catch {} };
    const onEnded = () => { if (rec.state !== 'inactive') rec.stop(); };
    el.addEventListener('ended', onEnded);
    try { rec.start(1000); } catch (e) {
      el.removeEventListener('ended', onEnded);
      return { error: `Start playback before recording (${e.message}).` };
    }
    recorders.set(id, entry);
    if (el.paused) el.play().catch(() => {});
    scheduleScan();
    return { ok: true };
  }

  function stopRecording(id) {
    const entry = recorders.get(id);
    if (entry && entry.rec.state !== 'inactive') entry.rec.stop();
    return { ok: true };
  }

  api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'detection') {
      initialized = true;
      setDetection(msg.enabled);
      sendResponse({});
      return;
    }
    if (msg.type === 'preview') {
      const el = [...observed].find(v => v.dataset.streamtoteId === msg.id);
      if (!enabled || !el?.videoWidth || isProtected(el)) return;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 160;
        canvas.height = Math.min(240, Math.round(160 * el.videoHeight / el.videoWidth));
        canvas.getContext('2d').drawImage(el, 0, 0, canvas.width, canvas.height);
        sendResponse({ image: canvas.toDataURL('image/jpeg', .7) });
      } catch { sendResponse({}); }
      return;
    }
    if (msg.type === 'pauseSource') {
      const playing = [...document.querySelectorAll('video')].filter(v =>
        !v.paused && !isProtected(v) && !recorders.has(v.dataset.streamtoteId));
      const source = playing.find(v => v.currentSrc === msg.url) ||
        (playing.length === 1 && playing[0].currentSrc.startsWith('blob:') && playing[0]);
      if (source) source.pause();
      sendResponse({});
      return;
    }
    if (msg.type !== 'record') return;
    const el = document.querySelector(`[data-streamtote-id="${msg.id}"]`);
    if (!el) return; // not in this frame
    sendResponse(msg.action === 'start' ? startRecording(el) : stopRecording(msg.id));
  });
})();
