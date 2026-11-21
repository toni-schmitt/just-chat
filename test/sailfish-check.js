// Opt-in compositor recording of the reported issue, in a fresh temporary chat.
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function verifySailfish({ shellContents: shell, current, state, developmentRoot, dispatch, reveal }, submit) {
  const output = path.join(developmentRoot, 'tooling', 'sailfish');
  await mkdir(output, { recursive:true });
  console.log('Composited frames:', output);
  const events = [], frames = [], darkBands = [], writes = new Set();
  let phase = 'ready', writeError;
  function mark(name) {
    phase = name;
    events.push({ time:Date.now(), phase });
    console.log('Visual check:', name);
  }
  shell.beginFrameSubscription(false, image => {
    const index = frames.length;
    frames.push({ time:Date.now(), phase });
    const resized = image.resize({width:880});
    const {width,height} = resized.getSize(), pixels = resized.toBitmap({scaleFactor:1});
    const stride = pixels.length / (width*height) === 4 ? width*4 : 0;
    if (!stride) throw new Error('Unexpected capture scale');
    let rows = 0;
    for (let y=45;y<height-68;y+=2) {
      let dark = true;
      for (let x=width/2-190;x<width/2+190;x+=5) {
        const i = y*stride+x*4;
        if (Math.max(pixels[i],pixels[i+1],pixels[i+2])>22) { dark=false; break; }
      }
      rows = dark ? rows+2 : 0;
      if (rows >= 80) { darkBands.push({index,phase,y}); break; }
    }
    const jpg = resized.toJPEG(82);
    const writing = writeFile(path.join(output, String(index).padStart(6, '0') + '.jpg'), jpg)
      .catch(error => { writeError = error; }).finally(() => writes.delete(writing));
    writes.add(writing);
  });
  const prompt = (await readFile(new URL('./sailfish-gesture-guide.md', import.meta.url),'utf8')).trimEnd();
  const wheel = async (delta, count, inside = true) => {
    const point = await shell.executeJavaScript(`(() => {
      const box = document.querySelector('.chat-scroll').getBoundingClientRect();
      return { x: Math.round(box.x + box.width * ${inside ? '.5' : '.15'}), y: Math.round(box.top+box.height*.65) };
    })()`);
    for (let i=0;i<count;i++) {
      await shell.debugger.sendCommand('Input.dispatchMouseEvent',{ type:'mouseWheel', ...point, deltaX:0, deltaY:delta });
      await delay(22);
    }
  };
  shell.debugger.attach();
  try {
    await shell.executeJavaScript(`(() => {
      window.testPaintLog = []; let last;
      function read() {
        const host = document.querySelector('.widget-content');
        const scroll = document.querySelector('.chat-scroll');
        const state = [!scroll.closest('[hidden]'),!!host?.shadowRoot?.firstChild,Math.round(scroll.scrollTop),host?.clientWidth||0];
        const next = JSON.stringify(state);
        if (last!==next) window.testPaintLog.push({time:Date.now(),state});
        last=next; requestAnimationFrame(read);
      }
      read();
    })()`);
    mark('generation');
    await submit(shell,prompt);
    if (process.argv.includes('--manual-scroll')) {
      mark('manual generation and trackpad scrolling');
      console.log('The test prompt is sent. All scrolling in this window is manual.');
      // The owner can finish the recording early by creating this one marker.
      const deadline=Date.now()+10*60*1000;
      let lastStatus, retried=false;
      while (Date.now()<deadline) {
        if (await access(path.join(output,'finish')).then(()=>true,()=>false)) break;
        const chat=state().current;
        const status=JSON.stringify([chat.generating,chat.count,chat.panel]);
        if(status!==lastStatus) { events.push({time:Date.now(),status}); console.log('Manual:',status); lastStatus=status; }
        if(!retried && !chat.generating && chat.missingMessage===prompt && current().accountChanged && !chat.messages.some(m=>m.role==='assistant')) {
          retried=true; await submit(shell,prompt);
        }
        await delay(250);
      }
      events.push({layout:await shell.executeJavaScript('window.testPaintLog')});
      return;
    }
    const deadline = Date.now() + 360000;
    let generationWheels=0, finishedAt, askedForPreview=false;
    const embeddedCheck=process.argv.includes('--also-embedded');
    let hasEmbedded=false;
    let readySince, retried = false, lastStatus = '', nextWheel = Date.now()+5000;
    for (;;) {
      const chat = state().current;
      const target = current();
      if (chat.missingMessage === prompt && target.accountChanged && !retried && !chat.generating && !chat.messages.some(m=>m.role==='assistant')) {
        retried = true; await submit(shell,prompt);
      }
      const info = await target.contents.executeJavaScript(`(() => {
        const root=document.querySelector('[data-just-chat-result=inline]:popover-open');
        const docs=root?[root]:[];
        const embeds = [...(root?.querySelectorAll('iframe')||[])].map(f=>({
          origin:new URL(f.src||'about:blank',location.href).origin, source:f.hasAttribute('srcdoc')?'srcdoc':new URL(f.src||'about:blank',location.href).protocol,
          sandbox:f.getAttribute('sandbox'), readable:!!f.contentDocument?.body, title:f.title
        }));
        for (const region of docs) for (const f of region.querySelectorAll('iframe')) if(f.contentDocument?.body) docs.push(f.contentDocument.body);
        return { root:!!root, embeds, buttons:docs.reduce((n,r)=>n+r.querySelectorAll('button,[role=tab],select,input,details').length,0),
          text:docs.reduce((n,r)=>n+(r.innerText?.length||0),0),frames:docs.length-1, embedded:root?.querySelectorAll('iframe').length||0 };
      })()`);
      const local = await shell.executeJavaScript(`Boolean(document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot?.querySelector(${JSON.stringify(info.embedded?'[data-embedded-widget]':'*')}))`);
      const status = JSON.stringify([chat.generating,chat.panel,info.root,info.buttons,Math.floor(info.text/400),local]);
      if (status !== lastStatus) { console.log('Response:', status,info.embeds); events.push({ time:Date.now(), status, info }); lastStatus=status; }
      if ((!askedForPreview || chat.messages.at(-1)?.role==='assistant' && chat.messages.filter(m=>m.role==='assistant').length>=2) && (local && (info.buttons || info.embedded)) && info.text > 100 && !chat.generating) readySince ||= Date.now(); else readySince=null;
      if (readySince && Date.now()-readySince>4000) {
        if (chat.messages.filter(m=>m.role==='user').length !== (askedForPreview?2:1)) throw new Error('Duplicate or missing user turn.');
        if (!embeddedCheck || info.embedded) { hasEmbedded=info.embedded>0; break; }
        if (askedForPreview) throw new Error('ChatGPT returned a second direct rendering instead of a separate embedded document.');
        mark('HTML preview follow-up');
        await submit(shell,'Put that guide in a self-contained, runnable HTML preview in the chat. Keep its phone diagram, buttons, and reference table.');
        askedForPreview=true; readySince=null; finishedAt=null; generationWheels=0;
        await delay(1000); continue;
      }
      if (Date.now()>deadline) throw new Error('Timed out waiting for a finished interactive Sailfish response.');
      if (!chat.generating && chat.messages.at(-1)?.role === 'assistant') finishedAt ||= Date.now(); else finishedAt=null;
      if (finishedAt && Date.now()-finishedAt > 30000) throw new Error('Finished reply did not expose a testable widget.');
      if (chat.generating && generationWheels<4 && Date.now()>nextWheel) {
        generationWheels++;
        await wheel(240,8,false); await wheel(-65,3,true); nextWheel=Date.now()+3500;
      }
      await delay(220);
    }
    mark('control');
    const rootSelector = "document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot";
    const projected = await shell.executeJavaScript('Boolean('+rootSelector+')');
    if (!projected) throw new Error('The guide fell back to the provider browser surface.');
    if(hasEmbedded && !await shell.executeJavaScript(rootSelector+".querySelector('[data-embedded-widget]')!==null")) throw new Error('Embedded preview missing from the unified card.');
    const controls = shell;
    const buttons = await controls.executeJavaScript(`[...${rootSelector}.querySelectorAll('button,[role=tab],[role=radio],summary')].filter(b=>!b.disabled && b.checkVisibility()).map(b=>(b.innerText || b.getAttribute('aria-label') || b.textContent || '').trim()).filter(Boolean)`);
    const labels = buttons.filter(label=>/home|lock|edge|app|notification|banner|gesture/i.test(label));
    if (!labels.length) throw new Error('The test answer had no recognizable gesture control.');
    const source = shell, sourceRoot = rootSelector;
    const sourceState = () => source.executeJavaScript(`(()=>{const root=${sourceRoot};return (root.innerText || root.textContent)+Array.from(root.querySelectorAll('button,[role=tab],details'),n=>[n.className,n.getAttribute('aria-selected'),n.getAttribute('aria-pressed'),n.open]).join('|')})()`);
    let changed=false;
    for(const label of labels.slice(0,8)) {
      const before = await sourceState();
      await controls.executeJavaScript(`[...${rootSelector}.querySelectorAll('button,[role=tab],[role=radio],summary')].find(b=>(b.innerText || b.getAttribute('aria-label') || b.textContent || '').trim()===${JSON.stringify(label)})?.click()`);
      await delay(350);
      if(before!==await sourceState()) { changed=true; break; }
    }
    if (!changed) throw new Error('The gesture controls did not update the actual test answer.');
    const position = ()=>shell.executeJavaScript("document.querySelector('.chat-scroll').scrollTop");
    const scrollLimit = await shell.executeJavaScript("document.querySelector('.chat-scroll').scrollHeight");
    mark('scroll');
    const positions=[];
    for (const [delta,inside] of [[-124,false],[90,true],[-60,true],[150,false]]) {
      const a=await position();
      await wheel(delta,Math.min(80,Math.ceil(scrollLimit/Math.abs(delta))+4),inside);
      await delay(300);
      positions.push([a,await position()]);
    }
    mark('decelerating scroll');
    // Exercise fractional wheel deltas and reversals. The separate manual run
    // covers native AppKit trackpad input and momentum.
    for (const sign of [-1,1]) {
      for (let amount=120;amount>1;amount*=.79) await wheel(sign*amount,1);
    }
    events.push({positions});
    if (positions.slice(1).some(([a,b])=>Math.abs(b-a)<200)) throw new Error('The transcript did not scroll through the answer: '+JSON.stringify(positions));
    mark('session controls');
    for(let i=0;i<2;i++) { await shell.executeJavaScript("document.querySelector('#session-status').click()"); await delay(450); }
    const chatPosition = await position();
    for (const screen of ['home','privacy','provider']) {
      mark(screen); await dispatch('screen',{screen}); await delay(1300);
    }
    mark('idle'); await delay(1500);
    if(Math.abs(await position()-chatPosition)>2) throw new Error('Returning to chat changed the reading position.');
    const log = await shell.executeJavaScript('window.testPaintLog');
    events.push({layout:log});
    const start = events.find(e=>e.phase==='control')?.time;
    const generation = log.filter(s=>s.time<start);
    const projectedAt = generation.findIndex(s=>s.state[1]);
    if (projected && (projectedAt<0 || generation.slice(projectedAt).some(s=>!s.state[1]))) throw new Error('The visible widget disappeared during generation.');
    if(darkBands.length) throw new Error('Dark bands in '+darkBands.length+' composed frames; inspect frames.json');
    if(frames.length<60) throw new Error('Too few composed frames for visual review.');
    if(reveal) {
      await writeFile(path.join(output,'automated.json'),JSON.stringify({events,frames,darkBands}));
      mark('waiting for trackpad reviewer');
      const exists = name=>access(path.join(output,name)).then(()=>true,()=>false);
      const waitUntil=Date.now()+360000;
      while(Date.now()<waitUntil && !await exists('finish')) {
        if(await exists('reveal')) {
          reveal(); mark('physical trackpad');
          const manualEnd=Date.now()+600000;
          while(Date.now()<manualEnd && !await exists('finish')) await delay(200);
          events.push({manualLayout:await shell.executeJavaScript('window.testPaintLog')});
          break;
        }
        await delay(250);
      }
    }
  } finally {
    const guest=current()?.contents;
    if(guest && !guest.isDestroyed()) {
      const sources=await guest.executeJavaScript("[...document.querySelectorAll('[data-just-chat-result=inline] iframe')].map(f=>f.src)").catch(()=>[]);
      const frames=guest.mainFrame.frames.filter(f=>sources.some(src=>src.startsWith('https:') && f.url.startsWith('https:') && new URL(f.url).origin===new URL(src).origin && new URL(src).hostname.endsWith('.web-sandbox.oaiusercontent.com')));
      for(const frame of frames) {
        const info=await frame.executeJavaScript(`(()=>({tags:[...new Set([...document.body.querySelectorAll('*')].map(n=>n.localName))],buttons:document.querySelectorAll('button').length,nested:[...document.querySelectorAll('iframe')].map(f=>f.hasAttribute('srcdoc')?'srcdoc':new URL(f.src||'about:blank',location.href).origin),themed:document.documentElement.hasAttribute('data-jc-frame'),length:document.body.innerText.length}))()`).catch(()=>null);
        events.push({embeddedDocument:info,exactURL:sources.includes(frame.url)});
        console.log('Generated document:',info,'exact URL:',sources.includes(frame.url));
        const inner=frame.frames.length===1 && frame.frames[0];
        if(inner && /^(?:about:|blob:|data:text\/html)/.test(inner.url)) {
          const details=await inner.executeJavaScript(`(()=>({tags:[...new Set([...document.body.querySelectorAll('*')].map(n=>n.localName))],inputs:[...document.querySelectorAll('input')].map(n=>n.type),length:document.body.innerText.length,themed:document.documentElement.hasAttribute('data-jc-frame')}))()`).catch(()=>null);
          events.push({innerDocument:details}); console.log('Generated inner document:',details);
        }
      }
    }
    shell.endFrameSubscription();
    shell.debugger.detach();
    await Promise.all([...writes]);
    await writeFile(path.join(output,'frames.json'),JSON.stringify({events,frames,darkBands}));
    if(writeError) throw writeError;
    console.log('Recorded frames:', frames.length);
  }
}

