import { api, isFirefoxAndroid } from './api.js';
import { readSettings } from './settings.js';
import { extFromUrl, safeName } from './util.js';

function streamJob(item, pl, choice, title) {
  const tracks = [];
  let quality = '';
  if (pl?.type === 'dash') {
    const index = choice;
    const v = pl.variants[index];
    quality = v.resolution ? v.resolution.split('x').pop() + 'p' : '';
    tracks.push({ url: item.url, label: 'video', dashIndex: index });
  } else if (pl && pl.type === 'master') {
    const v = pl.variants[choice];
    tracks.push({ url: v.url, label: 'video' });
    quality = v.resolution ? v.resolution.split('x')[1] + 'p' : '';
    const group = v.audio && pl.audioGroups[v.audio];
    if (group && group.length) {
      const r = group.find(x => x.default) || group[0];
      if (r.url !== v.url) tracks.push({ url: r.url, label: 'audio' });
    }
  } else {
    tracks.push({ url: item.url, label: 'video' });
  }
  const height = Number(quality.replace('p', '')) || 0;
  return { height, tracks, title: safeName(title) + (quality ? ' ' + quality : '') };
}

// Pass only compact track descriptors between extension pages, never full playlists.
export function mediaJob(item, pl, choice, tab) {
  const options = item.kind === 'file' ? [] :
    (pl.variants || [pl]).map((_, i) => streamJob(item, pl, i, tab.title));
  return { url: item.url, kind: item.kind, mime: item.mime, title: tab.title,
    pageUrl: item.pageUrl || tab.url, sourceTab: tab.id, frameId: item.frameId,
    options, choice: choice || 0, manual: choice !== undefined };
}

async function openPage(page, data) {
  const id = page + '-' + crypto.randomUUID();
  const url = api.runtime.getURL(page + '/' + page + '.html#' + id);
  await api.storage.session.set({ [id]: data });
  try {
    const tab = await api.tabs.create({ url });
    await api.storage.session.set({ ['media-tab-' + tab.id]: id });
  } catch (e) {
    await api.storage.session.remove(id);
    throw e;
  }
}

export const watch = job => openPage('player', job);

export async function download(job, index = job.choice) {
  const prefs = await readSettings();
  const values = { title: job.title, site: new URL(job.pageUrl).hostname,
    quality: job.options[index]?.height ? job.options[index].height + 'p' : '',
    date: new Date().toISOString().slice(0,10) };
  const title = safeName(prefs.pattern.replace(/\{(title|site|quality|date)\}/g, (_, key) => values[key]));
  if (job.kind === 'file') {
    const ext = extFromUrl(job.url, job.mime);
    if (await isFirefoxAndroid()) {
      return openPage('downloader', { title, pageUrl: job.pageUrl, ext, mime: job.mime,
        tracks: [{ url: job.url, label: 'file' }] });
    }
    await api.downloads.download({
      url: job.url, filename: title + '.' + ext, conflictAction: 'uniquify',
    });
  } else {
    await openPage('downloader', { ...job.options[index], title, pageUrl: job.pageUrl });
  }
}
