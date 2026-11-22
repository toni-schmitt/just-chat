const { ipcRenderer, webFrame } = require('electron');
const provider = process.argv.find(arg => arg.startsWith('--just-chat-provider='))?.split('=')[1];
const allowed = { claude: ['claude.ai'], chatgpt: ['chatgpt.com'], mistral: ['chat.mistral.ai'], gemini: ['gemini.google.com'] };
if (process.isMainFrame && location.protocol === 'https:' && allowed[provider]?.includes(location.hostname)) {
  const adapter = createAdapter(provider, document, window);
  let lastSnapshot = '';
  let lastState = '';
  let lastVerified = false;
  let triedEnable = false;
  let scheduled;
  let controlBusy = false;

  const choiceStyles = new WeakMap();
  let resultKey = '';
  let resultNode, observer, lastHeight, restoreColors;
  let layoutWatch, layoutTimer, layoutSignature, widgetControls, projected, missingSince;
  let nextLayoutAt = 0;
  const widgetIds = new WeakMap(); widgetIds.next = 1; widgetIds.images = new WeakMap();
  widgetIds.fileCard=node=>node.ownerDocument===document && adapter.fileCard(node);
  widgetIds.fileCardInfo=node=>node.ownerDocument===document && adapter.fileCardInfo(node);
  widgetIds.standardProse=node=>node.ownerDocument===document &&
    node.matches('.markdown,.markdown-main-panel,.prose,.standard-markdown,.progressive-markdown,[data-markdown-text-style],[data-testid="message-content"],message-content');
  let fileAttempt, filePane;
  const paneSelector='dialog[open],[role="dialog"],aside,[role="complementary"],[data-testid*="preview"],[data-testid*="artifact"],[data-testid*="file-view"],extended-response-panel,immersive-panel,code-immersive-panel';
  function htmlFileFrame(pane) {
    return [...pane.querySelectorAll('iframe')].find(frame=>{
      const url=URL.parse(frame.src);
      return frame.hasAttribute('srcdoc') || /^data:text\/html[;,]/i.test(frame.src) ||
        provider==='claude' && url?.origin==='https://www.claudeusercontent.com' ||
        provider==='gemini' && url?.protocol==='https:' && !url.username && !url.password && !url.port &&
          /(?:^|\.)scf\.usercontent\.goog$/i.test(url.hostname);
    });
  }
  function previewPanes(title) {
    const panes=new Set(document.querySelectorAll(paneSelector));
    // Some file drawers are plain divs. Match the file heading and Close
    // control around the preview without inspecting its embedded document.
    if(title) for(const frame of document.querySelectorAll('iframe')) {
      if(resultNode?.contains(frame)) continue;
      for(let owner=frame.parentElement;owner && owner!==document.body && !owner.contains(resultNode);owner=owner.parentElement) {
        if(owner.querySelector('button[aria-label^="Close" i],button[title^="Close" i]') && owner.innerText.includes(title)) {
          panes.add(owner);break;
        }
      }
    }
    return [...panes].filter(pane=>
      !resultNode?.contains(pane) && !pane.contains(resultNode) && pane.checkVisibility({visibilityProperty:true}) &&
      !pane.closest('[hidden],[aria-hidden="true"]') && htmlFileFrame(pane));
  }
  async function openFile(node,key) {
    if (fileAttempt) return;
    const attempt=fileAttempt={};
    ipcRenderer.send('provider:file-opening',key);
    const title=adapter.fileCard(node);
    const before=new Set(previewPanes(title));
    try {
      if(!title || ![...before].some(p=>p.innerText.includes(title))) node.click();
      const deadline=performance.now()+8000;
      do {
        if(fileAttempt!==attempt || resultKey!==key) return;
        const candidates=previewPanes(title);
        const pane=(title && candidates.find(p=>p.innerText.includes(title))) || candidates.find(p=>!before.has(p));
        if(pane) {
          const modal=pane.matches(':modal');
          const frame=htmlFileFrame(pane);
          filePane={pane,frame,modal,popover:pane.getAttribute('popover')};
          pane.setAttribute('data-just-chat-file','');
          frame.setAttribute('data-just-chat-file-frame','');
          const frameUrl=frame.hasAttribute('srcdoc') ? 'about:srcdoc' : (frame.src || '');
          const frameToken=webFrame.getFrameForSelector('iframe[data-just-chat-file-frame]')?.frameToken || null;
          if(!modal) { pane.setAttribute('popover','manual'); pane.showPopover(); }
          ipcRenderer.send('provider:file-ready',key,title || '',frameToken,frameUrl);
          return;
        }
        await new Promise(resolve=>setTimeout(resolve,70));
      } while(performance.now()<deadline);
    } finally {
      if(fileAttempt===attempt) { fileAttempt=null; if(!filePane) ipcRenderer.send('provider:file-ended',key); }
    }
  }
  function closeFile() {
    fileAttempt=null;
    if(!filePane) return;
    const {pane,frame,modal,popover}=filePane; filePane=null;
    if(!modal) {
      if(pane.matches(':popover-open')) pane.hidePopover();
      if(popover===null) pane.removeAttribute('popover'); else pane.setAttribute('popover',popover);
    }
    pane.removeAttribute('data-just-chat-file');
    frame.removeAttribute('data-just-chat-file-frame');
    const close=[...pane.querySelectorAll('button')].find(b=>/^close(?: preview| file| artifact| panel| dialog)?$/i.test(b.getAttribute('aria-label') || b.title || b.innerText));
    if(close) close.click(); else if(modal && pane.open) pane.close();
  }
  widgetIds.watchImage = watchWidgetImages(scheduleLayout);
  const embeddedFrames = new Map();
  widgetIds.watchShadow = root => layoutWatch?.observe(root,{subtree:true,childList:true,characterData:true,attributes:true});
  function releaseFrame(entry) {
    entry.observer?.disconnect(); entry.resize?.disconnect(); clearTimeout(entry.retry);
    entry.node.removeEventListener('load',entry.reload);
    if (entry.token) entry.node.contentWindow?.postMessage({jcWidget:entry.token,stop:true},'*');
    if (entry.node.dataset.jcFrameSlot===entry.slot) delete entry.node.dataset.jcFrameSlot;
    embeddedFrames.delete(entry.node);
  }
  function embeddedFrame(node) {
    const url=node.hasAttribute('srcdoc')?'about:srcdoc':node.src;
    const title=node.title;
    if(!isWidgetDocument(url,provider,title)) return null;
    let entry=embeddedFrames.get(node);
    if(entry && entry.url!==url) {releaseFrame(entry); entry=null;}
    if (!entry) {
      entry={node,url,slot:crypto.randomUUID(),handles:new Map(),attempts:0};
      entry.reload=()=>{releaseFrame(entry); scheduleLayout();};
      node.addEventListener('load',entry.reload);
      embeddedFrames.set(node,entry);
    }
    if(entry.unavailable) return null;
    const body=node.contentDocument?.body;
    if (body) {
      if (!entry.observer) {
        entry.observer=new MutationObserver(scheduleLayout);
        entry.observer.observe(body,{subtree:true,attributes:true,childList:true,characterData:true});
        entry.resize=new ResizeObserver(scheduleLayout); entry.resize.observe(body);
      }
      if (body.ownerDocument.URL==='about:blank') return entry;
      if (!isWidgetDocument(body.ownerDocument.URL,provider,title) || body.ownerDocument.URL!==url) return null;
      const nested=collectWidget(body,widgetIds);
      if (nested?.pending) { entry.layout=null; return entry; }
      if (!nested?.layout) return null;
      entry.layout=nested.layout; entry.controls=nested.controls;
    } else if (!entry.token && !entry.retry) {
      if (entry.attempts>=5) return null;
      entry.attempts++;
      node.dataset.jcFrameSlot=entry.slot;
      const selector='iframe[data-jc-frame-slot="'+entry.slot+'"]';
      const frameToken=document.querySelector(selector)===node ? webFrame.getFrameForSelector(selector)?.frameToken : null;
      ipcRenderer.send('provider:frame-request',resultKey,entry.slot,url.startsWith('data:')?'data:text/html,':url,frameToken,title);
      entry.retry=setTimeout(()=>{entry.retry=null; scheduleLayout();},600);
    }
    return entry;
  }
  function validFrameLayout(parsed) {
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.styles) || parsed.styles.length > 2000 ||
        !parsed.tree || typeof parsed.tree !== 'object') return false;
    return parsed.styles.every(row => Array.isArray(row) && row.length === widgetStyles.length && row.every(v => typeof v === 'string'));
  }
  window.addEventListener('message',event=>{
    const data=event.data;
    if (!resultNode || !data || typeof data!=='object' || (!data.jcProbe && !data.jcWidget)) return;
    const entry=[...embeddedFrames.values()].find(e=>e.node.contentWindow===event.source && resultNode.contains(e.node));
    if (!entry) return;
    if (data.jcProbe && !entry.token && data.slot===entry.slot) {
      ipcRenderer.send('provider:frame-confirm',resultKey,entry.slot,data.jcProbe);
    } else if (entry.token && data.jcWidget===entry.token && data.rebind===true) {
      entry.reload();
    } else if (entry.token && data.jcWidget===entry.token && data.unavailable===true) {
      entry.unavailable=true; entry.layout=null; entry.handles.clear(); scheduleLayout();
    } else if (entry.token && data.jcWidget===entry.token && typeof data.layout==='string' && data.layout.length<=1600000) {
      let parsed;
      try { parsed=JSON.parse(data.layout); } catch { parsed=null; }
      if (validFrameLayout(parsed)) {
        entry.layout=parsed; entry.unavailable=false; clearTimeout(entry.retry); scheduleLayout();
      } else {
        entry.unavailable=true; entry.layout=null; entry.handles.clear(); clearTimeout(entry.retry); scheduleLayout();
      }
    }
  });
  ipcRenderer.on('provider:frame-bound',(_event,{slot,key,token})=>{
    const entry=[...embeddedFrames.values()].find(e=>e.slot===slot);
    if (entry && key===resultKey) {
      entry.token=token; clearTimeout(entry.retry);
      entry.node.contentWindow?.postMessage({jcWidget:token,refresh:true},'*');
      entry.retry=setTimeout(()=>{ if(!entry.layout) {entry.unavailable=true; scheduleLayout();} },3500);
    }
  });
  ipcRenderer.on('provider:frame-failed',(_event,{slot,key,token})=>{
    const entry=[...embeddedFrames.values()].find(e=>e.slot===slot);
    if(entry && key===resultKey && token===entry.token) {entry.unavailable=true; scheduleLayout();}
  });
  function reportLayout() {
    clearTimeout(layoutTimer);
    layoutTimer = null;
    if (!resultNode?.isConnected || !resultKey) return;
    const started = performance.now();
    for (const entry of embeddedFrames.values()) if (!resultNode.contains(entry.node)) releaseFrame(entry);
    widgetIds.omit=adapter.activityRoots(resultNode);
    const widget = collectWidget(resultNode, widgetIds, embeddedFrame);
    nextLayoutAt = performance.now() + Math.min(350,Math.max(100,(performance.now()-started)*5));
    if (widget?.pending) { reportHeight(); return; }
    let signature = serializeWidgetLayout(widget?.layout);
    widgetControls = signature ? widget.controls : null;
    // A final render sometimes clears the old controls before attaching the
    // replacement. Give it a moment to mount, with the old handles retired.
    if (!signature && projected) {
      missingSince ??= performance.now();
      const remaining=400-(performance.now()-missingSince);
      if (remaining>0) { layoutTimer=setTimeout(reportLayout,remaining); return; }
    }
    missingSince=undefined;
    projected = Boolean(signature);
    // A foreign preview that cannot be represented stays behind the transcript.
    // Revealing the entire provider surface here flashes an unrelated website.
    if (!projected) {
      signature = JSON.stringify({originalOnly:true});
    }
    if (signature !== layoutSignature) {
      layoutSignature = signature;
      ipcRenderer.send('provider:widget-layout', resultKey, signature);
    }
    reportHeight();
  }
  function scheduleLayout() {
    if (!layoutTimer) layoutTimer = setTimeout(reportLayout, Math.max(32,nextLayoutAt-performance.now()));
  }
  function onlyClaudeStatus(records) {
    const selector=adapter.claudeStatusSelector;
    return selector && records.every(({target,attributeName})=>attributeName!=='data-cds' &&
      (target.nodeType===Node.ELEMENT_NODE ? target : target.parentElement)?.closest(selector));
  }
  function reportHeight() {
    if (!resultKey || !resultNode?.isConnected) return;
    const height = Math.ceil(resultNode.getBoundingClientRect().height);
    if (height > 0 && height !== lastHeight) {
      lastHeight = height;
      ipcRenderer.send('provider:result-height', resultKey, height);
    }
  }
  function stopResult() {
    closeFile();
    for (const entry of embeddedFrames.values()) releaseFrame(entry);
    observer?.disconnect(); layoutWatch?.disconnect(); clearTimeout(layoutTimer);
    layoutTimer=null; nextLayoutAt=0;
    layoutSignature = widgetControls = missingSince = undefined; projected = false;
    widgetIds.omit=null;
    restoreColors?.(); restoreColors = null;
    resultNode = null; lastHeight = undefined;
    resultKey = '';
    adapter.closeResult();
  }
  function report(readMessages=true) {
    if (controlBusy) return;
    if (provider==='mistral') adapter.deferAnnouncement();
    if (provider==='gemini') adapter.dismissSidebar();
    const state = adapter.privateState();
    const activity=adapter.claudeStatus() || null;
    state.generating = adapter.generating(activity);
    if (state.verified && (activity || state.generating)) {
      const label = adapter.currentActivity(activity);
      if (label) state.activity = label;
    }
    state.accountChanged = state.verified && adapter.accountChanged();
    state.usageLimit = state.verified ? adapter.usageLimit() : '';
    state.controls = state.verified ? adapter.composerControls() : [];
    state.composerReady = Boolean(adapter.composer());
    if (filePane && (!filePane.pane.isConnected || !filePane.pane.matches(':popover-open,:modal'))) {
      ipcRenderer.send('provider:result-closed', resultKey); stopResult();
    }
    if (!fileAttempt && !filePane && resultKey && (!state.verified || !adapter.resultOpen())) {
      const key = resultKey;
      stopResult();
      ipcRenderer.send('provider:result-closed', key);
    }
    lastVerified = Boolean(state.verified);
    const stateKey = JSON.stringify(state);
    if (lastState !== stateKey) {
      lastState = stateKey;
      ipcRenderer.send('provider:state', state);
    }
    if (!state.verified || !readMessages || fileAttempt || filePane) return;
    // Occluded and hidden windows can defer ResizeObserver until their next paint.
    reportHeight();
    const messages = adapter.messages(true);
    let snapshot = JSON.stringify(messages);
    if (snapshot.length > 4_500_000) {
      for (const message of messages) delete message.format;
      snapshot = JSON.stringify(messages);
    }
    if (snapshot !== lastSnapshot) {
      lastSnapshot = snapshot;
      ipcRenderer.send('provider:snapshot', messages);
    }
  }

  function guard(event) {
    const state = adapter.privateState();
    if (adapter.isSaveEvent(event) || (adapter.isSendEvent(event) && !state.verified)) {
      event.preventDefault(); event.stopImmediatePropagation();
      ipcRenderer.send('provider:blocked', 'Enable the provider’s native private mode before sending. Saving a chat to provider history is disabled in just-chat.');
    } else if (adapter.isSendEvent(event)) {
      // Recheck synchronously at the gesture, before the site handles sending.
      ipcRenderer.send('provider:state', state);
    }
  }
  ['click', 'keydown', 'submit'].forEach(type => window.addEventListener(type, guard, true));
  ipcRenderer.on('provider:command', async (_event, request) => {
    try {
      if (request.action === 'send') await adapter.send(request.value, request.expiresAt);
      else if (request.action === 'verify') {
        for (let attempt = 0; attempt < 8 && !adapter.privateState().verified; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        if (!adapter.privateState().verified) throw new Error('Private mode is not verified.');
        lastState = '';
      } else if (request.action === 'verify-now') {
        if (!adapter.privateState().verified) throw new Error('Private mode is not verified.');
        lastState = '';
      } else if (request.action === 'widget-control') {
        const { key, control, value } = request.value;
        const handle = widgetControls?.get(control);
        const container=handle?.frame?.node || handle;
        if (key!==resultKey || !adapter.privateState().verified || !container ||
            !resultNode?.isConnected || !containsWidgetControl(resultNode,container)) throw new Error('Control unavailable.');
        if (handle.frame && (embeddedFrames.get(container)!==handle.frame || handle.frame.unavailable ||
            (container.hasAttribute('srcdoc')?'about:srcdoc':container.src)!==handle.frame.url)) throw new Error('Control unavailable.');
        if (handle.frame?.token) {
          handle.frame.node.contentWindow.postMessage({jcWidget:handle.frame.token,control:handle.control,value},'*');
        } else {
          const node=handle.frame ? handle.frame.controls?.get(handle.control) : handle;
          if (!node?.isConnected || (handle.frame && !handle.frame.node.contentDocument?.body?.contains(node)) ||
              node.matches(':disabled,[aria-disabled=true]')) throw new Error('Control unavailable.');
          if(!handle.frame && adapter.fileCard(node)) {
            void openFile(node,key).catch(()=>{});
            ipcRenderer.send('provider:reply', request.id, '');
            return;
          }
          else activateWidgetControl(node,value);
        }
        nextLayoutAt = 0;
        scheduleLayout();
      } else if (request.action === 'result') {
        stopResult();
        const { key, inline } = request.value;
        const node = adapter.showResult(key, inline);
        resultKey = key;
        if (inline) {
          resultNode = node;
          restoreColors = themeAnswer(node, frameStyles, choiceStyles, adapter.claudeStatusSelector);
          layoutWatch = new MutationObserver(records=>{ if (!onlyClaudeStatus(records)) scheduleLayout(); });
          layoutWatch.observe(node,{subtree:true, childList:true, attributes:true, characterData:true});
          observer = new ResizeObserver(()=>{ reportHeight(); scheduleLayout(); });
          observer.observe(node);
          reportLayout();
        }
      } else if (request.action === 'control-options') {
        controlBusy = true;
        let options;
        try { options = await adapter.readControlOptions(request.value?.kind); }
        finally { controlBusy = false; }
        report(false);
        ipcRenderer.send('provider:reply', request.id, '', { options });
        return;
      } else if (request.action === 'control-select') {
        controlBusy = true;
        try { await adapter.selectControl(request.value?.kind, request.value?.label); }
        finally { controlBusy = false; }
        lastState = '';
      } else throw new Error('Unknown provider action.');
      report();
      ipcRenderer.send('provider:reply', request.id, '');
    } catch (error) { ipcRenderer.send('provider:reply', request.id, error.message); }
  });
  ipcRenderer.on('provider:close-result', stopResult);
  ipcRenderer.on('provider:file-cancel', () => { fileAttempt = null; });
  ipcRenderer.on('provider:check', () => { lastState = ''; lastSnapshot = ''; adapter.enablePrivate(); report(); });
  ipcRenderer.on('provider:flush', () => { report(); ipcRenderer.send('provider:flushed'); });
  window.addEventListener('DOMContentLoaded', () => {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (resultNode?.isConnected) { layoutSignature = undefined; scheduleLayout(); }
    });
    let refreshMessages=false;
    const observer = new MutationObserver(records => {
      if (provider === 'gemini') adapter.dismissSidebar();
      if (lastVerified && !adapter.privateState().verified) report(false);
      refreshMessages ||= !onlyClaudeStatus(records);
      if (!scheduled) scheduled = setTimeout(() => {
        scheduled=null;
        const readMessages=refreshMessages;
        refreshMessages=false;
        report(readMessages);
      }, 160);
    });
    observer.observe(document.documentElement, { childList: true, characterData: true, subtree: true, attributes: true,
      attributeFilter: ['aria-pressed', 'aria-checked', 'aria-selected', 'aria-current', 'aria-label', 'aria-busy', 'aria-disabled', 'aria-hidden', 'disabled', 'data-state', 'data-is-streaming', 'hidden', 'data-cds', 'data-cds-row-title'] });
    let ticks=0;
    setInterval(() => {
      if (!triedEnable && (provider==='mistral' || adapter.composer())) { triedEnable = adapter.enablePrivate(); }
      // Keep checking the privacy controls. Mutations already drive transcript
      // updates. A slower full check also catches CSS-only visibility changes.
      report(!lastSnapshot || ++ticks%8===0);
    }, 1000);
    report();
  });
}
