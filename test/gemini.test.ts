import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { mergeSessionMessages } from '../src/desktop/archive.ts';
import { requestDecision } from '../src/desktop/network-policy.ts';
import { hasAccountControl } from '../src/preload/account-control-check.ts';
import {
  createAdapter,
  type AdapterWindowLike,
  type ProviderDomAdapter,
} from '../src/preload/dom-adapter.ts';
import { CHATGPT_ID, CLAUDE_ID, GEMINI_ID } from '../src/shared/ids.ts';
import { isAuthURL, isProviderURL, providerFor, PROVIDERS } from '../src/shared/providers.ts';
import { isWidgetDocument, matchesWidgetSource } from '../src/shared/widget-frames.ts';

function mustSelect(scope: ParentNode, selector: string): Element {
  const el = scope.querySelector(selector);
  assert.ok(el, `Expected Element matching ${selector}`);
  return el;
}

function onClick(el: Element, handler: () => void): void {
  el.addEventListener('click', handler);
}

function geminiPage(
  html: string,
  pathname = '/app',
): {
  document: Document;
  window: AdapterWindowLike & { PointerEvent?: typeof PointerEvent };
  adapter: ProviderDomAdapter;
} {
  const { document, window } = parseHTML(`<html><body>${html}</body></html>`);
  const win: AdapterWindowLike & { PointerEvent?: typeof PointerEvent } = {
    location: { pathname, origin: 'https://gemini.google.com' },
    Event: window.Event,
    MouseEvent: window.MouseEvent,
    KeyboardEvent: window.KeyboardEvent,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
  };
  return { document, window: win, adapter: createAdapter(GEMINI_ID, document, win) };
}

function formBody(fReq: unknown, extra = '&at=fixture-xsrf-token'): readonly { bytes: Buffer }[] {
  return [{ bytes: Buffer.from(`f.req=${encodeURIComponent(JSON.stringify(fReq))}${extra}`) }];
}

void test('Gemini can replace a verified mini-app loader with its own blob', () => {
  const source = 'https://one.scf.usercontent.goog/preview';
  const result = 'blob:https://one.scf.usercontent.goog/guide';
  assert.ok(matchesWidgetSource(source, result, GEMINI_ID));
  assert.ok(matchesWidgetSource(source, 'https://one.scf.usercontent.goog/guide', GEMINI_ID));
  assert.equal(isWidgetDocument(result, GEMINI_ID), false);
  assert.equal(matchesWidgetSource(source, result, CHATGPT_ID), false);
  for (const other of [
    'blob:https://two.scf.usercontent.goog/guide',
    'blob:https://one.scf.usercontent.goog.attacker.test/guide',
    'blob:https://one.scf.usercontent.goog:8080/guide',
    'blob:http://one.scf.usercontent.goog/guide',
    'blob:null/guide',
    'blob:invalid',
    'https://two.scf.usercontent.goog/guide',
    'blob:https://gemini.google.com/guide',
    'about:srcdoc',
    'data:text/html,test',
  ]) {
    assert.equal(matchesWidgetSource(source, other, GEMINI_ID), false);
  }
  assert.equal(
    matchesWidgetSource('https://other.test', 'blob:https://other.test/x', GEMINI_ID),
    false,
  );
});

