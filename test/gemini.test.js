import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { createAdapter } from '../desktop/dom-adapter.js';
import { PROVIDERS, providerFor, isProviderURL, isAuthURL } from '../desktop/providers.js';
import { requestDecision } from '../desktop/network-policy.js';
import { isWidgetDocument } from '../desktop/widget-frames.js';
import { hasAccountControl } from '../desktop/setup.js';

function geminiPage(html, pathname = '/app') {
  const { document, window } = parseHTML(`<html><body>${html}</body></html>`);
  const win = { ...window, location: { pathname, origin: 'https://gemini.google.com' } };
  return { document, window: win, adapter: createAdapter('gemini', document, win) };
}

function formBody(fReq, extra = '&at=fixture-xsrf-token') {
  return [{ bytes: Buffer.from(`f.req=${encodeURIComponent(JSON.stringify(fReq))}${extra}`) }];
}

test('Gemini provider registration, hosts, and Google auth/consent URLs are strict', () => {
  const gemini = providerFor('gemini');
  assert.equal(gemini.name, 'Gemini');
  assert.equal(gemini.privateName, 'Temporary');
  assert.equal(isProviderURL(gemini, 'https://gemini.google.com/app'), true);
  assert.equal(isProviderURL(gemini, 'https://gemini.google.com/u/0/app'), true);
  assert.equal(isProviderURL(gemini, 'http://gemini.google.com/app'), false);
  assert.equal(isProviderURL(gemini, 'https://gemini.google.com.attacker.test/app'), false);
  assert.match(gemini.retention, /two months/i);
  assert.match(gemini.policy, /^https:\/\/support\.google\.com\/gemini\//);

  for (const url of [
    'https://accounts.google.com/v3/signin/identifier',
    'https://accounts.youtube.com/accounts/SetSID',
    'https://consent.google.com/ml?continue=https://gemini.google.com/app',
    'https://gds.google.com/web/chip',
  ]) {
    assert.equal(isAuthURL(url), true, url);
  }
  for (const bad of [
    'https://consent.google.com.evil.test/',
    'https://accounts.youtube.com.evil.test/',
    'http://accounts.google.com/',
    'https://www.google.com/',
  ]) {
    assert.equal(isAuthURL(bad), false, bad);
  }
});

test('Gemini Temporary Chat verifies active native controls and labels and resists spoofing', () => {
  const verifiedCases = [
    '<nav><button data-test-id="temp-chat-button" aria-pressed="true" aria-label="Temporary chat">Temporary chat</button></nav>',
    '<nav><button data-test-id="temp-chat-button" aria-current="page">Temporary chat</button></nav>',
    '<header><button role="switch" aria-checked="true">Temporary chat</button></header>',
    '<header><button aria-label="Turn off temporary chat">Temporary</button></header>',
    '<header><button aria-label="Exit temporary chat">Exit</button></header>',
    '<header><span data-test-id="temporary-chat-label">Temporary chat</span></header>',
    '<main><h1>Temporary chat</h1></main>',
    '<main><temp-chat-banner>Temporary chats don’t appear in Recent Chats or Gemini Apps Activity.</temp-chat-banner></main>',
  ];
  for (const html of verifiedCases) {
    assert.equal(geminiPage(html).adapter.privateState().verified, true, html);
  }

  const spoofedOrInactive = [
    '<nav><button data-test-id="temp-chat-button" aria-label="Temporary chat">Temporary chat</button></nav>',
    '<nav><button data-test-id="temp-chat-button" aria-pressed="false">Temporary chat</button></nav>',
    '<nav><a href="/app">Temporary chat</a></nav>',
    '<header><button>Temporary chat</button></header>',
    '<nav><span role="menuitem">Temporary chat</span></nav>',
    '<div role="menu"><button aria-pressed="true">Temporary chat</button></div>',
    '<header hidden><span>Temporary chat</span></header>',
    '<div role="dialog"><h1>Temporary chat</h1></div>',
    '<user-query><h1>Temporary chat</h1></user-query>',
    '<model-response><h1>Temporary chat</h1></model-response>',
    '<model-response><temp-chat-banner>Temporary chat</temp-chat-banner></model-response>',
    '<div data-test-id="model-response"><header><span>Temporary chat</span></header></div>',
    '<rich-textarea><div contenteditable="true">Temporary chat</div></rich-textarea>',
  ];
  for (const html of spoofedOrInactive) {
    assert.equal(geminiPage(html).adapter.privateState().verified, false, html);
  }

  // Re-locks immediately when toggled off
  const { document, adapter } = geminiPage('<nav><button data-test-id="temp-chat-button" aria-pressed="true">Temporary chat</button></nav>');
  assert.equal(adapter.privateState().verified, true);
  document.querySelector('button').setAttribute('aria-pressed', 'false');
  assert.equal(adapter.privateState().verified, false);
});

test('Gemini enablePrivate clicks visible temporary chat button or expands collapsed nav menu once', () => {
  // Directly visible temporary chat button
  {
    const { document, adapter } = geminiPage('<nav><button data-test-id="temp-chat-button" aria-label="Temporary chat">Temporary chat</button></nav>');
    let clicks = 0;
    document.querySelector('button').onclick = () => clicks++;
    assert.equal(adapter.enablePrivate(), true);
    assert.equal(clicks, 1);
  }

  // Collapsed sidebar menu: first call opens menu and returns false, second call clicks revealed temp chat button
  {
    const { document, adapter } = geminiPage(`
      <header><button id="menu" data-test-id="side-nav-menu-button" aria-expanded="false" aria-label="Main menu">Menu</button></header>
      <nav id="drawer" hidden><button id="temp" data-test-id="temp-chat-button" aria-label="Temporary chat">Temporary chat</button></nav>`);
    let menuClicks = 0, tempClicks = 0;
    const menu = document.querySelector('#menu');
    const drawer = document.querySelector('#drawer');
    const temp = document.querySelector('#temp');
    menu.onclick = () => { menuClicks++; menu.setAttribute('aria-expanded', 'true'); drawer.removeAttribute('hidden'); };
    temp.onclick = () => { tempClicks++; temp.setAttribute('aria-pressed', 'true'); };

    assert.equal(adapter.enablePrivate(), false);
    assert.equal(menuClicks, 1);
    assert.equal(tempClicks, 0);
    assert.equal(adapter.privateState().verified, false);

    assert.equal(adapter.enablePrivate(), true);
    assert.equal(menuClicks, 1);
    assert.equal(tempClicks, 1);
    assert.equal(adapter.privateState().verified, true);
  }
});

test('Gemini RPC network guard blocks unverified sends and non-temporary payloads while allowing read-only RPCs', () => {
  const gemini = PROVIDERS.gemini;
  const streamURL = 'https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate?bl=boq&rt=c';
  const multiAccountStreamURL = 'https://gemini.google.com/u/1/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate?rt=c';
  const batchConfigURL = 'https://gemini.google.com/_/BardChatUi/data/batchexecute?rpcids=ESY5D,MaZiqc&source-path=%2Fapp';
  const batchChatURL = 'https://gemini.google.com/_/BardChatUi/data/batchexecute?rpcids=XqA3Ic&source-path=%2Fapp';

  const validStreamBody = formBody([null, JSON.stringify([['Hello Gemini'], ['en'], ['', '', '']])]);
  const readOnlyBatchBody = formBody([[['ESY5D', '[]', null, 'generic']]]);

  // Read-only GET and boot/config batchexecute work before verification and during sign-in
  assert.equal(requestDecision(gemini, { url: 'https://gemini.google.com/app', method: 'GET' }, false).cancel, false);
  assert.equal(requestDecision(gemini, { url: batchConfigURL, method: 'POST', uploadData: readOnlyBatchBody }, false).cancel, false);
  assert.equal(requestDecision(gemini, { url: batchConfigURL, method: 'POST', uploadData: readOnlyBatchBody }, false, { signingIn: true }).cancel, false);

  // Unverified StreamGenerate (standard and /u/N/) and chat batchexecute are blocked
  assert.equal(requestDecision(gemini, { url: streamURL, method: 'POST', uploadData: validStreamBody }, false).cancel, true);
  assert.equal(requestDecision(gemini, { url: multiAccountStreamURL, method: 'POST', uploadData: validStreamBody }, false).cancel, true);
  assert.equal(requestDecision(gemini, { url: batchChatURL, method: 'POST', uploadData: readOnlyBatchBody }, false).cancel, true);

  // Sign-in views block StreamGenerate and chat batchexecute RPCs
  assert.equal(requestDecision(gemini, { url: streamURL, method: 'POST', uploadData: validStreamBody }, false, { signingIn: true }).cancel, true);
  assert.equal(requestDecision(gemini, { url: batchChatURL, method: 'POST', uploadData: readOnlyBatchBody }, false, { signingIn: true }).cancel, true);

  // Unverified batchexecute carrying prompt payload in URL-encoded double-JSON f.req is blocked
  const disguisedPromptBatch = formBody([[['abc123', JSON.stringify({ prompt: 'leak me' }), null, 'generic']]]);
  assert.equal(requestDecision(gemini, { url: batchConfigURL, method: 'POST', uploadData: disguisedPromptBatch }, false).cancel, true);

  // Verified StreamGenerate with normal positional f.req is permitted
  assert.equal(requestDecision(gemini, { url: streamURL, method: 'POST', uploadData: validStreamBody }, true).cancel, false);

  // Explicit non-temporary / saved-history flags in URL-encoded double-JSON f.req are ALWAYS rejected, even when verified
  for (const savedPayload of [
    [null, JSON.stringify({ is_temporary: false, prompt: 'hi' })],
    [null, JSON.stringify({ temporary_chat: false })],
    [null, JSON.stringify({ temporaryChat: false })],
    [null, JSON.stringify({ save_to_history: true })],
    [null, JSON.stringify({ is_saved: true })],
    [null, JSON.stringify({ history_and_training_disabled: false })],
  ]) {
    const decision = requestDecision(gemini, { url: streamURL, method: 'POST', uploadData: formBody(savedPayload) }, true);
    assert.equal(decision.cancel, true, JSON.stringify(savedPayload));
    assert.match(decision.reason, /saved conversation/i);
  }

  // batchexecute with explicit saved-history flag is also rejected even when verified
  const savedBatch = formBody([[['cOYIDe', JSON.stringify({ save_to_history: true }), null, 'generic']]]);
  assert.equal(requestDecision(gemini, { url: batchConfigURL, method: 'POST', uploadData: savedBatch }, true).cancel, true);
});

test('Gemini adapter extracts clean messages, composer, send/save events, generating state, and widget origins', () => {
  const { document, adapter } = geminiPage(`
    <header><span data-test-id="temporary-chat-label">Temporary chat</span></header>
    <main>
      <div class="conversation-container">
        <user-query>
          <span class="cdk-visually-hidden">You said</span>
          <div class="query-text">Show me Sailfish gestures</div>
          <button aria-label="Edit prompt">Edit</button>
        </user-query>
        <model-response>
          <span class="cdk-visually-hidden">Gemini said</span>
          <model-thoughts>
            <button aria-expanded="false">Show thinking</button>
            <div class="thoughts-content">Hidden thought steps</div>
          </model-thoughts>
          <message-content>
            <div class="markdown markdown-main-panel"><p>Swipe from the left edge to return home.</p></div>
          </message-content>
          <message-actions>
            <button aria-label="Good response">Good</button>
            <button aria-label="Bad response">Bad</button>
            <button aria-label="Share &amp; export">Share</button>
            <button aria-label="Modify response">Modify</button>
            <button aria-label="Listen">Listen</button>
          </message-actions>
        </model-response>
      </div>
      <input-area-v2>
        <rich-textarea><div class="ql-editor" contenteditable="true" role="textbox" aria-label="Enter a prompt here"></div></rich-textarea>
        <button id="send" class="send-button" aria-label="Send message">Send</button>
        <button id="stop" class="send-button stop" aria-label="Stop response" hidden>Stop</button>
      </input-area-v2>
      <button id="save-activity">Turn on Gemini Apps Activity</button>
      <button id="turn-off" aria-label="Turn off temporary chat">Off</button>
    </main>`);

  assert.equal(adapter.composer()?.classList.contains('ql-editor'), true);
  const extracted = adapter.messages();
  assert.deepEqual(extracted.map(({ role, content, hasLiveResult }) => ({ role, content, hasLiveResult })), [
    { role: 'user', content: 'Show me Sailfish gestures', hasLiveResult: undefined },
    { role: 'assistant', content: 'Swipe from the left edge to return home.', hasLiveResult: undefined },
  ]);
  assert.ok(Array.isArray(extracted[1].format));
  assert.equal(adapter.generating(), false);

  // Send vs Stop event classification
  const sendBtn = document.querySelector('#send');
  const stopBtn = document.querySelector('#stop');
  assert.equal(adapter.isSendEvent({ type: 'click', target: sendBtn }), true);
  assert.equal(adapter.isSendEvent({ type: 'click', target: stopBtn }), false);
  assert.equal(adapter.isSendEvent({ type: 'keydown', key: 'Enter', shiftKey: false, isComposing: false, target: adapter.composer() }), true);
  assert.equal(adapter.isSendEvent({ type: 'keydown', key: 'Enter', shiftKey: true, isComposing: false, target: adapter.composer() }), false);

  // Save / disable temporary mode events are blocked
  assert.equal(adapter.isSaveEvent({ target: document.querySelector('#save-activity') }), true);
  assert.equal(adapter.isSaveEvent({ target: document.querySelector('#turn-off') }), true);
  assert.equal(adapter.isSaveEvent({ target: sendBtn }), false);

  // Generating state turns on with visible Stop response button or busy spinner
  stopBtn.removeAttribute('hidden');
  assert.equal(adapter.generating(), true);
  assert.equal(adapter.currentActivity(), 'Thinking');
  stopBtn.setAttribute('hidden', '');
  assert.equal(adapter.generating(), false);

  document.querySelector('model-response').setAttribute('aria-busy', 'true');
  assert.equal(adapter.generating(), true);
  document.querySelector('model-response').removeAttribute('aria-busy');
  assert.equal(adapter.generating(), false);

  // Widget document allowlist for Gemini
  assert.equal(isWidgetDocument('about:srcdoc', 'gemini'), true);
  assert.equal(isWidgetDocument('blob:https://gemini.google.com/preview-1', 'gemini'), true);
  assert.equal(isWidgetDocument('https://abc123.scf.usercontent.goog/preview', 'gemini'), true);
  assert.equal(isWidgetDocument('https://scf.usercontent.goog.attacker.test/preview', 'gemini'), false);
  assert.equal(isWidgetDocument('https://abc123.scf.usercontent.goog/preview', 'chatgpt'), false);
  assert.equal(isWidgetDocument('https://gemini.google.com/app', 'gemini'), false);
});

test('hasAccountControl detects signed-in Google accounts on Gemini and rejects signed-out pages', () => {
  function check(html) {
    const { document } = parseHTML(`<html><body>${html}</body></html>`);
    const prev = globalThis.document;
    globalThis.document = document;
    try { return hasAccountControl(); }
    finally { globalThis.document = prev; }
  }

  assert.equal(check('<a href="https://accounts.google.com/ServiceLogin">Sign in</a>'), false);
  assert.equal(check('<a href="https://accounts.google.com/ServiceLogin">Anmelden</a>'), false);
  assert.equal(check('<a href="https://accounts.google.com/SignOutOptions" aria-label="Google Account: Ada Lovelace (ada@example.com)">A</a>'), true);
  assert.equal(check('<button aria-label="Google-Konto: Ada Lovelace">A</button>'), true);
  assert.equal(check('<button aria-label="Compte Google : Ada Lovelace">A</button>'), true);
  assert.equal(check('<button aria-label="Cuenta de Google: Ada Lovelace">A</button>'), true);
  assert.equal(check('<button>Sign out of all accounts</button>'), true);
  assert.equal(check('<a hidden href="https://accounts.google.com/SignOutOptions" aria-label="Google Account: Hidden">H</a>'), false);
  // Visible Sign in takes precedence over stale controls
  assert.equal(check('<a href="https://accounts.google.com/ServiceLogin">Sign in</a><a href="https://accounts.google.com/SignOutOptions">Account</a>'), false);
});

test('Gemini composerControls reads and switches Angular Material mode picker and Deep Think toggle while filtering promos', async () => {
  const { document, adapter } = geminiPage(`
    <header><span data-test-id="temporary-chat-label">Temporary chat</span></header>
    <main>
      <input-area-v2>
        <bard-mode-switcher>
          <button id="mode-btn" data-test-id="bard-mode-menu-button" aria-haspopup="menu" aria-expanded="false">
            <span class="mode-label">2.5 Flash</span>
            <mat-icon aria-hidden="true">keyboard_arrow_down</mat-icon>
          </button>
        </bard-mode-switcher>
        <button id="think-btn" data-test-id="deep-think-button" aria-pressed="false">
          <mat-icon aria-hidden="true">psychology</mat-icon>
          <span>Deep Think</span>
        </button>
      </input-area-v2>
    </main>`);

  const modeBtn = document.querySelector('#mode-btn');
  const thinkBtn = document.querySelector('#think-btn');
  let selected = '2.5 Flash';
  let menu = null;
  function paintMode() {
    modeBtn.innerHTML = `<span class="mode-label">${selected}</span><mat-icon aria-hidden="true">keyboard_arrow_down</mat-icon>`;
  }
  modeBtn.onclick = () => {
    if (menu) { menu.remove(); menu = null; modeBtn.setAttribute('aria-expanded', 'false'); return; }
    modeBtn.setAttribute('aria-expanded', 'true');
    menu = document.createElement('div');
    menu.className = 'mat-mdc-menu-panel';
    menu.innerHTML = `
      <button class="mat-mdc-menu-item" role="menuitemradio" aria-checked="${selected === '2.5 Flash'}">
        <mat-icon fonticon="check" aria-hidden="true">check</mat-icon>
        <span class="mat-mdc-menu-item-text"><span>2.5 Flash</span><span>Fast all-around help</span></span>
      </button>
      <button class="mat-mdc-menu-item" role="menuitemradio" aria-checked="${selected === '2.5 Pro'}">
        <span class="mat-mdc-menu-item-text"><span>2.5 Pro</span><span>Reasoning, math &amp; code</span></span>
      </button>
      <button class="mat-mdc-menu-item" role="menuitem">Upgrade to Google AI Pro</button>`;
    menu.querySelectorAll('[role="menuitemradio"]').forEach(opt => {
      opt.onclick = () => {
        selected = opt.querySelector('.mat-mdc-menu-item-text span').textContent;
        paintMode();
        menu?.remove(); menu = null;
        modeBtn.setAttribute('aria-expanded', 'false');
      };
    });
    document.body.append(menu);
  };
  thinkBtn.onclick = () => {
    thinkBtn.setAttribute('aria-pressed', String(thinkBtn.getAttribute('aria-pressed') !== 'true'));
  };

  assert.deepEqual(adapter.composerControls(), [
    { kind: 'model', label: '2.5 Flash', controlType: 'menu', disabled: false },
    { kind: 'effort', label: 'Deep Think', controlType: 'toggle', disabled: false, active: false },
  ]);

  const options = await adapter.readControlOptions('model');
  assert.deepEqual(options, [
    { label: '2.5 Flash', description: 'Fast all-around help', selected: true, disabled: false },
    { label: '2.5 Pro', description: 'Reasoning, math & code', selected: false, disabled: false },
  ]);

  await adapter.selectControl('model', '2.5 Pro');
  await adapter.selectControl('effort', 'Deep Think');
  assert.deepEqual(adapter.composerControls(), [
    { kind: 'model', label: '2.5 Pro', controlType: 'menu', disabled: false },
    { kind: 'effort', label: 'Deep Think', controlType: 'toggle', disabled: false, active: true },
  ]);
});

test('Gemini usageLimit detects quota and snackbar banners while ignoring Temporary chat notices and replies', () => {
  {
    const { adapter } = geminiPage(`
      <temp-chat-banner>Temporary chats don’t appear in Recent Chats or Gemini Apps Activity and aren’t used to train models.</temp-chat-banner>
      <div data-test-id="usage-limit-banner">
        <span>You've reached your limit for Gemini 2.5 Pro.</span>
        <span>Your limit resets at 5:00 PM.</span>
        <a href="/upgrade">Upgrade to Google AI Pro</a>
      </div>`);
    assert.equal(adapter.usageLimit(), "You've reached your limit for Gemini 2.5 Pro. Your limit resets at 5:00 PM.");
  }
  {
    const { adapter } = geminiPage(`
      <simple-snack-bar role="status">You’ve reached your daily limit for Thinking. Try again tomorrow. Get Google AI Pro</simple-snack-bar>`);
    assert.equal(adapter.usageLimit(), 'You’ve reached your daily limit for Thinking. Try again tomorrow.');
  }
  {
    const { adapter } = geminiPage(`
      <user-query><div class="query-text">Why did I see You've reached your limit for Gemini 2.5 Pro?</div></user-query>
      <model-response><message-content><div class="markdown"><p>You've reached your limit for Gemini 2.5 Pro means your quota is full.</p></div></message-content></model-response>`);
    assert.equal(adapter.usageLimit(), '');
  }
});
