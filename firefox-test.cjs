// Invoked by browser-test.cjs --firefox. Firefox exposes moz-extension pages
// through WebDriver BiDi, not through Playwright's regular page interface.
const { firefox } = require('playwright-core');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { randomUUID } = require('node:crypto');

async function until(fn, label) {
  for (let i=0; i<100; i++) {
    const value = await fn();
    if (value) return value;
    await delay(120);
  }
  throw Error('Timed out waiting for ' + label);
}

module.exports = async ({dir, output, root, run, resetLimit, checkLimit}) => {
  const profile = dir+'/profile';
  const uuid = randomUUID();
  const extension = process.cwd()+'/dist/firefox';
  const id = require(extension+'/manifest.json').browser_specific_settings.gecko.id;
  const ctx = await firefox.launchPersistentContext(profile, {
    executablePath: process.env.FIREFOX, headless:true, args:['--remote-debugging-port=0'],
    env:{...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS:'1'},
    firefoxUserPrefs:{
      'extensions.webextensions.uuids':JSON.stringify({[id]:uuid}),
      'browser.download.folderList':2, 'browser.download.dir':output,
      'browser.download.useDownloadDir':true, 'media.autoplay.default':0,
    },
  });
  let socket;
  try {
    const port = JSON.parse(fs.readFileSync(profile+'/WebDriverBiDiServer.json')).ws_port;
    socket = new WebSocket('ws://127.0.0.1:'+port+'/session');
    await new Promise((ok,err)=>{ socket.onopen=ok; socket.onerror=err; });
    let seq=0;
    function send(method, params) {
      const id=++seq;
      return new Promise((resolve,reject)=>{
        const timer = setTimeout(()=>reject(Error('Timeout: '+method)),15000);
        socket.onmessage = event=>{
          const msg = JSON.parse(event.data);
          if (msg.id !== id) return;
          clearTimeout(timer);
          if (msg.type==='error') reject(Error(msg.message));
          else resolve(msg.result);
        };
        socket.send(JSON.stringify({id,method,params}));
      });
    }
    async function evaluate(context, expression) {
      const response = await send('script.evaluate',{target:{context}, expression, awaitPromise:true});
      if (response.type==='exception') throw Error(response.exceptionDetails.text);
      return response.result.value;
    }
    const tree = async ()=>(await send('browsingContext.getTree',{maxDepth:0})).contexts;
    const find = path=>until(async ()=>(await tree()).find(c=>c.url.includes('/'+path+'/'))?.context,path);
    const session = await send('session.new',{capabilities:{}});
    console.log('Firefox', session.capabilities.browserVersion);
    await send('webExtension.install',{extensionData:{type:'path',path:extension}});
    const settings = (await tree())[0].context;
    await send('browsingContext.navigate',{context:settings,url:'moz-extension://'+uuid+'/settings/settings.html',wait:'complete'});
    const prefs = expression=>evaluate(settings,expression);
    await until(()=>prefs('!!document.querySelector("#limit")'),'options page');
    const tabId = await prefs('browser.tabs.create({url:"'+root+'"}).then(t=>t.id)');
    const state = async ()=>JSON.parse(await prefs('browser.runtime.sendMessage({type:"getTab",tabId:'+tabId+'}).then(JSON.stringify)'));
    await delay(1200);
    const initial = await state();
    console.log('Detected',Object.keys(initial.items).length,'items',Object.keys(initial.elements).length,'frames');
    assert(Object.values(initial.elements).flat().some(el=>el.src.endsWith('direct.webm')));
    assert(Object.values(initial.items).some(item=>item.kind==='dash'));
    for (const mode of ['download','watch']) {
      for (const file of ['direct.webm','direct.mp4','limited.m3u8','index.m3u8','split.m3u8','movie.mpd']) {
        resetLimit();
        await prefs('browser.tabs.update('+tabId+',{active:true}).then(()=>true)');
        await prefs('browser.tabs.create({url:browser.runtime.getURL("popup/popup.html"),active:false}).then(()=>true)');
        const popup = await find('popup');
        const row = 'Array.from(document.querySelectorAll("li")).find(el=>el.textContent.includes("'+file+'"))';
        const button = 'Array.from(('+row+')?.querySelectorAll("button")||[]).find(b=>b.textContent==="'+(mode==='watch'?'Watch':'Download')+'")';
        await until(()=>evaluate(popup,'('+button+')?.disabled===false'),file);
        const before = await prefs('browser.downloads.search({}).then(a=>a.length)');
        await evaluate(popup,'setTimeout(()=>('+button+').click(),20);true');
        await until(async()=>!(await tree()).some(c=>c.context===popup),'popup dismissal');
        if (mode==='watch') {
          const player=await find('player');
          await until(async()=>{
            const status=await evaluate(player,'document.querySelector("#retry")?.hidden===false ? document.body.innerText : document.querySelector("video")?.currentTime>0.1');
            if (typeof status==='string') throw Error(status);
            return status;
          },'Watch '+file);
          if (file==='direct.webm') assert.equal(await evaluate(player,
            'new Promise(done=>{document.addEventListener("securitypolicyviolation",e=>done(e.effectiveDirective),{once:true});document.fonts.load("12px Roboto").catch(()=>{});setTimeout(()=>done("allowed"),3000)})'),
          'font-src','Player fetched a remote font');
          await send('browsingContext.close',{context:player});
        } else {
          const saved = await until(async()=>{
            const info=JSON.parse(await prefs('browser.downloads.search({orderBy:["-startTime"]}).then(list=>JSON.stringify(list.length>'+before+' && list[0]))'));
            if (info?.state==='interrupted') throw Error(info.error);
            return info?.state==='complete' && info.filename;
          },'download '+file);
          assert(saved.startsWith(output+'/'));
          run(['-xerror','-i',saved,'-f','null','-']);
          if(file.startsWith('direct')) assert(fs.readFileSync(saved).equals(fs.readFileSync(dir+'/'+file)));
          else {
            const probe=JSON.parse(run(['-show_streams','-of','json',saved],'ffprobe'));
            assert.deepEqual(probe.streams.map(s=>s.codec_type).sort(),['audio','video']);
            assert(probe.streams.every(track => Number(track.nb_frames) > 0), 'Missing MP4 sample counts');
            await send('browsingContext.close',{context:await find('downloader')});
          }
        }
        if (file === 'limited.m3u8') checkLimit();
        console.log(mode,file,'OK');
      }
    }
    // Android sends direct files through the downloader page.
    const job = {title:'paged',pageUrl:'http://localhost/',ext:'mp4',mime:'video/mp4',tracks:[{url:root+'/direct.mp4',label:'file'}]};
    await prefs('browser.storage.session.set({"downloader-test":'+JSON.stringify(job)+'}).then(()=>browser.tabs.create({url:browser.runtime.getURL("downloader/downloader.html#downloader-test")})).then(()=>true)');
    const paged = await until(async()=>JSON.parse(await prefs('browser.downloads.search({query:["paged"],state:"complete"}).then(JSON.stringify)'))[0]?.filename,'paged download');
    assert(fs.readFileSync(paged).equals(fs.readFileSync(dir+'/direct.mp4')));
    await send('browsingContext.close',{context:await find('downloader')});
    console.log('Direct file through downloader OK');
    await prefs('browser.runtime.sendMessage({type:"settings",host:"127.0.0.1",mode:"blocked"}).then(()=>true)');
    assert.equal((await state()).enabled,false);
    assert.equal(Object.keys((await state()).items).length,0);
    console.log('Blocked site OK');
  } finally {
    socket?.close();
    await ctx.close();
  }
};
