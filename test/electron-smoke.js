import assert from 'node:assert/strict';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { app, nativeTheme } from 'electron';
import { readAppearance } from '../desktop/appearance.js';
import { composerProgress } from './claude-sailfish.js';

export function fixture(provider, signingIn = false) {
  if (signingIn) {
    if (provider === 'gemini') return `<!doctype html><html><head><title>Provider sign-in fixture</title></head><body>
      <a id="fixture-account" role="button"></a><script>
      const account = document.querySelector('#fixture-account');
      function paint() {
        const signedIn = localStorage.getItem('fixture.session') === 'signed-in';
        if (signedIn) {
          account.href = 'https://accounts.google.com/SignOutOptions';
          account.setAttribute('aria-label', 'Google Account: Fixture User (fixture@example.com)');
          account.textContent = 'F';
        } else {
          account.removeAttribute('href');
          account.removeAttribute('aria-label');
          account.textContent = 'Sign in';
        }
      }
      account.onclick = e => { e.preventDefault(); localStorage.setItem('fixture.session', 'signed-in'); paint(); };
      paint();
      </script></body></html>`;
    return `<!doctype html><html><head><title>Provider sign-in fixture</title></head><body>
      <button id="fixture-account"></button><script>
      const account = document.querySelector('#fixture-account');
      function paint() {
        const signedIn = localStorage.getItem('fixture.session') === 'signed-in';
        account.textContent = signedIn ? 'Log out' : 'Log in';
      }
      account.onclick = () => {localStorage.setItem('fixture.session', 'signed-in'); paint()};
      paint();
      </script></body></html>`;
  }
  const privateLabel = provider === 'claude' ? 'Incognito chat' : 'Temporary Chat';
  const headerHTML = provider === 'mistral'
    ? '<header><a id="private-label" href="/work" aria-label="Exit temporary chat">Exit</a></header>'
    : provider === 'gemini'
      ? `<bard-sidenav><button id="close-sidebar" aria-label="Close sidebar" aria-expanded="true">Close</button><button id="sidebar-temp" data-test-id="temp-chat-button" aria-pressed="true" aria-label="Temporary chat">Temporary chat</button></bard-sidenav>`
      : `<header><span id="private-label">${privateLabel}</span></header>`;
  const messagesContainer = provider === 'gemini'
    ? `<top-bar-actions><div class="top-bar-actions"><div class="right-section"><div id="temp-off-wrap" data-test-id="temp-chat-button-container"><temp-chat-button><button aria-label="Turn off temporary chat"></button></temp-chat-button></div></div></div></top-bar-actions><infinite-scroller id="messages" data-test-id="chat-history-container"><div id="private-label" class="temporary-chat-header" hidden><span class="info-text">${privateLabel}</span></div></infinite-scroller>`
    : '<div id="messages"></div>';
  const content = provider === 'chatgpt'
    ? '<textarea id="prompt-textarea"></textarea>'
    : provider === 'gemini'
      ? '<rich-textarea><div class="ql-editor" contenteditable="true" role="textbox" aria-label="Enter a prompt here"></div></rich-textarea>'
      : '<div contenteditable="true" role="textbox"></div>';
  const sendButton = provider === 'gemini'
    ? '<button class="send-button" aria-label="Send message">Send</button>'
    : '<button aria-label="Send message">Send</button>';
  const mainBody = provider === 'gemini'
    ? `<bard-sidenav-content id="gemini-content"><main>${messagesContainer}${content}${sendButton}</main></bard-sidenav-content>`
    : `<main>${messagesContainer}${content}${sendButton}</main>`;
  return `<!doctype html><html><head><title>Provider fixture — not a live account</title></head><body>${headerHTML}${mainBody}<script>
    const isGemini = ${JSON.stringify(provider === 'gemini')};
    if (isGemini) {
      let sidebarExpanded = true;
      const closeBtn = document.querySelector('#close-sidebar');
      const geminiContent = document.querySelector('#gemini-content');
      function syncOverlayDrawer() {
        if (sidebarExpanded && window.innerWidth < 900) geminiContent.setAttribute('aria-hidden', 'true');
        else geminiContent.removeAttribute('aria-hidden');
      }
      closeBtn.onclick = () => {
        sidebarExpanded = false;
        closeBtn.setAttribute('hidden', '');
        closeBtn.setAttribute('aria-expanded', 'false');
        syncOverlayDrawer();
      };
      window.addEventListener('resize', syncOverlayDrawer);
      fetch('/_/BardChatUi/data/batchexecute?rpcids=aPya6c&source-path=%2Fapp', {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'f.req=' + encodeURIComponent(JSON.stringify([[['aPya6c', '[]', null, 'generic']]])),
      }).catch(() => {});
    }
    const box = document.querySelector('textarea,[contenteditable]');
    document.querySelector('[aria-label="Send message"]').onclick = () => {
      const root = document.querySelector('#messages');
      const userText = box.value ?? box.innerText;
      const user = document.createElement(isGemini ? 'user-query' : 'div');
      if (isGemini) {
        // Mirror exact live Gemini transition: "Turn off temporary chat" button is removed,
        // sidebar temp-chat-button becomes unpressed, and .temporary-chat-header becomes visible.
        document.querySelector('#temp-off-wrap')?.remove();
        document.querySelector('#sidebar-temp')?.setAttribute('aria-pressed', 'false');
        document.querySelector('#private-label')?.removeAttribute('hidden');
        const body = document.createElement('div'); body.className = 'query-text';
        const sr = document.createElement('h5'); sr.className = 'cdk-visually-hidden'; sr.textContent = 'You said ' + userText;
        const line = document.createElement('p'); line.className = 'query-text-line'; line.textContent = userText;
        body.append(sr, line);
        user.append(body);
      } else {
        user.dataset.messageAuthorRole = 'user';
        user.textContent = userText;
      }
      setTimeout(deliver, window.fixtureDelay ?? 320);
      function deliver() {
      root.append(user);
      document.querySelector('#fixture-alert')?.remove();
      if (window.fixtureAccountChanged) {
        window.fixtureAccountChanged = false;
        const alert = document.createElement('div');
        alert.id = 'fixture-alert'; alert.setAttribute('role','alert');
        alert.textContent = 'Your account changed. Send your message again';
        document.body.append(alert); return;
      }
      if ('value' in box) box.value = ''; else box.textContent = '';
      const answer = document.createElement(isGemini ? 'model-response' : 'div');
      if (isGemini) {
        answer.innerHTML = '<span class="cdk-visually-hidden">Gemini said</span><message-content><div class="markdown markdown-main-panel" style="background:#101010;color:white"><p>Choose a starting screen.</p><table><tr><th>Gesture</th><td>Left edge</td></tr></table><pre><code class="language-js">let enabled = true;</code></pre><a href="https://example.com/gestures">Reference</a></div></message-content><iframe title="Gesture settings"></iframe><message-actions><button aria-label="Good response">Good</button><button aria-label="Copy">Copy</button></message-actions>';
      } else {
        answer.dataset.messageAuthorRole = 'assistant';
        answer.innerHTML = '<div class="markdown" style="background:#101010;color:white"><p>Choose a starting screen.</p><table><tr><th>Gesture</th><td>Left edge</td></tr></table><pre><code class="language-js">let enabled = true;</code></pre><a href="https://example.com/gestures">Reference</a></div><iframe title="Gesture settings"></iframe>';
      }
      root.append(answer);
      answer.querySelector('iframe').srcdoc = '<svg width=16 height=12><circle cx=6 cy=6 r=4 /></svg><button id="gesture" aria-pressed="true" style="background:color(srgb .93 .93 .93);color:#111" onclick="this.textContent=&quot;Right edge&quot;">Left edge</button>';
      const stop = document.createElement('button');
      if (isGemini) stop.className = 'send-button stop';
      stop.setAttribute('aria-label', isGemini ? 'Stop response' : 'Stop generating'); document.body.append(stop);
      setTimeout(() => { answer.querySelector('p').firstChild.data += ' Select a gesture.'; stop.remove(); }, 900);
      }

    };
    </script></body></html>`;
}

