// Retry-After can be a number of seconds or an HTTP date.
export function retryDelay(value, attempt, now = Date.now()) {
  const seconds = value?.trim();
  if (seconds && /^\d+$/.test(seconds)) return Math.max(1000, Number(seconds) * 1000);
  const date = Date.parse(seconds);
  if (date > now) return date - now;
  return Math.min(60000, 5000 * 2 ** attempt);
}

export function sleep(ms, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, Math.min(ms, 2147483647));
    signal?.addEventListener('abort', abort, { once: true });
  });
}

// One gate per media job. After a 429, space requests even after the pause
// ends, so workers don't all retry at the same instant.
export class RequestGate {
  constructor(onPause = () => {}) {
    this.onPause = onPause;
    this.until = 0;
    this.next = 0;
    this.spacing = 0;
  }

  pause(header, attempt) {
    const now = Date.now();
    const delay = retryDelay(header, attempt, now);
    if (now >= this.until) {
      this.spacing = Math.min(4000, Math.max(1000, this.spacing * 2));
    }
    if (now + delay > this.until) {
      this.until = now + delay;
      this.onPause(delay);
    }
  }

  async wait(signal) {
    for (;;) {
      signal?.throwIfAborted();
      const now = Date.now();
      const delay = Math.max(this.until, this.next) - now;
      if (delay <= 0) {
        this.next = now + this.spacing;
        return;
      }
      await sleep(delay, signal);
    }
  }
}
