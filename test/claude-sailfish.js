import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const projected = "document.querySelector('.inline-result[data-projected] .widget-content')?.shadowRoot";
const gesture = '^(?:lock(?:ed| screen)?|home|right edge|bottom edge|app grid|notification banners?|banners|gestures)$';

export function composerProgress() {
  const row=document.querySelector('.typing-row');
  const logo=row?.querySelector('.typing-orb');
  const clock=row?.querySelector('.reply-timer');
  const form=document.querySelector('.chat-composer');
  const bounds=row?.getBoundingClientRect();
  const composer=form?.getBoundingClientRect();
  return {
    visible:!!row?.checkVisibility({visibilityProperty:true}),
    placed:!!bounds?.height && bounds.bottom<=composer.top+1 &&
      Math.abs(row.querySelector('.typing-mark').getBoundingClientRect().left-composer.left)<2,
    single:document.querySelectorAll('.typing-orb').length===1 && document.querySelectorAll('.reply-timer').length===1,
    animated:!!logo?.checkVisibility({visibilityProperty:true}) &&
      (matchMedia('(prefers-reduced-motion: reduce)').matches || logo.getAnimations().some(a=>a.playState==='running')),
    elapsed:clock?.textContent
  };
}

async function controlPoint(frame, expression) {
  return frame.executeJavaScript(`(()=>{
    const button=${expression};
    if (!button?.checkVisibility({visibilityProperty:true})) return null;
    button.scrollIntoView({block:'center',inline:'nearest'});
    const {x,y,width,height}=button.getBoundingClientRect();
    if (!width || !height) return null;
    return {x:x+width/2,y:y+height/2};
  })()`);
}
export async function clickAt(contents, point, frames = []) {
  assert.ok(point, 'The test action must be visible.');
  contents.debugger.attach('1.3');
  try {
    let sessionId;
    if (frames.length) {
      const {targetInfos}=await contents.debugger.sendCommand('Target.getTargets');
      for (const frame of frames) {
        const targets=targetInfos.filter(target=>target.type==='iframe' && target.url===frame.url);
        if (targets.length!==1) continue;
        ({sessionId}=await contents.debugger.sendCommand('Target.attachToTarget',{targetId:targets[0].targetId,flatten:true}));
        point=frame.point;
        break;
      }
    }
    await contents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',...point},sessionId);
    for (const type of ['mousePressed','mouseReleased']) {
      await contents.debugger.sendCommand('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1},sessionId);
    }
  } finally { contents.debugger.detach(); }
}
const click = async (contents, expression) => clickAt(contents, await controlPoint(contents.mainFrame, expression));

export async function verifyClaudeSailfish({ shellContents:shell, current, state }, submit, waitFor) {
  const prompt=(await readFile(new URL('./sailfish-gesture-guide.md', import.meta.url),'utf8')).trimEnd();
  const source=current().contents;
  await submit(shell,prompt);
  const start=Date.now();
  const seen=new Set();
  const clockValues=new Set();
  let expected, expectedSince;
  await waitFor(async () => {
    const native=await source.executeJavaScript(`(()=>{
      const group=[...document.querySelectorAll('[data-cds="TurnStatus"][data-state="busy"]')].at(-1);
      return group?.querySelector(':scope > [data-cds-row-title]')?.getAttribute('data-cds-row-title') ||
        group?.querySelector(':scope > [role="status"]')?.textContent.trim();
    })()`);
    const view=await shell.executeJavaScript(`(()=>{
      const row=document.querySelector('.reply-activity');
      return {
        active:row?.classList.contains('active'), label:row?.querySelector('.current-task')?.textContent,
        history:[...row?.querySelectorAll('li')||[]].map(item=>item.textContent),
        progress:(${composerProgress.toString()})(),
        source:!!${projected}?.querySelector('[data-cds="TurnStatus"]'),
        setup:!document.querySelector('#recover-chat').hidden,
        stalled:document.querySelector('#chat-status').textContent==='No reply yet.',
        replies:document.querySelectorAll('.chat-turn.assistant').length,
        prompts:document.querySelectorAll('.chat-turn.user').length
      };
    })()`);
    const chat=state().current;
    if (chat.verified && chat.composerReady) assert.equal(view.setup,false,'Provider setup appeared during a verified conversation.');
    assert.equal(view.source,false,'Provider activity leaked into the projected reply.');
    if (view.active) {
      const {visible,placed,single,animated,elapsed}=view.progress;
      assert.ok(visible && placed && single && animated,'The shared logo and timer must appear once, above the composer.');
      assert.match(elapsed,/^\d+:\d{2}$/);
      clockValues.add(elapsed);
      assert.equal(view.stalled,false,'An active Claude turn was labelled as stalled.');
    }
    if (native !== expected) { expected=native; expectedSince=Date.now(); }
    if (native && Date.now()-expectedSince>1500) {
      assert.ok(view.history.includes(native), 'A steady provider task never reached the unified activity history.');
      if (view.active) assert.equal(view.label,native,'The current task label did not update.');
      seen.add(native);
    }
    return Date.now()-start>3000 && !chat.generating && view.label==='Reply complete' &&
      !view.active && !view.progress.visible && view.replies===1 && view.prompts===1;
  }, 360000, 'Claude did not finish one reply in Unified Chat.');
  assert.ok(seen.size>=2, 'This live reply did not exercise two distinct provider tasks.');
  assert.ok(clockValues.size>=2,'The shared timer did not advance during the live reply.');
  console.log('Claude activity passed with',seen.size,'distinct tasks and the shared logo and timer above the composer.');

  const file=`${projected}?.querySelector('button.answer-file')`;
  const findControls=`root=>[...root?.querySelectorAll('button,[role=tab],[role=button]')||[]].filter(button=>
    !button.disabled && button.getAttribute('aria-pressed')!=='true' && button.getAttribute('aria-selected')!=='true' &&
    new RegExp(${JSON.stringify(gesture)},'i').test(button.innerText.trim()))`;
  const inline=`(${findControls})(${projected})[0]`;
  await waitFor(() => shell.executeJavaScript(`Boolean(${file} || ${inline})`),20000,'No actionable file or gesture control appeared.');
  if (await shell.executeJavaScript(`Boolean(${file})`)) {
    await click(shell,file);
    await waitFor(() => state().current.panel==='file',20000,'Clicking the live Claude file did not open a preview.');
    const view=current().filePreview;
    const contents=view?.view.webContents || source;
    let documentFrame, offset, viewport, wrapper, candidates;
    const controls=`(${findControls})(document.body)`;
    await waitFor(async () => {
      if (view) {
        const {width,height}=view.view.getBounds();
        if (!view.view.getVisible() || !width || !height) return false;
        documentFrame=contents.mainFrame;
        offset={x:0,y:0};
      } else {
        viewport=await shell.executeJavaScript(`(()=>{
          const guest=document.querySelector('webview[data-mounted=file]');
          if (!guest?.checkVisibility({visibilityProperty:true,opacityProperty:true}) || guest.clientWidth<100 || guest.clientHeight<100) return null;
          const {x,y}=guest.getBoundingClientRect();
          return {x,y};
        })()`);
        if (!viewport) return false;
        const frame=await source.executeJavaScript(`(()=>{
          const node=document.querySelector('[data-just-chat-file-frame]');
          if (!node?.checkVisibility({visibilityProperty:true})) return null;
          const {x,y,width,height}=node.getBoundingClientRect();
          return width>100 && height>100 ? {url:node.src,x:x+node.clientLeft,y:y+node.clientTop} : null;
        })()`);
        if (!frame || URL.parse(frame.url)?.origin!=='https://www.claudeusercontent.com') return false;
        const matches=source.mainFrame.frames.filter(child=>child.url===frame.url);
        if (matches.length!==1) return false;
        documentFrame=matches[0];
        offset={x:frame.x,y:frame.y};
        wrapper=null;
        if (documentFrame.frames.length===1) {
          const inner=await documentFrame.executeJavaScript(`(()=>{
            const frame=document.querySelector('iframe');
            const box=frame?.getBoundingClientRect();
            return box?.width>0 && box.height>0 ? {x:box.x+frame.clientLeft,y:box.y+frame.clientTop} : null;
          })()`).catch(()=>null);
          if (!inner) return false;
          wrapper={url:documentFrame.url,offset:inner};
          documentFrame=documentFrame.frames[0];
          offset={x:offset.x+inner.x,y:offset.y+inner.y};
        }
      }
      candidates=await documentFrame.executeJavaScript(`${controls}.map(button=>button.innerText.trim())`).catch(()=>[]);
      return candidates.length>0;
    },20000,'The preview did not render a usable gesture control.');
    const replyState=() => documentFrame.executeJavaScript(`JSON.stringify([
      document.body.innerText, [...document.querySelectorAll('button,input,select,[role=tab]')].map(n=>
        [n.checked,n.value,n.getAttribute('aria-pressed'),n.getAttribute('aria-selected'),n.className])
    ])`);
    await documentFrame.executeJavaScript(`window.jcPointerHits=[];
      document.addEventListener('click',event=>{if(event.isTrusted) window.jcPointerHits.push(event.target.innerText||event.target.localName)},true)`);
    let changed=false;
    for (let index=0;index<Math.min(candidates.length,8);index++) {
      const point=await controlPoint(documentFrame,`${controls}[${index}]`);
      if (!point) continue;
      const target={x:point.x+offset.x,y:point.y+offset.y};
      if (!view) {
        const inGuest=await shell.executeJavaScript(`document.elementFromPoint(${viewport.x+target.x},${viewport.y+target.y})?.matches('webview[data-mounted=file]')`);
        const inFile=await source.executeJavaScript(`document.elementFromPoint(${target.x},${target.y})?.hasAttribute('data-just-chat-file-frame')`);
        assert.ok(inGuest && inFile,'The file control is covered by another surface.');
      }
      const before=await replyState();
      const hits=await documentFrame.executeJavaScript('window.jcPointerHits.length');
      // Hidden Electron hosts don't forward CDP input to a separate guest.
      const frames=view ? [] : [{url:documentFrame.url,point}];
      if (wrapper) frames.push({url:wrapper.url,point:{x:point.x+wrapper.offset.x,y:point.y+wrapper.offset.y}});
      await clickAt(contents,target,frames);
      for (let i=0;i<4;i++) {
        await delay(250);
        if (await documentFrame.executeJavaScript('window.jcPointerHits.length')>hits && await replyState()!==before) {
          changed=true; break;
        }
      }
      if (changed) break;
    }
    assert.ok(changed, 'The live HTML preview did not respond to pointer input. '+JSON.stringify({
      candidates,hits:await documentFrame.executeJavaScript('window.jcPointerHits')
    }));
    await click(shell,"document.querySelector('#close-panel')");
    await waitFor(() => state().current.panel!=='file' && state().current.composerReady &&
      shell.executeJavaScript(`Boolean(${file})`),10000,'Back did not return to the file card and a ready composer.');
    console.log('Claude live HTML file opened, responded to input, and returned to chat.');
  } else {
    const before=await shell.executeJavaScript(`${projected}.innerHTML`);
    await click(shell,inline);
    await waitFor(() => shell.executeJavaScript(`Boolean(${projected} && ${projected}.innerHTML!==${JSON.stringify(before)})`),
      8000,'The live inline widget did not respond to input.');
    console.log('Claude live inline widget responded inside Unified Chat.');
  }
}
