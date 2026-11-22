import assert from 'node:assert/strict';
import { clickAt, composerProgress } from './claude-sailfish.js';

export async function checkFileAndDiagram(provider,guest,shell,until,current,capture,dispatch) {
  const read=code=>shell.executeJavaScript(code);
  const root="document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot";
  await checkUnifiedElements(provider,guest,shell,until,root,capture,dispatch);
  await checkComposerControlsAndLimits(provider,guest,shell,until,capture,dispatch);
  if(provider==='claude') {
    await checkClaudeVisualization(guest,shell,until,root,capture);
    await guest.executeJavaScript(`(()=>{
      const card=document.createElement('button');card.id='file-card';card.innerHTML='Gesture map<br>Code · HTML';
      card.onclick=()=>{
        const pane=document.createElement('aside');pane.innerHTML='<h2>Gesture map</h2><button aria-label="Close preview">×</button><iframe title="gesture-map.html" src="https://www.claudeusercontent.com/fixture-claude-file"></iframe>';
        pane.querySelector('button').onclick=()=>pane.remove();document.body.append(pane);
      };
      const answer=document.querySelector('[data-just-chat-result=inline]');
      const activity=document.createElement('div');activity.dataset.testid='tool-use';activity.textContent='Creating a file 3m 8s';
      const progress=document.createElement('button');progress.setAttribute('aria-expanded','false');
      progress.setAttribute('aria-label','Expand');progress.innerHTML='Reckoning <span>3m</span> <span>8s</span>';
      const oldCopy=document.createElement('button');oldCopy.setAttribute('aria-label','Copy answer');
      answer.append(activity,progress,oldCopy,card);
    })()`);
    await until(()=>read(`${root}?.querySelector('#file-card')?.matches('button.answer-file') &&
      !!${root}.querySelector('[data-standard-prose]') && !${root}.textContent.includes('Creating a file') &&
      !${root}.textContent.includes('Reckoning') && !${root}.querySelector('[aria-label="Copy answer"]')`),
    'the Claude card uses Just Chat styles without the provider timer or reply actions');
    await read("const s=document.querySelector('.chat-scroll'); s.scrollTop=s.scrollHeight");
    await capture('unified-elements-file.png');
    await read(`${root}.querySelector('#file-card').click()`);
    await until(()=>read("document.querySelector('webview[data-mounted=file]')?.checkVisibility({opacityProperty:true}) && document.querySelector('#panel-title').textContent==='Gesture map'"),'opened Claude file is visible in the app').catch(async error=>{
      const native=await guest.executeJavaScript("({pane:!!document.querySelector('aside iframe'),marked:!!document.querySelector('[data-just-chat-file]')})");
      const local=await read("({mounted:document.querySelector('webview')?.dataset.mounted,title:document.querySelector('#panel-title').textContent})");
      throw new Error(error.message+' '+JSON.stringify({native,local}));
    });
    const view=await read(`(()=>{const {x,y}=document.querySelector('webview[data-mounted=file]').getBoundingClientRect();return {x,y}})()`);
    const hosted=await guest.executeJavaScript(`(()=>{
      const frame=document.querySelector('[data-just-chat-file-frame]');
      const {left,top}=frame.getBoundingClientRect();
      return {x:left+frame.clientLeft,y:top+frame.clientTop,url:frame.src};
    })()`);
    let frame;
    await until(async()=> {
      frame=guest.mainFrame.frames.find(child=>child.url===hosted.url);
      return frame && await frame.executeJavaScript("Boolean(document.querySelector('button'))").catch(()=>false);
    },'the hosted file loads');
    const local=await frame.executeJavaScript(`(()=>{const b=document.querySelector('button').getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()`);
    const target={x:hosted.x+local.x,y:hosted.y+local.y};
    const point={x:view.x+target.x,y:view.y+target.y};
    assert.equal(await read(`document.elementFromPoint(${point.x},${point.y})?.localName`),'webview');
    assert.ok(await guest.executeJavaScript(`document.elementFromPoint(${target.x},${target.y})?.hasAttribute('data-just-chat-file-frame')`));
    await clickAt(guest,target,[{url:frame.url,point:local}]);
    await until(()=>frame.executeJavaScript("document.querySelector('button').textContent==='123'"),
      'pointer input reaches the visible cross-origin file preview',2500);
    const prevVersion=await read("document.querySelector('.inline-result .widget-content')?.layoutPacket?.version ?? -1");
    await read("document.querySelector('#close-panel').click()");
    await until(()=>read(`Boolean(${root}?.querySelector('#file-card')) && (document.querySelector('.inline-result[data-live] .widget-content')?.layoutPacket?.version ?? -1) > ${prevVersion}`),'back returns to the live conversation');
    assert.ok(await guest.executeJavaScript("!document.querySelector('aside iframe')"));
    await read(`${root}.querySelector('#file-card').click()`);
    await until(()=>read("document.querySelector('webview[data-mounted=file]')?.checkVisibility({opacityProperty:true})"),'Claude file reopens before off-origin check');
    await guest.executeJavaScript("document.querySelector('[data-just-chat-file-frame]').src='https://other.example/evil'");
    await until(()=>read("!document.querySelector('webview[data-mounted=file]') && document.querySelector('#notice-text')?.textContent.includes('allowed address')"),'off-origin hosted file navigation closes the preview');
    assert.ok(await guest.executeJavaScript("!document.querySelector('aside iframe')"));
  } else if(provider==='mistral') {
    await guest.executeJavaScript(`(()=>{
      const section=document.createElement('section');
      section.innerHTML='<div id="test-table" style="position:relative;left:50%;translate:-50%;width:100%;overflow-x:auto"><table style="min-width:1050px"><tr><th>Where</th><td>Last column</td></tr></table></div><section><header>mermaid <button aria-label="Expand preview">⛶</button></header><svg width="300" height="120" viewBox="0 0 300 120"><text y="40">Top Menu</text></svg></section>';
      section.querySelector('button').onclick=()=>{document.body.dataset.wrongSurface='true';};
      document.querySelector('[data-just-chat-result=inline]').append(section);
    })()`);
    await until(()=>read(`Boolean(${root}?.querySelector('#test-table'))`),'Mistral table ready');
    assert.ok(await read(`(()=>{const t=${root}.querySelector('#test-table');t.scrollLeft=t.scrollWidth;return Math.abs(t.getBoundingClientRect().left-t.parentElement.getBoundingClientRect().left)<2 && t.scrollLeft>0;})()`),'table begins at the text margin and the last column can be reached');
    await read(`${root}.querySelector('[aria-label="Expand preview"]').click()`);
    await until(()=>read(`${root}?.querySelector('dialog:modal svg')?.getBoundingClientRect().width>500`),'expanded diagram is visible');
    assert.ok(await guest.executeJavaScript("!document.body.dataset.wrongSurface"));
    const back = await read(`(()=>{
      const button=${root}.querySelector('dialog button'), box=button.getBoundingClientRect();
      return {x:box.x+box.width/2,y:box.y+box.height/2,belowTitlebar:box.top>document.querySelector('.shell-bar').getBoundingClientRect().bottom,
        noDrag:getComputedStyle(button).getPropertyValue('-webkit-app-region')==='no-drag'};
    })()`);
    assert.ok(back.belowTitlebar && back.noDrag, 'the Back button is outside the window drag region');
    shell.debugger.attach('1.3');
    try {
      for (const type of ['mousePressed','mouseReleased']) {
        await shell.debugger.sendCommand('Input.dispatchMouseEvent',{type,x:back.x,y:back.y,button:'left',clickCount:1});
      }
    } finally { shell.debugger.detach(); }
    await until(()=>read(`!${root}?.querySelector('dialog') && !!${root}?.querySelector('svg')`),'closing returns to the inline diagram');
    const draft=await read("document.querySelector('#chat-draft').value");
    await guest.executeJavaScript(`(()=>{
      document.querySelector('#private-label').hidden=true;
      const promo=document.createElement('div');
      promo.setAttribute('role','dialog');
      promo.innerHTML='<h2>New Connectors, powered by MCP</h2><button>Later</button><button>View Connectors</button>';
      promo.querySelector('button').onclick=()=>{window.newsDeferred=true;promo.remove()};
      document.body.append(promo);
    })()`);
    await until(()=>guest.executeJavaScript("window.newsDeferred===true"),'a late announcement is dismissed after initial verification');
    await until(()=>read("document.querySelector('.send-chat').disabled && !document.querySelector('#session-status').classList.contains('verified')"),'dismissal alone does not unlock sending');
    await guest.executeJavaScript("document.querySelector('#private-label').hidden=false");
    await until(()=>read("document.querySelector('#session-status').classList.contains('verified')"),'native exit control restores verification');
    assert.equal(await read("document.querySelector('#chat-draft').value"),draft);
  } else if(provider==='gemini') {
    await guest.executeJavaScript(`(()=>{
      const answer=document.querySelector('[data-just-chat-result=inline]');
      const thoughts=document.createElement('model-thoughts');
      thoughts.id='gemini-thoughts';
      thoughts.innerHTML='<button aria-expanded="false">Show thinking</button><div class="thoughts-content">Internal Gemini chain of thought</div>';
      const chip=document.createElement('immersive-entry-chip');
      chip.innerHTML='<button id="gemini-canvas-card">Gesture map<br>Code · HTML</button>';
      chip.querySelector('button').onclick=()=>{
        const pane=document.createElement('extended-response-panel');
        pane.innerHTML='<h2>Gesture map</h2><button aria-label="Close preview">×</button><iframe title="gesture-map.html" src="https://fixture.scf.usercontent.goog/fixture-gemini-canvas"></iframe>';
        pane.querySelector('button').onclick=()=>pane.remove();
        document.body.append(pane);
      };
      const frame=document.createElement('iframe');
      frame.id='gemini-visual';
      frame.title='Sailfish gesture preview';
      frame.sandbox='allow-scripts';
      frame.src='https://fixture.scf.usercontent.goog/fixture-gemini-widget';
      answer.prepend(thoughts);
      answer.append(chip, frame);
    })()`);
    await until(()=>read(`${root}?.querySelector('#gemini-canvas-card')?.matches('button.answer-file') &&
      !!${root}.querySelector('#gem-phone') &&
      ${root}.querySelector('#gemini-context')?.textContent==='In app' &&
      !${root}.textContent.includes('Internal Gemini chain of thought') &&
      !${root}.textContent.includes('Gemini said')`),
    'Gemini projects Canvas card and scf.usercontent.goog widget while omitting model-thoughts and screen-reader chrome');
    await read(`${root}.querySelector('#gemini-context').click()`);
    await until(()=>read(`${root}?.querySelector('#gemini-context')?.textContent==='Lock screen'`),
      'inline Gemini widget control updates from the sandbox frame');
    await read(`${root}.querySelector('#gemini-canvas-card').click()`);
    await until(()=>read("document.querySelector('webview[data-mounted=file]')?.checkVisibility({opacityProperty:true}) && document.querySelector('#panel-title').textContent==='Gesture map'"),
      'opened Gemini Canvas preview is visible in the app');
    const view=await read(`(()=>{const {x,y}=document.querySelector('webview[data-mounted=file]').getBoundingClientRect();return {x,y}})()`);
    const hosted=await guest.executeJavaScript(`(()=>{
      const frame=document.querySelector('[data-just-chat-file-frame]');
      const {left,top}=frame.getBoundingClientRect();
      return {x:left+frame.clientLeft,y:top+frame.clientTop,url:frame.src};
    })()`);
    let frame;
    await until(async()=> {
      frame=guest.mainFrame.frames.find(child=>child.url===hosted.url);
      return frame && await frame.executeJavaScript("Boolean(document.querySelector('button'))").catch(()=>false);
    },'the hosted Gemini Canvas file loads');
    const local=await frame.executeJavaScript(`(()=>{const b=document.querySelector('button').getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()`);
    const target={x:hosted.x+local.x,y:hosted.y+local.y};
    const point={x:view.x+target.x,y:view.y+target.y};
    assert.equal(await read(`document.elementFromPoint(${point.x},${point.y})?.localName`),'webview');
    assert.ok(await guest.executeJavaScript(`document.elementFromPoint(${target.x},${target.y})?.hasAttribute('data-just-chat-file-frame')`));
    await clickAt(guest,target,[{url:frame.url,point:local}]);
    await until(()=>frame.executeJavaScript("document.querySelector('button').textContent==='456'"),
      'pointer input reaches the visible Gemini Canvas preview',2500);
    const prevVersion=await read("document.querySelector('.inline-result .widget-content')?.layoutPacket?.version ?? -1");
    await read("document.querySelector('#close-panel').click()");
    await until(()=>read(`Boolean(${root}?.querySelector('#gemini-canvas-card')) && (document.querySelector('.inline-result[data-live] .widget-content')?.layoutPacket?.version ?? -1) > ${prevVersion}`),'back returns to the live Gemini conversation');
    assert.ok(await guest.executeJavaScript("!document.querySelector('extended-response-panel iframe')"));
    // Re-open Canvas and confirm navigating the preview frame off scf.usercontent.goog closes the panel.
    await read(`${root}.querySelector('#gemini-canvas-card').click()`);
    await until(()=>read("document.querySelector('webview[data-mounted=file]')?.checkVisibility({opacityProperty:true})"),'Gemini Canvas reopens');
    await guest.executeJavaScript("document.querySelector('[data-just-chat-file-frame]').src='https://other.example/untrusted-preview'");
    await until(()=>read("!document.querySelector('webview[data-mounted=file]')"),'untrusted Canvas navigation closes the file preview');

    // Recording regression: Gemini generated image renders inline without broken overlay chrome,
    // keeps Temporary Chat verified when sidebar was open, and opens in the zoomable viewer modal.
    await guest.executeJavaScript(`(()=>{
      const answer=document.querySelector('[data-just-chat-result=inline]');
      const wrap=document.createElement('generated-image');
      wrap.id='gemini-generated-image';
      wrap.innerHTML=\`
        <single-image class="generated-image large">
          <div class="image-container">
            <div class="overlay-container">
              <button id="gemini-img-btn" class="image-button"><img id="gemini-img" src="/fixture-reference.png" alt="Sailfish gesture map, AI generated" style="width:260px;height:260px;display:block"></button>
              <animate-button><button aria-label="Animate image">Animate</button></animate-button>
              <copy-button><button aria-label="Copy image">Copy</button></copy-button>
              <download-generated-image-button><button aria-label="Download full size image">Download</button></download-generated-image-button>
            </div>
          </div>
        </single-image>\`;
      wrap.querySelector('#gemini-img-btn').onclick=()=>{ document.body.dataset.wrongImageSurface='true'; };
      answer.append(wrap);
    })()`);
    await until(()=>read(`Boolean(${root}?.querySelector('#gemini-img')?.complete && ${root}.querySelector('#gemini-img').naturalWidth > 0 &&
      !${root}.querySelector('[aria-label="Animate image"]') &&
      !${root}.querySelector('[aria-label="Download full size image"]') &&
      document.querySelector('#session-status').classList.contains('verified'))`),
      'Gemini generated image projects inline without overlay chrome while staying verified');
    assert.ok(await guest.executeJavaScript("!document.querySelector('#gemini-content')?.hasAttribute('aria-hidden')"),
      'Gemini sidebar collapsed so bard-sidenav-content stays accessible at inline width');
    await read(`${root}.querySelector('#gemini-img-btn').click()`);
    await until(()=>read(`${root}?.querySelector('dialog.diagram-view:modal img')?.getBoundingClientRect().width > 120`),
      'clicking Gemini generated image opens the zoomable image modal');
    assert.ok(await guest.executeJavaScript("!document.body.dataset.wrongImageSurface"),
      'clicking generated image opens Just Chat modal rather than hidden provider lightbox');
    await read(`${root}.querySelector('dialog.diagram-view [aria-label="Zoom in"]').click()`);
    assert.equal(await read(`${root}.querySelector('dialog.diagram-view [aria-label="Reset zoom"]').textContent`), '125%');
    await read(`${root}.querySelector('dialog.diagram-view button').click()`);
    await until(()=>read(`!${root}?.querySelector('dialog.diagram-view') && Boolean(${root}?.querySelector('#gemini-img'))`),
      'closing image modal returns to the inline generated image');
  }
  if (provider==='chatgpt' || provider==='claude') {
    const html=`<h1>Downloaded guide</h1><button onclick="this.textContent='Left edge'">Try the gesture</button><script>
      window.previewProof={node:typeof require, bridge:typeof window.justChat, origin:self.origin};
      try { localStorage.setItem('test','test') } catch(error) { previewProof.storage=error.name }
      fetch('/network-test').then(()=>previewProof.network='allowed',()=>previewProof.network='blocked');
    </script>`;
    await guest.executeJavaScript(`(()=>{
      const card=document.createElement(${JSON.stringify(provider==='chatgpt'?'a':'button')});
      card.id='download-card';
      if(card.localName==='a') card.href='sandbox:/mnt/data/gesture-map.html';
      card.innerHTML=card.localName==='a'?'Download and open the interactive guide':'Gesture map<br>Code · HTML';
      card.onclick=event=>{
        event.preventDefault();
        const link=document.createElement('a');
        link.href=URL.createObjectURL(new Blob([${JSON.stringify(html)}],{type:'text/html'}));
        link.download='gesture-map.html';
        document.body.append(link); link.click(); link.remove();
      };
      document.querySelector('[data-just-chat-result=inline]').append(card);
    })()`);
    await until(()=>read(`${root}?.querySelector('#download-card')?.matches('button.answer-file')`),provider+' has a local file button');
    if (provider==='chatgpt') {
      // Simulate an interrupted download and confirm the card unlocks for retry with actionable text.
      guest.session.once('will-download', (_event, item) => item.cancel());
      await read(`${root}.querySelector('#download-card').click()`);
      await until(()=>read("!document.querySelector('.inline-result[data-live] .widget-content')?.hasAttribute('data-opening-file') && document.querySelector('#notice-text')?.textContent.includes('Click the file card to try again.')"),
        'failed download clears opening state and offers retry');
    }
    await read(`${root}.querySelector('#download-card').click()`);
    await until(()=>current().panel==='file' && current().filePreview?.view.getVisible(),provider+' downloaded HTML opens in Just Chat');
    const preview=current().filePreview.view.webContents;
    await until(()=>preview.executeJavaScript("window.previewProof?.network==='blocked'"),'the downloaded page cannot make requests');
    assert.deepEqual(await preview.executeJavaScript("window.previewProof"),{node:'undefined',bridge:'undefined',origin:'null',storage:'SecurityError',network:'blocked'});
    assert.equal(await preview.executeJavaScript("const control=document.querySelector('button');control.click();control.textContent"),'Left edge');
    await read("document.querySelector('#close-panel').click()");
    await until(()=>preview.isDestroyed(),'returning closes the downloaded preview');
    await until(()=>read(`Boolean(${root}?.querySelector('#download-card'))`),'returning preserves the file action');
  }
}

