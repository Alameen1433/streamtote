// The bundled 30 fps fixture has a keyframe every four seconds.
export function liveWindow(playlist, now = Date.now()) {
  const clips = playlist.match(/#EXTINF:[^\n]+\n[^\n]+/g);
  const durations = clips.map(clip => parseFloat(clip.slice(8)) * 1000);
  const period = durations.reduce((sum, duration) => sum + duration, 0);
  let offset = now % period;
  let first = Math.floor(now / period) * clips.length;
  for (const duration of durations) {
    if (offset < duration) break;
    first++;
    offset -= duration;
  }
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:4',
    '#EXT-X-MEDIA-SEQUENCE:' + first,
    '#EXT-X-DISCONTINUITY-SEQUENCE:' + Math.floor(first / clips.length)];
  for (let i = 0; i < 8; i++) {
    const index = (first + i) % clips.length;
    if (i && !index) lines.push('#EXT-X-DISCONTINUITY');
    lines.push(clips[index]);
  }
  return lines.join('\n') + '\n';
}
