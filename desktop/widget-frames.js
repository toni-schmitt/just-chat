// Admit only self-contained previews or the provider's dedicated output origin.
// A frame must also prove it is the exact iframe inside the verified answer.
export function isWidgetDocument(url, provider, title = '') {
  try {
    const parsed = new URL(url);
    if (url==='about:srcdoc' || /^data:text\/html[;,]/i.test(url)) return true;
    const hosts = { chatgpt:['chatgpt.com'], claude:['claude.ai'], mistral:['chat.mistral.ai'], gemini:['gemini.google.com'] };
    if (parsed.protocol==='blob:') return hosts[provider]?.includes(new URL(parsed.origin).hostname) || parsed.origin==='null';
    if (parsed.protocol!=='https:') return false;
    if (provider==='claude') return !parsed.username && !parsed.password && !parsed.port &&
      /^[a-f0-9]{32}\.claudemcpcontent\.com$/i.test(parsed.hostname) && /^visualize:/i.test(title);
    const zones = {chatgpt:['web-sandbox.oaiusercontent.com'],claude:[],mistral:[],gemini:['scf.usercontent.goog']};
    return zones[provider]?.some(zone=>parsed.hostname===zone || parsed.hostname.endsWith('.'+zone)) || false;
  } catch { return false; }
}

export function installFrameLayout(token, sheetText) {
  // Runs without Electron APIs inside the generated preview. The only
  // messages accepted are from its parent and refer to this one rendering.
  const scope = window;
  const ids = new WeakMap(); ids.next=1; ids.images=new WeakMap();
  ids.watchImage=watchWidgetImages(schedule);
  let controls, last='', observer, size, untheme, timer, nextReportAt=0, stopped=false;
  const send = data=>parent.postMessage({ jcWidget:token,...data },'*');
  const active = () => document.body?.isConnected;
  function report() {
    clearTimeout(timer); timer=null;
    if(stopped || !active()) return;
    const started=performance.now();
    const result = collectWidget(document.body,ids);
    nextReportAt=performance.now()+Math.min(350,Math.max(100,(performance.now()-started)*5));
    if (result?.pending) return;
    const serial = serializeWidgetLayout(result?.layout);
    controls = serial ? result.controls : null;
    if(!serial) {if(last!=='unavailable') send({unavailable:true}); last='unavailable'; return;}
    if(serial===last) return;
    last=serial; send({layout:serial,height:Math.ceil(document.body.getBoundingClientRect().height)});
  }
  function schedule() { if (!stopped && !timer) timer=setTimeout(report,Math.max(32,nextReportAt-performance.now())); }
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(sheetText);
  const scheme = window.matchMedia('(prefers-color-scheme: dark)');
  const onScheme = () => { last = ''; schedule(); };
  scheme.addEventListener('change', onScheme);
  function receive(event) {
    if(event.source!==parent || event.data?.jcWidget!==token) return;
    if(event.data.refresh) { last=''; report(); return; }
    if(event.data.stop) {
      stopped=true;
      scheme.removeEventListener('change', onScheme);
      scope.removeEventListener('message',receive);
      clearTimeout(timer); observer?.disconnect(); size?.disconnect(); untheme?.();
      document.documentElement.removeAttribute('data-jc-frame');
      document.adoptedStyleSheets=document.adoptedStyleSheets.filter(s=>s!==sheet); return;
    }
    const node=controls?.get(event.data.control);
    if(node && containsWidgetControl(document.body,node) && !node.matches(':disabled,[aria-disabled=true]')) {
      activateWidgetControl(node,event.data.value); schedule();
    }
  }
  if(!document.body) return false;
  document.adoptedStyleSheets=[...document.adoptedStyleSheets,sheet];
  document.documentElement.dataset.jcFrame='';
  untheme=themeAnswer(document.body,sheetText,new WeakMap());
  scope.addEventListener('message',receive);
  observer=new MutationObserver(schedule);
  ids.watchShadow = root => observer.observe(root,{subtree:true,childList:true,characterData:true,attributes:true});
  observer.observe(document.body,{subtree:true,childList:true,attributes:true,characterData:true});
  size=new ResizeObserver(schedule); size.observe(document.body);
  report(); return true;
}