async function until(check, label, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 80));
  }
  throw new Error(`Timed out: ${label}`);
}

async function checkAppearance(win, contents, dispatch, capture) {
  const initialMode = nativeTheme.themeSource;
  const userData = app.getPath('userData');
  assert.equal(initialMode, await readAppearance(userData));
  const background = () => contents.executeJavaScript('getComputedStyle(document.body).backgroundColor');
  const colors = { dark: 'rgb(28, 30, 34)', light: 'rgb(250, 249, 246)' };
  assert.equal(await background(), colors[nativeTheme.shouldUseDarkColors ? 'dark' : 'light']);
  await dispatch('screen', { screen: 'privacy' });
  await until(() => contents.executeJavaScript('Boolean(document.querySelector(".appearance-options"))'), 'appearance picker');
  try {
    if (win.isVisible()) {
      win.focus(); contents.focus();
      await until(() => contents.isFocused(), 'desktop window focus');
    }
    contents.debugger.attach();
    try {
      await contents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
      await contents.executeJavaScript('document.querySelector(".appearance-options input[value=system]").focus()');
      for (const type of ['keyDown', 'keyUp']) {
        await contents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
      }
    } finally { contents.debugger.detach(); }
    await until(() => contents.executeJavaScript(`(() => {
      const input = document.querySelector('.appearance-options input[value=light]');
      return input.checked && input.matches(':focus-visible') && getComputedStyle(input.parentElement).outlineStyle === 'solid';
    })()`), 'keyboard selection and visible focus');
    await until(() => nativeTheme.themeSource === 'light', 'keyboard appearance saved');
    for (const mode of ['dark', 'light', 'system']) {
      await contents.executeJavaScript(`document.querySelector('input[name="appearance"][value="${mode}"]').click()`);
      await until(() => nativeTheme.themeSource === mode, `native ${mode} appearance`);
      assert.equal(await readAppearance(userData), mode);
      const scheme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
      if (mode !== 'system') assert.equal(scheme, mode);
      await until(async () => await background() === colors[scheme], `${scheme} shell colors`);
      await until(() => contents.executeJavaScript(`(() => {
        const icons = [...document.querySelectorAll('#settings-providers .provider-icon')];
        return icons.length === 4 && icons.every(icon => icon.complete && icon.naturalWidth > 0);
      })()`), `provider icons loaded in ${mode} mode`);
      if (mode !== 'system') await capture(`providers-${mode}.png`);
    }

    // Exercise live media changes in System without changing the host's appearance.
    contents.debugger.attach();
    try {
      for (const value of ['dark', 'light']) {
        await contents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
        await until(async () => await background() === colors[value], `system follows ${value}`);
        assert.equal(await contents.executeJavaScript('document.querySelector(".appearance-options :checked").value'), 'system');
      }
    } finally {
      contents.debugger.detach();
    }
  } finally {
    await dispatch('appearance', { mode: initialMode });
    await dispatch('screen', { screen: 'home' });
  }
}

