import { api } from '../lib/api.js';
import { readSettings, hostname } from '../lib/settings.js';
import { h } from '../lib/util.js';

const $ = selector => document.querySelector(selector);
const modes = { automatic: 'Automatic', manual: 'Manual', blocked: 'Blocked' };
const sizes = { 2160: '2160p', 1440: '1440p', 1080: '1080p', 720: '720p', 480: '480p', 360: '360p' };
let settings = await readSettings();
let timer;

async function save(change) {
  const result = await api.runtime.sendMessage({ type: 'settings', ...change });
  $('#status').textContent = result.error || 'Saved locally';
  clearTimeout(timer);
  timer = setTimeout(() => { $('#status').textContent = ''; }, 2300);
}

function options(select, choices, value) {
  for (const [key, label] of Object.entries(choices)) {
    select.add(new Option(label, key, false, String(value) === key));
  }
}

function field(section, name, title, hint = '', choices) {
  const value = settings[name];
  let control;
  if (Array.isArray(choices)) {
    control = h('input', { type: 'number', min: choices[0], max: choices[1], required: true });
  } else if (choices) {
    control = h('select');
    options(control, choices, value);
  } else if (typeof value === 'boolean') {
    control = h('input', { type: 'checkbox' });
  } else {
    control = h('input', { type: 'text', required: true, maxlength: 110 });
  }
  control.id = name;
  control.addEventListener('change', () => {
    if (!control.reportValidity()) return;
    const next = typeof value === 'boolean' ? control.checked :
      typeof value === 'number' ? Number(control.value) : control.value.trim();
    save({ key: name, value: next });
  });
  $(section).append(h('label', {}, h('span', {}, title, hint && h('small', {}, hint)), control));
}

field('#global','mode','Default detection','Applies to sites without a rule.',modes);
field('#detection','limit','Maximum items per tab','Keep 1–200 recently active items.',[1,200]);
field('#detection','expiry','Remove inactive videos after','Minutes, from 1 to 1,440. Use 0 to turn expiry off.',[0,1440]);
field('#detection','minSize','Minimum file size in KB','Only applies when the file size is known.',[0,1048576]);
field('#detection','prioritize','Show visible videos first');
field('#detection','previews','Show thumbnail previews','Use a poster or a frame from the page when available.');
field('#detection','keepPinned','Keep pinned items','Protect pins from expiry and the list limit until you clear or leave the page.');
field('#detection','audio','Detect audio files');
field('#detection','animated','Detect animated previews','Includes short, muted videos that loop. GIF images are excluded.');
field('#player','resume','Remember playback position','Turning this off clears saved positions.');
field('#player','autoplay','Play automatically in Watch');
field('#player','pause','Pause the original video');
field('#player','speed','Playback speed','',Object.fromEntries([0.5,0.75,1,1.25,1.5,1.75,2].map(n=>[n,n+'×'])));
field('#player','quality','Preferred quality','Uses the closest available quality at or below your choice.',{...sizes,auto:'Automatic'});
field('#downloads','downloadQuality','Default quality','Applies to streams with multiple resolutions.',{...sizes,best:'Highest'});
field('#downloads','threads','Parallel downloads','Concurrent requests per stream.',Object.fromEntries([1,2,4,6,8,12,16].map(n=>[n,n])));
field('#downloads','format','HLS format','Separate tracks and fragmented MP4 always use MP4.',{mp4:'MP4',ts:'Keep TS'});
field('#downloads','pattern','Filename pattern','Use {title}, {quality}, {site} and {date}. The extension is added automatically.');

function draw() {
  for (const [key,value] of Object.entries(settings)) {
    const control = document.getElementById(key);
    if (!control || key === 'rules') continue;
    if (control.type === 'checkbox') control.checked = value;
    else control.value = value;
  }
  const rules = $('#rules');
  rules.replaceChildren();
  for (const [host, mode] of Object.entries(settings.rules).sort()) {
    const select = h('select', { 'aria-label': 'Detection for ' + host,
      onchange: e => save({ host, mode: e.target.value }) });
    options(select, modes, mode);
    rules.append(h('div', { class: 'rule' }, h('span', {}, host), select,
      h('button', { onclick: () => save({ host, mode: 'inherit' }), 'aria-label': 'Remove ' + host }, 'Remove')));
  }
  if (!rules.children.length) rules.append(h('p', {}, 'All sites currently use the default.'));
}

options($('#newMode'), modes, 'manual');
$('#domain').oninput = e => e.target.setCustomValidity('');
$('#add').onsubmit = async e => {
  e.preventDefault();
  const input = $('#domain');
  const host = hostname(input.value.trim());
  if (!host || host.includes('*') || host.includes('..') || host.startsWith('.')) {
    input.setCustomValidity('Enter a domain name or website URL.');
    input.reportValidity();
    return;
  }
  await save({ host, mode: $('#newMode').value });
  input.value = '';
};
api.storage.local.onChanged.addListener(changes => {
  if (changes.settings) { settings = changes.settings.newValue; draw(); }
});
function navigate() {
  const links = [...document.querySelectorAll('nav a')];
  const active = links.find(a => a.hash === location.hash) || links[0];
  for (const link of links) {
    if (link === active) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
    $(link.hash).hidden = link !== active;
  }
  window.scrollTo(0,0);
}
window.onhashchange = navigate;
draw();
navigate();