// ChatGPT's generated HTTPS document can itself be a wrapper around one
// opaque HTML document. Relay only the layout and control messages belonging
// to that single preview. The private provider page stays in its own origin.
function installRelay(token) {
  const frame=document.body?.querySelector('iframe');
  if (!frame || document.querySelectorAll('iframe').length!==1) return false;
  const notify=()=>parent.postMessage({jcWidget:token,rebind:true},'*');
  function receive(event) {
    const m=event.data;
    if (m?.jcWidget!==token) return;
    if (event.source===parent) {
      if (m.stop) {
        frame.contentWindow?.postMessage({jcWidget:token,stop:true},'*');
        removeEventListener('message',receive); frame.removeEventListener('load',notify); mutations.disconnect();
      } else if (m.refresh || Number.isSafeInteger(m.control)) {
        frame.contentWindow?.postMessage({jcWidget:token,control:m.control,value:m.value,refresh:m.refresh===true},'*');
      }
    } else if (frame.isConnected && event.source===frame.contentWindow &&
        (m.unavailable===true || typeof m.layout==='string' && m.layout.length<=1600000)) {
      parent.postMessage({jcWidget:token,layout:m.layout,unavailable:m.unavailable===true},'*');
    }
  }
  const mutations=new MutationObserver(()=>{ if(!frame.isConnected) notify(); });
  mutations.observe(document.body,{childList:true,subtree:true});
  addEventListener('message',receive); frame.addEventListener('load',notify);
  return true;
}

async function installInPreview(request,token,runtime,valid) {
  const outer=request.frame;
  // The dedicated sandbox hosts either the artwork or a single inner document.
  // Wait for that distinction before installing any listeners or reading layout.
  for (let tick=0;tick<20 && valid();tick++) {
    const kind=await outer.executeJavaScript(`(()=>{const body=document.body;if(!body)return '';
      const nodes=[...body.children].filter(n=>!['script','style','link'].includes(n.localName));
      if(document.querySelectorAll('iframe').length===1 &&
         (nodes.length===1 && nodes[0].localName==='iframe' || !body.innerText.trim())) return 'wrapper';
      return nodes.length||body.innerText.trim()?'direct':'';
    })()`).catch(()=>'');
    if (!valid()) return false;
    if (kind==='wrapper') {
      const frames=outer.frames;
      const inner=frames.length===1 && frames[0];
      if(inner && !inner.detached && inner.parent===outer &&
          (/^(?:about:(?:blank|srcdoc)$|data:text\/html[;,]|blob:null\/)/i.test(inner.url) ||
           inner.url.startsWith('blob:') && new URL(inner.url).origin===new URL(outer.url).origin)) {
        const innerURL=inner.url, documentToken=inner.frameToken;
        if (!await outer.executeJavaScript('('+installRelay.toString()+')('+JSON.stringify(token)+')')) return false;
        if (!valid() || inner.detached || inner.parent!==outer || inner.url!==innerURL || inner.frameToken!==documentToken) return false;
        return inner.executeJavaScript(runtime+'('+JSON.stringify(token)+')');
      }
    } else if(kind==='direct') return outer.executeJavaScript(runtime+'('+JSON.stringify(token)+')');
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  return false;
}

// Each probe carries no page contents. Bind the generated runtime only after
// the top preload matches the sending WindowProxy to the iframe in its answer.
export function registerWidgetFrames(ipc, trusted, active, runtime) {
  const probes=new Map();
  ipc.on('provider:frame-request',async (event,key,slot,url,frameToken,title)=>{
    const chat=active();
    if (!trusted(event) || !chat?.verified || key!==chat.resultKey || typeof slot!=='string' || slot.length>60 ||
        typeof url!=='string' || (title!==undefined && typeof title!=='string') || !isWidgetDocument(url,chat.record.provider,title)) return;
    const top=event.senderFrame;
    const matches=top.frames.filter(frame=>!frame.detached && (!frameToken || frame.frameToken===frameToken) && isWidgetDocument(frame.url,chat.record.provider,title) &&
      (url.startsWith('data:') ? frame.url.startsWith('data:text/html') : url.startsWith('https:') ?
        new URL(frame.url).origin===new URL(url).origin : frame.url===url));
    if (matches.length!==1) return;
    for (const frame of matches) {
      const nonce=crypto.randomUUID();
      probes.set(nonce,{slot,key,frame,chat,url:frame.url,document:frame.frameToken});
      setTimeout(()=>probes.delete(nonce),5000).unref();
      await frame.executeJavaScript('parent.postMessage('+JSON.stringify({jcProbe:nonce,slot})+', "*")').catch(()=>{});
    }
  });
  ipc.on('provider:frame-confirm',async(event,key,slot,nonce)=>{
    const request=probes.get(nonce);
    if (!request || !trusted(event) || request.chat!==active() || !request.chat.verified || request.slot!==slot ||
        request.chat.resultKey!==key || request.key!==key || request.frame.detached || request.url!==request.frame.url ||
        request.frame.frameToken!==request.document || request.frame.parent!==event.senderFrame) return;
    probes.delete(nonce);
    const token=crypto.randomUUID();
    event.sender.send('provider:frame-bound',{slot,key,token});
    const valid=()=>active()===request.chat && request.chat.verified && request.chat.resultKey===key &&
      !request.frame.detached && request.frame.frameToken===request.document && request.frame.url===request.url;
    const installed=await installInPreview(request,token,runtime,valid).catch(()=>false);
    if (!installed && active()===request.chat) event.sender.send('provider:frame-failed',{slot,key,token});
  });
}