void test('Gemini provider registration, hosts, and Google auth/consent URLs are strict', () => {
  const gemini = providerFor(GEMINI_ID);
  assert.equal(gemini.name, 'Gemini');
  assert.equal(gemini.privateName, 'Temporary');
  assert.equal(isProviderURL(gemini, 'https://gemini.google.com/app'), true);
  assert.equal(isProviderURL(gemini, 'https://gemini.google.com/u/0/app'), true);
  assert.equal(isProviderURL(gemini, 'http://gemini.google.com/app'), false);
  assert.equal(isProviderURL(gemini, 'https://gemini.google.com.attacker.test/app'), false);
  assert.match(gemini.retention, /two months/i);
  assert.match(gemini.retention, /personal Google Accounts only/i);
  assert.match(gemini.instruction, /next to New chat/i);
  assert.match(gemini.policy, /^https:\/\/support\.google\.com\/gemini\//);

  for (const url of [
    'https://accounts.google.com/v3/signin/identifier',
    'https://accounts.youtube.com/accounts/SetSID',
    'https://consent.google.com/ml?continue=https://gemini.google.com/app',
    'https://gds.google.com/web/chip',
    'https://www.google.com/sorry/index?continue=https://gemini.google.com/app&q=abc',
  ]) {
    assert.equal(isAuthURL(url), true, url);
  }
  for (const bad of [
    'https://consent.google.com.evil.test/',
    'https://accounts.youtube.com.evil.test/',
    'http://accounts.google.com/',
    'https://www.google.com/',
    'https://www.google.com/search?q=gemini',
    'https://www.google.com/sorry/index?continue=https://evil.example/',
    'https://www.google.com/sorry/index?continue=https://www.google.com/sorry/index',
  ]) {
    assert.equal(isAuthURL(bad), false, bad);
  }
});

void test('Gemini source links keep their destinations when styled as buttons', () => {
  const { adapter } = geminiPage(`
    <model-response><message-content><cite><a role="button" href="https://example.org/orders">Orders</a><a role="button" href="file:///ignored">Unsupported</a></cite><a role="button" href="https://example.org/share">Share</a></message-content></model-response>`);
  const [answer] = mergeSessionMessages([], adapter.messages());
  assert.ok(answer?.role === 'assistant');
  assert.deepEqual(answer.format, [
    { tag: 'a', children: ['Orders'], href: 'https://example.org/orders', citation: true },
    { tag: 'a', children: ['Unsupported'] },
  ]);
});

void test('Gemini saves the earlier question without the open editor controls', () => {
  const { adapter, document } = geminiPage(`
    <user-query><p class="query-text-line">Explain Cancel and Update</p></user-query>
    <model-response>First answer</model-response>`);
  const saved = adapter.messages(true);
  const first = mustSelect(document, 'user-query');
  first.innerHTML = `<div contenteditable="true">Explain Cancel and Update</div>
    <button>Cancel</button><button>Update</button>`;
  document.body.insertAdjacentHTML(
    'beforeend',
    `
    <user-query><p class="query-text-line">Second question</p></user-query>
    <model-response>Second answer</model-response>`,
  );
  const next = adapter.messages(true);
  assert.deepEqual(next[0], saved[0]);
  assert.deepEqual(
    mergeSessionMessages(saved, next).map(message => message.content),
    ['Explain Cancel and Update', 'First answer', 'Second question', 'Second answer'],
  );
});

void test('Gemini keeps quoted spaces only from a single visible text span that agrees with the rendered line', () => {
  const { adapter, document } = geminiPage(`<user-query>
    <p class="query-text-line"><span>> </span></p>
    <p class="query-text-line"><span>>    - Yellow</span></p>
    <p class="query-text-line"><span>>     print("a  b")</span></p>
    <p class="query-text-line"><span>>    - Wrong</span></p>
    <p class="query-text-line"><span hidden>>    - Hidden</span></p>
    <p class="query-text-line"><span>>   <b>- Nested</b></span></p>
    <p class="query-text-line"><span>>   - A</span><span> B</span></p>
  </user-query>`);
  const rendered = ['>', '> - Yellow', '> print("a b")', '> - Right', '', '> - Nested', '> - A B'];
  document.querySelectorAll('.query-text-line').forEach((line, index) => {
    Object.defineProperty(line, 'innerText', { value: rendered[index] });
  });
  assert.equal(
    adapter.messages()[0]?.content,
    '> \n>    - Yellow\n>     print("a  b")\n> - Right\n> - Nested\n> - A B',
  );
});

void test('Gemini keeps saved paragraph breaks when Chromium skips an offscreen reply', () => {
  const { adapter, document } = geminiPage(`
    <section style="content-visibility:auto">
      <user-query><div class="query-text"><span class="cdk-visually-hidden">Prompt</span><p class="query-text-line">First</p></div></user-query>
      <model-response><message-content><p>Line one</p><p>Line two</p><span hidden>Hidden</span><button>Copy</button></message-content></model-response>
    </section>
    <user-query>Second</user-query><model-response>Done</model-response>`);
  const reply = mustSelect(document, 'section message-content');
  const rendered = 'Line one\n\nLine two';
  Object.defineProperty(reply, 'innerText', { value: rendered, configurable: true });
  const saved = adapter.messages(true);
  assert.deepEqual(
    saved.map(m => m.content),
    ['First', rendered, 'Second', 'Done'],
  );
  Object.defineProperty(reply, 'innerText', { value: '' });
  const visible = adapter.messages(true);
  assert.deepEqual(
    visible.map(m => m.content),
    ['First', 'Second', 'Done'],
  );
  assert.deepEqual(
    mergeSessionMessages(saved, visible).map(m => m.content),
    ['First', rendered, 'Second', 'Done'],
  );
});

void test('Gemini Temporary Chat verifies active native controls and labels and resists spoofing', () => {
  const verifiedCases = [
    '<nav><button data-test-id="temp-chat-button" aria-pressed="true" aria-label="Temporary chat">Temporary chat</button></nav>',
    '<nav><button data-test-id="temp-chat-button" aria-current="page">Temporary chat</button></nav>',
    '<header><button role="switch" aria-checked="true">Temporary chat</button></header>',
    '<header><button aria-label="Turn off temporary chat">Temporary</button></header>',
    '<header><button aria-label="Exit temporary chat">Exit</button></header>',
    '<header><button aria-label="Close temporary chat">Close</button></header>',
    '<header><span data-test-id="temporary-chat-label">Temporary chat</span></header>',
    '<top-bar-actions><span>Temporary chat</span></top-bar-actions>',
    '<main><temp-chat-banner>Temporary chats don’t appear in Recent Chats or Gemini Apps Activity.</temp-chat-banner></main>',
  ];
  for (const html of verifiedCases) {
    assert.equal(geminiPage(html).adapter.privateState().verified, true, html);
  }

  const spoofedOrInactive = [
    '<nav><button data-test-id="temp-chat-button" aria-label="Temporary chat">Temporary chat</button></nav>',
    '<nav><button data-test-id="temp-chat-button" aria-pressed="false">Temporary chat</button></nav>',
    // Explicit off state must take precedence over headings, banners, and exit labels
    '<nav><button data-test-id="temp-chat-button" aria-pressed="false">Temporary chat</button></nav><header><span>Temporary chat</span></header>',
    '<nav><button data-test-id="temp-chat-button" aria-pressed="false">Temporary chat</button></nav><temp-chat-banner>Temporary chats stay private</temp-chat-banner>',
    '<header><button aria-pressed="false" aria-label="Turn off temporary chat">Temporary chat</button></header>',
    // Selected recent-chat link titled "Temporary chat" must never verify
    '<nav><a href="/app/abc123" role="button" aria-current="page">Temporary chat</a></nav>',
    '<nav><a href="/app">Temporary chat</a></nav>',
    '<nav><span>Temporary chat</span></nav>',
    // Bare global heading or native <dialog open> must never verify
    '<main><h1>Temporary chat</h1></main>',
    '<dialog open><h1>Temporary chat</h1></dialog>',
    '<dialog open><temp-chat-banner>Temporary chat</temp-chat-banner></dialog>',
    '<div data-just-chat-result="inline"><header><span>Temporary chat</span></header></div>',
    '<header><button>Temporary chat</button></header>',
    '<nav><span role="menuitem">Temporary chat</span></nav>',
    '<div role="menu"><button aria-pressed="true">Temporary chat</button></div>',
    '<header hidden><span>Temporary chat</span></header>',
    '<div role="dialog"><h1>Temporary chat</h1></div>',
    '<user-query><h1>Temporary chat</h1></user-query>',
    '<model-response><h1>Temporary chat</h1></model-response>',
    '<model-response><div class="temporary-chat-header"><span class="info-text">Temporary Chat</span></div></model-response>',
    '<model-response><temp-chat-banner>Temporary chat</temp-chat-banner></model-response>',
    '<div data-test-id="model-response"><header><span>Temporary chat</span></header></div>',
    '<rich-textarea><div contenteditable="true">Temporary chat</div></rich-textarea>',
  ];
  for (const html of spoofedOrInactive) {
    assert.equal(geminiPage(html).adapter.privateState().verified, false, html);
  }

  // Re-locks immediately when toggled off
  {
    const { document, adapter } = geminiPage(
      '<nav><button data-test-id="temp-chat-button" aria-pressed="true">Temporary chat</button></nav>',
    );
    assert.equal(adapter.privateState().verified, true);
    mustSelect(document, 'button').setAttribute('aria-pressed', 'false');
    assert.equal(adapter.privateState().verified, false);
  }

  // Recording transition: before send Gemini shows <temp-chat-button aria-label="Turn off temporary chat"> in top-bar-actions;
  // after sending, Gemini removes that button and inserts <div class="temporary-chat-header"><span class="info-text">Temporary Chat</span></div>
  // inside infinite-scroller[data-test-id="chat-history-container"] while sidebar temp-chat-button is unpressed.
  {
    const { document, adapter } = geminiPage(`
      <bard-sidenav><button id="temp" data-test-id="temp-chat-button" aria-pressed="true" aria-label="Temporary chat">Temporary chat</button></bard-sidenav>
      <top-bar-actions><div class="top-bar-actions"><div class="right-section"><div id="tbtn" data-test-id="temp-chat-button-container"><temp-chat-button><button aria-label="Turn off temporary chat"></button></temp-chat-button></div></div></div></top-bar-actions>
      <infinite-scroller id="hist" data-test-id="chat-history-container"></infinite-scroller>`);
    assert.equal(adapter.privateState().verified, true);
    mustSelect(document, '#tbtn').remove();
    mustSelect(document, '#temp').setAttribute('aria-pressed', 'false');
    const hdr = document.createElement('div');
    hdr.className = 'temporary-chat-header';
    hdr.innerHTML = '<span class="info-text">Temporary Chat</span>';
    mustSelect(document, '#hist').prepend(hdr);
    assert.equal(adapter.privateState().verified, true);
    hdr.remove();
    assert.equal(adapter.privateState().verified, false);
  }
});

void test('Gemini enablePrivate clicks visible temporary chat button or expands collapsed nav menu once', () => {
  // Directly visible temporary chat button
  {
    const { document, adapter } = geminiPage(
      '<nav><button data-test-id="temp-chat-button" aria-label="Temporary chat">Temporary chat</button></nav>',
    );
    let clicks = 0;
    onClick(mustSelect(document, 'button'), () => {
      clicks++;
    });
    assert.equal(adapter.enablePrivate(), true);
    assert.equal(clicks, 1);
  }

  // Collapsed sidebar menu: first call opens menu and returns false, second call clicks revealed temp chat button
  {
    const { document, adapter } = geminiPage(`
      <header><button id="menu" data-test-id="side-nav-menu-button" aria-expanded="false" aria-label="Main menu">Menu</button></header>
      <nav id="drawer" hidden><button id="temp" data-test-id="temp-chat-button" aria-label="Temporary chat">Temporary chat</button></nav>`);
    let menuClicks = 0;
    let tempClicks = 0;
    const menu = mustSelect(document, '#menu');
    const drawer = mustSelect(document, '#drawer');
    const temp = mustSelect(document, '#temp');
    onClick(menu, () => {
      menuClicks++;
      menu.setAttribute('aria-expanded', 'true');
      drawer.removeAttribute('hidden');
    });
    onClick(temp, () => {
      tempClicks++;
      temp.setAttribute('aria-pressed', 'true');
    });

    assert.equal(adapter.enablePrivate(), false);
    assert.equal(menuClicks, 1);
    assert.equal(tempClicks, 0);
    assert.equal(adapter.privateState().verified, false);

    assert.equal(adapter.enablePrivate(), true);
    assert.equal(menuClicks, 1);
    assert.equal(tempClicks, 1);
    assert.equal(adapter.privateState().verified, true);
  }

  // Signed-out page does not click side-nav menu; replaced drawer button can retry
  {
    const { document, adapter } = geminiPage(`
      <header>
        <button id="menu" data-test-id="side-nav-menu-button" aria-expanded="false" aria-label="Main menu">Menu</button>
        <a id="signin" href="https://accounts.google.com/ServiceLogin">Sign in</a>
      </header>`);
    let menuClicks = 0;
    onClick(mustSelect(document, '#menu'), () => {
      menuClicks++;
    });
    assert.equal(adapter.enablePrivate(), false);
    assert.equal(menuClicks, 0);
    mustSelect(document, '#signin').remove();
    assert.equal(adapter.enablePrivate(), false);
    assert.equal(menuClicks, 1);
    // Replacing the menu button lets enablePrivate retry on the new element
    const replacement = document.createElement('button');
    replacement.setAttribute('data-test-id', 'side-nav-menu-button');
    replacement.setAttribute('aria-expanded', 'false');
    replacement.onclick = () => {
      menuClicks++;
    };
    mustSelect(document, '#menu').replaceWith(replacement);
    assert.equal(adapter.enablePrivate(), false);
    assert.equal(menuClicks, 2);
  }

  // 2026 side-nav-sparkle-button ("Open sidebar") opens collapsed sidebar, but does not click when "Close sidebar" is visible
  {
    const { document, adapter } = geminiPage(`
      <button id="open" data-test-id="side-nav-sparkle-button" aria-label="Open sidebar"></button>
      <button id="close" aria-label="Close sidebar" hidden></button>`);
    let openClicks = 0;
    onClick(mustSelect(document, '#open'), () => {
      openClicks++;
      mustSelect(document, '#close').removeAttribute('hidden');
    });
    assert.equal(adapter.enablePrivate(), false);
    assert.equal(openClicks, 1);
    // Already open: replacing #open does not click while Close sidebar is visible
    const open2 = document.createElement('button');
    open2.setAttribute('data-test-id', 'side-nav-sparkle-button');
    open2.setAttribute('aria-label', 'Open sidebar');
    open2.onclick = () => {
      openClicks++;
    };
    mustSelect(document, '#open').replaceWith(open2);
    assert.equal(adapter.enablePrivate(), false);
    assert.equal(openClicks, 1);
  }
});

void test('Gemini RPC network guard blocks unverified sends and non-temporary payloads while allowing read-only RPCs', () => {
  const gemini = PROVIDERS.gemini;
  const streamURL =
    'https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate?bl=boq&rt=c';
  const multiAccountStreamURL =
    'https://gemini.google.com/u/1/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate?rt=c';
  const batchConfigURL =
    'https://gemini.google.com/_/BardChatUi/data/batchexecute?rpcids=ESY5D,MaZiqc&source-path=%2Fapp';
  const batchChatURL =
    'https://gemini.google.com/_/BardChatUi/data/batchexecute?rpcids=XqA3Ic&source-path=%2Fapp';

  const validStreamBody = formBody([
    null,
    JSON.stringify([['Hello Gemini'], ['en'], ['', '', '']]),
  ]);
  const readOnlyBatchBody = formBody([[['ESY5D', '[]', null, 'generic']]]);

  // Read-only GET and boot/config batchexecute (including aPya6c) work before verification and during sign-in
  assert.equal(
    requestDecision(gemini, { url: 'https://gemini.google.com/app', method: 'GET' }, false).cancel,
    false,
  );
  assert.equal(
    requestDecision(
      gemini,
      { url: batchConfigURL, method: 'POST', uploadData: readOnlyBatchBody },
      false,
    ).cancel,
    false,
  );
  assert.equal(
    requestDecision(
      gemini,
      { url: batchConfigURL, method: 'POST', uploadData: readOnlyBatchBody },
      false,
      { signingIn: true },
    ).cancel,
    false,
  );
  const bootApyaURL =
    'https://gemini.google.com/_/BardChatUi/data/batchexecute?rpcids=aPya6c&source-path=%2Fapp';
  const bootApyaBody = formBody([[['aPya6c', '[]', null, 'generic']]]);
  assert.equal(
    requestDecision(gemini, { url: bootApyaURL, method: 'POST', uploadData: bootApyaBody }, false)
      .cancel,
    false,
  );

  // Unverified StreamGenerate (standard and /u/N/) and chat batchexecute are blocked
  assert.equal(
    requestDecision(gemini, { url: streamURL, method: 'POST', uploadData: validStreamBody }, false)
      .cancel,
    true,
  );
  assert.equal(
    requestDecision(
      gemini,
      { url: multiAccountStreamURL, method: 'POST', uploadData: validStreamBody },
      false,
    ).cancel,
    true,
  );
  assert.equal(
    requestDecision(
      gemini,
      { url: batchChatURL, method: 'POST', uploadData: readOnlyBatchBody },
      false,
    ).cancel,
    true,
  );

  // Sign-in views block StreamGenerate and chat batchexecute RPCs
  assert.equal(
    requestDecision(
      gemini,
      { url: streamURL, method: 'POST', uploadData: validStreamBody },
      false,
      {
        signingIn: true,
      },
    ).cancel,
    true,
  );
  assert.equal(
    requestDecision(
      gemini,
      { url: batchChatURL, method: 'POST', uploadData: readOnlyBatchBody },
      false,
      { signingIn: true },
    ).cancel,
    true,
  );

  // Unverified batchexecute carrying prompt payload in URL-encoded double-JSON f.req is blocked
  const disguisedPromptBatch = formBody([
    [['abc123', JSON.stringify({ prompt: 'leak me' }), null, 'generic']],
  ]);
  assert.equal(
    requestDecision(
      gemini,
      { url: batchConfigURL, method: 'POST', uploadData: disguisedPromptBatch },
      false,
    ).cancel,
    true,
  );

  // Verified StreamGenerate with normal positional f.req is permitted — even when prompt text mentions JSON flags
  assert.equal(
    requestDecision(gemini, { url: streamURL, method: 'POST', uploadData: validStreamBody }, true)
      .cancel,
    false,
  );
  const jsonInPromptBody = formBody([
    null,
    JSON.stringify([['{"is_temporary": false, "save_to_history": true}'], ['en'], ['', '', '']]),
  ]);
  assert.equal(
    requestDecision(gemini, { url: streamURL, method: 'POST', uploadData: jsonInPromptBody }, true)
      .cancel,
    false,
  );

  // Body-only batchexecute write RPCs without ?rpcids= are blocked when unverified and during sign-in
  const batchNoQueryURL =
    'https://gemini.google.com/_/BardChatUi/data/batchexecute?source-path=%2Fapp';
  const bodyOnlyWriteBatch = formBody([[['XqA3Ic', '["hello"]', null, 'generic']]]);
  assert.equal(
    requestDecision(
      gemini,
      { url: batchNoQueryURL, method: 'POST', uploadData: bodyOnlyWriteBatch },
      false,
    ).cancel,
    true,
  );
  assert.equal(
    requestDecision(
      gemini,
      { url: batchNoQueryURL, method: 'POST', uploadData: bodyOnlyWriteBatch },
      false,
      { signingIn: true },
    ).cancel,
    true,
  );

  // Repeated f.req fields, malformed f.req, and opaque file/blob upload parts fail closed when unverified
  const repeatedReq = [
    {
      bytes: Buffer.from(
        `f.req=${encodeURIComponent(JSON.stringify([[['ESY5D', '[]', null, 'generic']]]))}&f.req=${encodeURIComponent(JSON.stringify([[['XqA3Ic', '["hi"]', null, 'generic']]]))}`,
      ),
    },
  ];
  assert.equal(
    requestDecision(
      gemini,
      { url: batchNoQueryURL, method: 'POST', uploadData: repeatedReq },
      false,
    ).cancel,
    true,
  );
  const malformedReq = [{ bytes: Buffer.from('f.req=%7Bnot-json') }];
  assert.equal(
    requestDecision(
      gemini,
      { url: batchConfigURL, method: 'POST', uploadData: malformedReq },
      false,
    ).cancel,
    true,
  );
  assert.equal(
    requestDecision(
      gemini,
      { url: batchConfigURL, method: 'POST', uploadData: [{ file: '/tmp/payload.bin' }] },
      false,
    ).cancel,
    true,
  );

  // Explicit non-temporary / saved-history flags in structured metadata are ALWAYS rejected, even when verified
  for (const savedPayload of [
    [null, JSON.stringify({ is_temporary: false, prompt: 'hi' })],
    [null, JSON.stringify([['hi'], { is_temporary: false }])],
    [null, JSON.stringify({ temporary_chat: false })],
    [null, JSON.stringify({ temporaryChat: false })],
    [null, JSON.stringify({ save_to_history: true })],
    [null, JSON.stringify({ is_saved: true })],
    [null, JSON.stringify({ history_and_training_disabled: false })],
  ]) {
    const decision = requestDecision(
      gemini,
      { url: streamURL, method: 'POST', uploadData: formBody(savedPayload) },
      true,
    );
    assert.equal(decision.cancel, true, JSON.stringify(savedPayload));
    assert.equal(decision.reason, 'Sending was blocked. Check private mode before sending again.');
  }

  // batchexecute with explicit saved-history flag is also rejected even when verified
  const savedBatch = formBody([
    [['cOYIDe', JSON.stringify({ save_to_history: true }), null, 'generic']],
  ]);
  assert.deepEqual(
    requestDecision(gemini, { url: batchConfigURL, method: 'POST', uploadData: savedBatch }, true),
    { cancel: true, reason: 'Just Chat can’t save this chat to your Gemini history.' },
  );
});

void test('Gemini adapter extracts clean messages, composer, send/save events, generating state, and widget origins', () => {
  const { document, adapter } = geminiPage(`
    <header><span data-test-id="temporary-chat-label">Temporary chat</span></header>
    <main>
      <div class="conversation-container">
        <user-query>
          <div class="query-text">
            <h5 class="cdk-visually-hidden screen-reader-user-query-label"><span>You said</span> Show me Sailfish gestures</h5>
            <p class="query-text-line"><span>Show me Sailfish gestures</span></p>
          </div>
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
      <textarea placeholder="Unrelated earlier field"></textarea>
      <input-area-v2>
        <rich-textarea><div class="ql-editor" contenteditable="true" role="textbox" aria-label="Enter a prompt here"></div></rich-textarea>
        <button id="send" class="send-button" aria-label="Send message">Send</button>
        <button id="stop" class="send-button stop" aria-label="Stop response" hidden>Stop</button>
      </input-area-v2>
      <button id="save-activity">Turn on Gemini Apps Activity</button>
      <button id="turn-off" aria-label="Turn off temporary chat">Off</button>
      <button id="close-temp" aria-label="Close temporary chat">Close</button>
      <button id="active-toggle" data-test-id="temp-chat-button" aria-pressed="true" aria-label="Temporary chat">Temporary chat</button>
    </main>`);

  const comp = adapter.composer();
  assert.ok(comp);
  assert.equal(comp.classList.contains('ql-editor'), true);
  const extracted = adapter.messages();
  assert.deepEqual(
    extracted.map(m => ({
      role: m.role,
      content: m.content,
      hasLiveResult: m.role === 'assistant' ? m.hasLiveResult : undefined,
    })),
    [
      { role: 'user', content: 'Show me Sailfish gestures', hasLiveResult: undefined },
      {
        role: 'assistant',
        content: 'Swipe from the left edge to return home.',
        hasLiveResult: undefined,
      },
    ],
  );
  const secondMsg = extracted[1];
  assert.ok(secondMsg?.role === 'assistant' && Array.isArray(secondMsg.format));
  assert.equal(adapter.generating(), false);

  // Send vs Stop event classification
  const sendBtn = mustSelect(document, '#send');
  const stopBtn = mustSelect(document, '#stop');
  assert.equal(adapter.isSendEvent({ type: 'click', target: sendBtn }), true);
  assert.equal(adapter.isSendEvent({ type: 'click', target: stopBtn }), false);
  assert.equal(
    adapter.isSendEvent({
      type: 'keydown',
      key: 'Enter',
      shiftKey: false,
      isComposing: false,
      target: comp,
    }),
    true,
  );
  assert.equal(
    adapter.isSendEvent({
      type: 'keydown',
      key: 'Enter',
      shiftKey: true,
      isComposing: false,
      target: comp,
    }),
    false,
  );

  // Save / disable temporary mode events are blocked (including Close and clicking an active toggle)
  assert.equal(adapter.isSaveEvent({ target: mustSelect(document, '#save-activity') }), true);
  assert.equal(adapter.isSaveEvent({ target: mustSelect(document, '#turn-off') }), true);
  assert.equal(adapter.isSaveEvent({ target: mustSelect(document, '#close-temp') }), true);
  assert.equal(adapter.isSaveEvent({ target: mustSelect(document, '#active-toggle') }), true);
  assert.equal(adapter.isSaveEvent({ target: sendBtn }), false);

  // Generating state turns on with visible Stop response button or busy spinner
  stopBtn.removeAttribute('hidden');
  assert.equal(adapter.generating(), true);
  assert.equal(adapter.currentActivity(), 'Thinking');
  stopBtn.setAttribute('hidden', '');
  assert.equal(adapter.generating(), false);

  const modelResp = mustSelect(document, 'model-response');
  modelResp.setAttribute('aria-busy', 'true');
  assert.equal(adapter.generating(), true);
  modelResp.removeAttribute('aria-busy');
  assert.equal(adapter.generating(), false);

  const pendingResp = document.createElement('pending-response');
  pendingResp.innerHTML = '<thinking-dots-animation></thinking-dots-animation>';
  mustSelect(document, '.conversation-container').append(pendingResp);
  assert.equal(adapter.generating(), true);
  pendingResp.remove();
  assert.equal(adapter.generating(), false);

  const visual = document.createElement('mini-app');
  visual.innerHTML =
    '<div><span>Generating interactive visual</span><div class="opt-in-luminous-spinner"></div></div>';
  modelResp.append(visual);
  assert.equal(adapter.generating(), true);
  visual.setAttribute('hidden', '');
  assert.equal(adapter.generating(), false);
  visual.removeAttribute('hidden');
  const next = document.createElement('user-query');
  modelResp.after(next);
  assert.equal(adapter.generating(), false);
  next.remove();
  visual.innerHTML =
    '<div class="mini-app-container"><web-preview><iframe title="Preview"></iframe></web-preview></div>';
  assert.equal(adapter.generating(), false);
  visual.remove();

  // Widget document allowlist for Gemini
  assert.equal(isWidgetDocument('about:srcdoc', GEMINI_ID), true);
  assert.equal(isWidgetDocument('blob:https://gemini.google.com/preview-1', GEMINI_ID), true);
  assert.equal(isWidgetDocument('https://abc123.scf.usercontent.goog/preview', GEMINI_ID), true);
  assert.equal(
    isWidgetDocument('https://scf.usercontent.goog.attacker.test/preview', GEMINI_ID),
    false,
  );
  assert.equal(isWidgetDocument('https://abc123.scf.usercontent.goog/preview', CHATGPT_ID), false);
  assert.equal(isWidgetDocument('https://gemini.google.com/app', GEMINI_ID), false);
});

void test('hasAccountControl detects signed-in Google accounts on Gemini and rejects signed-out pages', () => {
  function check(html: string): boolean {
    const { document } = parseHTML(`<html><body>${html}</body></html>`);
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const prevLoc = Object.getOwnPropertyDescriptor(globalThis, 'location');
    Object.defineProperty(globalThis, 'document', { value: document, configurable: true });
    Object.defineProperty(globalThis, 'location', {
      value: { href: 'https://gemini.google.com/app' },
      configurable: true,
    });
    try {
      return hasAccountControl();
    } finally {
      if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc);
      else Reflect.deleteProperty(globalThis, 'document');
      if (prevLoc) Object.defineProperty(globalThis, 'location', prevLoc);
      else Reflect.deleteProperty(globalThis, 'location');
    }
  }

  assert.equal(check('<a href="https://accounts.google.com/ServiceLogin">Sign in</a>'), false);
  assert.equal(check('<a href="https://accounts.google.com/ServiceLogin">Anmelden</a>'), false);
  assert.equal(check('<a href="https://myaccount.google.com">Google Account</a>'), false);
  assert.equal(
    check('<a href="https://accounts.google.com/SignOutOptionsEvil">Account</a>'),
    false,
  );
  assert.equal(
    check(
      '<a aria-hidden="true" href="https://accounts.google.com/SignOutOptions" aria-label="Google Account: Hidden">H</a>',
    ),
    false,
  );
  assert.equal(
    check(
      '<a href="https://accounts.google.com/SignOutOptions?hl=en" aria-label="Google Account: Ada Lovelace (ada@example.com)">A</a>',
    ),
    true,
  );
  assert.equal(check('<button aria-label="Google-Konto: Ada Lovelace">A</button>'), true);
  assert.equal(check('<button aria-label="Compte Google : Ada Lovelace">A</button>'), true);
  assert.equal(check('<button aria-label="Cuenta de Google: Ada Lovelace">A</button>'), true);
  assert.equal(check('<button>Sign out of all accounts</button>'), true);
  assert.equal(
    check(
      '<a hidden href="https://accounts.google.com/SignOutOptions" aria-label="Google Account: Hidden">H</a>',
    ),
    false,
  );
  // Visible Sign in takes precedence over stale controls
  assert.equal(
    check(
      '<a href="https://accounts.google.com/ServiceLogin">Sign in</a><a href="https://accounts.google.com/SignOutOptions">Account</a>',
    ),
    false,
  );
});

