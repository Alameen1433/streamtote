const { chromium } = require('playwright-core');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const dir = fs.mkdtempSync('/tmp/streamtote-');
const output = dir+'/downloads';
fs.mkdirSync(output);
const run = (args, cmd='ffmpeg') => require('node:child_process').execFileSync(cmd,['-v','error',...args],{cwd:dir});
let limitedAt = 0, retriedAt = 0;
const server = require('node:http').createServer((req,res)=>{
  let name = req.url.slice(1);
  if (name.endsWith('.pdf')) {
    if (name === 'limited0.pdf') {
      if (!limitedAt) {
        limitedAt = Date.now();
        return res.writeHead(429, { 'Retry-After': '2' }).end();
      }
      retriedAt ||= Date.now();
    }
    res.setHeader('Content-Type', 'application/pdf');
    name = name.replace('.pdf', '.m4s');
  }
  if (!name || name === 'player') res.setHeader('Content-Type','text/html');
  if (!name) return res.end('<title>Fixture</title><iframe src="http://localhost:'+server.address().port+'/player"></iframe>');
  if (name==='player') return res.end(`<video src="direct.webm" preload="metadata"></video>
    <script>
      for(const url of ["index.m3u8","limited.m3u8","split.m3u8","protected.mpd","direct.mp4","episode_19.m4v"]) fetch(url);
      fetch("movie.mpd").then(() => {
        for (const n of [17,18,19]) fetch("bbb_30fps_3840x2160_12000k_"+n+".m4v");
        fetch("audio-00001.m4a");
      });
    </script>`);
  if (name.endsWith('.m4v') || name === 'audio-00001.m4a') return res.end(fs.readFileSync(dir+'/direct.mp4'));
  if (name==='protected.mpd') return res.end('<MPD><Period><ContentProtection/></Period></MPD>');
  if (name === 'alias.m3u8') return res.writeHead(302, { Location: '/media/index.m3u8' }).end();
  if (name === 'media/index.m3u8') return res.end(fs.readFileSync(dir+'/index.m3u8'));
  if (!/^[\w.-]+$/.test(name) || !fs.statSync(dir+'/'+name,{throwIfNoEntry:false})?.isFile()) return res.writeHead(404).end();
  if (/\.(ts|m4s)$/.test(name) && !req.headers.referer?.startsWith('http://localhost:')) return res.writeHead(403).end();
  const bytes = fs.readFileSync(dir+'/'+name);
  if (name.startsWith('direct.')) {
    res.setHeader('Accept-Ranges','bytes');
    res.setHeader('Content-Type','video/'+name.split('.')[1]);
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2] || bytes.length-1);
      res.writeHead(206,{'Content-Range':'bytes '+start+'-'+end+'/'+bytes.length,'Content-Length':end-start+1});
      return res.end(bytes.subarray(start,end+1));
    }
  }
  res.end(bytes);
});
async function main(){
  run('-f lavfi -i testsrc2=size=320x180:rate=24 -f lavfi -i sine=frequency=400 -t 4 -c:v libx264 -g 24 -c:a aac direct.mp4'.split(' '));
  run('-i direct.mp4 -c:v libvpx -b:v 500k -c:a libopus direct.webm'.split(' '));
  run('-i direct.mp4 -c copy -f hls -hls_time 1 index.m3u8'.split(' '));
  run('-i direct.mp4 -c copy -f dash -seg_duration 1 -hls_playlist 1 -hls_master_name split.m3u8 movie.mpd'.split(' '));
  run('-i direct.mp4 -c copy -f hls -hls_time 1 -hls_segment_type fmp4 limited.m3u8'.split(' '));
  // Repeating the segments restarts timestamps midway, as inserted ads can.
  const [head, ...segments] = fs.readFileSync(dir+'/index.m3u8','utf8').replace('#EXT-X-ENDLIST','').trim().split(/(?=#EXTINF)/);
  const once = segments.join('').trim();
  fs.writeFileSync(dir+'/reset.m3u8',[head.trim(),once,'#EXT-X-DISCONTINUITY',once,'#EXT-X-ENDLIST',''].join('\n'));
  const fixture = dir+'/limited.m3u8';
  fs.writeFileSync(fixture,fs.readFileSync(fixture,'utf8').replaceAll('.m4s','.pdf'));
  const mpd = fs.readFileSync(dir+'/movie.mpd','utf8');
  fs.writeFileSync(dir+'/movie.mpd',mpd.replace('</Period>',
    '<AdaptationSet contentType="audio"><Representation bandwidth="1"><SegmentList><SegmentURL media="audio-00001.m4a"/></SegmentList></Representation></AdaptationSet></Period>'));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  if (process.argv.includes('--firefox')) {
    return require('./firefox-test.cjs')({
      dir, output, run, root: 'http://127.0.0.1:'+server.address().port,
      resetLimit() { limitedAt = retriedAt = 0; },
      checkLimit() { assert(retriedAt-limitedAt >= 1950, 'Firefox ignored Retry-After'); },
    });
  }
  const ctx = await chromium.launchPersistentContext('',{
    executablePath:process.env.CHROME, channel:'chromium', headless:true, downloadsPath:output,
    args:['--disable-extensions-except='+process.cwd()+'/dist/chromium','--load-extension='+process.cwd()+'/dist/chromium']
  });
  try {
    ctx.setDefaultTimeout(7000);
    ctx.on('page',p=>{
      p.on('pageerror',console.error);
      p.on('console',m=>{ if (['error','warning'].includes(m.type())) console.log(m.text().slice(0,300)); });
    });
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
    const page = ctx.pages()[0];
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:output,eventsEnabled:true});
    await page.goto('http://127.0.0.1:'+server.address().port);
    await page.waitForTimeout(750);
    const root = page.url();
    const check = await ctx.newPage();
    await check.goto(new URL('/downloader/downloader.html',worker.url()).href);
    await check.evaluate(async root => {
      const { fetchPlaylist } = await import(chrome.runtime.getURL('lib/hls.js'));
      const list = await fetchPlaylist(root + 'alias.m3u8');
      if (list.segments[0].url !== root + 'media/index0.ts') throw Error('Incorrect redirect base');
    }, root);
    await check.close();
    const openPopup = async () => {
      await page.bringToFront();
      const opened = ctx.waitForEvent('page');
      await worker.evaluate(()=>chrome.tabs.create({url:'popup/popup.html',active:false}));
      const popup = await opened;
      await popup.locator('#site').waitFor();
      return popup;
    };
    const options = await ctx.newPage();
    await options.goto(new URL('/settings/settings.html',worker.url()).href);
    await options.locator('#domain').fill('https://127.0.0.1/path');
    await options.locator('#add button').click();
    await options.locator('.rule').waitFor();
    if (process.env.SCREENSHOTS) await options.screenshot({path:'/tmp/streamtote-settings.png'});
    await options.setViewportSize({width:360,height:720});
    for (const link of await options.locator('nav a').all()) {
      await link.click();
      assert(await options.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
    }
    await page.reload();
    await page.waitForTimeout(600);
    let popup = await openPopup();
    assert.equal(await popup.locator('#mode').inputValue(),'manual');
    assert.equal(await popup.locator('li').count(),0);
    if (process.env.SCREENSHOTS) await popup.screenshot({path:'/tmp/streamtote-manual.png',clip:{x:0,y:0,width:380,height:220}});
    await popup.locator('[data-duration=five]').click();
    await popup.getByText('direct.webm').waitFor();
    await popup.locator('#current').click();
    await popup.getByText('direct.webm').waitFor();
    await popup.locator('#all').click();
    const src = page.frames()[1];
    await src.evaluate(()=>fetch('direct.mp4'));
    await popup.getByText('direct.mp4').waitFor();
    const second = await ctx.newPage();
    await second.goto(root);
    const secondId = await worker.evaluate(async ()=>(await chrome.tabs.query({active:true}))[0].id);
    const other = await options.evaluate(tabId=>chrome.runtime.sendMessage({type:'getTab',tabId}),secondId);
    assert(!other.enabled && !Object.keys(other.items).length);
    await second.close();
    await popup.locator('[data-duration=stop]').click();
    await popup.locator('[data-duration=tab]').waitFor();
    await src.evaluate(()=>fetch('other.m4v'));
    await popup.waitForTimeout(1100);
    assert.equal(await popup.getByText('other.m4v').count(),0);
    await popup.locator('[data-duration=tab]').click();
    await popup.locator('[data-duration=stop]').waitFor();
    await popup.getByText('direct.mp4').locator('../..').getByText('Pin').click();
    await popup.getByText('Unpin').waitFor();
    await options.locator('a[href="#detection"]').click();
    await options.locator('#limit').fill('2');
    await options.locator('#limit').press('Tab');
    await options.waitForFunction(async ()=>(await chrome.storage.local.get('settings')).settings.limit===2);
    await src.evaluate(()=>Promise.all(['one.m4v','two.m4v','three.m4v'].map(name=>fetch(name))));
    await popup.waitForTimeout(1100);
    assert.equal(await popup.locator('li:has(.file)').count(),3);
    assert.equal(await popup.getByText('Unpin').count(),1);
    // Simulate six minutes of inactivity without changing the browser clock.
    const activeId = await worker.evaluate(async root => (await chrome.tabs.query({})).find(t => t.url === root).id, root);
    await worker.evaluate(()=>{ globalThis.originalNow = Date.now; Date.now = () => originalNow()+360000; });
    try {
      const expired = await options.evaluate(tabId=>chrome.runtime.sendMessage({type:'getTab',tabId}),activeId);
      assert.equal(Object.keys(expired.items).length,1);
      assert(Object.values(expired.items)[0].pinned);
    } finally {
      await worker.evaluate(()=>{ Date.now = originalNow; delete globalThis.originalNow; });
    }
    await popup.locator('#mode').selectOption('blocked');
    await popup.getByText('Detection is blocked on this site.').waitFor();
    assert.equal(await popup.locator('li').count(),0);
    await popup.close();
    await page.reload();
    await page.waitForTimeout(600);
    popup = await openPopup();
    assert.equal(await popup.locator('li').count(),0);
    await popup.close();
    await options.locator('#limit').fill('50');
    await options.locator('#limit').press('Tab');
    await options.locator('#prioritize').uncheck();
    await options.locator('a[href="#sites"]').click();
    await options.locator('.rule button').click();
    await options.locator('.rule').waitFor({state:'detached'});
    await page.reload();
    await page.waitForTimeout(800);
    popup = await openPopup();
    await popup.locator('li:has(.dash)').first().waitFor();
    assert.equal(await popup.locator('li:has(.file) ~ li:has(.dash)').count(),0);
    await popup.close();
    await options.locator('a[href="#detection"]').click();
    await options.locator('#prioritize').check();
    await options.waitForFunction(async ()=>(await chrome.storage.local.get('settings')).settings.prioritize);
    await options.locator('#minSize').fill('500');
    await options.locator('#minSize').press('Tab');
    await options.waitForFunction(async ()=>(await chrome.storage.local.get('settings')).settings.minSize===500);
    await page.reload();
    await page.waitForTimeout(800);
    popup = await openPopup();
    assert.equal(await popup.locator('li:has(.file)').count(),0);
    await popup.close();
    await options.locator('#minSize').fill('64');
    await options.locator('#minSize').press('Tab');
    await options.waitForFunction(async ()=>(await chrome.storage.local.get('settings')).settings.minSize===64);
    await options.close();
    await page.reload();
    await page.waitForTimeout(800);
    console.log('Site mode, tab isolation, rescan, pin, cap and ordering checks OK');

    for (const mode of ['download','watch']) for (const file of ['limited.m3u8','index.m3u8','split.m3u8','movie.mpd','direct.mp4','direct.webm']) {
      await page.bringToFront();
      const opened = ctx.waitForEvent('page');
      await worker.evaluate(()=>chrome.tabs.create({url:'popup/popup.html',active:false}));
      const popup = await opened;
      await popup.getByText(/Protected \(DRM\)/).first().waitFor();
      const row = name=>popup.locator('li').filter({hasText:name}).getByText('Download');
      assert(await row('protected.mpd').isDisabled());
      await popup.locator('li').filter({hasText:'movie.mpd'}).locator('select').waitFor();
      assert.equal(await popup.getByText(/bbb_30fps|audio-00001/).count(),0);
      assert.equal(await row('episode_19.m4v').count(),1);
      assert.equal(await popup.locator('li .name').first().innerText(),'direct.webm');
      if (process.env.SCREENSHOTS && file === 'index.m3u8') await popup.screenshot({path:'/tmp/streamtote-found.png',clip:{x:0,y:0,width:380,height:560}});
      const stream = !file.startsWith('direct');
      limitedAt = retriedAt = 0;
      let player;
      if (mode === 'watch') {
        if (file === 'direct.webm') {
          await page.frames()[1].evaluate(async () => {
            const source = document.querySelector('video');
            source.muted = true;
            source.loop = true;
            await source.play();
          });
        }
        const watch = popup.locator('li').filter({hasText:file}).getByText('Watch');
        const openedPlayer = ctx.waitForEvent('page');
        await watch.click();
        player = await openedPlayer;
        await player.locator('#notice[hidden], #retry:not([hidden])').waitFor({state:'attached'});
        assert(await player.locator('#notice').isHidden(), 'Playback failed for '+file);
        await player.evaluate(()=>document.querySelector('video').play());
        await player.waitForFunction(()=>document.querySelector('video').currentTime > .3);
        await player.evaluate(()=>document.querySelector('video').pause());
        if (file === 'limited.m3u8') {
          assert(retriedAt-limitedAt >= 1950, 'Watch ignored Retry-After');
          limitedAt = retriedAt = 0;
        }
        if (file === 'direct.webm') {
          assert(await page.frames()[1].evaluate(()=>document.querySelector('video').paused));
          await player.evaluate(async ()=>{
            const v = document.querySelector('video');
            v.currentTime = 1.5;
            await v.play();
          });
          await player.waitForFunction(()=>document.querySelector('video').currentTime > 1.7);
          await player.evaluate(()=>document.querySelector('video').pause());
          await player.waitForFunction(async ()=>Object.values(await chrome.storage.local.get(null)).some(p=>p.time>1.5));
          await player.reload();
          await player.waitForFunction(()=>document.querySelector('#notice')?.hidden);
          await player.waitForFunction(()=>document.querySelector('video').readyState>=2);
          console.log('Resumed at',await player.evaluate(()=>document.querySelector('video').currentTime));
          assert(await player.evaluate(()=>document.querySelector('video').currentTime>1.5));
        }
        if (file === 'movie.mpd') {
          await player.mouse.move(250,200);
          await player.waitForTimeout(500);
          assert(await player.locator('#download').isVisible());
          await player.locator('.shaka-overflow-menu-button').click();
          await player.locator('.shaka-playbackrate-button').waitFor();
          await player.keyboard.press('Escape');
          await player.setViewportSize({width:390,height:730});
          await player.waitForTimeout(350);
          assert(await player.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
        }
      }
      const before = fs.readdirSync(output);
      const next = stream && ctx.waitForEvent('page');
      if (player) await player.locator('#download').click();
      else await row(file).click();
      if (next) {
        const download = await next;
        await download.locator('#status.ok, #status.error').waitFor();
        assert.match(await download.locator('#status').innerText(),/Done/);
        if (file === 'limited.m3u8') {
          assert(retriedAt-limitedAt >= 1950, 'Downloader ignored Retry-After');
          assert.match(await download.locator('#log').textContent(), /HTTP 429/);
        }
        await download.close();
      }
      let name;
      for(let i=0;i<50 && !name;i++){
        await page.waitForTimeout(100);
        name = fs.readdirSync(output).find(n=>!before.includes(n) && !n.endsWith('.crdownload'));
      }
      assert(name,'No download for '+file);
      name = 'downloads/'+name;
      const probe = JSON.parse(run(['-show_streams','-show_format','-of','json',name],'ffprobe'));
      assert.deepEqual(probe.streams.map(s=>s.codec_type).sort(),['audio','video']);
      assert(Math.abs(+probe.format.duration-4)<0.25);
      run(['-xerror','-i',name,'-f','null','-']);
      if (!stream) assert(fs.readFileSync(dir+'/'+name).equals(fs.readFileSync(dir+'/'+file)));
      // Fragment scanning can hide missing MP4 sample tables in FFprobe's duration.
      if (stream) assert(probe.streams.every(track => Number(track.nb_frames) > 0), 'Missing MP4 sample counts');
      if (stream) assert(name.endsWith('.mp4'));
      await player?.close();
      console.log(mode,file,name,probe.format.duration,'OK');
      fs.renameSync(dir+'/'+name,dir+'/verified-'+file);
    }

    // When finalizing fails, keep a complete single stream but never half of a split one.
    for (const [title, count] of [['single',1],['split',2]]) {
      const tracks = Array.from({length:count},(_,i)=>({url:root+'reset.m3u8',label:'track '+i}));
      const id = 'downloader-'+title;
      await worker.evaluate(([id,job])=>chrome.storage.session.set({[id]:job}),
        [id,{title,pageUrl:'http://localhost:'+server.address().port+'/',tracks}]);
      const before = fs.readdirSync(output);
      const download = await ctx.newPage();
      await download.goto(new URL('/downloader/downloader.html#'+id,worker.url()).href);
      await download.locator('#status.ok, #status.error').waitFor();
      const saved = fs.readdirSync(output).filter(name=>!before.includes(name));
      if (count === 1) {
        assert.equal(saved.length,1,'Lost a stream that could not be finalized');
        const probe = JSON.parse(run(['-show_streams','-of','json','downloads/'+saved[0]],'ffprobe'));
        assert.deepEqual(probe.streams.map(s=>s.codec_type).sort(),['audio','video']);
      } else {
        assert.equal(await download.locator('#status.error').count(),1);
        assert.equal(saved.length,0,'Saved an incomplete split stream');
      }
      await download.close();
    }
    console.log('Finalizing fallback OK');
  } catch(e) {
    for(const p of ctx.pages()) if(p.url().startsWith('chrome-extension:')) console.error(await p.locator('body').innerText());
    throw e;
  } finally {await ctx.close();}
}
main().finally(()=>{ server.close(); fs.rmSync(dir,{recursive:true,force:true}); }).catch(e=>{console.error(e);process.exitCode=1;});
