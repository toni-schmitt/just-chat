import assert from 'node:assert/strict';

// Force the provider to replace a streaming response with a fresh DOM node,
// leaving several compositor frames between removal and reattachment.
export async function checkWidgetHandoff(guest, shell, until, imageOutput) {
  const read = code => shell.executeJavaScript(code);
  await guest.executeJavaScript(`(() => {
    const root = document.querySelector('[data-just-chat-result=inline]');
    const card = document.createElement('section');
    card.innerHTML = '<h3>Gesture controls</h3><input id="quick-events" type="checkbox"><label for="quick-events">Quick Events</label>';
    root.replaceChildren(card);
  })()`);
  const surface = "document.querySelector('.inline-result[data-live][data-projected]')?.querySelector('.widget-content')";
  await until(()=>read(`Boolean(${surface}?.shadowRoot.querySelector('label'))`),'projected controls on the chat surface');
  await read(`window.testCard=${surface}; testCard.shadowRoot.querySelector('label').click()`);
  await until(()=>guest.executeJavaScript("document.querySelector('#quick-events').checked"),'clicking the label toggles the real control');
  await guest.executeJavaScript(`(() => {
    const old = document.querySelector('[data-just-chat-result=inline]');
    const replacement = old.cloneNode(true);
    replacement.removeAttribute('popover'); replacement.removeAttribute('data-just-chat-result');
    old.replaceWith(replacement);
  })()`);
  await until(()=>guest.executeJavaScript("!!document.querySelector('[data-just-chat-result=inline] #quick-events')"),'replacement answer mounted');
  assert.ok(await read(`testCard === ${surface} && testCard.checkVisibility() && testCard.shadowRoot.querySelector('input').checked`));
  await guest.executeJavaScript(`(() => {
    const parent=document.createElement('div'), root=parent.attachShadow({mode:'open'});
    root.innerHTML='<button>Preview</button><p>Diagram</p>';
    root.querySelector('button').onclick=()=>setTimeout(()=>root.querySelector('p').textContent='Source code',220);
    document.querySelector('[data-just-chat-result=inline]').append(parent);
  })()`);
  await until(()=>read("testCard.shadowRoot.querySelector('button')?.textContent==='Preview'"),'shadow preview appears');
  await read("testCard.shadowRoot.querySelector('button').click()");
  await until(()=>read("testCard.shadowRoot.querySelector('p')?.textContent==='Source code'"),'async shadow preview updates locally');
  // Display the same small SVG larger than its intrinsic viewport, as a
  // provider would on a Retina screen. Compare the actual projected pixels
  // to the browser's rendering at that size, then resize the existing image.
  const diagram='<svg xmlns="http://www.w3.org/2000/svg" width="80" height="100" viewBox="0 0 80 100"><rect width="80" height="100" fill="white"/><rect x="15.25" y="8" width="48" height="84" rx="6" fill="#abc" stroke="#123" stroke-width="0.45"/><text x="20" y="30" font-size="5.5">Top edge</text></svg>';
  await guest.executeJavaScript(`(() => {
    const image=new Image(); image.id='phone-resolution'; image.src=${JSON.stringify('data:image/svg+xml,'+encodeURIComponent(diagram))};
    document.querySelector('[data-just-chat-result=inline]').append(image);
  })()`);
  const {captureGuideImages}=await import('./guide-images.js');
  for (const [width,density] of [[240,1],[360,2]]) {
    for (const contents of [guest,shell]) {
      contents.debugger.attach();
      await contents.debugger.sendCommand('Emulation.setDeviceMetricsOverride',{width:0,height:0,deviceScaleFactor:density,mobile:false});
    }
    try {
      await guest.executeJavaScript(`document.querySelector('#phone-resolution').style.width='${width}px'`);
      const original = await guest.executeJavaScript(`(async () => {
        const image=document.querySelector('#phone-resolution'); await image.decode();
        const canvas=document.createElement('canvas');
        canvas.width=Math.round(${width}*devicePixelRatio); canvas.height=Math.round(canvas.width*1.25);
        canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
        return {width:canvas.width,png:canvas.toDataURL()};
      })()`);
      await until(()=>read(`testCard.shadowRoot.querySelector('#phone-resolution')?.naturalWidth===${original.width}`),'display-resolution diagram');
      const pixels=await read("testCard.shadowRoot.querySelector('#phone-resolution').src");
      assert.equal(pixels===original.png,true,'the unified diagram matches direct browser rendering after resize');
      assert.equal(original.width,width*density);
      if (density===2) {
        const imageCheck=await captureGuideImages(guest,shell,imageOutput);
        assert.ok(imageCheck.source.images?.length && imageCheck.local.images?.length,'both image samples saved: '+JSON.stringify(imageCheck));
      }
    } finally {
      for(const contents of [guest,shell]) {
        await contents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
        contents.debugger.detach();
      }
    }
  }
  // A photo gallery can arrive after the phone and its controls already work.
  // Use dense image data so even one uncompressed photo exceeds the IPC limit.
  await read(`window.lostGuide=false;
    window.handoffWatch=new MutationObserver(records=>{
      if (!testCard.isConnected || records.some(r=>r.attributeName==='data-projected' && r.oldValue==='')) window.lostGuide=true;
    });
    handoffWatch.observe(testCard.parentElement,{childList:true,attributes:true,attributeOldValue:true,attributeFilter:['data-projected']})`);
  const bytes=await guest.executeJavaScript(`(() => {
    const root=document.querySelector('[data-just-chat-result=inline]');
    const canvas=document.createElement('canvas'); canvas.width=960; canvas.height=800;
    const ctx=canvas.getContext('2d'), pixels=ctx.createImageData(960,800);
    let seed=1;
    for(let i=0;i<pixels.data.length;i+=4) {
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      pixels.data.set([seed>>>24,(seed>>>16)&255,(seed>>>8)&255,255],i);
    }
    ctx.putImageData(pixels,0,0);
    const src=canvas.toDataURL();
    for (const label of ['Reference phone','Reference gestures']) {
      const photo=new Image(); photo.alt=label; photo.style.width='240px'; photo.src=src; root.append(photo);
    }
    root.append(Object.assign(document.createElement('p'),{textContent:'End of gesture guide'}));
    return src.length;
  })()`);
  assert.ok(bytes>1600000);
  await until(()=>read(`testCard.shadowRoot.querySelectorAll('img[alt^=Reference]').length===2 &&
    [...testCard.shadowRoot.querySelectorAll('img[alt^=Reference]')].every(img=>img.naturalWidth>0) &&
    testCard.shadowRoot.textContent.includes('End of gesture guide') && !testCard.parentElement.hasAttribute('data-partial')`),'both late photos and final paragraph appear in the unified guide');
  await guest.executeJavaScript(`(async () => {
    const img=new Image(); img.alt='External reference photo'; img.width=100; img.height=100;
    img.src='https://pictures.example/fixture-reference.png';
    document.querySelector('[data-just-chat-result=inline]').append(img);
    await img.decode();
  })()`);
  await until(()=>read(`testCard.parentElement.hasAttribute('data-partial') && testCard.shadowRoot.textContent.includes('External reference photo') &&
    testCard.closest('article').querySelector('.partial-original').checkVisibility()`),'a protected photo keeps its description and original accessible');
  await read("testCard.shadowRoot.querySelector('label').click()");
  await until(()=>guest.executeJavaScript("!document.querySelector('#quick-events').checked"),'guide controls still reach the provider after the photos load');
  await guest.executeJavaScript("document.querySelector('img[alt=\"External reference photo\"]').remove()");
  await until(()=>read("!testCard.parentElement.hasAttribute('data-partial')"),'full projection recovers when the inaccessible image is removed');
  assert.ok(await read(`(handoffWatch.disconnect(),!lostGuide && testCard===${surface})`),'the streaming guide stayed mounted through finalization');
  const finishDocument=`<button id="finish">Finish guide</button><script>
    document.querySelector('#finish').onclick=()=>{
      document.body.replaceChildren();
      setTimeout(()=>{
        const button=document.createElement('button'); button.textContent='Change screen';
        button.onclick=()=>button.textContent='Locked';
        const phone=new Image(); phone.alt='Final phone'; phone.width=240;
        phone.src=${JSON.stringify('data:image/svg+xml,'+encodeURIComponent(diagram))};
        const photo=new Image(); photo.alt='Phone reference'; photo.src='https://pictures.example/fixture-reference.png';
        document.body.append(button,phone,photo,'Final gesture table');
      },180);
    };
  </script>`;
  for (const sandboxed of [false,true,'nested']) {
    await guest.executeJavaScript(`(() => {
      const root = document.querySelector('[data-just-chat-result=inline]');
      const f=document.createElement('iframe');
      if (${JSON.stringify(sandboxed)}) f.setAttribute('sandbox','allow-scripts');
      const contents='<style>body{background:#111;color:#fff}button{background:#eee;color:#111}</style><button onclick="this.textContent=123">Switch gesture</button><p>Swipe down for the Top Menu</p>';
      const kind=${JSON.stringify(sandboxed)};
      const html=kind==='nested' ? '<iframe sandbox="allow-scripts" src="data:text/html,'+encodeURIComponent(contents+${JSON.stringify(finishDocument)})+'"></iframe>' : contents;
      if (kind) f.src=URL.createObjectURL(new Blob([html],{type:'text/html'})); else f.srcdoc=html;
      root.replaceChildren(f);
    })()`);
    await until(()=>read(`testCard.shadowRoot.querySelector('button')?.textContent==='Switch gesture'`),
      'embedded gesture renders inside the unified card (sandbox='+sandboxed+')');
    assert.ok(await read("!!document.querySelector('.provider-surface[data-layout-source]')"));
    await read("testCard.shadowRoot.querySelector('button').click()");
    await until(()=>read("testCard.shadowRoot.querySelector('button')?.textContent==='123'"),'embedded gesture responds');
    if (sandboxed==='nested') {
      await read("testCard.shadowRoot.querySelector('#finish').click()");
      await until(()=>read(`testCard.parentElement.hasAttribute('data-partial') &&
        testCard.shadowRoot.textContent.includes('Final gesture table') && testCard.shadowRoot.textContent.includes('Phone reference') &&
        testCard.shadowRoot.querySelector('img[alt="Final phone"]')?.naturalWidth>=240`),'remounted nested guide with final text, sharp diagram and protected photo');
      await read("testCard.shadowRoot.querySelector('button').click()");
      await until(()=>read("testCard.shadowRoot.querySelector('button').textContent==='Locked'"),'new final control reaches the replacement document');
    }
  }
  for (const action of ['home','privacy','return']) {
    await read(`document.querySelector('[data-action="${action}"]:not([hidden])').click()`);
    const inChat=action==='return';
    await until(()=>read(`testCard.checkVisibility({visibilityProperty:true,opacityProperty:true})===${inChat}`),
      'the projected card follows conversation visibility on '+action);
  }
  await guest.executeJavaScript(`(() => {
    const root=document.querySelector('[data-just-chat-result=inline]');
    const text=document.createElement('p'); text.className='markdown'; text.textContent='Gesture guide';
    root.replaceChildren(text);
    for (const title of ['Gesture map','Banner timeline']) {
      const frame=document.createElement('iframe'); frame.title=title;
      frame.style.height='1100px'; frame.srcdoc='<canvas width="90" height="50"></canvas>'; root.append(frame);
    }
  })()`);
  await until(()=>read(`(() => {
    const slot=document.querySelector('.inline-result[data-live]');
    return slot?.innerText.includes('Banner timeline') && slot.innerText.includes('Gesture map') &&
      !slot.hasAttribute('data-projected') && slot.clientHeight<400 &&
      !document.querySelector('webview').checkVisibility({opacityProperty:true});
  })()`),'unavailable visualizations preserve both titles without a blank browser-sized gap');

}
