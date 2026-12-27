import { api } from './api.js';
export const defaults = {
  mode: 'automatic', rules: {}, limit: 50, expiry: 5, minSize: 64,
  prioritize: true, previews: true, keepPinned: true, audio: true, animated: true,
  resume: true, speed: 1, quality: 'auto', pause: true, autoplay: true,
  downloadQuality: 'best', threads: 6, format: 'mp4', pattern: '{title} {quality}',
};

export async function readSettings() {
  return { ...defaults, ...(await api.storage.local.get('settings')).settings };
}

export function hostname(input) {
  try {
    const url = new URL(input.includes('://') ? input : 'https://' + input);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return '';
    return url.hostname.replace(/\.$/, '');
  } catch { return ''; }
}

export function modeFor(host, settings) {
  if (!host) return 'blocked';
  for (let domain = host; domain; domain = domain.slice(domain.indexOf('.') + 1)) {
    if (Object.hasOwn(settings.rules, domain)) return settings.rules[domain];
    if (!domain.includes('.')) break;
  }
  return settings.mode;
}

export function qualityIndex(variants, preference) {
  if (!variants?.length || !Number(preference)) return 0;
  const heights = variants.map(v => v.height || Number(v.resolution?.split('x').pop()) || 0);
  const available = heights.filter(Boolean);
  const below = available.filter(h => h <= Number(preference));
  return Math.max(0, heights.indexOf(below.length ? Math.max(...below) : Math.min(...available)));
}