async function checkUnifiedElements(provider,guest,shell,until,root,capture,dispatch) {
  const read=code=>shell.executeJavaScript(code);
  // Inject a comprehensive suite of provider-native elements (prose, citations,
  // code block with provider header, shifted wide table + More options, nested
  // diagram card with CSS-mask icon + Code/Preview/Copy/Expand, switch,
  // textarea, select, range slider, painted canvas chart, and provider chrome
  // that must be omitted) to verify EVERY element renders and works natively.
  await guest.executeJavaScript(`(()=>{
    const answer=document.querySelector('[data-just-chat-result=inline]');
    document.querySelector('#jc-unified-fixture')?.remove();
    const wrap=document.createElement('div');
    wrap.id='jc-unified-fixture';
    wrap.innerHTML=\`
      <div class="markdown" id="u-prose">
        <h3>Unified prose check</h3>
        <p>Check <code>inline_code()</code> and <a id="u-link" href="https://example.com/guide">Guide link</a> <sup class="citation"><a id="u-cite" href="https://example.com/source">1</a></sup></p>
        <blockquote>A clean native quote.</blockquote>
        <div id="u-code-wrap">
          <div id="u-old-code-head"><span>python</span><button type="button">Copy code</button></div>
          <div><pre><code class="language-python">def swipe(edge):\\n    return edge</code></pre></div>
        </div>
        <div id="u-wide-table" style="position:relative;left:50%;translate:-50%;width:100%;overflow-x:auto">
          <table style="min-width:980px"><thead><tr><th><button id="u-th-sort" type="button" style="border:1px solid #888;background:#333;color:#fff;padding:6px">Edge</button></th><th>Result</th><th>Implementation</th></tr></thead>
          <tbody><tr><td>Top middle</td><td>Top Menu</td><td>compositor.qml:1426</td></tr></tbody></table>
        </div>
      </div>
      <div id="u-diagram-card">
        <div class="diag-head">
          <div class="diag-left">
            <svg id="u-diag-icon" viewBox="0 0 16 16" width="16" height="16"><path d="M2 2h12v12H2z"/></svg>
            <span id="u-mask-square" style="display:inline-block;width:14px;height:14px;background:#fff;-webkit-mask-image:url(data:image/svg+xml,%3Csvg%20xmlns=%27http://www.w3.org/2000/svg%27/%3E)"></span>
            <span>mermaid</span>
          </div>
          <div class="diag-right">
            <button id="u-diag-copy" type="button">Copy</button>
            <div style="width:90px;overflow:hidden;display:inline-flex">
              <button id="u-diag-code" type="button" aria-label="Code view" aria-pressed="false">Code view</button>
              <button id="u-diag-preview" type="button" aria-label="Preview" aria-pressed="true">Preview</button>
            </div>
            <button id="u-diag-expand" type="button" aria-label="Expand preview">Expand</button>
          </div>
        </div>
        <div class="diag-body">
          <svg id="u-diag-svg" viewBox="0 0 320 120" width="320" height="120"><rect width="320" height="120" rx="10" fill="#2c3e50"/><text x="20" y="65" fill="#fff">Swipe Flow</text></svg>
          <pre id="u-diag-pre" style="display:none">graph LR\\n  Edge --> TopMenu</pre>
        </div>
      </div>
      <div id="u-controls">
        <button id="u-default-btn" style="border-radius:0;background:#fff;color:#111">Plain button</button>
        <button id="u-switch" role="switch" aria-checked="false" style="width:42px;height:24px;border-radius:999px;padding:3px;display:inline-flex;align-items:center">
          <span id="u-switch-thumb" style="display:block;width:16px;height:16px;border-radius:999px;background:#fff"></span>
        </button>
        <textarea id="u-textarea" rows="2">Initial note</textarea>
        <select id="u-select"><option value="home">Home</option><option value="events">Events</option></select>
        <input id="u-range" type="range" min="0" max="100" value="40">
        <canvas id="u-canvas" width="180" height="64"></canvas>
      </div>
      <div id="u-chrome-actions" data-testid="message-actions">
        <button aria-label="Good response">Good</button>
        <button aria-label="Bad response">Bad</button>
      </div>
      <div id="u-pua-bar"><button>\\uE001</button><button>\\uE002</button></div>
      <button id="u-rewrite">Rewrite</button>
      <button id="u-more" aria-label="More options">More options</button>
      <span id="u-timestamp">10:51pm</span>
    \`;
    const ctx=wrap.querySelector('#u-canvas').getContext('2d');
    ctx.fillStyle='#3b82f6'; ctx.fillRect(8,10,50,44);
    ctx.fillStyle='#10b981'; ctx.fillRect(68,20,50,34);
    wrap.querySelector('#u-diag-code').onclick=()=>{
      wrap.querySelector('#u-diag-code').setAttribute('aria-pressed','true');
      wrap.querySelector('#u-diag-preview').setAttribute('aria-pressed','false');
      wrap.querySelector('#u-diag-svg').style.display='none';
      wrap.querySelector('#u-diag-pre').style.display='block';
    };
    wrap.querySelector('#u-diag-preview').onclick=()=>{
      wrap.querySelector('#u-diag-code').setAttribute('aria-pressed','false');
      wrap.querySelector('#u-diag-preview').setAttribute('aria-pressed','true');
      wrap.querySelector('#u-diag-svg').style.display='block';
      wrap.querySelector('#u-diag-pre').style.display='none';
    };
    wrap.querySelector('#u-switch').onclick=e=>{
      const b=e.currentTarget;
      b.setAttribute('aria-checked',String(b.getAttribute('aria-checked')!=='true'));
    };
    answer.append(wrap);
  })()`);

  await until(()=>read(`Boolean(${root}?.querySelector('#u-diagram-card[data-jc-diagram-card]') && ${root}?.querySelector('.jc-code .jc-copy-btn') && ${root}?.querySelector('#u-canvas')?.localName==='img')`),
    provider+' renders all unified native elements');

  const audit=await read(`(()=>{
    const sr=${root};
    const link=sr.querySelector('#u-link');
    const cite=sr.querySelector('#u-cite');
    const tableWrap=sr.querySelector('#u-wide-table');
    tableWrap.scrollLeft=tableWrap.scrollWidth;
    const defaultBtn=sr.querySelector('#u-default-btn');
    const thumb=sr.querySelector('#u-switch-thumb');
    const canvasImg=sr.querySelector('#u-canvas');
    const bar=sr.querySelector('[data-jc-diagram-bar]');
    const barBox=bar?.getBoundingClientRect();
    const diagBtns=['#u-diag-copy','#u-diag-code','#u-diag-preview','#u-diag-expand'].map(sel=>bar?.querySelector(sel));
    const thBtn=sr.querySelector('#u-th-sort');
    return {
      linkColor:getComputedStyle(link).color,
      linkFont:getComputedStyle(link).fontFamily,
      citePill:cite.classList.contains('jc-citation'),
      codeHeaders:sr.querySelectorAll('#u-code-wrap .jc-code-head').length,
      oldCodeHeadGone:!sr.querySelector('#u-old-code-head'),
      codeLang:sr.querySelector('#u-code-wrap .jc-code-lang')?.textContent,
      tableAligned:Math.abs(tableWrap.getBoundingClientRect().left-tableWrap.parentElement.getBoundingClientRect().left)<2,
      tableScrolled:tableWrap.scrollLeft>0,
      tableStyled:Boolean(sr.querySelector('#u-wide-table table[data-jc-table]')),
      thBtnClean:Boolean(thBtn) && parseFloat(getComputedStyle(thBtn).borderTopWidth)===0 && getComputedStyle(thBtn).backgroundColor==='rgba(0, 0, 0, 0)',
      maskGone:!sr.querySelector('#u-mask-square'),
      diagramBarTitle:bar?.getAttribute('data-jc-diagram-bar'),
      diagramBtnsVisible:Boolean(barBox) && diagBtns.every(btn=>{
        if (!btn) return false;
        const r=btn.getBoundingClientRect();
        return r.width>20 && r.right<=barBox.right+2;
      }),
      previewActive:sr.querySelector('#u-diag-preview')?.hasAttribute('data-jc-active'),
      defaultBtnRadius:parseFloat(getComputedStyle(defaultBtn).borderRadius),
      switchThumbBg:getComputedStyle(thumb).backgroundColor,
      canvasWidth:canvasImg.naturalWidth,
      chromeOmitted:!sr.querySelector('#u-chrome-actions') && !sr.querySelector('#u-pua-bar') && !sr.querySelector('#u-rewrite') && !sr.querySelector('#u-more'),
      timestampOmitted:${JSON.stringify(provider)}!=='mistral' || !sr.querySelector('#u-timestamp'),
      notPartial:!document.querySelector('.inline-result[data-live]').hasAttribute('data-partial'),
    };
  })()`);
  assert.notEqual(audit.linkColor,'rgb(0, 0, 238)',provider+' prose link uses Just Chat ink, not browser blue');
  assert.doesNotMatch(audit.linkFont,/Times/i,provider+' prose link uses system sans-serif');
  assert.equal(audit.citePill,true,provider+' citation link renders as native pill');
  assert.equal(audit.codeHeaders,1,provider+' renders one native code header');
  assert.equal(audit.oldCodeHeadGone,true,provider+' omits redundant provider code header');
  assert.equal(audit.codeLang,'python',provider+' preserves code language');
  assert.equal(audit.tableAligned && audit.tableScrolled && audit.tableStyled,true,provider+' aligns and styles wide tables');
  assert.equal(audit.thBtnClean,true,provider+' strips bordered button chrome from sortable table headers');
  assert.equal(audit.maskGone,true,provider+' drops CSS-mask solid square placeholder');
  assert.equal(audit.diagramBarTitle,'Mermaid',provider+' titles unified diagram bar');
  assert.equal(audit.diagramBtnsVisible,true,provider+' renders all diagram bar controls cleanly without clipping');
  assert.equal(audit.previewActive,true,provider+' highlights active Preview button');
  assert.ok(audit.defaultBtnRadius>=6,provider+' rounds unstyled provider buttons');
  assert.notEqual(audit.switchThumbBg,'rgba(0, 0, 0, 0)',provider+' preserves toggle switch thumb visibility');
  assert.ok(audit.canvasWidth>=180,provider+' rasterizes painted canvas chart inline');
  assert.equal(audit.chromeOmitted,true,provider+' omits provider action bars, PUA icon rows, Rewrite, and More options');
  assert.equal(audit.timestampOmitted,true,provider+' omits Mistral trailing timestamp');
  assert.equal(audit.notPartial,true,provider+' projects textarea and painted canvas natively without partial fallback');

  // Interactive native diagram controls: Code view toggle, native Copy, Expand + Zoom modal
  await read(`${root}.querySelector('#u-diag-code').click()`);
  await until(()=>read(`${root}.querySelector('#u-diag-code')?.hasAttribute('data-jc-active') && ${root}.querySelector('#u-diag-pre')?.checkVisibility()`),
    provider+' toggles diagram card to Code view');
  await read(`${root}.querySelector('#u-diag-copy').click()`);
  await until(()=>read(`${root}.querySelector('#u-diag-copy').textContent.includes('Copied')`),
    provider+' copies diagram code locally');
  await read(`${root}.querySelector('#u-diag-preview').click()`);
  await until(()=>read(`${root}.querySelector('#u-diag-preview')?.hasAttribute('data-jc-active') && ${root}.querySelector('#u-diag-svg')?.checkVisibility()`),
    provider+' toggles diagram card back to Preview');
  await read(`${root}.querySelector('#u-diag-expand').click()`);
  await until(()=>read(`${root}.querySelector('dialog.diagram-view:modal svg')?.getBoundingClientRect().width>400`),
    provider+' expands diagram in native modal');
  await read(`${root}.querySelector('dialog.diagram-view [aria-label="Zoom in"]').click()`);
  assert.equal(await read(`${root}.querySelector('dialog.diagram-view [aria-label="Reset zoom"]').textContent`),'125%');
  await read(`${root}.querySelector('dialog.diagram-view button').click()`);
  await until(()=>read(`!${root}.querySelector('dialog.diagram-view')`),provider+' closes expanded diagram modal');

  // Interactive switch, textarea, select, range slider forwarding
  await read(`${root}.querySelector('#u-switch').click()`);
  await until(()=>guest.executeJavaScript("document.querySelector('#u-switch').getAttribute('aria-checked')==='true'"),
    provider+' forwards toggle switch click');
  assert.equal(await read("document.querySelector('.typing-row').hidden"),true,
    provider+' clicking an interactive control in a finished reply does not flash the typing indicator');
  await read(`(()=>{const t=${root}.querySelector('#u-textarea');t.value='Updated note';t.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await until(()=>guest.executeJavaScript("document.querySelector('#u-textarea').value==='Updated note'"),
    provider+' forwards textarea input');
  await read(`(()=>{const s=${root}.querySelector('#u-select');s.value='events';s.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await until(()=>guest.executeJavaScript("document.querySelector('#u-select').value==='events'"),
    provider+' forwards select input');
  await read(`(()=>{const r=${root}.querySelector('#u-range');r.value='85';r.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await until(()=>guest.executeJavaScript("document.querySelector('#u-range').value==='85'"),
    provider+' forwards range slider input');

  // Native code block Copy button
  await read(`${root}.querySelector('#u-code-wrap .jc-copy-btn').click()`);
  await until(()=>read(`${root}.querySelector('#u-code-wrap .jc-copy-btn').textContent.includes('Copied')`),
    provider+' native code Copy button copies and confirms');

  // Unified activity row + multi-chunk streaming with >2s pause for ChatGPT and Mistral
  if (provider!=='claude') {
    await guest.executeJavaScript(`(()=>{
      const answer=document.querySelector('[data-just-chat-result=inline]');
      const thinking=document.createElement('div'); thinking.id='u-live-think'; thinking.dataset.testid='thinking-status';
      thinking.textContent='Analyzing gesture zones';
      const streamWrap=document.createElement('div'); streamWrap.id='u-stream-wrap'; streamWrap.setAttribute('data-is-streaming','true');
      streamWrap.innerHTML='<div data-message-author-role="assistant"><div class="markdown"><p>Chunk one…</p></div></div>';
      answer.prepend(thinking,streamWrap);
    })()`);
    await until(()=>read(`document.querySelector('.reply-activity .current-task')?.textContent==='Analyzing gesture zones' && !document.querySelector('.typing-row').hidden && document.querySelector('.send-chat').disabled && !${root}?.querySelector('#u-live-think')`),
      provider+' shows unified activity row and shared indicator on outer streaming wrapper while omitting raw thinking block');
    const firstClock=await read("document.querySelector('.reply-timer').textContent");
    await new Promise(resolve=>setTimeout(resolve,2100));
    assert.equal(await read("!document.querySelector('.typing-row').hidden && document.querySelector('.send-chat').disabled"),true,
      provider+' keeps shared progress active and send locked across a >2s streaming pause');
    assert.notEqual(await read("document.querySelector('.reply-timer').textContent"),firstClock,
      provider+' advances the shared reply timer during a streaming pause');
    await guest.executeJavaScript(`document.querySelector('#u-live-think')?.remove(); document.querySelector('#u-stream-wrap')?.remove();`);
    await until(()=>read(`document.querySelector('.reply-activity .current-task')?.textContent==='Reply complete' && document.querySelector('.typing-row').hidden`),
      provider+' finishes unified activity row and hides shared indicator');
  }

  if (provider==='chatgpt' && dispatch) {
    await dispatch('appearance',{mode:'dark'});
    await until(()=>read("getComputedStyle(document.querySelector('.unified-chat')).backgroundColor==='rgb(36, 41, 37)'"),'dark appearance for unified elements');
    await read(`${root}.querySelector('#u-diagram-card').scrollIntoView({block:'start'})`);
    await capture('unified-elements-dark.png');
    await dispatch('appearance',{mode:'light'});
    await until(()=>read(`getComputedStyle(document.querySelector('.unified-chat')).backgroundColor==='rgb(255, 254, 250)' &&
      getComputedStyle(${root}.querySelector('#u-diag-preview')).backgroundColor==='rgb(255, 255, 255)'`),'light appearance settled for unified elements');
    const lightAudit=await read(`(()=>{
      const sr=${root};
      return {
        rootBg:getComputedStyle(sr.firstElementChild).backgroundColor,
        btnBg:getComputedStyle(sr.querySelector('#u-default-btn')).backgroundColor,
        btnColor:getComputedStyle(sr.querySelector('#u-default-btn')).color,
        areaBg:getComputedStyle(sr.querySelector('#u-textarea')).backgroundColor,
        selectHeight:sr.querySelector('#u-select').getBoundingClientRect().height,
        inactiveDiagBg:getComputedStyle(sr.querySelector('#u-diag-code')).backgroundColor,
        activeDiagBg:getComputedStyle(sr.querySelector('#u-diag-preview')).backgroundColor,
        activeDiagColor:getComputedStyle(sr.querySelector('#u-diag-preview')).color,
        barColor:getComputedStyle(sr.querySelector('[data-jc-diagram-bar] span')).color,
      };
    })()`);
    assert.equal(lightAudit.rootBg,'rgba(0, 0, 0, 0)','projected root adapts transparently to light mode');
    assert.equal(lightAudit.btnBg,'rgb(255, 255, 255)','projected button switches to light surface');
    assert.equal(lightAudit.btnColor,'rgb(41, 45, 42)','projected button text switches to light ink');
    assert.equal(lightAudit.areaBg,'rgb(255, 255, 255)','projected textarea switches to light surface');
    assert.ok(lightAudit.selectHeight>=30,'projected select keeps readable native height');
    assert.equal(lightAudit.inactiveDiagBg,'rgba(0, 0, 0, 0)','inactive diagram toolbar button stays clean and borderless');
    assert.equal(lightAudit.activeDiagBg,'rgb(255, 255, 255)','active diagram toolbar button uses crisp light surface');
    assert.equal(lightAudit.activeDiagColor,'rgb(89, 88, 125)','active diagram toolbar button uses light accent ink');
    assert.equal(lightAudit.barColor,'rgb(89, 94, 89)','diagram bar label uses light muted ink');
    await read(`${root}.querySelector('#u-diagram-card').scrollIntoView({block:'start'})`);
    await capture('unified-elements-light.png');
    await dispatch('appearance',{mode:'system'});
  }
  await guest.executeJavaScript(`document.querySelector('#jc-unified-fixture')?.remove()`);
  await until(()=>read(`!${root}?.querySelector('#jc-unified-fixture')`),provider+' cleans up unified elements fixture');
}

async function checkComposerControlsAndLimits(provider,guest,shell,until,capture,dispatch) {
  const read=code=>shell.executeJavaScript(code);
  const spec = provider==='claude'
    ? { modelTestId:'model-selector-dropdown', models:['Opus 5.5','Sonnet 4.6'], effortKind:'menu', efforts:['Low','Medium','High'], effortStart:'Medium', effortPick:'High' }
    : provider==='chatgpt'
      ? { modelTestId:'model-switcher-dropdown-button', models:['ChatGPT 5.2','GPT-5 mini'], effortKind:'menu', efforts:['Instant','Thinking','Pro'], effortStart:'Instant', effortPick:'Thinking' }
      : provider==='gemini'
        ? { modelTestAttr:'data-test-id', modelTestId:'bard-mode-menu-button', models:['Auto','Everyday help'], upgradeLabel:'Upgrade to Google AI Pro', effortKind:'toggle', effortStart:'Deep Think', angularMenu:true }
        : { modelTestId:'model-selector', models:['Mistral Large','Mistral Small'], effortKind:'toggle', effortStart:'Think' };
  await guest.executeJavaScript(`(()=>{
    document.querySelector('#jc-controls-fixture')?.remove();
    const spec=${JSON.stringify(spec)};
    const box=document.createElement(spec.angularMenu ? 'bard-mode-switcher' : 'div');
    box.id='jc-controls-fixture';
    const mBtn=document.createElement('button');
    mBtn.id='jc-fix-model';
    mBtn.setAttribute(spec.modelTestAttr || 'data-testid', spec.modelTestId);
    mBtn.setAttribute('aria-haspopup','menu');
    mBtn.setAttribute('aria-expanded','false');
    let selectedModel=spec.models[0];
    function paintModel() {
      if (spec.angularMenu) {
        mBtn.innerHTML='<span class="mode-label">'+selectedModel+'</span><mat-icon aria-hidden="true">keyboard_arrow_down</mat-icon>';
      } else {
        mBtn.textContent=selectedModel;
      }
    }
    paintModel();
    let openPop=null;
    function closePop() {
      openPop?.remove(); openPop=null;
      mBtn.setAttribute('aria-expanded','false');
      eBtn.setAttribute('aria-expanded','false');
    }
    mBtn.onclick=()=>{
      if (openPop && openPop.dataset.owner==='model') { closePop(); return; }
      closePop();
      mBtn.setAttribute('aria-expanded','true');
      const pop=document.createElement('div');
      if (spec.angularMenu) pop.className='mat-mdc-menu-panel';
      pop.setAttribute('role','menu'); pop.dataset.owner='model';
      const promo=spec.upgradeLabel || 'Upgrade to Pro';
      for (const name of [...spec.models,promo]) {
        const item=document.createElement('button');
        if (spec.angularMenu) item.className='mat-mdc-menu-item';
        item.setAttribute('role',name===promo?'menuitem':'menuitemradio');
        if (name!==promo) item.setAttribute('aria-checked',String(selectedModel===name));
        item.innerHTML=name===promo ? promo : spec.angularMenu
          ? (selectedModel===name ? '<mat-icon fonticon="check" aria-hidden="true">check</mat-icon>' : '') + '<span class="mat-mdc-menu-item-text"><span>'+name+'</span><span>Fast private replies</span></span>'
          : '<div>'+name+'</div><div>Fast private replies</div>';
        item.onclick=()=>{ if(name!==promo) { selectedModel=name; paintModel(); } closePop(); };
        pop.append(item);
      }
      openPop=pop; document.body.append(pop);
    };
    const eBtn=document.createElement('button');
    eBtn.id='jc-fix-effort';
    if (spec.effortKind==='toggle') {
      eBtn.setAttribute('aria-pressed','false');
      eBtn.textContent=spec.effortStart;
      eBtn.onclick=()=>{ eBtn.setAttribute('aria-pressed',String(eBtn.getAttribute('aria-pressed')!=='true')); };
    } else {
      eBtn.setAttribute('aria-label','Thinking effort');
      eBtn.setAttribute('aria-haspopup','menu');
      eBtn.setAttribute('aria-expanded','false');
      eBtn.textContent=spec.effortStart;
      eBtn.onclick=()=>{
        if (openPop && openPop.dataset.owner==='effort') { closePop(); return; }
        closePop();
        eBtn.setAttribute('aria-expanded','true');
        const pop=document.createElement('div'); pop.setAttribute('role','menu'); pop.dataset.owner='effort';
        for (const name of spec.efforts) {
          const item=document.createElement('button');
          item.setAttribute('role','menuitemradio');
          item.setAttribute('aria-checked',String(eBtn.textContent===name));
          item.textContent=name;
          item.onclick=()=>{ eBtn.textContent=name; closePop(); };
          pop.append(item);
        }
        openPop=pop; document.body.append(pop);
      };
    }
    document.addEventListener('keydown',e=>{ if(e.key==='Escape') closePop(); });
    box.append(mBtn,eBtn);
    document.body.append(box);
  })()`);

  await until(()=>read(`document.querySelector('.composer-pill[data-control-kind="model"] .composer-pill-label')?.textContent===${JSON.stringify(spec.models[0])} &&
    document.querySelector('.composer-pill[data-control-kind="effort"] .composer-pill-label')?.textContent===${JSON.stringify(spec.effortStart)}`),
    provider+' shows native model and effort pills in the unified composer');
  assert.equal(await read("document.querySelector('#chat-draft').form.querySelector('button').classList.contains('send-chat')"),true,
    provider+' keeps send button first in composer form DOM');

  // Open model menu, verify Upgrade is filtered out, and switch models
  await read("document.querySelector('.composer-pill[data-control-kind=\"model\"]').click()");
  await until(()=>read(`!document.querySelector('.composer-menu').hidden && document.querySelectorAll('.composer-option').length===${spec.models.length}`),
    provider+' opens unified model menu without provider upgrade promos');
  if (provider==='chatgpt' && dispatch) {
    await dispatch('appearance',{mode:'dark'});
    await until(()=>read("getComputedStyle(document.querySelector('.unified-chat')).backgroundColor==='rgb(36, 41, 37)'"),'dark appearance for composer controls');
    await capture('composer-controls-dark.png');
  }
  await read(`[...document.querySelectorAll('.composer-option')].find(b=>b.textContent.includes(${JSON.stringify(spec.models[1])})).click()`);
  await until(()=>read(`document.querySelector('.composer-pill[data-control-kind="model"] .composer-pill-label')?.textContent===${JSON.stringify(spec.models[1])}`),
    provider+' updates unified model pill after selection');
  assert.equal(await guest.executeJavaScript("document.querySelector('#jc-fix-model .mode-label')?.textContent || document.querySelector('#jc-fix-model').textContent"),spec.models[1],
    provider+' forwards model selection to the hidden provider page');

  // Switch effort (toggle for Mistral, menu for Claude/ChatGPT)
  if (spec.effortKind==='toggle') {
    await read("document.querySelector('.composer-pill[data-control-kind=\"effort\"]').click()");
    await until(()=>read("document.querySelector('.composer-pill[data-control-kind=\"effort\"]')?.getAttribute('aria-pressed')==='true'"),
      provider+' toggles thinking effort pill');
    assert.equal(await guest.executeJavaScript("document.querySelector('#jc-fix-effort').getAttribute('aria-pressed')"),'true');
  } else {
    await read("document.querySelector('.composer-pill[data-control-kind=\"effort\"]').click()");
    await until(()=>read(`!document.querySelector('.composer-menu').hidden && document.querySelectorAll('.composer-option').length===${spec.efforts.length}`),
      provider+' opens unified effort menu');
    await read(`[...document.querySelectorAll('.composer-option')].find(b=>b.textContent.includes(${JSON.stringify(spec.effortPick)})).click()`);
    await until(()=>read(`document.querySelector('.composer-pill[data-control-kind="effort"] .composer-pill-label')?.textContent===${JSON.stringify(spec.effortPick)}`),
      provider+' updates unified effort pill after selection');
    assert.equal(await guest.executeJavaScript("document.querySelector('#jc-fix-effort').textContent"),spec.effortPick);
  }

  // Usage limit detection: banner shows immediately with warning tone, blocks send without clicking provider Send, and preserves draft
  await guest.executeJavaScript(`(()=>{
    window.__jcLimitSendClicks=0;
    const sendBtn=document.querySelector('button[aria-label*="Send" i],[data-testid="send-button"]');
    if (sendBtn) sendBtn.addEventListener('click',()=>{ window.__jcLimitSendClicks++; });
    const b=document.createElement('div'); b.id='jc-limit-fixture';
    b.innerHTML='<span>You’ve hit your limit for ${provider} messages.</span> <span>Resets Nov 25 at 5:00 AM.</span> <a href="/usage">View your usage details.</a>';
    document.body.append(b);
  })()`);
  await until(()=>read(`document.querySelector('#chat-status').dataset.tone==='limit' && document.querySelector('#chat-status').textContent.includes('Resets Nov 25 at 5:00 AM.') && document.querySelector('.typing-row').hidden`),
    provider+' surfaces provider usage limit immediately without waiting indefinitely');
  if (provider==='chatgpt' && dispatch) {
    await dispatch('appearance',{mode:'light'});
    await until(()=>read("getComputedStyle(document.querySelector('.unified-chat')).backgroundColor==='rgb(255, 254, 250)'"),'light appearance for usage limit banner');
    await capture('composer-controls-light.png');
    await dispatch('appearance',{mode:'system'});
  }
  const savedDraft=await read("document.querySelector('#chat-draft').value");
  await read(`(()=>{ const d=document.querySelector('#chat-draft'); d.value='Blocked by quota'; d.dispatchEvent(new Event('input')); d.form.requestSubmit(); })()`);
  await until(()=>read(`document.querySelector('#chat-draft').value==='Blocked by quota' && document.querySelector('.typing-row').hidden && document.querySelector('#chat-status').dataset.tone==='limit'`),
    provider+' restores draft and keeps spinner hidden when send hits usage limit');
  assert.equal(await guest.executeJavaScript("window.__jcLimitSendClicks"),0,
    provider+' does not click provider Send button while usage limit is active');
  await read(`(()=>{ const d=document.querySelector('#chat-draft'); d.value=${JSON.stringify(savedDraft)}; d.dispatchEvent(new Event('input')); })()`);
  await guest.executeJavaScript(`document.querySelector('#jc-controls-fixture')?.remove(); document.querySelector('#jc-limit-fixture')?.remove();`);
  await until(()=>read(`document.querySelector('.composer-controls').hidden && document.querySelector('#chat-status').dataset.tone===''`),
    provider+' cleans up composer controls and usage limit fixture');

  // Missing-composer recovery on a verified session after replies exist
  if (provider==='claude') {
    await read(`(()=>{ const d=document.querySelector('#chat-draft'); d.value='Keep during recovery'; d.dispatchEvent(new Event('input')); })()`);
    await guest.executeJavaScript(`(()=>{ const c=document.querySelector('[contenteditable="true"],textarea'); if(c) { window.__jcHiddenComposer=c; c.hidden=true; } })()`);
    await until(()=>read(`!document.querySelector('#recover-chat').hidden && document.querySelector('#chat-status').textContent.includes('message box') && document.querySelector('.send-chat').disabled`),
      'claude reveals Open provider setup when composer disappears after a reply', 5000);
    assert.equal(await read("document.querySelector('#chat-draft').value"),'Keep during recovery','missing composer recovery preserves typed draft');
    await guest.executeJavaScript(`if (window.__jcHiddenComposer) { window.__jcHiddenComposer.hidden=false; delete window.__jcHiddenComposer; }`);
    await until(()=>read(`document.querySelector('#recover-chat').hidden && !document.querySelector('.send-chat').disabled`),
      'claude hides Open provider setup once composer returns');
    await read(`(()=>{ const d=document.querySelector('#chat-draft'); d.value=${JSON.stringify(savedDraft)}; d.dispatchEvent(new Event('input')); })()`);
  }
}

async function checkClaudeVisualization(guest,shell,until,root,capture) {
  const read=code=>shell.executeJavaScript(code);
  await until(async()=>await guest.executeJavaScript('innerHeight') >= await read("document.querySelector('.chat-scroll').clientHeight"),
    'short Claude replies keep the provider viewport tall enough for its composer');
  await guest.executeJavaScript(`(()=>{
    const answer=document.querySelector('[data-just-chat-result=inline]');
    const row=document.createElement('div'); row.id='native-claude-task';
    row.dataset.cds='TurnStatus'; row.dataset.state='pending';
    row.innerHTML='<div class="native-task-label" tabindex="-1"><span>Picturing</span><button data-cds-row-toggle>›</button><span class="native-digits"></span></div><span role="status" aria-live="polite"></span>';
    answer.querySelector('.markdown').after(row);
    const stop=document.createElement('button'); stop.id='claude-stop'; stop.setAttribute('aria-label','Stop generating');
    document.body.append(stop);
  })()`);
  await until(()=>read(`document.querySelector('.current-task')?.textContent==='' && !document.querySelector('.typing-row').hidden &&
    !document.querySelector('.chat-turn.assistant').textContent.includes('Claude is thinking') && !${root}?.querySelector('#native-claude-task')`),
  'pending activity is local before the provider has a title or timer');
  const rowTop=await read("document.querySelector('.reply-activity').offsetTop");
  await read("window.originalClaudeSummary=document.querySelector('.reply-activity summary'); window.claudeFooter=document.querySelector('.typing-row')");
  await guest.executeJavaScript(`(()=>{
    document.querySelector('#native-claude-task').dataset.state='busy';
    const label=document.querySelector('.native-task-label');
    label.dataset.cdsRowTitle='Thinking'; label.prepend('ThinkingThinking');
    document.querySelector('.native-digits').textContent='3 5 s36s';
  })()`);
  await until(()=>read("document.querySelector('.current-task')?.textContent==='Thinking'"),'the provider title excludes animated duplicates and digits');
  assert.equal(await read("document.querySelector('.reply-activity').offsetTop"),rowTop,'the task uses the space already occupied by the waiting row');
  assert.ok(await read("document.querySelector('.reply-activity summary')===window.originalClaudeSummary"));
  assert.ok(await read(`!${root}?.querySelector('#native-claude-task')`));
  const toggle = async open => {
    const point = await read(`(()=>{
      const summary=document.querySelector('.reply-activity summary');
      summary.scrollIntoView({block:'center'});
      const {x,y,width,height}=summary.getBoundingClientRect();
      return {x:x+width-12,y:y+height/2};
    })()`);
    shell.debugger.attach('1.3');
    try {
      for (const type of ['mousePressed','mouseReleased']) {
        await shell.debugger.sendCommand('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
      }
    } finally { shell.debugger.detach(); }
    assert.equal(await read("document.querySelector('.reply-activity').open"),open,'click toggles the disclosure without waiting on Claude');
    await until(()=>read("new DOMMatrix(getComputedStyle(document.querySelector('.reply-activity summary i')).transform).b"+(open?'>0':'<0')),'the chevron updates without moving the pointer');
  };
  await toggle(true);
  const task='Laying out the phone’s touch zones and arranging the notification banner timeline and settings inside the guide';
  const progress=()=>read('('+composerProgress.toString()+')()');
  assert.ok((await progress()).animated,'the shared logo stays animated after the first task');
  await guest.executeJavaScript(`(()=>{
    const label=document.querySelector('.native-task-label'), digits=document.querySelector('.native-digits');
    digits.textContent=''; delete label.dataset.cdsRowTitle;
    label.dataset.cdsRow='';
    setTimeout(()=>{
      label.prepend(${JSON.stringify(task + task)});
      label.nextElementSibling.textContent=${JSON.stringify(task)};digits.textContent='3m 8 s3m 9s';
    },700);
  })()`);
  await new Promise(resolve=>setTimeout(resolve,260));
  assert.equal(await read("document.querySelector('.current-task').textContent"),'Thinking');
  await until(()=>read(`document.querySelector('.current-task').textContent===${JSON.stringify(task)} &&
    document.querySelector('.reply-activity').open && document.querySelector('.reply-activity ul').children.length===2`),'the Claude activity disclosure stays open across task changes');
  const {animated,placed,single}=await progress();
  assert.ok(animated && placed && single,'the same shared indicator stays above the composer as the task changes');
  assert.ok(await read("document.querySelector('.typing-row')===window.claudeFooter"));
  await guest.executeJavaScript(`(()=>{
    const digits=document.querySelector('.native-digits');
    let packets=0;
    const animation=setInterval(()=>{
      digits.textContent='3m '+(packets%60)+'s3m '+((packets+1)%60)+'s';
      if (++packets===90) clearInterval(animation);
    },16);
  })()`);
  await toggle(false);
  await capture('claude-active.png');
  await toggle(true);
  const timer=await read("document.querySelector('.reply-timer').textContent");
  await until(()=>read(`document.querySelector('.reply-timer').textContent!==${JSON.stringify(timer)}`),'the local Claude timer advances');
  assert.ok(await read(String.raw`(()=>{
    const task=document.querySelector('.current-task'), timer=document.querySelector('.reply-timer'), input=document.querySelector('.chat-composer');
    return /^\d+:\d{2}$/.test(timer.textContent) &&
      Math.abs(task.getBoundingClientRect().left-input.getBoundingClientRect().left)<2 &&
      timer.getBoundingClientRect().right<=input.getBoundingClientRect().right &&
      getComputedStyle(timer).whiteSpace==='nowrap' && timer.offsetHeight<22;
  })()`),'task starts at the chat margin and the timer stays on one line');
  await guest.executeJavaScript(`(()=>{
    const widget=document.createElement('div');
    widget.id='growing-widget'; widget.style.minHeight='950px';
    widget.innerHTML='<button>Gesture guide</button><p>Swipe left to begin.</p>';
    document.querySelector('[data-just-chat-result=inline]').append(widget);
  })()`);
  await until(()=>read(`(${root}?.querySelector('#growing-widget')?.offsetHeight || 0)>=950`),'Claude projects the first part of the guide');
  const position=await read(`(()=>{
    const scroll=document.querySelector('.chat-scroll');
    scroll.scrollTop=scroll.scrollHeight;
    return scroll.scrollTop;
  })()`);
  assert.ok(position>0);
  await guest.executeJavaScript("document.querySelector('#growing-widget').style.minHeight='1460px'");
  await until(()=>read(`(${root}?.querySelector('#growing-widget')?.offsetHeight || 0)>=1460`),'the projected guide grows');
  assert.ok(Math.abs(await read("document.querySelector('.chat-scroll').scrollTop")-position)<2,'growing the guide leaves the viewport in place');
  await guest.executeJavaScript("document.querySelector('#growing-widget').remove()");
  await guest.executeJavaScript(`new Promise(resolve=>{
    const stop=document.querySelector('#claude-stop');
    const row=document.querySelector('#native-claude-task');
    row.dataset.state='idle';
    stop.remove();
    setTimeout(()=>{document.body.append(stop);row.dataset.state='busy';resolve();},280);
  })`);
  assert.equal(await read("document.querySelector('.current-task').textContent"),task,'a brief generation status change leaves the current task in place');
  await guest.executeJavaScript(`(()=>{
    document.querySelector('#claude-stop').remove();
    document.querySelector('.native-digits').remove();
    const notes=document.createElement('ul');
    notes.innerHTML='<li>Provider-only step list</li>';
    const row=document.querySelector('#native-claude-task');
    row.dataset.state='done'; row.append(notes);
  })()`);
  await until(()=>read("document.querySelector('.current-task').textContent==='Reply complete'"),'Claude finishes in the same activity row');
  assert.ok(await read("document.querySelector('.reply-activity summary')===window.originalClaudeSummary && document.querySelector('.reply-activity').open"));
  assert.equal((await progress()).visible,false,'the shared indicator hides with the completed reply');
  await toggle(false);
  await toggle(true);
  await capture('claude-completed.png');
  assert.ok(await read(`!${root}?.textContent.includes('Provider-only step list')`));
  for (const query of ['', '?wrapped']) {
    await guest.executeJavaScript(`(()=>{
      const answer=document.querySelector('[data-just-chat-result=inline]');
      answer.querySelector('#claude-visual')?.remove();
      const frame=document.createElement('iframe'); frame.id='claude-visual';
      frame.title='visualize: Sailfish 5 2 gesture map';
      frame.sandbox='allow-scripts';
      frame.src='https://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.claudemcpcontent.com/fixture-claude-visualization'+${JSON.stringify(query)};
      answer.append(frame);
    })()`);
    await until(()=>read(`!!${root}?.querySelector('#phone') &&
      ${root}.querySelector('#claude-context')?.textContent==='In app'`),'Claude’s visualization appears inline');
    await read(`${root}.querySelector('#claude-context').click()`);
    await until(()=>read(`${root}?.querySelector('#claude-context')?.textContent==='Lock screen'`),'the inline Claude control updates from the frame');
  }
  assert.equal((await progress()).visible,false,'later widget updates leave the shared indicator hidden');
  await guest.executeJavaScript(`(()=>{
    const wrapper=document.createElement('div'); wrapper.id='unavailable-preview'; wrapper.style.minHeight='1300px';
    wrapper.innerHTML='<iframe src="https://other.example/test" title="Unsupported preview"></iframe>';
    document.querySelector('[data-just-chat-result=inline]').append(wrapper);
  })()`);
  await until(()=>read(`(${root}?.querySelector('#unavailable-preview')?.offsetHeight ?? 1300)<100`),'an unavailable frame does not leave a tall blank area');
}
