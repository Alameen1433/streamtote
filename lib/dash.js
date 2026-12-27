// Static DASH. Resolve inherited addressing from MPD down to Representation.
const children = (node, name) => [...node.children].filter(el => el.localName === name);
const child = (node, name) => children(node, name)[0];

function seconds(value) {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)?$/.exec(value);
  return match ? (+match[1] || 0)*86400 + (+match[2] || 0)*3600 + (+match[3] || 0)*60 + (+match[4] || 0) : 0;
}

function range(value) {
  if (!value) return null;
  const [offset, end] = value.split('-').map(Number);
  if (!(end >= offset && offset >= 0)) throw new Error('Invalid DASH byte range');
  return { offset, length: end - offset + 1 };
}

function playlist(nodes, url, totalDuration) {
  const rep = nodes.at(-1);
  let base = url;
  let addressing = [];
  for (const node of nodes) {
    const path = child(node, 'BaseURL')?.textContent.trim();
    if (path) base = new URL(path, base).href;
    const spec = [...node.children].find(el => ['SegmentTemplate','SegmentList','SegmentBase'].includes(el.localName));
    if (spec) {
      if (spec.localName !== addressing[0]?.localName) addressing = [];
      addressing.unshift(spec);
    }
  }
  const attr = key => addressing.find(el => el.hasAttribute(key))?.getAttribute(key);
  const resolve = path => new URL(path || base, base).href;
  const start = Number(attr('startNumber') ?? 1);
  const expand = (pattern, number, time) => {
    const values = { RepresentationID: rep.id, Bandwidth: rep.getAttribute('bandwidth'), Number: number, Time: time };
    return resolve(pattern.replace(/\$\$|\$(RepresentationID|Bandwidth|Number|Time)(?:%0(\d{1,2})d)?\$/g,
      (token, key, width) => token === '$$' ? '$' : String(values[key]).padStart(+width || 0, '0')));
  };
  const segments = [];
  let map;
  function add(url, byteRange) {
    if (segments.length >= 100000) throw new Error('DASH playlist too large');
    segments.push({ url, byteRange, map, seq: segments.length });
  }
  if (addressing[0]?.localName === 'SegmentTemplate') {
    if (!attr('media')) throw new Error('Missing DASH media template');
    if (attr('initialization')) map = { url: expand(attr('initialization'), start, 0) };
    const scale = +(attr('timescale') || 1);
    const end = totalDuration * scale + +(attr('presentationTimeOffset') || 0);
    const timeline = addressing.map(el => child(el, 'SegmentTimeline')).find(Boolean);
    let time = 0;
    function repeat(count, duration) {
      if (!Number.isSafeInteger(count) || count < 1 || !(duration > 0)) throw new Error('Invalid DASH timing');
      for (let n = 0; n < count; n++, time += duration) {
        add(expand(attr('media'), start + segments.length, time));
      }
    }
    if (timeline) {
      const entries = children(timeline, 'S');
      entries.forEach((s, i) => {
        time = Number(s.getAttribute('t') ?? time);
        const d = +s.getAttribute('d');
        const r = +s.getAttribute('r');
        const until = Number(entries[i+1]?.getAttribute('t') ?? end);
        repeat(r < 0 ? Math.ceil((until-time)/d) : r+1, d);
      });
    } else {
      const d = +attr('duration');
      repeat(attr('endNumber') ? +attr('endNumber') - start + 1 : Math.ceil(totalDuration*scale/d), d);
    }
  } else if (addressing[0]?.localName === 'SegmentList') {
    const init = addressing.map(el => child(el, 'Initialization')).find(Boolean);
    if (init) map = { url: resolve(init.getAttribute('sourceURL')), byteRange: range(init.getAttribute('range')) };
    const list = addressing.find(el => child(el, 'SegmentURL'));
    if (list) for (const s of children(list, 'SegmentURL')) add(resolve(s.getAttribute('media')), range(s.getAttribute('mediaRange')));
  } else if (base !== url) {
    // SegmentBase indexes a single file. Fetch it whole.
    add(base);
  }
  if (!segments.length) throw new Error('Missing DASH segments');
  return { type: 'media', segments, endList: true, totalDuration };
}

export async function fetchDash(url, signal) {
  const res = await fetch(url, { credentials: 'include', signal });
  if (!res.ok) throw new Error('DASH HTTP ' + res.status);
  const root = new DOMParser().parseFromString(await res.text(), 'application/xml').documentElement;
  if (root.localName !== 'MPD') throw new Error('Invalid DASH manifest');
  if (root.getElementsByTagNameNS('*', 'ContentProtection').length) return { drm: true };
  if (root.getAttribute('type') === 'dynamic') throw new Error('Live DASH is unsupported. Try Record.');
  const periods = children(root, 'Period');
  if (periods.length !== 1) throw new Error('Only single-period DASH is supported');
  const period = periods[0];
  const duration = seconds(period.getAttribute('duration') || root.getAttribute('mediaPresentationDuration'));
  const video = [], audio = [];
  for (const set of children(period, 'AdaptationSet')) {
    for (const rep of children(set, 'Representation')) {
      const attr = key => rep.getAttribute(key) || set.getAttribute(key);
      const type = attr('contentType') || attr('mimeType')?.split('/')[0];
      if (!['video','audio'].includes(type)) continue;
      const item = {
        bandwidth: +attr('bandwidth'),
        resolution: attr('height') ? [attr('width'),attr('height')].filter(Boolean).join('x') : '',
        media: playlist([root, period, set, rep], res.url, duration),
      };
      (type === 'video' ? video : audio).push(item);
    }
  }
  const byRate = (a,b) => b.bandwidth - a.bandwidth;
  if (!video.length) throw new Error('No DASH video tracks');
  return { type: 'dash', variants: video.sort(byRate), audio: audio.sort(byRate)[0], audioTracks: audio };
}
