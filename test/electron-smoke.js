import assert from 'node:assert/strict';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';

export function fixture(provider) {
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

export async function runSmoke({ win, archive, dispatch, state, current, developmentRoot, refresh }) {
  const results = [];
  const output = path.join(developmentRoot, 'tooling', 'verification');
  await mkdir(output, { recursive: true });
  const shellErrors = [];
  win.webContents.on('console-message', (_event, ...args) => {
    // Electron 45 provides a details object; older releases use positional args.
    const level = args[0]?.level ?? args[0];
    const message = args[0]?.message ?? args[1];
    if (level === 'error' || level === 3) shellErrors.push(message);
  });
  await until(() => win.webContents.executeJavaScript('document.querySelectorAll("[data-action=new][data-provider]").length === 3'), 'home provider choices');
  await win.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const image = await win.webContents.capturePage();
  await writeFile(path.join(output, 'home.png'), image.toPNG());
  results.push('Desktop home renders with three native-mode provider choices.');

  for (const provider of ['claude', 'chatgpt', 'mistral']) {
    await dispatch('new', { provider });
    await until(() => state().current?.verified, `${provider} private-state bridge`);
    const contents = current().view.webContents;
    assert.equal(await contents.executeJavaScript('typeof window.require'), 'undefined');
    assert.equal(await contents.executeJavaScript('typeof window.justChat'), 'undefined');
    const marker = `Local-only smoke test ${provider}`;
    await contents.executeJavaScript(`document.querySelector('#messages').innerHTML = '<div data-message-author-role="user">${marker}</div><div data-message-author-role="assistant">A locally archived answer.</div>'`);
    await until(() => state().current?.count === 2 && state().current?.savedAt, `${provider} archive capture`);
    const id = state().current.id;
    await current().pending;
    assert.equal((await archive.get(id)).messages[0].content, marker);
    await contents.executeJavaScript('document.querySelector("#private-label").remove()');
    await until(() => !state().current.verified, `${provider} re-lock`);
    const prevented = await contents.executeJavaScript(`(() => { const event = new MouseEvent('click', {bubbles:true,cancelable:true}); document.querySelector('[aria-label="Send message"]').dispatchEvent(event); return event.defaultPrevented; })()`);
    assert.equal(prevented, true);
    if (provider === 'claude') {
      await until(() => win.webContents.executeJavaScript('Boolean(document.querySelector("[data-action=paste-link]"))'), 'Claude sign-in action');
      await win.webContents.executeJavaScript('document.querySelector("[data-action=paste-link]").click()');
      const submitLink = url => win.webContents.executeJavaScript(`document.querySelector("#claude-link").value = ${JSON.stringify(url)}; document.querySelector("#claude-sign-in").requestSubmit()`);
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
