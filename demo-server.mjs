// Serve the Pages demo locally with byte ranges and a rolling HLS endpoint.
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { liveWindow } from './docs/live.mjs';

const root = new URL('./docs/', import.meta.url);
const types = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.png': 'image/png', '.webp': 'image/webp', '.webm': 'video/webm', '.mp4': 'video/mp4',
  '.m3u8': 'application/vnd.apple.mpegurl', '.ts': 'video/mp2t',
  '.mpd': 'application/dash+xml', '.m4s': 'video/iso.segment',
};

createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    const file = new URL('.' + (path === '/' ? '/index.html' : path), root);
    if (!file.href.startsWith(root.href)) return res.writeHead(403).end();
    res.setHeader('Content-Type', types[extname(path || '')] || (path === '/' ? 'text/html' : 'text/plain'));
    if (path === '/media/live/live.m3u8') {
      res.setHeader('Cache-Control', 'no-store');
      return res.end(liveWindow(await readFile(file, 'utf8')));
    }
    const info = await stat(file);
    if (!info.isFile()) return res.writeHead(404).end();
    const { size } = info;
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
    const start = range ? Number(range[1]) : 0;
    const end = Math.min(size - 1, Number(range?.[2] || size - 1));
    if (start > end) return res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end();
    if (range) res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    res.writeHead(range ? 206 : 200, { 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    const stream = createReadStream(file, { start, end });
    res.on('close', () => stream.destroy());
    stream.on('error', () => res.destroy()).pipe(res);
  } catch {
    res.writeHead(404).end();
  }
}).listen(4175, '127.0.0.1', () => console.log('http://127.0.0.1:4175/'));
