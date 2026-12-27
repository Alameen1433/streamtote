const { chromium } = require('playwright-core');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const dir = fs.mkdtempSync('/tmp/grabber-');
const output = dir+'/downloads';
fs.mkdirSync(output);
const run = (args, cmd='ffmpeg') => require('node:child_process').execFileSync(cmd,['-v','error',...args],{cwd:dir});
const server = require('node:http').createServer((req,res)=>{
  const name = req.url.slice(1);
  if (!name || name === 'player') res.setHeader('Content-Type','text/html');
  if (!name) return res.end('<title>Fixture</title><iframe src="http://localhost:'+server.address().port+'/player"></iframe>');
  if (name==='player') return res.end(`<video src="direct.webm" preload="metadata"></video>
    <script>
      for(const url of ["index.m3u8","split.m3u8","protected.mpd","direct.mp4","episode_19.m4v"]) fetch(url);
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
  res.end(fs.readFileSync(dir+'/'+name));
});
async function main(){
  run('-f lavfi -i testsrc2=size=320x180:rate=24 -f lavfi -i sine=frequency=400 -t 4 -c:v libx264 -g 24 -c:a aac direct.mp4'.split(' '));
  run('-i direct.mp4 -c:v libvpx -b:v 500k -c:a libopus direct.webm'.split(' '));
  run('-i direct.mp4 -c copy -f hls -hls_time 1 index.m3u8'.split(' '));
  run('-i direct.mp4 -c copy -f dash -seg_duration 1 -hls_playlist 1 -hls_master_name split.m3u8 movie.mpd'.split(' '));
  const mpd = fs.readFileSync(dir+'/movie.mpd','utf8');
  fs.writeFileSync(dir+'/movie.mpd',mpd.replace('</Period>',
    '<AdaptationSet contentType="audio"><Representation bandwidth="1"><SegmentList><SegmentURL media="audio-00001.m4a"/></SegmentList></Representation></AdaptationSet></Period>'));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const ctx = await chromium.launchPersistentContext('',{
    executablePath:process.env.CHROME, channel:'chromium', headless:true, downloadsPath:output,
    args:['--disable-extensions-except='+process.cwd(),'--load-extension='+process.cwd()]
  });
  try {
    ctx.setDefaultTimeout(7000);
    ctx.on('page',p=>p.on('pageerror',console.error));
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
    for (const file of ['index.m3u8','split.m3u8','movie.mpd','direct.mp4','direct.webm']) {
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
      assert.equal(await popup.locator('li:has(.file) ~ li:has(.dash)').count(),0);
      const stream = !file.startsWith('direct');
      const before = fs.readdirSync(output);
      const next = stream && ctx.waitForEvent('page');
      await row(file).click();
      if (next) {
        const download = await next;
        await download.locator('#status.ok, #status.error').waitFor();
        assert.match(await download.locator('#status').innerText(),/Done/);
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
      if (stream) assert(name.endsWith('.mp4'));
      console.log(file,name,probe.format.duration,'OK');
      fs.renameSync(dir+'/'+name,dir+'/verified-'+file);
    }
  } catch(e) {
    for(const p of ctx.pages()) if(p.url().startsWith('chrome-extension:')) console.error(await p.locator('body').innerText());
    throw e;
  } finally {await ctx.close();}
}
main().finally(()=>{ server.close(); fs.rmSync(dir,{recursive:true,force:true}); }).catch(e=>{console.error(e);process.exitCode=1;});