void test('Gemini composerControls reads and switches Angular Material mode picker and Deep Think toggle while filtering promos', async () => {
  const { document, adapter } = geminiPage(`
    <header><span data-test-id="temporary-chat-label">Temporary chat</span></header>
    <main>
      <input-area-v2>
        <bard-mode-switcher>
          <button id="mode-btn" data-test-id="bard-mode-menu-button" aria-haspopup="menu" aria-expanded="false">
            <span class="mode-brand">Gemini</span><span class="mode-label">2.5 Flash</span>
            <mat-icon aria-hidden="true">keyboard_arrow_down</mat-icon>
          </button>
        </bard-mode-switcher>
        <button id="think-btn" data-test-id="deep-think-button" aria-pressed="false">
          <mat-icon aria-hidden="true">psychology</mat-icon>
          <span>Deep Think</span>
        </button>
      </input-area-v2>
    </main>`);

  const modeBtn = mustSelect(document, '#mode-btn');
  const thinkBtn = mustSelect(document, '#think-btn');
  let selected = 'Gemini 2.5 Flash';
  let menu: HTMLDivElement | null = null;
  function paintMode(): void {
    modeBtn.innerHTML = `<span class="mode-label">${selected}</span><mat-icon aria-hidden="true">keyboard_arrow_down</mat-icon>`;
  }
  onClick(modeBtn, () => {
    if (menu) {
      menu.remove();
      menu = null;
      modeBtn.setAttribute('aria-expanded', 'false');
      return;
    }
    modeBtn.setAttribute('aria-expanded', 'true');
    menu = document.createElement('div');
    menu.className = 'mat-mdc-menu-panel';
    menu.innerHTML = `
      <button class="mat-mdc-menu-item" role="menuitemradio" aria-checked="${String(selected === 'Gemini 2.5 Flash')}">
        <mat-icon fonticon="check" aria-hidden="true">check</mat-icon>
        <span class="mat-mdc-menu-item-text"><span>Gemini 2.5 Flash</span><span>Fast all-around help</span></span>
      </button>
      <button class="mat-mdc-menu-item" role="menuitemradio" aria-checked="${String(selected === 'Gemini 2.5 Pro')}">
        <span class="mat-mdc-menu-item-text"><span>Gemini 2.5 Pro</span><span>Reasoning, math &amp; code</span></span>
      </button>
      <button class="mat-mdc-menu-item" role="menuitem">Upgrade to Google AI Pro</button>`;
    for (const opt of menu.querySelectorAll('[role="menuitemradio"]')) {
      onClick(opt, () => {
        selected = opt.querySelector('.mat-mdc-menu-item-text span')?.textContent ?? selected;
        paintMode();
        menu?.remove();
        menu = null;
        modeBtn.setAttribute('aria-expanded', 'false');
      });
    }
    document.body.append(menu);
  });
  onClick(thinkBtn, () => {
    thinkBtn.setAttribute('aria-pressed', String(thinkBtn.getAttribute('aria-pressed') !== 'true'));
  });

  assert.deepEqual(adapter.composerControls(), [
    { kind: 'model', label: 'Gemini 2.5 Flash', controlType: 'menu', disabled: false },
    { kind: 'effort', label: 'Deep Think', controlType: 'toggle', disabled: false, active: false },
  ]);

  const options = await adapter.readControlOptions('model');
  assert.deepEqual(options, [
    {
      label: 'Gemini 2.5 Flash',
      description: 'Fast all-around help',
      selected: true,
      disabled: false,
    },
    {
      label: 'Gemini 2.5 Pro',
      description: 'Reasoning, math & code',
      selected: false,
      disabled: false,
    },
  ]);

  await adapter.selectControl('model', 'Gemini 2.5 Pro');
  await adapter.selectControl('effort', 'Deep Think');
  assert.deepEqual(adapter.composerControls(), [
    { kind: 'model', label: 'Gemini 2.5 Pro', controlType: 'menu', disabled: false },
    { kind: 'effort', label: 'Deep Think', controlType: 'toggle', disabled: false, active: true },
  ]);

  // 2026 live gem-menu mode picker (Auto / Everyday help / Deeper analysis) opened via pointerup
  {
    const { document: d2, window: rawW2 } = parseHTML(`<html><body>
      <top-bar-actions><div class="center-section"><span>Temporary Chat</span></div></top-bar-actions>
      <input-area-v2>
        <bard-mode-switcher>
          <button id="m2" data-test-id="bard-mode-menu-button" aria-label="Open mode picker, currently Auto" aria-haspopup="true" aria-expanded="false" aria-controls="ng-menu-live-1">
            <span>Auto</span><gem-icon><mat-icon aria-hidden="true">keyboard_arrow_down</mat-icon></gem-icon>
          </button>
        </bard-mode-switcher>
      </input-area-v2></body></html>`);
    const w2: AdapterWindowLike = {
      location: { pathname: '/app', origin: 'https://gemini.google.com' },
      Event: rawW2.Event,
      PointerEvent: rawW2.CustomEvent,
      MouseEvent: rawW2.MouseEvent,
      KeyboardEvent: rawW2.KeyboardEvent,
      HTMLTextAreaElement: rawW2.HTMLTextAreaElement,
    };
    const a2 = createAdapter(GEMINI_ID, d2, w2);
    const m2 = mustSelect(d2, '#m2');
    let cur = 'Auto';
    let gm: HTMLElement | null = null;
    m2.addEventListener('pointerup', () => {
      if (gm) {
        gm.remove();
        gm = null;
        m2.setAttribute('aria-expanded', 'false');
        return;
      }
      m2.setAttribute('aria-expanded', 'true');
      gm = d2.createElement('gem-menu');
      gm.id = 'ng-menu-live-1';
      gm.setAttribute('role', 'menu');
      gm.innerHTML = `
        <gem-menu-item role="menuitemradio" aria-checked="${String(cur === 'Auto')}"><gem-menu-item-content><div class="label-container"><span class="label">Auto</span><div class="sublabel">Adapts to your needs</div></div></gem-menu-item-content></gem-menu-item>
        <gem-menu-item role="menuitemradio" aria-checked="${String(cur === 'Everyday help')}"><gem-menu-item-content><div class="label-container"><span class="label">Everyday help</span><div class="sublabel">4 Hydrogen</div></div></gem-menu-item-content></gem-menu-item>
        <gem-menu-item role="menuitemradio" aria-checked="${String(cur === 'Deeper analysis')}"><gem-menu-item-content><div class="label-container"><span class="label">Deeper analysis</span><div class="sublabel">4 Neon</div></div></gem-menu-item-content></gem-menu-item>
        <gem-menu-item role="menuitem"><span class="label">Upgrade to Google AI Pro</span></gem-menu-item>`;
      for (const opt of gm.querySelectorAll('gem-menu-item[role="menuitemradio"]')) {
        onClick(opt, () => {
          cur = opt.querySelector('.label')?.textContent.trim() ?? cur;
          m2.innerHTML = `<span>${cur}</span><gem-icon><mat-icon aria-hidden="true">keyboard_arrow_down</mat-icon></gem-icon>`;
          gm?.remove();
          gm = null;
          m2.setAttribute('aria-expanded', 'false');
        });
      }
      d2.body.append(gm);
    });
    assert.deepEqual(a2.composerControls(), [
      { kind: 'model', label: 'Auto', controlType: 'menu', disabled: false },
    ]);
    const liveOpts = await a2.readControlOptions('model');
    assert.deepEqual(
      liveOpts.map(o => o.label),
      ['Auto', 'Everyday help', 'Deeper analysis'],
    );
    await a2.selectControl('model', 'Everyday help');
    assert.deepEqual(a2.composerControls(), [
      { kind: 'model', label: 'Everyday help', controlType: 'menu', disabled: false },
    ]);
  }
});

