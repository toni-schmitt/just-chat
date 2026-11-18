import assert from 'node:assert/strict';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { app, nativeTheme } from 'electron';
import { readAppearance } from '../desktop/appearance.js';

export function fixture(provider, signingIn = false) {
  if (signingIn) return `<!doctype html><html><head><title>Provider sign-in fixture</title></head><body>
    <button id="fixture-account"></button><script>
    const account = document.querySelector('#fixture-account');
    function paint() {
      const signedIn = localStorage.getItem('fixture.session') === 'signed-in';
      account.textContent = signedIn ? 'Log out' : 'Log in';
    }
    account.onclick = () => {localStorage.setItem('fixture.session', 'signed-in'); paint()};
    paint();
    </script></body></html>`;
  const privateLabel = provider === 'claude' ? 'Incognito chat' : 'Temporary Chat';
  const content = provider === 'chatgpt' ? '<textarea id="prompt-textarea"></textarea>' : '<div contenteditable="true" role="textbox"></div>';
  return `<!doctype html><html><head><title>Provider fixture — not a live account</title></head><body><header><span id="private-label">${privateLabel}</span></header><main><div id="messages"></div>${content}<button aria-label="Send message">Send</button></main></body></html>`;
}

async function until(check, label, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 80));
  }
  throw new Error(`Timed out: ${label}`);
}

