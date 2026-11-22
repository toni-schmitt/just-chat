// Opt-in packaged-app QA. Each run owns one new private conversation.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startCapture } from './matrix-frames.js';

function snapshot(side) {
  const visible = el => el.checkVisibility({ visibilityProperty:true, opacityProperty:true });
  const assistant = '[data-turn="assistant"],[data-message-author-role="assistant"],[data-message-role="assistant"],[data-message-author="assistant"],[data-testid="assistant-message"],[data-testid="assistant-message-content"],.font-claude-message,[data-response-body],[data-dil-response],model-response';
  const select = selector => [...document.querySelectorAll(selector)].filter(visible);
  const roots = [];
  if (side === 'shell') {
    for (const el of select('.chat-turn.assistant .answer-body,.chat-turn.assistant .transcript-text,.chat-turn.assistant .widget-content')) roots.push(el.shadowRoot?.firstElementChild || el);
  } else if (side === 'embedded') {
    if (document.documentElement.hasAttribute('data-jc-frame')) roots.push(document.body);
  } else {
    const candidates = select(assistant);
    for (const el of candidates) if (!candidates.some(other => other !== el && other.contains(el))) roots.push(el);
    const result = document.querySelector('[data-just-chat-result]');
    if (result && !roots.some(el=>el.contains(result) || result.contains(el))) roots.push(result);
  }

  const tags = {}, shadow = [], uses = [], blocks = [], structure = [], visuals = [], controls = [], frames = [];
  function inspect(el) {
    if (el.nodeType === 3) { if (el.data.trim()) blocks.push(el.data.trim()); return; }
    if (el.nodeType !== 1 || el.matches('script,style,noscript,template,.chat-code-head,.chat-sources,.answer-actions,[hidden],[aria-hidden="true"],.katex-html')) return;
    const css = getComputedStyle(el);
    if (css.display === 'none' || css.visibility === 'hidden') return;
    const tag = el.localName;
    tags[tag]=(tags[tag]||0)+1;
    if (el.shadowRoot) shadow.push(el.localName);
    if (tag==='use') uses.push((el.getAttribute('href')||el.getAttribute('xlink:href')||'').split('?')[0].slice(0,140));
    if (el.matches('button,[role=button]') && /^(copy(?: code| to clipboard)?|read aloud|good response|bad response|edit message|more actions)$/i.test((el.getAttribute('aria-label') || el.innerText || '').trim())) return;
    if (el.matches('h1,h2,h3,h4,h5,h6,table,tr,td,th,pre,li,blockquote')) structure.push([tag,(el.innerText||'').trim()]);
    if (el.matches('a[href]')) structure.push(['link',el.href]);
    if (el.matches('button,input,select,summary,[role=tab],[role=switch],[role=radio]')) controls.push([tag,tag==='button'?'button':el.type||'',el.innerText||el.getAttribute('aria-label')||'',el.checked??null,el.getAttribute('aria-pressed'),el.getAttribute('aria-selected')]);
    if (el.matches('canvas,video,img,svg') && el.getBoundingClientRect().width>=45) visuals.push([tag,el.getAttribute('alt')||'',tag==='svg'?el.querySelectorAll('path,rect,circle,line,text,polygon,polyline').length:1]);
    if (tag==='iframe') {
      frames.push({title:el.title,origin:el.hasAttribute('srcdoc')?'srcdoc':new URL(el.src||'about:blank',location.href).origin,
        textOffset:blocks.length,readable:!!el.contentDocument?.body});
      if(el.contentDocument?.body) inspect(el.contentDocument.body);
    }
    if (tag==='details' && !el.open) { if (el.querySelector('summary')) inspect(el.querySelector('summary')); return; }
    for (const child of el.shadowRoot?.childNodes || (tag==='slot' && el.assignedNodes().length ? el.assignedNodes({flatten:true}) : el.childNodes)) inspect(child);
  }
  for (const root of roots) inspect(root);
  return {roots:roots.length,tags,shadow,uses,blocks,structure,visuals,controls,frames,
    native:side==='shell' && select('webview').length>0,
    user:side==='shell'?select('.chat-turn.user').map(el=>el.innerText.trim()):[],
    busy:side==='shell' && !!select('.chat-thread.writing').length};
}
const inspect = (frame,side)=>frame.executeJavaScript('('+snapshot.toString()+')('+JSON.stringify(side)+')');
const normalize = text=>text.normalize('NFKC').replace(/[\s\u200b-\u200d\ufeff]+/gu,'');
function compare(reference,local,prompt) {
  // Compare answer text independent of how each document wraps inline spans.
  const joined=normalize(local.blocks.join(''));
  let cursor=0;
  const missing=[];
  for (const block of reference.blocks) {
    const term=normalize(block);
    const found=joined.indexOf(term,cursor);
    if(found<0) missing.push(block); else cursor=found+term.length;
  }
  function absent(source,shown) {
    const remaining=shown.map(item=>normalize(JSON.stringify(item)));
    return source.filter(item=>{
      const i=remaining.indexOf(normalize(JSON.stringify(item)));
      if(i<0) return true;
      remaining.splice(i,1); return false;
    });
  }
  return {sourceRead:reference.blocks.length>0,exactText:joined===normalize(reference.blocks.join('')),missing,
    structure:absent(reference.structure,local.structure),visuals:absent(reference.visuals,local.visuals),
    controls:absent(reference.controls,local.controls),sourceFrames:reference.frames.length,
    embeddedCovered:reference.frames.length===local.embedded && reference.frames.every(f=>f.readable || f.inspected),
    promptOnce:local.user.length===1 && normalize(local.user[0])===normalize(prompt),nativeVisible:local.native,stillWriting:local.busy};
}

