// Capture the composed chat window, including inline provider content, in an
// opt-in visual test. Candidates are retained for review alongside wheel and
// layout timestamps so normal scrolling and intentional control changes can
// be distinguished from a transient missing or displaced reply.
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

function inspectPixels(image) {
  const { width, height } = image.getSize();
  const pixels = image.toBitmap({ scaleFactor:1 });
  if (pixels.length !== width*height*4) throw new Error('Unexpected captured image scale.');
  const left = Math.round(width*.31), right = Math.round(width*.69);
  const top = Math.round(height*.08), bottom = Math.round(height*.88);
  const bands = [];
  let start = null;
  for (let y=top; y<=bottom; y+=2) {
    let dark = y<bottom-1;
    for (let x=left; dark && x<right; x+=5) {
      const i = (y*width+x)*4;
      if (Math.max(pixels[i],pixels[i+1],pixels[i+2])>23) dark=false;
    }
    if (dark && start===null) start=y;
    if (!dark && start!==null) {
      if (y-start>=10) bands.push({top:start,height:y-start});
      start=null;
    }
  }
  const signature = new Uint8Array(48*32*3);
  let n=0, min=255, max=0;
  for (let row=0;row<32;row++) {
    const y = Math.floor(top+(bottom-top)*(row+.5)/32);
    for (let column=0;column<48;column++) {
      const x = Math.floor(left+(right-left)*(column+.5)/48), i=(y*width+x)*4;
      for (let c=0;c<3;c++) signature[n++]=pixels[i+c];
      const luma = (54*pixels[i+2]+183*pixels[i+1]+19*pixels[i])/256;
      min=Math.min(min,luma); max=Math.max(max,luma);
    }
  }
  return {bands, signature, flat:max-min<3};
}

function distance(a,b) {
  let sum=0;
  for (let i=0;i<a.length;i++) sum+=Math.abs(a[i]-b[i]);
  return sum/a.length;
}

function findReversals(frames, signatures) {
  const result=[];
  for (let at=1;at+1<frames.length;at++) {
    const previous=at-1, phase=frames[at].phase;
    if (frames[previous].phase!==phase) continue;
    const jump=distance(signatures[previous],signatures[at]);
    if (jump<2.5) continue;
    for (let i=at+1;i<Math.min(at+16,frames.length);i++) {
      if (frames[i].phase!==phase || frames[i].time-frames[at].time>1500) break;
      const restored=distance(signatures[previous],signatures[i]);
      if (restored<jump*.25) {
        result.push({at, restoredAt:i, phase, difference:+jump.toFixed(2), residual:+restored.toFixed(2)});
        break;
      }
    }
  }
  return result;
}

function trackLayout() {
  const samples=[];
  let raf, previous;
  function measure() {
    const scroll=document.querySelector('.chat-scroll');
    const widget=scroll?.querySelector('.inline-result[data-live]');
    const rect=widget?.getBoundingClientRect();
    const state=[Math.round(scroll?.scrollTop||0), scroll ? Math.max(0,scroll.scrollHeight-scroll.clientHeight) : 0,
      Boolean(widget?.hasAttribute('data-projected')), Math.round(rect?.y||0), Math.round(rect?.height||0), Boolean(scroll?.querySelector('webview')?.checkVisibility({opacityProperty:true,visibilityProperty:true}))];
    if (!previous || state.some((n,i)=>n!==previous[i])) samples.push({time:Date.now(),state});
    previous=state;
    raf=requestAnimationFrame(measure);
  }
  measure();
  window.stopMatrixTracking=()=>{cancelAnimationFrame(raf);delete window.stopMatrixTracking;return samples;};
}

function scrollGeometry() {
  const scroll=document.querySelector('.chat-scroll'), box=scroll?.getBoundingClientRect();
  if (!box?.height) throw new Error('The chat is not visible.');
  return {position:scroll.scrollTop,limit:Math.max(0,scroll.scrollHeight-scroll.clientHeight),height:scroll.clientHeight,
    x:Math.round(box.left+box.width*.5), marginX:Math.round(box.left+box.width*.12), y:Math.round(box.top+box.height*.64)};
}