export async function verifyImageQuality({shellContents:shell,current,state,developmentRoot},submit) {
  const output=path.join(developmentRoot,'tooling','sailfish-image-quality');
  await mkdir(output,{recursive:true});
  const prompt=(await readFile(new URL('./sailfish-gesture-guide.md',import.meta.url),'utf8')).trimEnd();
  const guest=current().contents;
  const screens=[guest,shell];
  try {
    for (const contents of screens) {
      contents.debugger.attach();
      await contents.debugger.sendCommand('Emulation.setDeviceMetricsOverride',{width:0,height:0,deviceScaleFactor:2,mobile:false});
    }
    await check();
  } finally {
    for (const contents of screens) if(!contents.isDestroyed() && contents.debugger.isAttached()) contents.debugger.detach();
  }
  async function check() {
    await submit(shell,prompt);
    console.log('Comparing guide images in',output);
    let previous='', since=0, retried=false;
    const deadline=Date.now()+320000;
    while(Date.now()<deadline) {
      await delay(500);
      const chat=state().current, answer=chat.messages.at(-1);
      if(!retried && chat.verified && !chat.generating && current().accountChanged && chat.missingMessage===prompt && !chat.messages.some(m=>m.role==='assistant')) {
        retried=true;
        console.log('ChatGPT requested the rejected prompt again.');
        await submit(shell,prompt);
        continue;
      }
      if(!chat.verified || chat.generating || answer?.role!=='assistant') {since=0;continue;}
      const key=JSON.stringify([answer.content,chat.resultHeight]);
      if(key!==previous || !since) {previous=key; since=Date.now();continue;}
      if(Date.now()-since<12000) continue;
      const { captureGuideImages }=await import('./guide-images.js');
      await captureGuideImages(current().contents,shell,output);
      return;
    }
    throw new Error('The guide did not finish in time for image comparison.');
  }
}