export async function runSmoke({ win, hiddenCheck, shellContents, shellView, archive, dispatch, state, current, authView, historyView, developmentRoot, refresh }) {
  const results = [];
  if (hiddenCheck) {
    assert.ok(!win.isVisible() && !win.isFocused());
    if (process.platform !== 'linux') assert.equal(win.isFocusable(), false);
  }
  shellContents.setBackgroundThrottling(false);
  const evaluate = script => shellContents.executeJavaScript(script);
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  function providerOnscreen() {
    return evaluate('Boolean(document.querySelector("webview[data-mounted]")?.checkVisibility({visibilityProperty:true,opacityProperty:true}))');
  }
  async function checkBounds() {
    await until(() => evaluate(`(() => {
      const guest = document.querySelector('webview[data-mounted]');
      const slot = document.querySelector('.inline-result[data-live], #live-region[data-guest-target]');
      if (!guest || !slot) return false;
      if (guest.dataset.mounted === 'inline') return !!slot.querySelector('.widget-content')?.checkVisibility() && !guest.checkVisibility({opacityProperty:true});
      if (!guest.checkVisibility({visibilityProperty:true,opacityProperty:true})) return false;
      const a = guest.getBoundingClientRect(), b = slot.getBoundingClientRect();
      return a.width > 0 && a.height > 0 && ['top','left','width','height'].every(k=>Math.abs(a[k]-b[k]) < 1);
    })()`), 'embedded guest aligned with its message');
  }
  const output = path.join(developmentRoot, 'tooling', 'verification');
  await mkdir(output, { recursive: true });
  async function capture(name) {
    try {
      await writeFile(path.join(output, name), (await shellContents.capturePage()).toPNG());
    } catch (error) {
      // The window can be occluded when the native test views change focus.
      if (error.message !== 'UnknownVizError') throw error;
    }
  }
  const shellErrors = [];
  shellContents.on('console-message', (_event, ...args) => {
    // Electron 45 provides a details object; older releases use positional args.
    const level = args[0]?.level ?? args[0];
    const message = args[0]?.message ?? args[1];
    if (level === 'error' || level === 3) shellErrors.push(message);
  });
  const shell = evaluate;
  const readProgress=()=>shell(`(${composerProgress.toString()})()`);
  const visibleSetup = action => shell(`Boolean(document.querySelector('[data-action="${action}"]:not([hidden])')?.getClientRects().length)`);
  const setupClick = async action => {
    await until(() => visibleSetup(action), action);
    await click(`[data-action="${action}"]:not([hidden])`);
  };
  const connected = id => state().setup.confirmed.includes(id);
  const confirmProvider = async provider => {
    const signIn = `[data-action="setup-connect"][data-provider="${provider}"]`;
    await until(() => shell(`Boolean(document.querySelector('${signIn}'))`), 'provider sign-in button');
    await click(signIn);
    await until(() => authView()?.getVisible() && !state().auth.loading, 'sign-in view visible');
    const contents = authView().webContents;
    assert.equal(await contents.executeJavaScript('typeof window.justChat'), 'undefined');
    await contents.executeJavaScript('localStorage.removeItem("fixture.session"); paint()');
    await assert.rejects(dispatch('setup-confirm'), /signing in/);
    if (provider === 'claude') {
      const id = state().auth.id;
      await assert.rejects(dispatch('setup-link', { id, url: 'https://example.org/' }), /Claude email/);
      await dispatch('setup-link', { id, url: 'https://claude.ai/magic-link?fixture=1' });
      await until(() => contents.getURL().includes('magic-link') && !contents.isLoadingMainFrame(), 'Claude setup email link');
    }
    await contents.executeJavaScript('document.querySelector("#fixture-account").click()');
    await setupClick('setup-confirm');
    await until(() => !state().auth && connected(provider), 'account confirmed');
  };
  assert.equal(win.isFullScreen(), false, 'setup uses a regular desktop window');
  const before = state().records.length;
  if (state().screen === 'setup') {
    if (state().setup.step === 'welcome') {
      await until(() => visibleSetup('setup-start'), 'full-window welcome');
      await capture('welcome.png');
      assert.equal(await shell('document.querySelector(".shell-bar").getClientRects().length'), 0);
      await setupClick('setup-start');
      await until(() => state().setup.step === 'connect', 'welcome advanced directly to sign-in');
    }
    if (!state().setup.confirmed.length) {
      await assert.rejects(dispatch('setup-finish'), /at least one/);
      await assert.rejects(dispatch('new', { provider: 'claude' }), /setup/);
      await confirmProvider('claude');
      assert.deepEqual(state().setup.confirmed, ['claude']);
    }
    await setupClick('setup-finish');
    await until(() => state().screen === 'home' && state().setup.step === 'complete', 'finished setup');
    await until(() => shell(`document.querySelectorAll('[data-action="new"][data-provider]').length === ${state().setup.confirmed.length}`), 'connected providers on home');
  }

  await dispatch('screen', { screen: 'privacy' });
  await until(() => shell('Boolean(document.querySelector(".privacy-page #settings-providers"))'), 'providers section within Settings');
  assert.equal(await shell('document.querySelectorAll("#settings-providers .setup-row").length'), 4);
  assert.ok(await shell('document.querySelector(".privacy-page .appearance-card") && document.querySelector(".privacy-page .privacy-details")'));
  await capture('providers.png');
  for (const provider of ['claude', 'chatgpt', 'mistral', 'gemini']) {
    if (!connected(provider)) await confirmProvider(provider);
  }
  await click('[data-action="provider-sign-out"][data-provider="chatgpt"]');
  await until(() => !connected('chatgpt'), 'signed out in provider settings');
  assert.equal(state().records.length, before);
  await until(() => shell('document.activeElement.matches(\'[data-action="setup-connect"][data-provider="chatgpt"]\')'), 'sign-out returns focus to the provider row');
  await click('#settings-providers [data-action="setup-connect"][data-provider="chatgpt"]');
  await setupClick('setup-close');
  await until(() => shell('document.activeElement.matches(\'#settings-providers [data-action="setup-connect"][data-provider="chatgpt"]\')'), 'back returns to the provider section');
  assert.equal(state().screen, 'privacy');
  await confirmProvider('chatgpt');
  await until(() => shell('document.activeElement.matches(\'#settings-providers [data-action="provider-sign-out"][data-provider="chatgpt"]\')'), 'successful sign-in returns to the provider section');
  assert.equal(state().screen, 'privacy');
  assert.equal(state().setup.step, 'complete');
  assert.equal(state().records.length, before);
  await dispatch('screen', { screen: 'home' });
  await until(() => shell('document.querySelectorAll("[data-action=new][data-provider]").length === 4'), 'connected providers on Stillpoint home');
  assert.equal(win.isFullScreen(), false, 'finishing setup preserves windowed mode');
  const loaded = new Promise(resolve => shellContents.once('did-finish-load', resolve));
  shellContents.reload(); await loaded;
  await until(() => shell('document.querySelectorAll("[data-action=new][data-provider]").length === 4'), 'home after reload');
  results.push('Setup unlocks chats after one sign-in. Provider settings connect, sign out and reconnect accounts without creating or deleting conversations.');
  await evaluate('Promise.race([new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))), new Promise(resolve => setTimeout(resolve, 400))])');
  await capture('home.png');
  results.push('Desktop home renders with four native-mode provider choices.');
  await checkAppearance(win, shellContents, dispatch, capture);
  results.push('Appearance controls persist all three modes, update native chrome, and follow emulated system scheme changes.');

  for (const provider of ['claude', 'chatgpt', 'mistral', 'gemini']) {
    if (provider === 'claude') {
      await dispatch('new', { provider });
    } else {
      await dispatch('screen', { screen: 'home' });
      const choice = `document.querySelector('[data-action="new"][data-provider="${provider}"]')`;
      await until(() => shell(`Boolean(${choice})`), `${provider} launcher button`);
      await shell(`${choice}.click()`);
    }
    await until(() => state().current?.provider === provider && state().current.verified, `${provider} private-state bridge`);
    const contents = current().contents;
    assert.equal(await contents.executeJavaScript('localStorage.getItem("fixture.session")'), 'signed-in');
    assert.equal(await contents.executeJavaScript('typeof window.require'), 'undefined');
    assert.equal(await contents.executeJavaScript('typeof window.justChat'), 'undefined');
    const marker = `Local-only smoke test ${provider}`;
    assert.equal(await providerOnscreen(), false);
    await contents.executeJavaScript('window.fixtureDelay = 1600');
    const sendText = text => shell(`(() => {
      const input = document.querySelector('#chat-draft');
      input.value = ${JSON.stringify(text)}; input.dispatchEvent(new Event('input'));
      input.form.requestSubmit();
    })()`);
    await sendText(marker);
    assert.equal(await shell('document.querySelector("#chat-draft").value'), '');
    assert.ok(await shell(`[...document.querySelectorAll('.chat-turn.user')].some(turn=>turn.textContent===${JSON.stringify(marker)})`),'submitted prompt remains visible before the provider echo');
    await shell(`(() => { const i = document.querySelector('#chat-draft'); i.value = 'Next draft'; i.dispatchEvent(new Event('input')); })()`);
    await until(async () => {
      const {visible,placed,single,animated,elapsed}=await readProgress();
      return visible && placed && single && animated && /^\d+:\d{2}$/.test(elapsed);
    }, `${provider} shows one animated logo and timer above the composer`);
    await until(async () => {
      const {visible,elapsed}=await readProgress();
      return visible && elapsed!=='0:00';
    }, `${provider} advances the shared timer during the reply`);
    await until(() => state().current?.count === 2 && state().current?.savedAt, `${provider} archive capture`);
    await until(() => shell('!document.querySelector(".chat-thread.writing") && document.querySelector(".answer-body")?.textContent.includes("Select a gesture.")'), 'finished rich answer');
    assert.equal((await readProgress()).visible,false,`${provider} hides the shared indicator when the reply finishes`);
    await contents.executeJavaScript('delete window.fixtureDelay');
    assert.equal(await shell('document.querySelector("#chat-draft").value'), 'Next draft');
    assert.equal(await shell('document.querySelector("#chat-status").textContent'), '');
    assert.equal(await shell('document.querySelector(".answer-body a").href'), 'https://example.com/gestures');
    assert.ok(await shell('Boolean(document.querySelector(".answer-body table") && document.querySelector(".chat-code pre code"))'));
    await until(() => current().panel === 'inline', 'widget mounted inside its message');
    await checkBounds();
    assert.ok(await shell('!document.querySelector(".chat-scroll").hidden && !document.querySelector(".send-chat").disabled && !document.querySelector(".answer-by")'));
    const widget = `document.querySelector('[data-just-chat-result] iframe').contentDocument.querySelector('#gesture')`;
    await until(() => contents.executeJavaScript(`(() => {
      const frame = document.querySelector('[data-just-chat-result] iframe');
      const button = frame?.contentDocument.querySelector('#gesture');
      if (!button) return false;
      const box = frame.getBoundingClientRect(), rect = button.getBoundingClientRect();
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
      if (document.elementFromPoint(box.x + frame.clientLeft + x, box.y + frame.clientTop + y) !== frame
        || frame.contentDocument.elementFromPoint(x, y) !== button) return false;
      button.click();
      return button.textContent === 'Right edge';
    })()`), provider + ' hit-test and activate the inline iframe control');
    if (provider === 'chatgpt') {
      try { await writeFile(path.join(output, 'gesture-guest.png'), (await contents.capturePage()).toPNG()); }
      catch (error) { if (error.message !== 'UnknownVizError') throw error; }
      await capture('unified-chat.png');
    }
    const id = state().current.id;
    await current().pending;
    assert.equal((await archive.get(id)).messages[0].content, marker);
    if (provider === 'claude') {
      const [originalWidth, originalHeight] = win.getSize();
      await click('#session-status');
      await until(async () => !await providerOnscreen(), 'widget under session options');
      await click('#session-status');
      await evaluate('document.querySelector("#chat-draft").focus(); document.dispatchEvent(new KeyboardEvent("keydown", { key: "F6", bubbles: true }))');
      await until(() => evaluate('document.activeElement.id === "history-toggle"'), 'F6 from composer to toolbar');
      if (!hiddenCheck) { win.focus(); contents.focus(); }
      contents.emit('before-input-event', { preventDefault() {} }, {
        type: 'keyDown', key: 'K', meta: process.platform === 'darwin', control: process.platform !== 'darwin',
      });
      await until(() => historyView()?.getVisible() && historyView().webContents.executeJavaScript('document.activeElement.id === "search"'), 'search shortcut from provider');
      const flyout = script => historyView().webContents.executeJavaScript(script);
      assert.equal(await providerOnscreen(), false);

      await flyout('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
      await until(() => !historyView().getVisible(), 'history flyout dismissed');

      await click('#history-toggle');
      await until(() => flyout('document.querySelector("#history").classList.contains("open")'), 'history flyout reopened');
      win.setSize(...win.getMinimumSize());
      await until(() => evaluate(`window.innerWidth <= ${win.getMinimumSize()[0]}`), 'minimum shell width');
      assert.equal(await providerOnscreen(), false);
      assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'));
      await flyout(`const search = document.querySelector('#search'); search.value = 'no fixture matches'; search.dispatchEvent(new Event('input'))`);
      assert.equal(await flyout('document.querySelectorAll(".history-row").length'), 0);
      await flyout(`search.value = 'Local-only smoke'; search.dispatchEvent(new Event('input'))`);
      await flyout('document.querySelector(".history-row").click()');
      await until(() => evaluate('Boolean(document.querySelector(".transcript .transcript-text"))'), 'local transcript');
      assert.equal(await providerOnscreen(), false);
      assert.equal(await evaluate('document.querySelector(".transcript-text").textContent'), marker);
      await capture('archive.png');
      await click('#archive-options');
      await click('[data-action="rename"]');
      await evaluate(`document.querySelector('#rename-input').value = 'Renamed fixture'; document.querySelector('#rename-form').requestSubmit()`);
      await until(() => evaluate('document.querySelector(".transcript-heading h2").textContent === "Renamed fixture"'), 'renamed transcript heading');
      assert.equal((await archive.get(id)).title, 'Renamed fixture');
      await click('[data-action="return"]');
      await checkBounds();
      assert.equal(await contents.executeJavaScript(widget + '.textContent'), 'Right edge');
      assert.equal(current().contents, contents);
      win.setSize(originalWidth, originalHeight);
      await until(() => evaluate(`window.innerWidth === ${originalWidth}`), 'restored shell width');
      await checkBounds();
      results.push('The inline widget keeps its selection across history, window resizing and return to the conversation.');
    }
    await (await import('./provider-ui.js')).checkFileAndDiagram(provider,contents,shellContents,until,current,capture,dispatch);
    if (provider === 'gemini') {
      // Removing Temporary Chat and immediately issuing StreamGenerate in the same tick must be blocked live.
      const raced = await contents.executeJavaScript(`(async () => {
        const label = document.querySelector('#private-label');
        label.remove();
        try {
          await fetch('https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate', {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: 'f.req=' + encodeURIComponent(JSON.stringify([null, JSON.stringify([['raced prompt']])])),
          });
          return 'allowed';
        } catch {
          return 'blocked';
        }
      })()`);
      assert.equal(raced, 'blocked', 'Gemini blocks StreamGenerate immediately after mode-off without a stale window');
    } else {
      await contents.executeJavaScript('document.querySelector("#private-label").remove()');
    }
    await until(() => !state().current.verified, `${provider} re-lock`);
    await shell(`(() => { const draft = document.querySelector('#chat-draft'); draft.value = 'Keep my draft'; draft.dispatchEvent(new Event('input')); })()`);
    assert.ok(await shell('document.querySelector(".send-chat").disabled'));
    await click('#recover-chat');
    await checkBounds();
    assert.ok(await shell("document.querySelector('#live-region').clientWidth>innerWidth*.9 && document.querySelector('.chat-bottom').hidden"),'provider setup uses the available window');
    await click('#close-panel');
    await until(async () => !await providerOnscreen(), 'private recovery view closed');
    assert.equal(await shell('document.querySelector("#chat-draft").value'), 'Keep my draft');
    const prevented = await contents.executeJavaScript(`(() => { const event = new MouseEvent('click', {bubbles:true,cancelable:true}); document.querySelector('[aria-label="Send message"]').dispatchEvent(event); return event.defaultPrevented; })()`);
    assert.equal(prevented, true);
    if (provider === 'claude') {
      await until(() => shellContents.executeJavaScript('!document.querySelector("[data-action=paste-link]").hidden'), 'Claude sign-in action');
      await shellContents.executeJavaScript('document.querySelector("[data-action=paste-link]").click()');
      const submitLink = url => shellContents.executeJavaScript(`document.querySelector("#claude-link").value = ${JSON.stringify(url)}; document.querySelector("#claude-sign-in").requestSubmit()`);
      await until(async () => !await providerOnscreen(), 'provider view is below the email-link dialog');
      assert.ok(await evaluate('document.querySelector("#claude-link-dialog").matches(":modal")'));
      await capture('claude-email-link.png');
      const previousURL = contents.getURL();
      await submitLink('https://example.org/magic-link#fixture');
      await until(() => shellContents.executeJavaScript('Boolean(document.querySelector("#claude-link-error").textContent)'), 'inline sign-in error');
      assert.equal(contents.getURL(), previousURL);
      const link = 'https://claude.ai/magic-link?client=fixture#token%2Bfixture';
      await submitLink(link);
      await until(() => contents.getURL() === link && state().current.verified, 'Claude email link in the original view');
      await until(() => shellContents.executeJavaScript('!document.querySelector("#claude-link-dialog").open && !document.querySelector("#claude-link").value'), 'sign-in field cleared');
      assert.equal(state().current.id, id);
      results.push('Claude sign-in field rejects unrelated links and opens a fixture email link in the original session.');
    }
    await dispatch('resume', { id });
    await until(() => state().current.verified, `${provider} fresh private session`);
    await dispatch('prepare');
    await until(() => state().current.contextReady, `${provider} replay context preparation`);
    await until(() => shell(`document.querySelector('#chat-draft').value.includes(${JSON.stringify(marker)})`), 'saved context in unified draft');
    const pfx = current().prefix;
    await current().contents.executeJavaScript(`(() => {const root = document.querySelector('#messages'); for (const [role,content] of ${JSON.stringify([['user', pfx + 'Continue, please.'], ['assistant', 'Continuing with the saved context.']])}) {const node=document.createElement('div'); node.setAttribute('data-message-author-role',role); node.textContent=content; root.append(node);} })()`);
    await until(() => state().current.count === 4, `${provider} resumed archive merge`);
    await current().pending;
    assert.equal((await archive.get(id)).messages[2].content, 'Continue, please.');
    // Starting another native conversation must create a different local record.
    await current().contents.executeJavaScript("history.pushState({}, '', '/chat/11111111-1111-4111-8111-111111111111')");
    await current().contents.executeJavaScript("document.querySelector('#messages').replaceChildren(); history.pushState({}, '', '/new')");
    await until(() => state().current.id !== id, `${provider} native new-chat boundary`);
    assert.equal((await archive.get(id)).messages.length, 4);
    if (provider !== 'mistral') {
      const secondId = state().current.id;
      const prefix = provider === 'gemini' ? '/app/' : '/chat/';
      await current().contents.executeJavaScript(`history.pushState({}, '', '${prefix}22222222-2222-4222-8222-222222222222')`);
      await until(() => current().nativeKey === '22222222-2222-4222-8222-222222222222', `${provider} tracks native conversation key`);
      await current().contents.executeJavaScript(`location.assign('${prefix}33333333-3333-4333-8333-333333333333')`);
      await until(() => state().current.id !== secondId && current().nativeKey === '33333333-3333-4333-8333-333333333333' && state().current.verified, `${provider} full-page conversation navigation creates a new local record`);
    }
    results.push(`${provider}: isolated renderer, verified private label, transcript capture, re-lock, fresh-session resume, and archive merge passed.`);
  }
  await dispatch('new', { provider: 'chatgpt' });
  await until(() => state().current.verified && state().current.composerReady, 'private editor ready for delayed send');
  const delayed = current().contents;
  await delayed.executeJavaScript('window.fixtureDelay = 14000');
  const enterDraft = text => shell(`(() => {
    const input = document.querySelector('#chat-draft');
    input.value = ${JSON.stringify(text)}; input.dispatchEvent(new Event('input'));
  })()`);
  await enterDraft('Delayed message');
  await click('.send-chat');
  await enterDraft('My next message');
  await until(() => shell('!document.querySelector(".typing-row").hidden'), 'waiting animation before provider echo');
  const pendingClock=(await readProgress()).elapsed;
  await until(async () => (await readProgress()).elapsed!==pendingClock, 'shared timer advances before the provider echo');
  shellContents.debugger.attach('1.3');
  try {
    for (const [preference, animation] of [['reduce', 'none'], ['no-preference', 'reply-hover']]) {
      await shellContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name:'prefers-reduced-motion', value:preference }] });
      await until(() => shell(`getComputedStyle(document.querySelector('.typing-orb')).animationName === ${JSON.stringify(animation)}`), 'circle follows motion preference');
      assert.equal(await shell('getComputedStyle(document.querySelector(".typing-mark ellipse")).animationName'), 'none');
      assert.ok(await shell('Number(document.querySelector(".typing-mark circle").getAttribute("cy")) < Number(document.querySelector(".typing-mark ellipse").getAttribute("cy"))'));
      if (preference === 'no-preference') {
        const motion = await shell(`(() => {
          const effect = document.querySelector('.typing-orb').getAnimations()[0].effect;
          const positions = effect.getKeyframes().map(frame => new DOMMatrix(frame.transform).m42);
          return { travel:Math.max(...positions) - Math.min(...positions), period:effect.getTiming().duration };
        })()`);
        assert.ok(motion.travel >= 8 && motion.period <= 1500, 'waiting motion is visible at chat scale');
      }
    }
  } finally { shellContents.debugger.detach(); }
  await until(() => shell('!document.querySelector("#edit-missing").hidden && document.querySelector(".typing-row").hidden'), 'missing echo can be edited', 16000);
  await until(() => shell('document.querySelector("#edit-missing").hidden && document.querySelector(".chat-turn.user")?.innerText === "Delayed message"'), 'late echo clears the delivery notice');
  assert.equal(await shell('document.querySelector("#chat-draft").value'), 'My next message');
  await delayed.executeJavaScript('window.fixtureDelay = 50');
  await until(() => state().current.messages.at(-1)?.content.includes('Select a gesture.') && !state().current.generating && shell(`(() => {
    const send=document.querySelector('.send-chat'), draft=document.querySelector('#chat-draft');
    if(send.disabled || draft.value!=='My next message' || !document.querySelector('.typing-row').hidden) return false;
    send.click(); return draft.value==='' && document.querySelector('.reply-timer').textContent==='0:00';
  })()`), 'send the preserved draft when the delayed reply finishes');
  await until(() => state().current.count === 4 && state().current.liveKeys[3], 'second send with inline widget present').catch(async error => {
    const c = state().current;
    throw new Error(error.message + ' ' + JSON.stringify({ count:c.count, keys:c.liveKeys, sending:c.sending, generating:c.generating,
      roles:c.messages.map(m=>m.role), submitted:current().submittedText, status:await shell("document.querySelector('#chat-status').textContent") }));
  });
  await shell(`document.querySelectorAll('.inline-result')[1].scrollIntoView({block:'center'})`);
  await until(() => current().panel === 'inline' && current().resultKey === state().current.liveKeys[3], 'second result appears inline on scroll').catch(async error => {
    const slots = await shell(`[...document.querySelectorAll('.inline-result')].map(n=>({ key:n.dataset.key, top:n.getBoundingClientRect().top, height:n.offsetHeight }))`);
    throw new Error(error.message + ' ' + JSON.stringify({ slots, keys:state().current.liveKeys, active:current().resultKey }));
  });
  await shell(`document.querySelector('.inline-result').scrollIntoView({block:'start'})`);
  await shell(`document.querySelector('.inline-result > button').click()`);
  await until(() => current().panel === 'inline' && current().resultKey === state().current.liveKeys[1], 'first result becomes interactive again').catch(async error => {
    const slots = await shell(`[...document.querySelectorAll('.inline-result')].map(n=>({ key:n.dataset.key, top:n.getBoundingClientRect().top, height:n.offsetHeight }))`);
    throw new Error(error.message + ' ' + JSON.stringify({ slots, keys:state().current.liveKeys, active:current().resultKey, panel:current().panel }));
  });
  await delayed.executeJavaScript("document.querySelector('[data-just-chat-result] iframe').style.height = '1400px'; document.querySelector('[data-just-chat-result] iframe').contentDocument.body.style.minHeight='1400px'");
  await until(() => state().current.resultHeight > 1400, 'natural widget height').catch(async error => {
    const rects = await delayed.executeJavaScript(`[...document.querySelectorAll('[data-message-author-role=assistant]')].map(n=>({ height:n.offsetHeight, frame:n.querySelector('iframe')?.offsetHeight, mode:n.dataset.justChatResult }))`);
    throw new Error(error.message + ' ' + JSON.stringify({ rects, height:current().resultHeight, active:current().resultKey, keys:current().liveKeys }));
  });
  await shell("document.querySelector('.chat-scroll').scrollTop = 350");
  await checkBounds();
  await until(() => delayed.executeJavaScript("document.querySelector('[data-just-chat-result]').getBoundingClientRect().top === 0 && window.scrollY === 0"), 'scrolled widget clips above the transcript');
  await checkLiveScroll(delayed, shellContents);
  const scrollPosition = () => shell("document.querySelector('.chat-scroll').scrollTop");
  const initialTop = await scrollPosition();
  const guestViewport = await delayed.executeJavaScript("({ height:innerHeight, y:scrollY, top:document.querySelector('[data-just-chat-result]').getBoundingClientRect().top })");
  // A scroll in the transcript must translate the whole guest with its message.
  // Its viewport and the provider's own scroll position stay fixed.
  await shell("document.querySelector('.chat-scroll').scrollTop += 110");
  await checkBounds();
  assert.equal(await scrollPosition(), initialTop + 110);
  assert.deepEqual(await delayed.executeJavaScript("({ height:innerHeight, y:scrollY, top:document.querySelector('[data-just-chat-result]').getBoundingClientRect().top })"), guestViewport);
  await delayed.executeJavaScript("document.querySelectorAll('.markdown')[1].append(' More streamed text.')");
  await until(() => state().current.messages.at(-1).content.includes('More streamed text.'), 'streamed text after scrolling back');
  assert.equal(await scrollPosition(), initialTop + 110);
  const pointer = await shell(`(() => {
    const card = document.querySelector('.inline-result[data-live] .widget-content'), rect = card.getBoundingClientRect();
    const scroller = document.querySelector('.chat-scroll').getBoundingClientRect();
    const x = Math.round(rect.x + 10), y = Math.round(Math.max(rect.top, scroller.top) + 20);
    return { x,y, hit:document.elementFromPoint(x,y)?.tagName };
  })()`);
  assert.equal(pointer.hit, 'DIV', 'the unified reply receives pointer input');
  shellContents.debugger.attach();
  try {
    await shellContents.debugger.sendCommand('Input.dispatchMouseEvent', { type:'mouseWheel', x:pointer.x, y:pointer.y, deltaX:0, deltaY:84 });
    await until(async () => await scrollPosition() > initialTop + 110, 'wheel over the widget scrolls the transcript');
  } finally { shellContents.debugger.detach(); }
  assert.equal(await delayed.executeJavaScript('scrollY'), 0);
  await delayed.executeJavaScript(`(() => {
    const frame = document.querySelector('[data-just-chat-result] iframe');
    const longPage = frame.contentDocument.createElement('div');
    longPage.style.height = '1650px'; frame.contentDocument.body.append(longPage);
  })()`);
  await until(() => shell(`(() => {
    const local = document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot?.querySelector('[data-embedded-widget]');
    return local?.clientHeight > 1650 && local.scrollHeight <= local.clientHeight + 1;
  })()`), 'the transcript accommodates a long embedded document without a second scrollbar');
  const modeBeforeTest = nativeTheme.themeSource;
  try {
    for (const mode of ['light', 'dark']) {
      await dispatch('appearance', { mode });
      const shellPaper = await shell("getComputedStyle(document.querySelector('.unified-chat')).backgroundColor");
      await until(() => delayed.executeJavaScript(`(() => {
        const root = document.querySelector('[data-just-chat-result]'), doc = root.querySelector('iframe').contentDocument;
        return getComputedStyle(root.querySelector('.markdown')).backgroundColor === ${JSON.stringify(shellPaper)}
          && doc.defaultView.getComputedStyle(doc.body).backgroundColor === ${JSON.stringify(shellPaper)}
          && doc.querySelector('#gesture').dataset.jcPaper === 'selected'
          && doc.defaultView.getComputedStyle(doc.querySelector('#gesture')).color !== doc.defaultView.getComputedStyle(doc.querySelector('#gesture')).backgroundColor;
      })()`), 'inline text and embedded control match ' + mode + ' chat');
    }
  } finally { await dispatch('appearance', { mode:modeBeforeTest }); }
  await shell("document.querySelector('.chat-scroll').scrollTop = document.querySelector('.chat-scroll').scrollHeight");
  await shell("document.querySelectorAll('.inline-result')[1].querySelector('.widget-content')?.shadowRoot?.querySelector('#gesture')?.click()");
  await until(() => current().resultKey === state().current.liveKeys[3] && current().resultHeight > 0, 'latest result ready').catch(async error=>{
    const geometry=await shell(`(()=>{const s=document.querySelector('.chat-scroll');return {top:s.scrollTop,max:s.scrollHeight-s.clientHeight,slots:[...s.querySelectorAll('.inline-result')].map(n=>[n.dataset.key,n.offsetHeight,n.getBoundingClientRect().top])}})()`);
    throw new Error(error.message+' '+JSON.stringify({geometry,key:current().resultKey,keys:state().current.liveKeys}));
  });
  await checkBounds();
  await shell("const timeline = document.querySelector('.chat-scroll'); timeline.scrollTop = timeline.scrollHeight - timeline.clientHeight - 12");
  const readingPosition = await scrollPosition();
  await delayed.executeJavaScript("document.querySelectorAll('.markdown')[1].append(Object.assign(document.createElement('p'), {textContent:'A much longer reply. '.repeat(150)}))");
  await until(() => state().current.messages.at(-1).content.includes('A much longer reply.'), 'last paragraph streamed');
  await checkBounds();
  assert.equal(await scrollPosition(), readingPosition, 'streaming leaves the reader near the end in place');
  await checkInteractiveReply(delayed, shellContents, state);
  await (await import('./widget-check.js')).checkWidgetHandoff(delayed, shellContents, until, path.join(output,'phone-resolution'));
  await delayed.executeJavaScript('window.fixtureAccountChanged = true');
  await enterDraft('Account change test');
  await until(() => shell('!document.querySelector(".send-chat").disabled'), 'composer ready');
  await click('.send-chat');
  await until(() => shell('document.querySelector("#chat-status").textContent.includes("account changed") && !document.querySelector("#edit-missing").hidden'), 'provider resend notice in the chat').catch(async error => {
    const alert = await delayed.executeJavaScript('document.querySelector("#fixture-alert")?.innerText');
    const status = await shell('document.querySelector("#chat-status").textContent');
    throw new Error(error.message + ' ' + JSON.stringify({ alert, status, accountChanged:current().accountChanged, submitted:current().submittedText, roles:state().current.messages.map(m => m.role) }));
  });
  const countBeforeEdit = state().current.count;
  await click('#edit-missing');
  assert.equal(await shell('document.querySelector("#chat-draft").value'), 'Account change test');
  assert.equal(state().current.count, countBeforeEdit);
  results.push('Delayed delivery preserves the next draft and reconciles the late echo. Only the logo circle moves, and reduced motion stops it. Multiple widgets switch inline and clip to the transcript.');
  await dispatch('screen', { screen: 'privacy' });
  await until(() => shellContents.executeJavaScript('Boolean(document.querySelector(".privacy-page"))'), 'privacy screen');
  await capture('privacy.png');
  if (hiddenCheck) assert.ok(!win.isVisible() && !win.isFocused());
  assert.deepEqual(shellErrors, []);
  results.push('No renderer console errors. All provider responses in this smoke test were fixtures; no live requests or user accounts were used.');
  await writeFile(path.join(output, 'desktop-smoke.json'), JSON.stringify({ electron: process.versions.electron, hiddenWindow: hiddenCheck, results, checkedAt: new Date().toISOString(), liveProviderVerification: false }, null, 2));
  // Test records are isolated from the real archive.
  await rm(archive.directory, { recursive: true, force: true });
  await archive.init(); await refresh();
}