async function checkAppearance(win, dispatch) {
  const contents = win.webContents;
  const initialMode = nativeTheme.themeSource;
  const userData = app.getPath('userData');
  assert.equal(initialMode, await readAppearance(userData));
  const background = () => contents.executeJavaScript('getComputedStyle(document.body).backgroundColor');
  const colors = { dark: 'rgb(28, 30, 34)', light: 'rgb(250, 249, 246)' };
  assert.equal(await background(), colors[nativeTheme.shouldUseDarkColors ? 'dark' : 'light']);
  await dispatch('screen', { screen: 'privacy' });
  await until(() => contents.executeJavaScript('Boolean(document.querySelector(".appearance-options"))'), 'appearance picker');
  try {
    win.focus();
    contents.focus();
    await until(() => contents.isFocused() && !win.isFullScreen(), 'focus returned to the desktop window');
    await contents.executeJavaScript('document.querySelector(".appearance-options input[value=system]").focus()');
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Right' });
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Right' });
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

export async function runSmoke({ win, archive, dispatch, state, current, authView, developmentRoot, refresh }) {
  const results = [];
  const evaluate = script => win.webContents.executeJavaScript(script);
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  async function checkBounds() {
    await until(async () => {
      const rect = await evaluate(`(() => {
        const { left, top, right, bottom } = document.querySelector('#workspace').getBoundingClientRect();
        return [left, top, right, bottom].map(Math.round);
      })()`);
      const { x, y, width, height } = current().view.getBounds();
      return current().view.getVisible() && x === rect[0] && y === rect[1] && x + width === rect[2] && y + height === rect[3];
    }, 'native chat aligned with the shell workspace');
  }
  const output = path.join(developmentRoot, 'tooling', 'verification');
  await mkdir(output, { recursive: true });
  const shellErrors = [];
  win.webContents.on('console-message', (_event, ...args) => {
    // Electron 45 provides a details object; older releases use positional args.
    const level = args[0]?.level ?? args[0];
    const message = args[0]?.message ?? args[1];
    if (level === 'error' || level === 3) shellErrors.push(message);
  });
  const shell = evaluate;
  const visibleSetup = action => shell(`Boolean(document.querySelector('[data-action="${action}"]')?.getClientRects().length)`);
  const setupClick = async action => {
    await until(() => visibleSetup(action), action);
    await click(`[data-action="${action}"]`);
  };
  // Smoke profiles can survive multiple runs. Re-enter setup on an existing profile.
  if (state().setup.step === 'complete') await dispatch('setup-manage');
  assert.equal(win.isFullScreen(), false, 'setup uses a regular desktop window');
  if (state().setup.step === 'welcome') {
    await until(() => visibleSetup('setup-choose'), 'full-window welcome');
    await writeFile(path.join(output, 'welcome.png'), (await win.webContents.capturePage()).toPNG());
    assert.equal(await shell('document.querySelector(".shell-bar").getClientRects().length'), 0);
    await setupClick('setup-choose');
    await until(() => state().setup.step === 'choose', 'welcome advanced to provider selection');
  } else if (state().setup.step !== 'choose') {
    await dispatch('setup-choose');
  }
  await until(() => visibleSetup('setup-select'), 'select multiple providers');
  await dispatch('setup-select', { providers: ['claude'] });
  await dispatch('setup-choose');
  await dispatch('setup-select', { providers: ['chatgpt','mistral'] });
  await dispatch('setup-choose');
  await until(() => visibleSetup('setup-select'), 'choose providers again');
  // Exercise the actual multi-select controls.
  await shell(`for (const option of document.querySelectorAll('input[type=checkbox]')) if (!option.checked) option.click()`);
  await setupClick('setup-select');
  await until(() => state().setup.step === 'connect', 'connection checklist');
  assert.equal(state().setup.selected.length, 3);
  assert.equal(state().setup.confirmed.includes('claude'), false);
  await assert.rejects(dispatch('setup-finish'), /Finish signing in/);
  await assert.rejects(dispatch('new',{provider:'claude'}), /setup/);
  const before = state().records.length;
  for (const provider of state().setup.selected) {
    await until(() => shell(`Boolean(document.querySelector('[data-action="setup-connect"][data-provider="${provider}"]'))`), 'provider checklist');
    await click(`[data-action="setup-connect"][data-provider="${provider}"]`);
    await until(() => authView()?.getVisible() && !state().auth.loading, 'sign-in view visible');
    const contents = authView().webContents;
    assert.equal(await contents.executeJavaScript('typeof window.justChat'), 'undefined');
    await contents.executeJavaScript('localStorage.removeItem("fixture.session"); paint()');
    await assert.rejects(dispatch('setup-confirm'), /signing in/);
    if (provider === 'claude') {
      const id = state().auth.id;
      await assert.rejects(dispatch('setup-link',{id,url:'https://example.org/'}), /Claude email/);
      await dispatch('setup-link',{id,url:'https://claude.ai/magic-link?fixture=1'});
      await until(() => contents.getURL().includes('magic-link') && !contents.isLoadingMainFrame(), 'Claude setup email link');
    }
    await contents.executeJavaScript('document.querySelector("#fixture-account").click()');
    await setupClick('setup-confirm');
    await until(() => !state().auth && state().setup.confirmed.includes(provider), 'account confirmed');
    assert.equal(state().records.length, before);
  }
  await setupClick('setup-finish');
  await until(() => state().screen === 'home' && state().setup.step === 'complete', 'finished setup');
  await until(() => shell('document.querySelectorAll("[data-action=new][data-provider]").length === 3'), 'selected providers on Stillpoint home');
  assert.equal(win.isFullScreen(), false, 'finishing setup preserves windowed mode');
  const loaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve));
  win.webContents.reload(); await loaded;
  await until(() => shell('document.querySelectorAll("[data-action=new][data-provider]").length === 3'), 'home after reload');
  results.push('Full-window setup selects providers, opens isolated sign-in pages, rejects signed-out fixtures and unlocks chats after every chosen provider is confirmed.');
  await win.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const image = await win.webContents.capturePage();
  await writeFile(path.join(output, 'home.png'), image.toPNG());
  results.push('Desktop home renders with three native-mode provider choices.');
  await checkAppearance(win, dispatch);
  results.push('Appearance controls persist all three modes, update native chrome, and follow emulated system scheme changes.');

  for (const provider of ['claude', 'chatgpt', 'mistral']) {
    if (provider === 'claude') {
      await dispatch('new', { provider });
    } else {
      await dispatch('screen', { screen: 'home' });
      const choice = `document.querySelector('[data-action="new"][data-provider="${provider}"]')`;
      await until(() => shell(`Boolean(${choice})`), `${provider} launcher button`);
      await shell(`${choice}.click()`);
    }
    await until(() => state().current?.provider === provider && state().current.verified, `${provider} private-state bridge`);
    const contents = current().view.webContents;
    assert.equal(await contents.executeJavaScript('localStorage.getItem("fixture.session")'), 'signed-in');
    assert.equal(await contents.executeJavaScript('typeof window.require'), 'undefined');
    assert.equal(await contents.executeJavaScript('typeof window.justChat'), 'undefined');
    const marker = `Local-only smoke test ${provider}`;
    await contents.executeJavaScript(`document.querySelector('#messages').innerHTML = '<div data-message-author-role="user">${marker}</div><div data-message-author-role="assistant">A locally archived answer.</div>'`);
    await until(() => state().current?.count === 2 && state().current?.savedAt, `${provider} archive capture`);
    const id = state().current.id;
    await current().pending;
    assert.equal((await archive.get(id)).messages[0].content, marker);
    if (provider === 'claude') {
      await checkBounds();
      const [originalWidth, originalHeight] = win.getSize();
      const full = current().view.getBounds();
      assert.equal(full.x, 0);
      assert.equal(full.width, win.getContentSize()[0]);
      assert.ok(full.y <= 64);
      assert.equal(full.y + full.height, win.getContentSize()[1]);
      await click('#session-status');
      await checkBounds();
      assert.ok(current().view.getBounds().y > full.y);
      await click('#session-status');
      win.focus();
      contents.focus();
      function press(target, keyCode, modifiers = []) {
        target.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
        target.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
      }
      press(contents, 'F6');
      await until(() => evaluate('document.activeElement.id === "history-toggle"'), 'F6 from provider to shell');
      press(win.webContents, 'F6');
      await until(() => contents.isFocused(), 'F6 from shell to provider');
      press(contents, 'K', [process.platform === 'darwin' ? 'meta' : 'control']);
      await until(() => evaluate('document.activeElement.id === "search"'), 'search shortcut from provider');
      await checkBounds();
      assert.ok(current().view.getBounds().x > 0);
      win.setSize(...win.getMinimumSize());
      await until(() => evaluate(`window.innerWidth <= ${win.getMinimumSize()[0]}`), 'minimum shell width');
      await checkBounds();
      assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'));
      await evaluate(`const search = document.querySelector('#search'); search.value = 'no fixture matches'; search.dispatchEvent(new Event('input'))`);
      assert.equal(await evaluate('document.querySelectorAll(".history-row").length'), 0);
      await evaluate(`search.value = 'Local-only smoke'; search.dispatchEvent(new Event('input'))`);
      await click('.history-row');
      await until(() => evaluate('Boolean(document.querySelector(".transcript-text"))'), 'local transcript');
      assert.equal(current().view.getVisible(), false);
      assert.equal(await evaluate('document.querySelector(".transcript-text").textContent'), marker);
      await writeFile(path.join(output, 'archive.png'), (await win.webContents.capturePage()).toPNG());
      await click('#archive-options');
      await click('[data-action="rename"]');
      await evaluate(`document.querySelector('#rename-input').value = 'Renamed fixture'; document.querySelector('#rename-form').requestSubmit()`);
      await until(() => evaluate('document.querySelector(".transcript-heading h2").textContent === "Renamed fixture"'), 'renamed transcript heading');
      assert.equal((await archive.get(id)).title, 'Renamed fixture');
      await click('[data-action="return"]');
      await checkBounds();
      assert.equal(current().view.webContents, contents);
      await click('#history-toggle');
      win.setSize(originalWidth, originalHeight);
      await until(() => evaluate(`window.innerWidth === ${full.width}`), 'restored shell width');
      await checkBounds();
      results.push('Native chat fills the workspace through history, controls, resize, archive rename and return to the same session.');
    }
    await contents.executeJavaScript('document.querySelector("#private-label").remove()');
    await until(() => !state().current.verified, `${provider} re-lock`);
    const prevented = await contents.executeJavaScript(`(() => { const event = new MouseEvent('click', {bubbles:true,cancelable:true}); document.querySelector('[aria-label="Send message"]').dispatchEvent(event); return event.defaultPrevented; })()`);
    assert.equal(prevented, true);
    if (provider === 'claude') {
      await until(() => win.webContents.executeJavaScript('!document.querySelector("[data-action=paste-link]").hidden'), 'Claude sign-in action');
      await win.webContents.executeJavaScript('document.querySelector("[data-action=paste-link]").click()');
      const submitLink = url => win.webContents.executeJavaScript(`document.querySelector("#claude-link").value = ${JSON.stringify(url)}; document.querySelector("#claude-sign-in").requestSubmit()`);
      await checkBounds();
      assert.ok(await evaluate("document.querySelector('#claude-link').getBoundingClientRect().bottom <= document.querySelector('#workspace').getBoundingClientRect().top"));
      const previousURL = contents.getURL();
      await submitLink('https://example.org/magic-link#fixture');
      await until(() => win.webContents.executeJavaScript('Boolean(document.querySelector("#claude-link-error").textContent)'), 'inline sign-in error');
      assert.equal(contents.getURL(), previousURL);
      const link = 'https://claude.ai/magic-link?client=fixture#token%2Bfixture';
      await submitLink(link);
      await until(() => contents.getURL() === link && state().current.verified, 'Claude email link in the original view');
      await until(() => win.webContents.executeJavaScript('document.querySelector("#claude-sign-in").hidden && !document.querySelector("#claude-link").value'), 'sign-in field cleared');
      assert.equal(state().current.id, id);
      results.push('Claude sign-in field rejects unrelated links and opens a fixture email link in the original session.');
    }
    await dispatch('resume', { id });
    await until(() => state().current.verified, `${provider} fresh private session`);
    await dispatch('prepare');
    await until(() => state().current.contextReady, `${provider} replay context preparation`);
    const filled = await current().view.webContents.executeJavaScript(`document.querySelector('textarea')?.value || document.querySelector('[contenteditable]').innerText`);
    assert.match(filled, new RegExp(marker));
    const pfx = current().prefix;
    await current().view.webContents.executeJavaScript(`(() => {const root = document.querySelector('#messages'); for (const [role,content] of ${JSON.stringify([['user', pfx + 'Continue, please.'], ['assistant', 'Continuing with the saved context.']])}) {const node=document.createElement('div'); node.setAttribute('data-message-author-role',role); node.textContent=content; root.append(node);} })()`);
    await until(() => state().current.count === 4, `${provider} resumed archive merge`);
    await current().pending;
    assert.equal((await archive.get(id)).messages[2].content, 'Continue, please.');
    // Starting another native conversation must create a different local record.
    await current().view.webContents.executeJavaScript("history.pushState({}, '', '/chat/11111111-1111-4111-8111-111111111111')");
    await current().view.webContents.executeJavaScript("document.querySelector('#messages').replaceChildren(); history.pushState({}, '', '/new')");
    await until(() => state().current.id !== id, `${provider} native new-chat boundary`);
    assert.equal((await archive.get(id)).messages.length, 4);
    results.push(`${provider}: isolated renderer, verified private label, transcript capture, re-lock, fresh-session resume, and archive merge passed.`);
  }
  await dispatch('screen', { screen: 'privacy' });
  await until(() => win.webContents.executeJavaScript('Boolean(document.querySelector(".privacy-page"))'), 'privacy screen');
  await win.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  await writeFile(path.join(output, 'privacy.png'), (await win.webContents.capturePage()).toPNG());
  assert.deepEqual(shellErrors, []);
  results.push('No renderer console errors. All provider responses in this smoke test were fixtures; no live requests or user accounts were used.');
  await writeFile(path.join(output, 'desktop-smoke.json'), JSON.stringify({ electron: process.versions.electron, results, checkedAt: new Date().toISOString(), liveProviderVerification: false }, null, 2));
  // Test records are isolated from the real archive.
  await rm(archive.directory, { recursive: true, force: true });
  await archive.init(); await refresh();
}

export async function runLiveCheck({ win, dispatch, current, state, developmentRoot }) {
  const output = path.join(developmentRoot, 'tooling', 'verification');
  await mkdir(output, { recursive: true });
  const results = [];
  for (const provider of ['claude', 'chatgpt', 'mistral']) {
    await dispatch('new', { provider });
    const contents = current().view.webContents;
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