async function check(context, submit, provider, dir, prompt, row) {
  const {dispatch,state,current,shellContents:shell}=context;
  await dispatch('new',{provider});
  for (let i=0;i<110 && !(state().current?.verified && state().current.composerReady);i++) await delay(250);
  if (!state().current?.verified || !state().current.composerReady) throw new Error('Private composer unavailable; prompt was not sent.');
  const source=current().contents;
  const capture=await startCapture(shell,dir);
  try {
    capture.mark('generation');
    await submit(shell,prompt); row.submitted=true;
    let signature='', stableSince=0, settled=false, retried=false;
    for (let i=0;i<420;i++) {
      await delay(650);
      const chat=state().current;
      if (!chat?.verified) { stableSince=Date.now(); continue; }
      if(current().accountChanged && chat.missingMessage===prompt && !retried && !chat.generating && !chat.messages.some(m=>m.role==='assistant')) {
        retried=true; await submit(shell,prompt);
      }
      if(!row.followed && chat.messages.some(m=>m.role==='assistant')) {
        row.followed=true;
        await shell.executeJavaScript("document.querySelector('.chat-turn.assistant')?.scrollIntoView({block:'start'})");
      }
      const answers=chat.messages.filter(m=>m.role==='assistant');
      const key=JSON.stringify([answers,chat.resultHeight]);
      if (!answers.length || chat.generating || key!==signature) { stableSince=Date.now(); signature=key; continue; }
      const projected=await shell.executeJavaScript("!!document.querySelector('.inline-result[data-projected]')");
      if(Date.now()-stableSince > (answers.some(m=>m.hasLiveResult) && !projected?22000:8000)) {settled=true;break;}
    }
    if (!settled) throw new Error(state().current?.verified?'No finished response within the test window.':'Private session unavailable after submission.');
    row.finished=true; capture.mark('finished');
    const reference=await inspect(source,'provider');
    // Only inspect embedded documents that the active verified result already
    // bound as its preview. Never inspect unrelated provider subframes.
    let inserted=0;
    const foreign=reference.frames.filter(f=>!f.readable);
    for(const frame of source.mainFrame.framesInSubtree) {
      if(frame===source.mainFrame || !await frame.executeJavaScript("document.documentElement?.hasAttribute('data-jc-frame')").catch(()=>false)) continue;
      const part=await inspect(frame,'embedded');
      const location=foreign.find(f=>!f.inspected);
      if(part.roots && location) {
        reference.blocks.splice(location.textOffset+inserted,0,...part.blocks);
        inserted+=part.blocks.length; location.inspected=true;
        for(const key of ['structure','visuals','controls']) reference[key].push(...part[key]);
      }
    }
    const local=await inspect(shell,'shell');
    local.embedded=await shell.executeJavaScript("[...document.querySelectorAll('.widget-content')].reduce((n,el)=>n+(el.shadowRoot?.querySelectorAll('[data-embedded-widget]').length||0),0)");
    row.comparison=compare(reference,local,prompt);
    await writeFile(path.join(dir,'answer-comparison.json'), JSON.stringify({reference,local,comparison:row.comparison},null,2));
    // Exercise one answer-local state change when the provider supplied a
    // gesture choice. File/download actions are outside this control check.
    const choice=await shell.executeJavaScript(`(() => {
      const root=document.querySelector('.widget-content')?.shadowRoot;
      const buttons=[...(root?.querySelectorAll('button,[role=tab],summary')||[])];
      const button=buttons.find(b=>!b.disabled && /^(?:banners|notification banners|lock screen|right edge|quick events access)$/i.test(b.innerText.trim()) &&
        b.getAttribute('aria-selected')!=='true' && b.getAttribute('aria-pressed')!=='true');
      if(!button) return null;
      const before=root.innerHTML; button.click();
      return {label:button.innerText.trim(),before};
    })()`);
    if(choice) {
      await delay(1200);
      const after=await shell.executeJavaScript("document.querySelector('.widget-content')?.shadowRoot.innerHTML");
      row.interaction={label:choice.label,changed:!!after && after!==choice.before};
    }
    capture.mark('scrolling');
    row.scroll=await capture.scroll();
  } finally {
    row.frames=await capture.finish();
  }
}

export async function verifyMatrix(context,submit,providers) {
  const output=path.join(context.developmentRoot,'tooling','verification','sailfish-matrix');
  await mkdir(output,{recursive:true});
  const prompt=(await readFile(new URL('./sailfish-gesture-guide.md',import.meta.url),'utf8')).trimEnd();
  console.log('Matrix evidence:',output);
  const rows=[];
  const first=Number(process.argv.find(arg=>arg.startsWith('--round='))?.slice(8) || 1);
  const last=process.argv.some(arg=>arg.startsWith('--round='))?first:3;
  if (![1,2,3].includes(first)) throw new Error('Invalid matrix round.');
  for(let attempt=first;attempt<=last;attempt++) for(const provider of providers) {
    const row={provider,attempt,submitted:false,finished:false};
    const dir=path.join(output,provider+'-'+attempt); await mkdir(dir,{recursive:true});
    console.log('Starting',provider,attempt);
    try { await check(context,submit,provider,dir,prompt,row); }
    catch(error) {row.error=error.message;}
    rows.push(row);
    await writeFile(path.join(output,'results.json'),JSON.stringify(rows,null,2));
    console.log('Finished',provider,attempt,row.error||'evidence saved');
  }
  return rows.every(row=>{const c=row.comparison; return !row.error && c?.exactText && c.promptOnce && c.sourceRead && c.embeddedCovered && !c.stillWriting && !c.nativeVisible && !row.frames?.nativeVisible && row.interaction?.changed!==false && !c.structure.length && !c.controls.length && !c.visuals.length;});
}