async function checkLiveScroll(guest, host) {
  const shell = script => host.executeJavaScript(script);
  const original = await shell("document.querySelector('.chat-scroll').scrollTop");
  await guest.executeJavaScript(`(() => {
    const doc = document.querySelector('[data-just-chat-result] iframe').contentDocument;
    const ns = 'http://www.w3.org/2000/svg', svg = doc.createElementNS(ns,'svg'), rect = doc.createElementNS(ns,'rect');
    svg.id='scroll-marker'; svg.setAttribute('width',100); svg.setAttribute('height',240);
    svg.style.cssText='display:block;margin-top:760px'; rect.setAttribute('width',100); rect.setAttribute('height',240);
    svg.append(rect); doc.body.append(svg);
  })()`);
  const root = "document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot";
  const marker = root + "?.querySelector('#scroll-marker')";
  await until(()=>shell(`Boolean(${marker})`),'local diagram mounted');
  const markerPosition = () => shell(`(() => {
    const rect = ${marker}.getBoundingClientRect();
    return { x:Math.round(rect.left+40), y:Math.round(rect.top+100) };
  })()`);
  const sample = async (point, rgb) => {
    const frame = await host.capturePage();
    const [b,g,r] = frame.crop({ ...point, width:3, height:3 }).toBitmap();
    assert.ok([r,g,b].every((n,i)=>Math.abs(n-rgb[i])<8),
      'local diagram at its actual coordinates: ' + JSON.stringify({ point, expected:rgb, actual:[r,g,b] }));
  };
  host.debugger.attach();
  try {
    for (const [offset, rgb] of [[0,[17,139,102]], [90,[196,78,31]], [-70,[42,102,187]]]) {
      await guest.executeJavaScript(`document.querySelector('[data-just-chat-result] iframe').contentDocument.querySelector('#scroll-marker rect').style.fill='rgb(${rgb.join(',')})'`);
      await until(()=>shell(`getComputedStyle(${marker}.firstElementChild).fill==='rgb(${rgb.join(', ')})'`),'diagram redraw arrived');
      await shell(`(() => {
        const scroll=document.querySelector('.chat-scroll'), rect=${marker}.getBoundingClientRect();
        scroll.scrollTop += rect.top+100-scroll.getBoundingClientRect().top-200+${offset};
      })()`);
      await shell('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
      const point=await markerPosition();
      await sample(point,rgb);
      const wheelStart = await shell("document.querySelector('.chat-scroll').scrollTop");
      await host.debugger.sendCommand('Input.dispatchMouseEvent', { type:'mouseWheel', ...point, deltaX:0, deltaY:offset > 0 ? -30 : 30 });
      await until(async () => await shell("document.querySelector('.chat-scroll').scrollTop") !== wheelStart, 'wheel passes from diagram to transcript');
      await sample(await markerPosition(),rgb);
      await new Promise(resolve=>setTimeout(resolve,220));
      await sample(await markerPosition(),rgb);
      assert.equal(await guest.executeJavaScript('scrollY'),0);
    }
  } finally {
    host.debugger.detach();
    await shell(`document.querySelector('.chat-scroll').scrollTop = ${original}`);
  }
}

async function checkInteractiveReply(guest, shellContents, state) {
  const shell = script => shellContents.executeJavaScript(script);
  await guest.executeJavaScript(`(() => {
    const section = document.createElement('section');
    section.innerHTML = '<div id="choices"><button aria-pressed="true" style="background:white">Home</button><button aria-pressed="false" style="background:#111">Lock</button><button disabled>Unavailable</button><button aria-pressed="false" style="background:orange">App</button></div><div id="visual-choices"><button class="primary">Left</button><button class="secondary">Right</button></div><h3>Quick reference</h3><table><tr><th>Gesture</th><th>Result</th></tr><tr><td>Bottom edge</td><td>App grid</td></tr></table><p>End of reference.</p>';
    section.querySelector('#choices').onclick = e => {
      for (const b of e.currentTarget.querySelectorAll('[aria-pressed]')) b.setAttribute('aria-pressed', String(b === e.target));
    };
    section.querySelector('#visual-choices').onclick = e => {
      for (const b of e.currentTarget.children) b.className = b === e.target ? 'primary' : 'secondary';
    };
    document.querySelector('[data-just-chat-result]').append(section);
  })()`);
  const states = selector => guest.executeJavaScript(`[...document.querySelector(${JSON.stringify(selector)}).children].map(b => b.dataset.jcPaper)`);
  await until(async () => (await states('#choices')).join() === 'selected,control,disabled,control', 'selected, available and disabled controls');
  const colors = () => guest.executeJavaScript("Array.from(document.querySelector('#choices').children,b=>getComputedStyle(b).backgroundColor)");
  const initial = await colors();
  assert.equal(initial[1], initial[3], 'all available choices share one fill');
  assert.equal(new Set(initial).size, 3);
  await guest.executeJavaScript("document.querySelector('#choices button:nth-child(2)').click()");
  await until(async () => (await states('#choices')).join() === 'control,selected,disabled,control', 'the highlight follows the selection');
  assert.deepEqual(await colors(), [initial[1],initial[0],initial[2],initial[1]]);
  await guest.executeJavaScript("document.querySelector('#visual-choices button:last-child').click()");
  await until(async () => (await states('#visual-choices')).join() === 'control,selected', 'CSS-only selection follows a transferred style');
  await guest.executeJavaScript("document.querySelector('#visual-choices button').click()");
  await until(async () => (await states('#visual-choices')).join() === 'selected,control', 'CSS-only choice switches back');
  await until(() => shell("document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot?.querySelector('section table')?.textContent.includes('App grid')"), 'read-only reference table rendered in the transcript');
  const version = state().current.panelVersion;
  await shell("window.referenceTable = document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot?.querySelector('section table'); window.referenceTable.scrollIntoView({ block:'center' })");
  for (const offset of [-24, 16, -12, 20]) {
    await shell(`document.querySelector('.chat-scroll').scrollBy(0,${offset})`);
    const label = await shell(`(() => {
      const cell = window.referenceTable.querySelector('td'), range = document.createRange();
      range.selectNodeContents(cell);
      const rect = range.getBoundingClientRect();
      if (cell.isConnected && cell.contains(cell.getRootNode().elementFromPoint(rect.left+2,rect.top+2))) {
        return { x:Math.floor(rect.x), y:Math.floor(rect.y), width:Math.ceil(rect.width), height:Math.ceil(rect.height) };
      }
    })()`);
    assert.ok(label, 'the same table stays visible while scrolling in either direction');
    // Sample a presented frame. Offscreen Chromium can deliver the previous
    // compositor frame immediately after a JavaScript scroll.
    await shell('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    const shot = await shellContents.capturePage();
    const pixels = shot.crop(label).toBitmap();
    let brightest = 0, darkest = 255;
    for (let i = 0; i < pixels.length; i += 4) {
      brightest = Math.max(brightest, pixels[i+1]); darkest = Math.min(darkest, pixels[i+1]);
    }
    if (brightest-darkest <= 60) {
      await writeFile(path.join(app.getPath('temp'), 'justchat-reference-frame.png'), shot.toPNG());
      throw new Error('Missing painted table cell ' + JSON.stringify({ label, size:shot.getSize(), brightest, darkest, offset }));
    }
  }
  assert.equal(state().current.panelVersion, version);
  await guest.executeJavaScript("document.querySelector('[data-just-chat-result] section table td').textContent = 'Top edge'");
  await until(() => shell("document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot?.querySelector('section table')?.textContent.includes('Top edge')"), 'reference table updates from the provider');
  await guest.executeJavaScript("document.querySelector('[data-just-chat-result] section table th').append(document.createElement('button'))");
  await until(() => shell("!!document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot?.querySelector('section table th button')"), 'a table gaining controls returns to the live document');
  await guest.executeJavaScript(`(() => {
    const root = document.querySelector('[data-just-chat-result]');
    root.querySelector('#choices').parentElement.remove();
    const doc = root.querySelector('iframe').contentDocument;
    const table = doc.createElement('div'); table.setAttribute('role','table');
    table.innerHTML = '<div role="row"><div role="columnheader">Gesture</div></div><div role="row"><div role="cell">Left edge swipe</div></div>';
    doc.body.append(table);
  })()`);
  await until(() => shell("document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot?.querySelector('[role=cell]')?.textContent === 'Left edge swipe'"), 'an embedded reference table follows the same scrolling path');
}

export async function runLiveCheck({ win, dispatch, current, state, developmentRoot }) {
  const output = path.join(developmentRoot, 'tooling', 'verification');
  await mkdir(output, { recursive: true });
  const results = [];
  for (const provider of ['claude', 'chatgpt', 'mistral', 'gemini']) {
    await dispatch('new', { provider });
    const contents = current().contents;
    // Wait for sign-in controls or the app shell, without entering any prompt.
    await until(() => contents.executeJavaScript('Boolean(document.querySelector("button, input, [role=textbox]"))').catch(() => false), `${provider} page controls`, 12000).catch(() => {});
    await contents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))').catch(() => {});
    const page = await contents.executeJavaScript('({ title: document.title, url: location.href, hasPassword: Boolean(document.querySelector("input[type=password]")), hasComposer: Boolean(document.querySelector("[contenteditable=true], #prompt-textarea")), visibleText: document.body.innerText.slice(0, 1400) })').catch(error => ({ error: error.message }));
    results.push({ provider, ...page, privateIndicatorDetected: state().current.verified, error: state().error || null });
    try { await writeFile(path.join(output, `${provider}-signed-out.png`), (await contents.capturePage()).toPNG()); }
    catch (error) { results.at(-1).captureError = error.message; }
  }
  await writeFile(path.join(output, 'live-signed-out.json'), JSON.stringify({ results, checkedAt: new Date().toISOString(), messagesSent: 0, signedInVerification: false }, null, 2));
}
