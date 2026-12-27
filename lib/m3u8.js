// Minimal HLS (m3u8) playlist parser.
// Handles master playlists (variants + separate audio renditions) and media
// playlists (segments, AES-128 keys, EXT-X-MAP init segments, byte ranges).

const DRM_METHODS = new Set(['SAMPLE-AES', 'SAMPLE-AES-CTR', 'SAMPLE-AES-CENC', 'ISO-23001-7']);

// Parses `KEY=VALUE,KEY="quoted, value"` attribute lists.
export function parseAttributes(str) {
  const attrs = {};
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
  let m;
  while ((m = re.exec(str)) !== null) {
    let v = m[2];
    if (v.startsWith('"')) v = v.slice(1, -1);
    attrs[m[1]] = v;
  }
  return attrs;
}

function resolve(uri, base) {
  try { return new URL(uri, base).href; } catch { return uri; }
}

// A key is DRM when it uses a sample-level method or a vendor key format
// (Widevine, FairPlay, PlayReady). Plain AES-128 with the "identity" key
// format is ordinary HLS encryption and is supported.
export function isDrmKey(attrs) {
  const method = (attrs.METHOD || 'NONE').toUpperCase();
  if (method === 'NONE') return false;
  if (method === 'AES-128') {
    return (attrs.KEYFORMAT || 'identity').toLowerCase() !== 'identity';
  }
  // SAMPLE-AES variants and any unknown method are treated as protected.
  return DRM_METHODS.has(method) || method.length > 0;
}

function parseByteRange(value, lastEnd) {
  // "length[@offset]"
  const [len, off] = value.split('@');
  const length = parseInt(len, 10);
  const offset = off !== undefined ? parseInt(off, 10) : lastEnd;
  return { offset, length };
}

export function parsePlaylist(text, baseUrl) {
  const lines = text.replace(/\r/g, '').split('\n').map(l => l.trim()).filter(Boolean);
  if (!lines.length || !lines[0].startsWith('#EXTM3U')) {
    throw new Error('Not an m3u8 playlist');
  }
  const isMaster = lines.some(l => l.startsWith('#EXT-X-STREAM-INF'));
  return isMaster ? parseMaster(lines, baseUrl) : parseMedia(lines, baseUrl);
}

function parseMaster(lines, baseUrl) {
  const variants = [];
  const audioGroups = {}; // GROUP-ID -> [{name, url, default, language}]
  let drm = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const a = parseAttributes(line.slice(18));
      // the URI is the next non-comment line
      let j = i + 1;
      while (j < lines.length && lines[j].startsWith('#')) j++;
      if (j < lines.length) {
        variants.push({
          url: resolve(lines[j], baseUrl),
          bandwidth: parseInt(a['AVERAGE-BANDWIDTH'] || a.BANDWIDTH || '0', 10),
          resolution: a.RESOLUTION || '',
          codecs: a.CODECS || '',
          audio: a.AUDIO || '',
        });
        i = j;
      }
    } else if (line.startsWith('#EXT-X-MEDIA:')) {
      const a = parseAttributes(line.slice(13));
      if (a.TYPE === 'AUDIO' && a.URI) {
        (audioGroups[a['GROUP-ID']] ||= []).push({
          name: a.NAME || a.LANGUAGE || 'audio',
          language: a.LANGUAGE || '',
          default: a.DEFAULT === 'YES',
          url: resolve(a.URI, baseUrl),
        });
      }
    } else if (line.startsWith('#EXT-X-SESSION-KEY:')) {
      if (isDrmKey(parseAttributes(line.slice(19)))) drm = true;
    }
  }
  if (!variants.length) throw new Error('No playable variants in playlist');
  variants.sort((x, y) => y.bandwidth - x.bandwidth);
  return { type: 'master', variants, audioGroups, drm };
}

function parseMedia(lines, baseUrl) {
  const segments = [];
  let mediaSequence = 0;
  let targetDuration = 0;
  let endList = false;
  let drm = false;
  let key = null;   // current {method, url, iv}
  let map = null;   // current {url, byteRange}
  let duration = 0;
  let pendingRange = null;
  const lastEndByUrl = {};

  for (const line of lines) {
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      mediaSequence = parseInt(line.slice(22), 10) || 0;
    } else if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      targetDuration = parseFloat(line.slice(22)) || 0;
    } else if (line.startsWith('#EXT-X-ENDLIST')) {
      endList = true;
    } else if (line.startsWith('#EXT-X-KEY:')) {
      const a = parseAttributes(line.slice(11));
      const method = (a.METHOD || 'NONE').toUpperCase();
      if (isDrmKey(a)) {
        drm = true;
        key = null;
      } else if (method === 'AES-128') {
        key = { method, url: resolve(a.URI, baseUrl), iv: a.IV || null };
      } else {
        key = null;
      }
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const a = parseAttributes(line.slice(11));
      const url = resolve(a.URI, baseUrl);
      map = { url, byteRange: a.BYTERANGE ? parseByteRange(a.BYTERANGE, 0) : null };
    } else if (line.startsWith('#EXTINF:')) {
      duration = parseFloat(line.slice(8)) || 0;
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      pendingRange = line.slice(17);
    } else if (!line.startsWith('#')) {
      const url = resolve(line, baseUrl);
      let byteRange = null;
      if (pendingRange) {
        byteRange = parseByteRange(pendingRange, lastEndByUrl[url] || 0);
        lastEndByUrl[url] = byteRange.offset + byteRange.length;
        pendingRange = null;
      }
      segments.push({
        url,
        duration,
        seq: mediaSequence + segments.length,
        key,
        map,
        byteRange,
      });
      duration = 0;
    }
  }
  const totalDuration = segments.reduce((s, x) => s + x.duration, 0);
  return { type: 'media', segments, mediaSequence, targetDuration, endList, drm, totalDuration };
}