void test('Gemini usageLimit detects quota and snackbar banners while ignoring Temporary chat notices and replies inside wrappers', () => {
  {
    const { adapter } = geminiPage(`
      <temp-chat-banner>Temporary chats don’t appear in Recent Chats or Gemini Apps Activity and aren’t used to train models.</temp-chat-banner>
      <div data-test-id="usage-limit-banner">
        <span>You've reached your limit for Gemini 2.5 Pro.</span>
        <span>Your limit resets at 5:00 PM.</span>
        <a href="/upgrade">Upgrade to Google AI Pro</a>
      </div>`);
    assert.equal(
      adapter.usageLimit(),
      "You've reached your limit for Gemini 2.5 Pro. Your limit resets at 5:00 PM.",
    );
  }
  {
    const { adapter } = geminiPage(
      `<simple-snack-bar role="status">You’ve reached your daily limit for Thinking. Try again tomorrow. Get Google AI Pro</simple-snack-bar>`,
    );
    assert.equal(
      adapter.usageLimit(),
      'You’ve reached your daily limit for Thinking. Try again tomorrow.',
    );
  }
  {
    const { adapter } = geminiPage(`
      <div class="conversation-container">
        <user-query><div class="query-text">Why did I see You've reached your limit for Gemini 2.5 Pro?</div></user-query>
        <model-response><message-content><div class="markdown"><p>You've reached your limit for Gemini 2.5 Pro means your quota is full.</p></div></message-content></model-response>
      </div>`);
    assert.equal(adapter.usageLimit(), '');
  }
});