export async function startCapture(shellContents, dir) {
  await mkdir(dir,{recursive:true});
  if ((await readdir(dir)).some(name=>/^\d{6}\.jpg$|^frames\.json$/.test(name))) {
    throw new Error('This capture directory already contains a recording.');
  }
  const frames=[], signatures=[], darkBands=[], flatFrames=[], events=[], writes=new Set();
  let phase='ready', failure, finishing, scrollResults;
  await shellContents.executeJavaScript('('+trackLayout.toString()+')()');
  try {
    shellContents.beginFrameSubscription(false,image=>{
      if (failure) return;
      try {
        const index=frames.length;
        const resized=image.resize({width:880});
        const {bands,signature,flat}=inspectPixels(resized);
        frames.push({time:Date.now(),phase});
        signatures.push(signature);
        if (bands.length) darkBands.push({index,phase,bands});
        if (flat) flatFrames.push(index);
        const filename=String(index).padStart(6,'0')+'.jpg';
        const writing=writeFile(path.join(dir,filename),resized.toJPEG(82))
          .catch(err=>{failure=err;}).finally(()=>writes.delete(writing));
        writes.add(writing);
      } catch (err) { failure=err; }
    });
  } catch (err) {
    await shellContents.executeJavaScript('window.stopMatrixTracking?.()').catch(()=>{});
    throw err;
  }
  function mark(name) {
    phase=name;
    events.push({time:Date.now(),phase});
  }
  const geometry=()=>shellContents.executeJavaScript('('+scrollGeometry.toString()+')()');
  async function scroll() {
    if (finishing) throw new Error('The recording has ended.');
    const debuggerClient=shellContents.debugger;
    const alreadyAttached=debuggerClient.isAttached();
    if (!alreadyAttached) debuggerClient.attach();
    const movements=[];
    scrollResults={movements};
    async function wheel(delta,g,margin=false) {
      await debuggerClient.sendCommand('Input.dispatchMouseEvent',{
        type:'mouseWheel',x:margin?g.marginX:g.x,y:g.y,deltaX:0,deltaY:delta,
      });
      await delay(20);
    }
    async function reach(direction,name,margin) {
      mark(name);
      const before=await geometry();
      let g=before, stalled=0;
      const deadline=Date.now()+90000;
      while ((direction<0 ? g.position : g.limit-g.position)>1) {
        const prior=g.position, step=Math.max(72,Math.min(420,g.height*.53));
        await wheel(direction*step,g,margin);
        g=await geometry();
        stalled=Math.abs(g.position-prior)<.5?stalled+1:0;
        if (stalled>15 || Date.now()>deadline) {
          throw new Error(name+' did not reach the transcript edge ('+g.position+' of '+g.limit+').');
        }
      }
      await delay(140);
      const end=await geometry();
      movements.push({phase:name,from:before.position,to:end.position,limit:end.limit});
      if ((direction<0 ? end.position : end.limit-end.position)>2) throw new Error(name+' moved off the transcript edge.');
    }
    try {
      const initial=await geometry();
      scrollResults.initial=initial.position;
      scrollResults.initialLimit=initial.limit;
      await reach(-1,'scroll to top',true);
      await reach(1,'scroll to bottom',false);
      mark('scroll reversals');
      // Vary wheel distances and let them decay, then reverse mid-gesture.
      for (const sign of [-1,1,-1]) {
        const g=await geometry();
        for (const amount of [15,52,115,180,121,74,42,25,14,7,3.5,1.5]) await wheel(sign*amount,g);
        movements.push({phase,from:g.position,to:(await geometry()).position,limit:g.limit});
      }
      await reach(-1,'scroll back to top',false);
      await reach(1,'scroll to final section',true);
      mark('settled at end');
      await delay(350);
      scrollResults.final=await geometry();
      if (scrollResults.final.limit-scrollResults.final.position>2) throw new Error('Reading position changed after reaching the end.');
      return scrollResults;
    } finally { if (!alreadyAttached && debuggerClient.isAttached()) debuggerClient.detach(); }
  }
  async function stop() {
    let layout=[];
    if (!shellContents.isDestroyed()) {
      shellContents.endFrameSubscription();
      layout=await shellContents.executeJavaScript('window.stopMatrixTracking?.() || []').catch(()=>[]);
    }
    await Promise.all([...writes]);
    const phaseFrames={};
    for (const frame of frames) phaseFrames[frame.phase]=(phaseFrames[frame.phase]||0)+1;
    const reversibleChanges=findReversals(frames,signatures);
    const metrics={frameCount:frames.length,phaseFrames,darkBandFrames:darkBands.length,
      nativeVisible:layout.some(sample=>sample.state[5]),flatFrames:flatFrames.length,reversibleChanges:reversibleChanges.length,scroll:scrollResults};
    events.push({layout,layoutFields:['scrollTop','scrollLimit','projected','widgetTop','widgetHeight','providerVisible']});
    await writeFile(path.join(dir,'frames.json'),JSON.stringify({frames,events,darkBands,flatFrames,reversibleChanges,metrics}));
    if (failure) throw failure;
    if (!frames.length) throw new Error('The window did not produce any composed frames.');
    return metrics;
  }
  return {mark,scroll,finish(){return finishing ||= stop();}};
}
