import assert from 'node:assert/strict';
import test from 'node:test';
import { RequestGate, retryDelay } from './lib/rate-limit.js';
import { HlsDownload } from './lib/hls.js';

test('Retry-After accepts seconds and HTTP dates and falls back to bounded backoff', () => {
  const now = Date.UTC(2026, 11, 27);
  assert.equal(retryDelay(' 8 ', 0, now), 8000);
  assert.equal(retryDelay(new Date(now + 15000).toUTCString(), 1, now), 15000);
  assert.equal(retryDelay(null, 2, now), 20000);
  assert.equal(retryDelay('invalid', 9, now), 60000);
});

test('a cooldown applies across tracks and cancelled workers stop promptly', async () => {
  const gate = new RequestGate();
  const a = new HlsDownload({ gate });
  const b = new HlsDownload({ gate });
  let requests = 0;
  const first = a.withRetry(async () => {
    requests++;
    throw Object.assign(new Error('HTTP 429'), { status: 429, retryAfter: '60' });
  });
  await new Promise(resolve => setImmediate(resolve));
  assert(gate.until > Date.now());
  const second = b.withRetry(async () => { requests++; });
  await new Promise(resolve => setImmediate(resolve));
  a.cancel();
  b.cancel();
  const results = await Promise.allSettled([first, second]);
  assert.equal(requests, 1);
  assert(results.every(r => r.status === 'rejected' && r.reason.name === 'AbortError'));
});

test('a shorter retry delay cannot shorten an existing server cooldown', () => {
  const gate = new RequestGate();
  gate.pause('60', 0);
  const until = gate.until;
  gate.pause('1', 0);
  assert.equal(gate.until, until);
});