void test('Gemini dismissSidebar collapses open mobile overlay drawer hiding Temporary Chat and omits image chrome', () => {
  // Recording regression: narrowing to --inline-width puts bard-sidenav into
  // mobile overlay mode, setting aria-hidden="true" on bard-sidenav-content
  // which hides .temporary-chat-header until Close sidebar is clicked.
  {
    const { document, adapter } = geminiPage(`
      <bard-sidenav>
        <button id="close-sb" aria-label="Close sidebar" aria-expanded="true"></button>
        <button id="temp" data-test-id="temp-chat-button" aria-pressed="false" aria-label="Temporary chat">Temporary chat</button>
      </bard-sidenav>
      <bard-sidenav-content id="content" aria-hidden="true">
        <infinite-scroller data-test-id="chat-history-container">
          <div class="temporary-chat-header"><span class="info-text">Temporary Chat</span></div>
          <model-response>
            <generated-image class="luminous-layout">
              <single-image class="generated-image large">
                <div class="image-container">
                  <div class="overlay-container">
                    <button class="image-button"><img src="blob:https://gemini.google.com/fixture" alt=", AI generated"></button>
                    <animate-button><button aria-label="Animate image">Animate</button></animate-button>
                    <copy-button><button aria-label="Copy image">Copy</button></copy-button>
                    <download-generated-image-button><button aria-label="Download full size image">Download</button></download-generated-image-button>
                  </div>
                </div>
              </single-image>
            </generated-image>
            <election-info-disclaimer>Disclaimer</election-info-disclaimer>
            <message-actions>
              <button aria-label="Redo">Redo</button>
              <button aria-label="Show more options">More</button>
            </message-actions>
          </model-response>
        </infinite-scroller>
      </bard-sidenav-content>`);
    const closeBtn = mustSelect(document, '#close-sb');
    const content = mustSelect(document, '#content');
    let closed = 0;
    onClick(closeBtn, () => {
      closed++;
      closeBtn.setAttribute('hidden', '');
      content.removeAttribute('aria-hidden');
    });
    // Never spoof verified while bard-sidenav-content is aria-hidden="true"
    assert.equal(adapter.privateState().verified, false);
    // dismissSidebar collapses the overlay drawer and restores verification
    assert.equal(adapter.dismissSidebar(), true);
    assert.equal(closed, 1);
    assert.equal(adapter.privateState().verified, true);

    const [msg] = adapter.messages();
    assert.ok(msg?.role === 'assistant');
    assert.equal(msg.hasLiveResult, true);
    const response = mustSelect(document, 'model-response');
    const omit = adapter.activityRoots(response);
    assert.equal(omit.has(mustSelect(response, 'animate-button')), true);
    assert.equal(omit.has(mustSelect(response, 'copy-button')), true);
    assert.equal(omit.has(mustSelect(response, 'download-generated-image-button')), true);
    assert.equal(omit.has(mustSelect(response, 'election-info-disclaimer')), true);
    assert.equal(omit.has(mustSelect(response, 'button.image-button')), false);
    assert.equal(omit.has(mustSelect(response, 'img')), false);
  }

  // Non-temporary chat: dismissSidebar(false) never closes the user's sidebar
  {
    const { document, adapter } = geminiPage(`
      <bard-sidenav><button id="close-sb" aria-label="Close sidebar" aria-expanded="true"></button></bard-sidenav>
      <bard-sidenav-content aria-hidden="true"><infinite-scroller data-test-id="chat-history-container"></infinite-scroller></bard-sidenav-content>`);
    let clicks = 0;
    onClick(mustSelect(document, '#close-sb'), () => {
      clicks++;
    });
    assert.equal(adapter.dismissSidebar(), false);
    assert.equal(clicks, 0);
  }

  // Plain Gemini code block with Download code + Copy code buttons does not trigger hasLiveResult
  {
    const { adapter } = geminiPage(`
      <div class="temporary-chat-header"><span class="info-text">Temporary Chat</span></div>
      <model-response>
        <message-content>
          <div class="markdown markdown-main-panel">
            <code-block>
              <div class="code-header">
                <span>html</span>
                <button aria-label="Download code"></button>
                <button aria-label="Copy code"></button>
              </div>
              <pre><code>&lt;h1&gt;Sailfish&lt;/h1&gt;</code></pre>
            </code-block>
          </div>
        </message-content>
      </model-response>`);
    const [msg] = adapter.messages();
    assert.ok(msg?.role === 'assistant');
    assert.equal(msg.hasLiveResult, undefined);
  }
});

void test('shared answer reader and widget detection preserve authored buttons like Listen to sample', () => {
  const { document, window } = parseHTML(
    '<html><body><div class="font-claude-message"><div class="standard-markdown"><p>Audio guide</p><button>Listen to sample</button></div></div></body></html>',
  );
  const claude = createAdapter(CLAUDE_ID, document, {
    location: { pathname: '/' },
    Event: window.Event,
    MouseEvent: window.MouseEvent,
    KeyboardEvent: window.KeyboardEvent,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
  });
  const [msg] = claude.messages();
  assert.ok(msg?.role === 'assistant');
  assert.equal(msg.hasLiveResult, true);
  assert.match(JSON.stringify(msg.format), /Listen to sample/);
});
