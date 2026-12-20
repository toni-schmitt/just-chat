import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { parseHTML } from 'linkedom';
import { alignSessionMessages, mergeSessionMessages, turnOffset } from '../src/desktop/archive.ts';
import { requestDecision, type RequestDetails } from '../src/desktop/network-policy.ts';
import {
  createAdapter,
  type AdapterWindowLike,
  type ProviderDomAdapter,
} from '../src/preload/dom-adapter.ts';
import { isElement } from '../src/preload/dom-guards.ts';
import { savedContext } from '../src/shared/continuation.ts';
import {
  CHATGPT_ID,
  CLAUDE_ID,
  GEMINI_ID,
  MISTRAL_ID,
  PROVIDER_IDS,
  type ProviderId,
} from '../src/shared/ids.ts';
import { isAuthURL, isProviderURL, providerFor } from '../src/shared/providers.ts';
import { blockedSaveNotice, blockedSendNotice, pageRefusal } from '../src/shared/strings.ts';
import {
  isInnerWidgetDocument,
  isWidgetDocument,
  matchesWidgetSource,
} from '../src/shared/widget-frames.ts';
import { formattedReply, poem, program } from './answer-fixture.ts';
import { linkPrompt } from './prompt-fixture.ts';
import { virtualTime } from './virtual-time.ts';

function adapterWindow(
  window: ReturnType<typeof parseHTML>['window'],
  pathname = '/',
): AdapterWindowLike {
  return {
    location: { pathname },
    Event: window.Event,
    MouseEvent: window.MouseEvent,
    KeyboardEvent: window.KeyboardEvent,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
  };
}

function adapter(provider: ProviderId, html: string, pathname = '/'): ProviderDomAdapter {
  const { document, window } = parseHTML(`<html><body>${html}</body></html>`);
  return createAdapter(provider, document, adapterWindow(window, pathname));
}

void test('an inactive or unconfirmed private control does not unlock sending', () => {
  assert.equal(
    adapter(
      CHATGPT_ID,
      '<header><button aria-pressed="false">Temporary</button></header><h1>What can I help with?</h1>',
    ).privateState().verified,
    false,
  );
  assert.equal(
    adapter(
      CLAUDE_ID,
      '<header><button aria-label="Enable incognito">Incognito</button></header>',
    ).privateState().verified,
    false,
  );
  assert.equal(
    adapter(MISTRAL_ID, '<button>Temporary chat</button>').privateState().verified,
    false,
  );
  assert.equal(
    adapter(
      GEMINI_ID,
      '<nav><button data-test-id="temp-chat-button" aria-label="Temporary chat">Temporary chat</button></nav><h1>Hello</h1>',
    ).privateState().verified,
    false,
  );
});

// The least markup on which each provider's private mode counts as verified.
const privatePages: readonly (readonly [ProviderId, string, string])[] = [
  [CLAUDE_ID, '<header><span>Incognito chat</span></header>', '/'],
  [CHATGPT_ID, '<header><button aria-pressed="true">Temporary</button></header>', '/'],
  [
    MISTRAL_ID,
    '<div><a href="/work" aria-label="Exit temporary chat"></a></div>',
    '/work/temporary-chat',
  ],
  [
    GEMINI_ID,
    '<header><span data-test-id="temporary-chat-label">Temporary chat</span></header>',
    '/',
  ],
];

void test('provider access prompts are separate from private mode and chat content', () => {
  for (const [id, privateMarkup, pathname] of privatePages) {
    const login = '<button>Log in</button>';
    const terms = '<h1>Terms of service</h1><button>I agree</button>';
    const offline = '<div role="alert">You’re offline. Reconnect to continue.</div>';
    assert.equal(adapter(id, login).pageIssue(), 'sign-in');
    assert.equal(adapter(id, '<form><input type="email"></form>').pageIssue(), 'sign-in');
    assert.equal(adapter(id, terms).pageIssue(), 'consent');
    assert.equal(adapter(id, offline).pageIssue(), 'offline');
    for (const [markup, issue] of [
      [login, 'sign-in'],
      [terms, 'consent'],
      [offline, 'offline'],
    ] as const) {
      assert.equal(adapter(id, `<div hidden>${markup}</div>`).pageIssue(), '');
      assert.equal(
        adapter(id, `<div data-message-author-role="assistant">${markup}</div>`).pageIssue(),
        '',
      );
      // A prompt alone never counts as private mode.
      assert.equal(adapter(id, markup).privateState().verified, false, id);
      // A prompt is reported on a private page without changing what was verified.
      const page = adapter(id, privateMarkup + markup, pathname);
      assert.equal(page.pageIssue(), issue, id);
      assert.equal(page.privateState().verified, true, id);
    }
  }
});

void test('recognizes active native controls and private labels for each provider', () => {
  for (const [id, markup, pathname] of privatePages) {
    assert.equal(adapter(id, markup, pathname).privateState().verified, true, id);
    assert.equal(adapter(id, '<main></main>', pathname).privateState().verified, false, id);
  }
});

void test('Claude status stays out of the answer before, between and after prose', () => {
  const { document, window } = parseHTML(`<div class="font-claude-message">
    <div id="activity" data-cds="TurnStatus" data-state="pending">
      <div tabindex="-1"><span>Picturing</span><button>›</button></div>
      <span role="status">running Claude is thinking</span>
    </div>
  </div>`);
  const page = createAdapter(CLAUDE_ID, document, adapterWindow(window));
  const block = document.querySelector('#activity');
  assert.ok(block);
  assert.deepEqual(page.messages(), []);
  assert.equal(page.claudeActivity(), '');
  block.setAttribute('data-state', 'busy');
  const firstChild = block.firstElementChild;
  assert.ok(firstChild);
  firstChild.setAttribute('data-cds-row-title', 'Building the guide');
  firstChild.insertAdjacentHTML(
    'beforeend',
    '<span>Building the guideBuilding the guide</span><span>2m 5 8 s2m 5 9s</span>',
  );
  block.insertAdjacentHTML('beforebegin', '<div class="markdown"><p>Here is the guide.</p></div>');
  block.insertAdjacentHTML(
    'afterend',
    '<div class="markdown"><details><summary>Notification banners 5s</summary><ul><li>Banner duration</li></ul></details></div>',
  );
  assert.equal(page.claudeActivity(), 'Building the guide');
  firstChild.removeAttribute('data-cds-row-title');
  firstChild.setAttribute('data-cds-row', '');
  const statusEl = block.querySelector('[role="status"]');
  assert.ok(statusEl);
  statusEl.textContent = 'Creating a file';
  assert.equal(page.claudeActivity(), 'Creating a file');
  assert.equal(page.generating(), true);
  const completed = block.cloneNode(true);
  assert.ok(isElement(completed));
  completed.setAttribute('data-state', 'done');
  completed.insertAdjacentHTML('beforeend', '<ul><li><p>Provider-only step</p></li></ul>');
  block.replaceWith(completed);
  assert.equal(page.claudeActivity(), '');
  assert.equal(page.generating(), false);
  const [answer] = page.messages();
  assert.ok(answer?.role === 'assistant');
  assert.match(answer.content, /Here is the guide/);
  assert.match(answer.content, /Notification banners 5s/);
  assert.doesNotMatch(answer.content, /Building the guide|Provider-only step|Claude is thinking/);
  assert.equal(answer.hasLiveResult, undefined);
});

void test('Mistral requires both the native route and the visible exit control', () => {
  const route = '/work/temporary-chat';
  const exit = '<a href="/work" aria-label="Exit temporary chat"></a>';
  assert.equal(adapter(MISTRAL_ID, exit, '/work').privateState().verified, false);
  assert.equal(
    adapter(
      MISTRAL_ID,
      '<a href="/work/temporary-chat" aria-label="Temporary Chat"></a>',
      route,
    ).privateState().verified,
    false,
  );
  assert.equal(
    adapter(MISTRAL_ID, `<div hidden>${exit}</div>`, route).privateState().verified,
    false,
  );
  assert.equal(
    adapter(MISTRAL_ID, `<div data-message-role="assistant">${exit}</div>`, route).privateState()
      .verified,
    false,
  );
  assert.equal(
    adapter(
      MISTRAL_ID,
      '<a href="/chat" aria-label="Exit incognito chat"></a>',
      '/incognito',
    ).privateState().verified,
    true,
  );
});

void test('only the matching Mistral announcement can be deferred on a temporary chat route', () => {
  const markup =
    '<div role="dialog"><h2>New Connectors, powered by MCP</h2><button>Later</button><button>View Connectors</button></div>';
  const cases: readonly (readonly [string, string, number])[] = [
    ['/work/temporary-chat', markup, 1],
    ['/work', markup, 0],
    ['/incognito', markup.replace('New Connectors, powered by MCP', 'Sign in'), 0],
    ['/incognito', `<div data-message-author-role="assistant">${markup}</div>`, 0],
  ];
  for (const [pathname, html, expected] of cases) {
    const { document, window } = parseHTML(`<html><body>${html}</body></html>`);
    const page = createAdapter(MISTRAL_ID, document, adapterWindow(window, pathname));
    let clicks = 0;
    const button = document.querySelector('button');
    assert.ok(button);
    button.onclick = () => {
      clicks++;
    };
    page.enablePrivate();
    page.enablePrivate();
    assert.equal(clicks, expected);
  }
});

void test('Mistral private mode stays unverified until its announcement is dismissed', () => {
  const { document, window } = parseHTML(`<html><body>
    <a href="/work" aria-label="Exit temporary chat"></a>
    <div role="dialog"><h2>New Connectors, powered by MCP</h2><button>Later</button><button>View Connectors</button></div>
  </body></html>`);
  const page = createAdapter(MISTRAL_ID, document, adapterWindow(window, '/work/temporary-chat'));
  assert.equal(page.privateState().verified, false);
  document.querySelector('[role="dialog"]')?.remove();
  assert.equal(page.privateState().verified, true);
});

void test('messages, dialogs, hidden labels, and menu items cannot spoof native private mode', () => {
  for (const html of [
    '<div data-message-author-role="assistant"><h1>Temporary Chat</h1></div>',
    '<article data-testid="conversation-turn-1"><header>Temporary Chat</header></article>',
    '<div role="dialog"><h1>Temporary Chat</h1></div>',
    '<dialog open><h1>Temporary Chat</h1></dialog>',
    '<div aria-modal="true"><h1>Temporary Chat</h1></div>',
    '<header hidden><span>Temporary Chat</span></header>',
    '<header><button>Temporary Chat</button></header>',
    '<nav><span role="menuitem">Temporary Chat</span></nav>',
  ]) {
    assert.equal(adapter(CHATGPT_ID, html).privateState().verified, false, html);
  }
});

void test('turning private mode off re-locks immediately', () => {
  const { document, window } = parseHTML(
    '<html><body><header><button aria-pressed="true">Temporary</button></header></body></html>',
  );
  const instance = createAdapter(CHATGPT_ID, document, adapterWindow(window));
  assert.equal(instance.privateState().verified, true);
  const btn = document.querySelector('button');
  assert.ok(btn);
  btn.setAttribute('aria-pressed', 'false');
  assert.equal(instance.privateState().verified, false);
});

void test('a viewer or download prompt explains a hidden private control without replacing it', () => {
  const viewer = '<aside><button aria-label="Close viewer">×</button></aside>';
  const header =
    '<header data-viewer-density="compact" data-testid="viewer"><span>Temporary Chat</span></header>';
  const download =
    '<div role="dialog"><h2>Download file</h2><button>Cancel</button><button>Download</button></div>';
  for (const [provider, indicator, markup, overlay] of [
    [CHATGPT_ID, '<span>Temporary Chat</span>', viewer, 'file-viewer'],
    [CHATGPT_ID, '<span>Temporary Chat</span>', header, 'file-viewer'],
    [CLAUDE_ID, '<button aria-label="Exit incognito"></button>', download, 'download-confirmation'],
  ] as const) {
    const mode = provider === CLAUDE_ID ? 'Incognito chat' : 'Temporary chat';
    const { document, window } = parseHTML(
      `<html><body><header aria-hidden="true">${indicator}</header>
        <nav><button aria-pressed="false">${mode}</button></nav>${markup}</body></html>`,
    );
    const page = createAdapter(provider, document, adapterWindow(window));
    let clicks = 0;
    document.addEventListener('click', () => {
      clicks++;
    });
    assert.equal(page.privateState().overlay, overlay);
    assert.equal(page.privateState().verified, false);
    assert.equal(page.enablePrivate(), false);
    assert.equal(clicks, 0);
    document.body.lastElementChild?.remove();
    assert.equal(page.privateState().overlay, undefined);
    assert.equal(page.privateState().verified, false);
    assert.equal(page.enablePrivate(), true);
    assert.equal(clicks, 1);
    assert.equal(page.privateState().verified, false);
    document.querySelector('header')?.removeAttribute('aria-hidden');
    assert.equal(page.privateState().verified, true);

    for (const wrapper of [
      'hidden',
      'aria-hidden="true"',
      'data-message-author-role="assistant"',
      'data-just-chat-result="inline"',
    ]) {
      assert.equal(
        adapter(provider, `<div ${wrapper}>${markup}</div>`).privateState().overlay,
        undefined,
      );
    }
    assert.equal(
      adapter(provider, provider === CLAUDE_ID ? viewer : download).privateState().overlay,
      undefined,
    );
  }
  assert.equal(
    adapter(CLAUDE_ID, download.replace('Download file', 'Share file')).privateState().overlay,
    undefined,
  );
  assert.equal(
    adapter(CLAUDE_ID, download.replace('<button>Cancel', '<button hidden>Cancel')).privateState()
      .overlay,
    undefined,
  );
});

void test('extracts ordered messages once, without nested duplicate text', () => {
  const instance = adapter(
    CHATGPT_ID,
    '<div data-message-author-role="user"><div class="whitespace-pre-wrap">A question</div></div><div data-message-author-role="assistant"><div class="markdown">An answer</div></div>',
  );
  assert.deepEqual(instance.messages(), [
    { role: 'user', content: 'A question' },
    { role: 'assistant', content: 'An answer' },
  ]);
  assert.equal(
    adapter(
      CLAUDE_ID,
      '<div class="font-claude-message">One<span class="font-claude-message"> answer</span></div>',
    ).messages().length,
    1,
  );
});

void test('Claude keeps prompt and reply identities when spacers replace earlier rows', () => {
  const { document, window } = parseHTML('<html><body></body></html>');
  const page = createAdapter(CLAUDE_ID, document, adapterWindow(window));
  const capture = (count: number, rows: number[]) => {
    document.body.innerHTML =
      '<button>Load earlier messages</button>' +
      Array.from({ length: count }, (_, i) =>
        rows.includes(i)
          ? `<div data-index="${String(i)}" aria-label="Message ${String(i + 1)} of ${String(count)}">
              <div data-turn-key="exchange-${String(Math.floor(i / 2))}">
                <div data-testid="${i % 2 ? 'assistant' : 'user'}-message">Row ${String(i)}</div>
              </div></div>`
          : '<div style="height:120px"></div>',
      ).join('');
    return page.messages(true);
  };
  const initial = capture(4, [0, 1, 2, 3]);
  const third = capture(6, [1, 3, 4, 5]);
  const fourth = capture(8, [1, 5, 6, 7]);
  assert.equal(new Set(initial.map(m => m.turnKey)).size, 4);
  assert.equal(third[0]?.turnKey, initial[1]?.turnKey);
  assert.equal(third[1]?.turnKey, initial[3]?.turnKey);
  assert.equal(fourth[1]?.turnKey, third[3]?.turnKey);
  const saved = mergeSessionMessages(mergeSessionMessages(initial, third), fourth);
  assert.deepEqual(
    saved.map(m => m.content),
    Array.from({ length: 8 }, (_, i) => `Row ${String(i)}`),
  );
});

function repeatedQuestion() {
  const { document, window } = parseHTML(`<html><body>
    <div contenteditable="true" role="textbox">Same question</div>
    <div id="thread"></div></body></html>`);
  const page = createAdapter(GEMINI_ID, document, adapterWindow(window));
  const thread = document.querySelector('#thread');
  const input = document.querySelector('[role="textbox"]');
  assert.ok(thread && input);
  const exchange =
    '<user-query>Same question</user-query><model-response><message-content>Same answer</message-content></model-response>';
  const render = () => {
    thread.innerHTML = exchange;
    return page.messages(true);
  };
  const first = render();
  const startReply = () => {
    const stop = document.createElement('button');
    stop.setAttribute('aria-label', 'Stop generating');
    document.body.append(stop);
    return stop;
  };
  return { page, first, input, thread, exchange, render, startReply };
}

void test('an ignored send and a changed draft do not turn an old prompt into a repeat', () => {
  for (const draft of ['', 'Different', 'Same question']) {
    const { page, first, input, render } = repeatedQuestion();
    page.observeSend();
    page.messages(true);
    input.textContent = draft;
    const remount = render();
    assert.equal(mergeSessionMessages(first, remount).length, 2);
    input.textContent = '';
    assert.equal(mergeSessionMessages(remount, render()).length, 2);
  }
});

void test('a new generation identifies a repeat even before the composer clears or returns', () => {
  for (const state of ['filled', 'absent', 'cleared']) {
    const { page, first, input, render, startReply } = repeatedQuestion();
    page.observeSend();
    if (state === 'absent') input.remove();
    if (state === 'cleared') input.textContent = '';
    const stop = startReply();
    const repeated = render();
    assert.equal(mergeSessionMessages(first, repeated).length, 4, state);
    input.textContent = '';
    stop.remove();
    assert.deepEqual(page.messages(true), repeated);
  }
});

void test('Original view keeps both exchanges when a repeat appears before generation starts', () => {
  for (const restoreEarlier of [false, true]) {
    for (const answer of ['Same answer', 'Different answer']) {
      const { page, first, thread, exchange } = repeatedQuestion();
      let saved = mergeSessionMessages([], first);
      let before = first.map(m => m.turnKey ?? null);
      const capture = () => {
        const visible = page.messages(true);
        const keys = visible.map(m => m.turnKey ?? null);
        const offset = turnOffset(before, keys, saved, visible);
        const rows = alignSessionMessages(saved, visible, before, keys, offset);
        saved = mergeSessionMessages(saved, visible, rows);
        before = rows.map(row =>
          'source' in row ? (keys[row.source] ?? null) : (before[row.previous] ?? null),
        );
        return saved.map(m => m.content);
      };

      page.observeSend();
      thread.innerHTML = '<user-query>Same question</user-query>';
      assert.deepEqual(capture(), ['Same question', 'Same answer']);
      if (restoreEarlier) {
        thread.insertAdjacentHTML('afterbegin', exchange);
        capture();
      }

      thread.insertAdjacentHTML(
        'beforeend',
        `<model-response aria-busy="true"><message-content>${answer}</message-content></model-response>`,
      );
      const expected = ['Same question', 'Same answer', 'Same question', answer];
      assert.deepEqual(capture(), expected);
      const reply = thread.querySelector('model-response[aria-busy]');
      assert.ok(reply);
      reply.removeAttribute('aria-busy');
      assert.deepEqual(capture(), expected);
    }
  }
});

void test('redrawing the old answer without generation cancels a possible repeat', () => {
  const { page, first, thread, render, startReply } = repeatedQuestion();
  page.observeSend();
  thread.innerHTML = '<user-query>Same question</user-query>';
  page.messages(true);
  assert.equal(mergeSessionMessages(first, render()).length, 2);
  startReply();
  assert.equal(mergeSessionMessages(first, render()).length, 2);
});

void test('pressing Enter during an existing reply does not identify a new send', () => {
  const { page, first, input, render, startReply } = repeatedQuestion();
  startReply();
  page.observeSend();
  input.textContent = '';
  assert.equal(mergeSessionMessages(first, render()).length, 2);
});

void test('a send gesture expires before an unrelated generation', t => {
  const { page, first, thread, render, startReply } = repeatedQuestion();
  const clock = t.mock.method(Date, 'now', () => 1000);
  page.observeSend();
  thread.innerHTML = '<user-query>Same question</user-query>';
  page.messages(true);
  clock.mock.mockImplementation(() => 14000);
  startReply();
  assert.equal(mergeSessionMessages(first, render()).length, 2);
});

void test('a prompt appended after the previous reply identifies a fast repeat', () => {
  const { page, thread, exchange } = repeatedQuestion();
  page.observeSend();
  thread.insertAdjacentHTML('beforeend', exchange);
  const turns = page.messages(true);
  assert.match(turns[2]?.turnKey ?? '', /\/sent\//);
  assert.deepEqual(page.messages(true), turns);
});

void test('Claude distinguishes a repeated formatted question from a remount', () => {
  const { document, window } = parseHTML(`<html><body>
    <div contenteditable="true" role="textbox">Run \`npm test\`.</div>
    <div id="thread"></div></body></html>`);
  const page = createAdapter(CLAUDE_ID, document, adapterWindow(window));
  const thread = document.querySelector('#thread');
  assert.ok(thread);
  const exchange =
    '<div data-testid="user-message">Run <code>npm test</code>.</div><div data-testid="assistant-message">Done</div>';
  thread.innerHTML = exchange;
  const first = page.messages(true);
  page.observeSend();
  thread.innerHTML = exchange;
  document.body.insertAdjacentHTML('beforeend', '<button aria-label="Stop generating"></button>');
  const repeated = page.messages(true);
  assert.equal(mergeSessionMessages(first, repeated).length, 4);
});

void test('Claude tracks a formatted repeat sent directly in Original view', async t => {
  virtualTime(t);
  const { document, window } = parseHTML(`<html><body>
    <header><h1>Incognito chat</h1></header>
    <div contenteditable="true" role="textbox" class="tiptap ProseMirror" data-composer-editor data-text-editor>
      <div data-stretch><p data-line><strong>Same question</strong></p></div>
    </div>
    <div id="thread"></div></body></html>`);
  const thread = document.querySelector('#thread');
  assert.ok(thread);
  const exchange =
    '<div data-message-author-role="user">Same question</div><div data-message-author-role="assistant">Same answer</div>';
  thread.innerHTML = exchange;
  const page = createAdapter(CLAUDE_ID, document, adapterWindow(window));
  const first = page.messages(true);
  // The app may not replace an unreadable draft. The user can still send it directly.
  await assert.rejects(page.send('Replace', Date.now() + 30000), {
    message: pageRefusal.unreadableDraft,
  });
  page.observeSend();
  thread.innerHTML = exchange;
  const stop = document.createElement('button');
  stop.setAttribute('aria-label', 'Stop generating');
  document.body.append(stop);
  const repeated = page.messages(true);
  assert.equal(mergeSessionMessages(first, repeated).length, 4);
});

void test('ChatGPT combines streamed blocks and detects their HTML file action', () => {
  const { document, window } = parseHTML(`<article data-turn-id="answer-1">
    <div data-message-author-role="assistant" data-message-id="stream-1"><div class="markdown"><p>Explore the gestures.</p></div></div>
    <div data-message-author-role="assistant" data-message-id="stream-2"><div class="markdown"><p><a href="sandbox:/mnt/data/gesture-map.html">Open the guide</a></p></div></div>
  </article>`);
  const page = createAdapter(CHATGPT_ID, document, adapterWindow(window));
  const streaming = page.messages(true);
  assert.equal(streaming.length, 1);
  const firstStream = streaming[0];
  assert.ok(firstStream?.role === 'assistant');
  assert.equal(firstStream.content, 'Explore the gestures.\n\nOpen the guide');
  assert.equal(firstStream.hasLiveResult, true);
  const article = document.querySelector('article');
  assert.ok(article);
  article.innerHTML =
    '<div data-message-author-role="assistant" data-message-id="finished"><div class="markdown"><p>Explore the gestures.</p><p><a href="sandbox:/mnt/data/gesture-map.html">Open the guide</a></p></div></div>';
  const final = page.messages(true);
  assert.equal(final.length, 1);
  assert.equal(final[0]?.turnKey, firstStream.turnKey);
});

void test('ChatGPT keeps a shared turn’s reply key and opens only the finished answer', () => {
  const { document, window } = parseHTML(`<html><body>
    <header><span>Temporary Chat</span></header>
    <div data-talvt-turn-state>
      <div data-user-message-bubble>Make a guide.</div>
      <div data-markdown-text-style>Building the guide</div>
    </div>
  </body></html>`);
  const page = createAdapter(CHATGPT_ID, document, adapterWindow(window));
  const initial = page.messages(true);
  const streamed = initial[1];
  assert.ok(streamed?.role === 'assistant' && streamed.turnKey);
  assert.notEqual(initial[0]?.turnKey, streamed.turnKey);
  assert.equal(streamed.completeTurn, undefined);
  const block = document.querySelector('[data-markdown-text-style]');
  assert.ok(block);
  block.outerHTML = `<div data-response-body>
    <div class="markdown"><a href="sandbox:/mnt/data/guide.html">Open the guide</a></div>
  </div>`;
  const final = page.messages(true);
  assert.equal(final.length, 2);
  const answer = final[1];
  assert.ok(answer?.role === 'assistant' && answer.liveKey);
  assert.equal(answer.turnKey, streamed.turnKey);
  assert.equal(answer.completeTurn, true);
  assert.equal(answer.content, 'Open the guide');
  assert.equal(answer.hasLiveResult, true);
  assert.equal(
    page.showResult(answer.liveKey, true),
    document.querySelector('[data-response-body]'),
  );
});

void test('ChatGPT keeps separate response blocks distinct and prefers provider IDs', () => {
  const { document, window } = parseHTML(`<div data-talvt-turn-state>
    <div data-user-message-bubble>Give two examples.</div>
    <div data-markdown-text-style>First example</div>
    <div data-markdown-text-style>Second example</div>
  </div>`);
  const page = createAdapter(CHATGPT_ID, document, adapterWindow(window));
  const blocks = page.messages(true);
  assert.equal(blocks.length, 3);
  assert.notEqual(blocks[1]?.turnKey, blocks[2]?.turnKey);
  const first = document.querySelector('[data-markdown-text-style]');
  assert.ok(first);
  first.setAttribute('data-message-id', 'first');
  const native = page.messages(true);
  assert.ok(native[1]?.turnKey?.endsWith('/assistant/first'));
  first.setAttribute('data-message-id', 'replacement');
  const replaced = page.messages(true);
  assert.ok(replaced[1]?.turnKey?.endsWith('/assistant/replacement'));
  assert.equal(replaced[2]?.turnKey, blocks[2]?.turnKey);
});

void test('distinct ChatGPT response bodies in one turn keep separate controls', () => {
  const { document, window } = parseHTML(`<div data-talvt-turn-state>
    <div data-user-message-bubble>Give two examples.</div>
    <div data-response-body><p>First</p></div>
  </div>`);
  const page = createAdapter(CHATGPT_ID, document, adapterWindow(window));
  const first = page.messages(true)[1];
  assert.ok(first?.role === 'assistant' && first.liveKey);
  const turn = document.querySelector('[data-talvt-turn-state]');
  assert.ok(turn);
  const copy = document.querySelector('[data-response-body]')?.cloneNode(true);
  assert.ok(copy);
  turn.append(copy);
  assert.equal(page.messages().length, 2);
  turn.removeChild(copy);
  turn.insertAdjacentHTML('beforeend', '<div data-response-body><p>Second</p></div>');
  const [, before, after] = page.messages(true);
  assert.deepEqual(before, first);
  assert.ok(after?.role === 'assistant' && after.liveKey);
  assert.equal(after.content, 'Second');
  assert.notEqual(after.liveKey, first.liveKey);
});

void test('ChatGPT keeps progress out of the reply and opens each finished body separately', () => {
  const { document, window } = parseHTML(`<html><body>
    <header><span>Temporary Chat</span></header>
    <div data-talvt-turn-state>
      <div data-user-message-bubble>List two colors.</div>
      <div data-testid="thinking-status"><div data-markdown-text-style>Checked spelling</div></div>
    </div>
  </body></html>`);
  const page = createAdapter(CHATGPT_ID, document, adapterWindow(window));
  assert.equal(page.currentActivity(), 'Checked spelling');
  assert.deepEqual(page.messages(), [{ role: 'user', content: 'List two colors.' }]);
  const turn = document.querySelector('[data-talvt-turn-state]');
  assert.ok(turn);
  const body = '<div data-response-body><div class="markdown"><p>Red and blue.</p></div></div>';
  turn.insertAdjacentHTML(
    'beforeend',
    `<div data-markdown-text-style>Red and blue.</div>
    <div data-markdown-text-style>Reviewed the list</div>
    <div data-markdown-text-style>Counted colors</div>${body}`,
  );
  const first = page.messages(true);
  assert.deepEqual(
    first.map(m => m.content),
    ['List two colors.', 'Red and blue.'],
  );
  turn.insertAdjacentHTML(
    'afterend',
    `<div data-talvt-turn-state>
    <div data-user-message-bubble>Repeat the answer.</div>
    <div data-dil-response>Red and blue.</div>${body}</div>`,
  );
  const messages = page.messages(true);
  assert.deepEqual(
    messages.map(m => m.content),
    ['List two colors.', 'Red and blue.', 'Repeat the answer.', 'Red and blue.'],
  );
  const replies = messages.filter(m => m.role === 'assistant');
  assert.notEqual(replies[0]?.liveKey, replies[1]?.liveKey);
  const bodies = document.querySelectorAll('[data-response-body]');
  for (const [index, reply] of replies.entries()) {
    assert.ok(reply.liveKey && reply.completeTurn);
    assert.equal(page.showResult(reply.liveKey, false), bodies[index]);
    page.closeResult();
  }
});

void test('every service distinguishes Save chat from Send and unrelated controls', () => {
  for (const id of PROVIDER_IDS) {
    const { document, window } = parseHTML(`<html><body>
      <button><span id="save">Save chat</span></button>
      <button id="send" aria-label="Send message">Send</button>
      <button id="other">New chat</button>
    </body></html>`);
    const page = createAdapter(id, document, adapterWindow(window));
    for (const action of ['save', 'send', 'other']) {
      const event = { type: 'click', target: document.getElementById(action) };
      assert.equal(page.isSaveEvent(event), action === 'save', id);
      assert.equal(page.isSendEvent(event), action === 'send', id);
    }
  }
});

void test('network guard rejects unverified chat requests and explicitly saved history', () => {
  const cases: readonly (readonly [ProviderId, string])[] = [
    [CLAUDE_ID, 'https://claude.ai/api/organizations/org/chat_conversations/chat/completion'],
    [CHATGPT_ID, 'https://chatgpt.com/backend-api/conversation'],
    [MISTRAL_ID, 'https://chat.mistral.ai/api/chat/123'],
    [
      GEMINI_ID,
      'https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate',
    ],
  ];
  for (const [id, url] of cases) {
    assert.equal(requestDecision(providerFor(id), { url, method: 'POST' }, false).cancel, true);
    const uploadData =
      id === CHATGPT_ID
        ? [{ bytes: Buffer.from('{"is_temporary":true}') }]
        : id === GEMINI_ID
          ? [
              {
                bytes: Buffer.from(
                  'f.req=' +
                    encodeURIComponent(JSON.stringify([null, JSON.stringify([['Hello']])])),
                ),
              },
            ]
          : [];
    assert.equal(
      requestDecision(providerFor(id), { url, method: 'POST', uploadData }, true).cancel,
      false,
    );
    const saved =
      id === GEMINI_ID
        ? [
            {
              bytes: Buffer.from(
                'f.req=' +
                  encodeURIComponent(
                    JSON.stringify([null, JSON.stringify({ is_temporary: false })]),
                  ),
              ),
            },
          ]
        : [{ bytes: Buffer.from('{"is_temporary":false,"messages":[{"content":"Hello"}]}') }];
    assert.deepEqual(
      requestDecision(providerFor(id), { url, method: 'POST', uploadData: saved }, true),
      { cancel: true, reason: blockedSendNotice },
    );
    if (id === GEMINI_ID) continue;
    const history = [{ bytes: Buffer.from('{"save_to_history":true}') }];
    assert.deepEqual(
      requestDecision(
        providerFor(id),
        { url: new URL('/api/chat/123', url).href, method: 'PATCH', uploadData: history },
        true,
      ),
      { cancel: true, reason: blockedSaveNotice(providerFor(id).name) },
    );
  }
});

void test('body detection catches renamed chat endpoints; login and reads remain available', () => {
  const p = providerFor(CHATGPT_ID);
  assert.equal(
    requestDecision(
      p,
      {
        url: 'https://chatgpt.com/backend-api/new-endpoint',
        method: 'POST',
        uploadData: [{ bytes: Buffer.from('{"messages":[]}') }],
      },
      false,
    ).cancel,
    true,
  );
  assert.equal(
    requestDecision(p, { url: 'https://chatgpt.com/api/auth/session', method: 'POST' }, false)
      .cancel,
    false,
  );
  assert.equal(
    requestDecision(p, { url: 'https://chatgpt.com/', method: 'GET' }, false).cancel,
    false,
  );
  assert.equal(isProviderURL(p, 'https://chatgpt.com.attacker.test/'), false);
  assert.equal(isProviderURL(p, 'http://chatgpt.com/'), false);
  assert.equal(isAuthURL('javascript:alert(1)'), false);
  assert.equal(isAuthURL('https://v2.auth.mistral.ai/login'), true);
  assert.equal(isAuthURL('https://v2.auth.mistral.ai.example.org/login'), false);
});

void test('sign-in views allow account requests without opening known chat routes', () => {
  const accountRequest = {
    url: 'https://chatgpt.com/backend-anon/account/check',
    method: 'POST',
    uploadData: [{ bytes: Buffer.from('{"query":"account"}') }],
  };
  const signingIn = { signingIn: true };
  assert.deepEqual(requestDecision(providerFor(CHATGPT_ID), accountRequest, false, signingIn), {
    cancel: false,
  });
  assert.deepEqual(
    requestDecision(
      providerFor(CHATGPT_ID),
      { ...accountRequest, url: 'https://chatgpt.com/backend-api/conversation' },
      false,
      signingIn,
    ),
    { cancel: true },
  );
  assert.deepEqual(
    requestDecision(
      providerFor(CLAUDE_ID),
      {
        url: 'https://claude.ai/verify',
        method: 'POST',
        uploadData: [{ bytes: Buffer.from('code=123456') }],
      },
      false,
      signingIn,
    ),
    { cancel: false },
  );
});

void test('paragraph lines and labeled code survive without provider controls', () => {
  for (const provider of [CHATGPT_ID, GEMINI_ID, MISTRAL_ID, CLAUDE_ID]) {
    const page = adapter(provider, formattedReply(provider));
    assert.equal(page.composer(), undefined);
    const [reply] = page.messages();
    assert.ok(reply?.role === 'assistant' && reply.format, provider);
    assert.equal(reply.hasLiveResult, undefined, provider);
    assert.ok(reply.content.includes(program), reply.content);
    assert.deepEqual(reply.format[0], {
      tag: 'p',
      children: poem
        .split('\n')
        .flatMap((line, i) => (i ? [{ tag: 'br', children: [] }, line] : [line])),
    });
    assert.doesNotMatch(reply.content, /Run|Edit code|Copy|Python/i);
    const blocks = reply.format.filter(node => typeof node !== 'string' && node.tag === 'pre');
    assert.deepEqual(
      blocks,
      [
        {
          tag: 'pre',
          children: [
            {
              tag: 'code',
              language: provider === GEMINI_ID ? 'Python' : 'python',
              children: [program],
            },
          ],
        },
      ],
      provider,
    );
    const format = JSON.stringify(reply.format);
    assert.equal(format.match(/python/gi)?.length, 1, provider);
    assert.doesNotMatch(format, /Run|Edit code|Copy/);
    if (provider === CHATGPT_ID) assert.match(format, /"tag":"table"/);
  }
});

void test('prose and headings before code stay in the answer', () => {
  const [reply] = adapter(
    CLAUDE_ID,
    `<div class="font-claude-message"><div class="standard-markdown">
      <div>Python</div><div><pre><code class="language-python">one()</code></pre></div>
      <div role="group" aria-label="Example">
        <div>Run this first</div><div><pre><code class="language-python">two()</code></pre></div>
        <h3>Python</h3><div><pre><code class="language-python">three()</code></pre></div>
      </div>
    </div></div>`,
  ).messages();
  assert.ok(reply?.role === 'assistant' && reply.format);
  assert.match(reply.content, /Python\s*one\(\)\s*Run this first\s*two\(\)\s*Python\s*three\(\)/);
});

void test('unrelated preformatted output beside a reply stays out of the transcript', () => {
  const [reply] = adapter(
    CHATGPT_ID,
    `<div data-response-body>
    <pre>Tool log</pre><div data-code-block>Editor placeholder</div>
    <div class="markdown"><p>Example</p><pre>Plain text</pre></div>
    <div><span>Python</span><button>Copy code</button></div><pre><code>done()</code></pre>
  </div>`,
  ).messages();
  assert.ok(reply?.role === 'assistant' && reply.format);
  assert.doesNotMatch(JSON.stringify(reply), /Tool log|Editor placeholder/);
  assert.match(reply.content, /Example\s*Plain text\n\ndone\(\)/);
  assert.equal(
    reply.format.filter(node => typeof node !== 'string' && node.tag === 'pre').length,
    2,
  );
});

void test('ChatGPT keeps blank lines, inline code and multiple fences without editor labels', () => {
  const [reply] = adapter(
    CHATGPT_ID,
    `<div data-response-body><div class="markdown">
    <p>Use <code>print</code>.</p>
    <div data-code-block><div data-code-block-controls><span>Python</span><button>Run</button></div>
      <div class="cm-content">
        <div class="cm-line"><span hidden>hidden</span>start()</div>
        <div class="cm-line"><br></div><div class="cm-line"><br></div>
        <div class="cm-line">end()<script>ignored()</script></div>
      </div>
    </div>
    <div><span>JavaScript</span><button>Copy code</button></div>
    <pre><code>done()</code></pre>
    <button>Show example</button>
  </div></div>`,
  ).messages();
  assert.ok(reply?.role === 'assistant' && reply.hasLiveResult);
  assert.match(reply.content, /start\(\)\n\n\nend\(\)/);
  assert.doesNotMatch(JSON.stringify(reply), /hidden|ignored|Run|Copy code/);
  assert.deepEqual(
    reply.format?.filter(n => typeof n !== 'string'),
    [
      { tag: 'p', children: ['Use ', { tag: 'code', children: ['print'] }, '.'] },
      {
        tag: 'pre',
        children: [{ tag: 'code', language: 'Python', children: ['start()\n\n\nend()'] }],
      },
      { tag: 'pre', children: [{ tag: 'code', language: 'JavaScript', children: ['done()'] }] },
    ],
  );
});

void test('structured answers preserve code, tables, math and widget presence without storing executable markup', () => {
  const [message] = adapter(
    CHATGPT_ID,
    '<div data-message-author-role="assistant"><div class="markdown"><p>Choose <b>one</b>.</p><pre><code class="language-js">  left()</code></pre><table><tr><th><button>Left</button></th></tr></table><math><mfrac><mi>x</mi><mn>2</mn></mfrac></math></div><iframe srcdoc="secret runtime"></iframe></div>',
  ).messages();
  assert.ok(message?.role === 'assistant');
  assert.equal(message.hasLiveResult, true);
  const format = message.format ?? [];
  const pre = format.find(item => typeof item !== 'string' && item.tag === 'pre');
  assert.ok(pre && typeof pre !== 'string');
  assert.deepEqual(pre.children[0], { tag: 'code', language: 'js', children: ['  left()'] });
  const table = format.find(item => typeof item !== 'string' && item.tag === 'table');
  assert.ok(table && typeof table !== 'string');
  const firstRow = table.children[0];
  assert.ok(firstRow && typeof firstRow !== 'string');
  const firstCell = firstRow.children[0];
  assert.ok(firstCell && typeof firstCell !== 'string');
  assert.deepEqual(firstCell.children, ['Left']);
  const lastFormat = format.at(-1);
  assert.ok(lastFormat && typeof lastFormat !== 'string');
  assert.equal(lastFormat.tag, 'math');
  assert.doesNotMatch(JSON.stringify(message), /secret runtime/);
});

void test('ChatGPT message submissions require an affirmative request-level privacy flag', () => {
  for (const url of [
    'https://chatgpt.com/backend-api/conversation',
    'https://chatgpt.com/backend-api/f/conversation',
  ]) {
    const decide = (value: unknown) =>
      requestDecision(
        providerFor(CHATGPT_ID),
        {
          url,
          method: 'POST',
          uploadData: [{ bytes: Buffer.from(JSON.stringify(value)) }],
        },
        true,
      );
    assert.equal(decide({ messages: [] }).cancel, true, url);
    assert.equal(decide({ messages: [{ is_temporary: true }] }).cancel, true, url);
    assert.equal(decide({ messages: [], is_temporary: true }).cancel, false, url);
    assert.equal(decide({ messages: [], history_and_training_disabled: true }).cancel, false, url);
  }
});

void test('ChatGPT requests that carry no message stay available', () => {
  const chatgpt = providerFor(CHATGPT_ID);
  for (const request of [
    {
      url: 'https://chatgpt.com/backend-api/sentinel/chat-requirements',
      method: 'POST',
      uploadData: [{ bytes: Buffer.from('{"p":"token"}') }],
    },
    {
      url: 'https://chatgpt.com/backend-api/f/conversation/prepare',
      method: 'POST',
      uploadData: [{ bytes: Buffer.from('{"action":"next"}') }],
    },
    { url: 'wss://chatgpt.com/realtime', method: 'GET' },
  ]) {
    assert.equal(requestDecision(chatgpt, request, true).cancel, false, request.url);
  }
});

void test('history settings written with JSON escapes are still read', () => {
  assert.equal(
    requestDecision(
      providerFor(CLAUDE_ID),
      {
        url: 'https://claude.ai/api/organizations/org/chat_conversations/chat/completion',
        method: 'POST',
        uploadData: [{ bytes: Buffer.from('{"\\u0069s_temporary":false}') }],
      },
      true,
    ).cancel,
    true,
  );
  assert.equal(
    requestDecision(
      providerFor(CHATGPT_ID),
      {
        url: 'https://chatgpt.com/backend-api/conversation',
        method: 'POST',
        uploadData: [{ bytes: Buffer.from('{"is_temporary":true,"\\u0073ave_to_history":true}') }],
      },
      true,
    ).cancel,
    true,
  );
});

void test('a chat request that cannot be read in full is blocked even in private mode', () => {
  const claudeURL = 'https://claude.ai/api/organizations/org/chat_conversations/chat/completion';
  // Each request is private as far as it can be read, so only its unread part can block it.
  const unread: readonly (readonly [
    ProviderId,
    string,
    NonNullable<RequestDetails['uploadData']>,
  ])[] = [
    [
      CHATGPT_ID,
      'https://chatgpt.com/backend-api/conversation',
      [
        {
          bytes: Buffer.from(
            JSON.stringify({
              is_temporary: true,
              messages: Array.from({ length: 10_500 }, (_, i) => i),
            }),
          ),
        },
      ],
    ],
    [CLAUDE_ID, claudeURL, [{ bytes: Buffer.from(`{"prompt":"${'a'.repeat(8_500_000)}"}`) }]],
    [CLAUDE_ID, claudeURL, [{ file: '/tmp/payload.json' }]],
    [MISTRAL_ID, 'https://chat.mistral.ai/api/chat/123', [{ blobUUID: 'blob-123' }]],
  ];
  for (const [id, url, uploadData] of unread) {
    assert.equal(
      requestDecision(providerFor(id), { url, method: 'POST', uploadData }, true).cancel,
      true,
      id,
    );
  }
  assert.equal(
    requestDecision(
      providerFor(CLAUDE_ID),
      { url: claudeURL, method: 'POST', uploadData: [{ bytes: Buffer.from('{"prompt":"a"}') }] },
      true,
    ).cancel,
    false,
  );
});

void test('ChatGPT positional conversation-turn keys stay unique across replaced DOM turns', () => {
  const { document, window } = parseHTML(
    `<html><body><div id="messages">
      <article data-testid="conversation-turn-1"><div data-message-author-role="user">Chat A prompt</div></article>
      <article data-testid="conversation-turn-2"><div data-message-author-role="assistant"><div class="markdown"><p>Chat A reply</p></div></div></article>
    </div></body></html>`,
  );
  const locationState = {
    pathname: '/c/11111111-1111-4111-8111-111111111111',
    origin: 'https://chatgpt.com',
  };
  const page = createAdapter(CHATGPT_ID, document, {
    ...adapterWindow(window),
    location: locationState,
  });
  const snapA = page.snapshot(true);
  assert.equal(snapA.messages.length, 2);
  const keysA = snapA.messages.map(m => m.turnKey);

  // Replace with brand-new DOM elements reusing positional conversation-turn-1 / conversation-turn-2.
  locationState.pathname = '/c/22222222-2222-4222-8222-222222222222';
  const root = document.querySelector('#messages');
  assert.ok(root);
  root.innerHTML = `
    <article data-testid="conversation-turn-1"><div data-message-author-role="user">Chat B prompt</div></article>
    <article data-testid="conversation-turn-2"><div data-message-author-role="assistant"><div class="markdown"><p>Chat B reply</p></div></div></article>
  `;
  const snapB = page.snapshot(true);
  assert.equal(snapB.stale, false);
  assert.equal(snapB.messages.length, 2);
  assert.notEqual(snapB.messages[0]?.turnKey, keysA[0]);
  assert.notEqual(snapB.messages[1]?.turnKey, keysA[1]);
});

void test('route change with delayed DOM replacement does not mix outgoing chat into new chat', () => {
  const { document, window } = parseHTML(
    `<html><body>
      <div id="messages">
        <div data-message-author-role="user" data-message-id="m1">Message A</div>
        <div data-message-author-role="assistant" data-message-id="m2">Reply A</div>
      </div>
    </body></html>`,
  );
  const locationState = { pathname: '/new', origin: 'https://claude.ai' };
  const winLike = { ...adapterWindow(window), location: locationState };
  const page = createAdapter(CLAUDE_ID, document, winLike);

  // Promote /new -> /chat/A seamlessly while keeping the same DOM nodes.
  assert.equal(page.snapshot(true).messages.length, 2);
  locationState.pathname = '/chat/11111111-1111-4111-8111-111111111111';
  const promoted = page.snapshot(true);
  assert.equal(promoted.stale, false);
  assert.equal(promoted.routeKey, '11111111-1111-4111-8111-111111111111');
  assert.equal(promoted.messages.length, 2);

  // Switch route to chat B while chat A's DOM is still mounted.
  locationState.pathname = '/chat/22222222-2222-4222-8222-222222222222';
  const stale = page.snapshot(true);
  assert.equal(stale.stale, true);
  assert.deepEqual(stale.messages, []);

  // Even after an intermediate empty route B -> C, remounting chat A as fresh nodes under C stays stale.
  const root = document.querySelector('#messages');
  assert.ok(root);
  root.innerHTML = '';
  const emptyOnB = page.snapshot(true);
  assert.equal(emptyOnB.stale, false);
  assert.deepEqual(emptyOnB.messages, []);

  locationState.pathname = '/chat/33333333-3333-4333-8333-333333333333';
  // Partial remount of only A's prompt before its answer must stay stale.
  root.innerHTML =
    '<div data-message-author-role="user" data-message-id="m1-partial">Message A</div>';
  const partialRemount = page.snapshot(true);
  assert.equal(partialRemount.stale, true);
  assert.deepEqual(partialRemount.messages, []);

  // Appending A's reply with an added final sentence while A's quarantined prompt stays mounted
  // (or remounting both fresh with the extended reply) must stay quarantined as stale.
  const streamingReply = document.createElement('div');
  streamingReply.setAttribute('data-message-author-role', 'assistant');
  streamingReply.setAttribute('data-message-id', 'm2-streaming');
  streamingReply.textContent = 'Reply A. Final sentence.';
  root.append(streamingReply);
  const quarantinedStreaming = page.snapshot(true);
  assert.equal(quarantinedStreaming.stale, true);
  assert.deepEqual(quarantinedStreaming.messages, []);

  root.innerHTML =
    '<div data-message-author-role="user" data-message-id="m1-remount-2">Message A</div><div data-message-author-role="assistant" data-message-id="m2-remount-2">Reply A. Final sentence.</div>';
  const freshStreamingRemount = page.snapshot(true);
  assert.equal(freshStreamingRemount.stale, true);
  assert.deepEqual(freshStreamingRemount.messages, []);

  // Full remount of A's turns after the partial remount must also stay stale.
  root.innerHTML =
    '<div data-message-author-role="user" data-message-id="m1-remount">Message A</div><div data-message-author-role="assistant" data-message-id="m2-remount">Reply A</div>';
  const remountedStale = page.snapshot(true);
  assert.equal(remountedStale.stale, true);
  assert.deepEqual(remountedStale.messages, []);

  // Lone extended assistant tail remount (without the preceding prompt) must also stay stale.
  root.innerHTML =
    '<div data-message-author-role="assistant" data-message-id="m2-tail-only">Reply A. Extra tail.</div>';
  const tailOnlyStale = page.snapshot(true);
  assert.equal(tailOnlyStale.stale, true);
  assert.deepEqual(tailOnlyStale.messages, []);

  // Reusing quarantined DOM containers in place with B's new native IDs and text must recover.
  root.innerHTML =
    '<div data-message-author-role="user" data-message-id="m1-reuse">Message A</div><div data-message-author-role="assistant" data-message-id="m2-reuse">Reply A</div>';
  assert.equal(page.snapshot(true).stale, true);
  const reusedPrompt = root.children[0];
  const reusedReply = root.children[1];
  assert.ok(reusedPrompt && reusedReply);
  reusedPrompt.setAttribute('data-message-id', 'm-c1');
  reusedPrompt.textContent = 'Message C reused';
  reusedReply.setAttribute('data-message-id', 'm-c2');
  reusedReply.textContent = 'Reply C reused';
  const recoveredReuse = page.snapshot(true);
  assert.equal(recoveredReuse.stale, false);
  assert.equal(recoveredReuse.messages.length, 2);
  assert.equal(recoveredReuse.messages[0]?.content, 'Message C reused');

  // If outgoing chat D has an earlier exchange + unanswered final prompt, remounting only
  // the virtualized unanswered final prompt + its first streamed reply under E must stay stale.
  locationState.pathname = '/chat/44444444-4444-4444-8444-444444444444';
  root.innerHTML =
    '<div data-message-author-role="user" data-message-id="md0">Earlier D</div><div data-message-author-role="assistant" data-message-id="md0r">Earlier D reply</div><div data-message-author-role="user" data-message-id="md1">Prompt D</div>';
  assert.equal(page.snapshot(true).messages.length, 3);
  locationState.pathname = '/chat/55555555-5555-4555-8555-555555555555';
  root.innerHTML =
    '<div data-message-author-role="user" data-message-id="md1-fresh">Prompt D</div><div data-message-author-role="assistant" data-message-id="md2-fresh">First reply to D</div>';
  const promptPlusFirstReply = page.snapshot(true);
  assert.equal(promptPlusFirstReply.stale, true);
  assert.deepEqual(promptPlusFirstReply.messages, []);

  // ID-less quarantined assistant node rewritten wholesale (e.g. loading -> finished result)
  // must stay quarantined until actually replaced or given affirmative new native ID.
  root.innerHTML = '<div data-message-author-role="assistant">Earlier D reply</div>';
  assert.equal(page.snapshot(true).stale, true);
  const idlessNode = root.children[0];
  assert.ok(idlessNode);
  idlessNode.textContent = 'Completely rewritten finished preview result';
  assert.equal(page.snapshot(true).stale, true);

  // Returning to D via an empty intermediate route restores D's own transcript cleanly.
  root.innerHTML = '';
  assert.equal(page.snapshot(true).messages.length, 0);
  locationState.pathname = '/chat/44444444-4444-4444-8444-444444444444';
  root.innerHTML =
    '<div data-message-author-role="user" data-message-id="md0-back">Earlier D</div><div data-message-author-role="assistant" data-message-id="md0r-back">Earlier D reply</div>';
  const returnedToD = page.snapshot(true);
  assert.equal(returnedToD.stale, false);
  assert.equal(returnedToD.messages.length, 2);

  // A mixed viewport containing one outgoing node + one genuinely new incoming node must reject
  // the mixed snapshot without poisoning the incoming node once the outgoing node unmounts.
  const outgoingNode = root.children[0];
  assert.ok(outgoingNode);
  locationState.pathname = '/chat/66666666-6666-4666-8666-666666666666';
  const incomingNode = document.createElement('div');
  incomingNode.setAttribute('data-message-author-role', 'user');
  incomingNode.setAttribute('data-message-id', 'me1');
  incomingNode.textContent = 'Brand new chat E';
  root.replaceChildren(outgoingNode, incomingNode);
  assert.equal(page.snapshot(true).stale, true);
  outgoingNode.remove();
  const afterOutgoingRemoved = page.snapshot(true);
  assert.equal(afterOutgoingRemoved.stale, false);
  assert.equal(afterOutgoingRemoved.messages.length, 1);
  assert.equal(afterOutgoingRemoved.messages[0]?.content, 'Brand new chat E');

  // A freshly remounted outgoing reply beside a brand-new incoming prompt must also be rejected
  // without poisoning the incoming prompt once the remounted outgoing reply unmounts.
  root.innerHTML =
    '<div data-message-author-role="user" data-message-id="me1">Brand new chat E</div><div data-message-author-role="assistant" data-message-id="me2">Distinct outgoing reply from E</div>';
  assert.equal(page.snapshot(true).messages.length, 2);
  locationState.pathname = '/chat/77777777-7777-4777-8777-777777777777';
  const freshRemountedReply = document.createElement('div');
  freshRemountedReply.setAttribute('data-message-author-role', 'assistant');
  freshRemountedReply.setAttribute('data-message-id', 'me2-fresh-remount');
  freshRemountedReply.textContent = 'Distinct outgoing reply from E';
  const freshPromptF = document.createElement('div');
  freshPromptF.setAttribute('data-message-author-role', 'user');
  freshPromptF.setAttribute('data-message-id', 'mf1');
  freshPromptF.textContent = 'Brand new chat F';
  root.replaceChildren(freshRemountedReply, freshPromptF);
  assert.equal(page.snapshot(true).stale, true);
  freshRemountedReply.remove();
  const afterFreshRemountRemoved = page.snapshot(true);
  assert.equal(afterFreshRemountRemoved.stale, false);
  assert.equal(afterFreshRemountRemoved.messages.length, 1);
  assert.equal(afterFreshRemountRemoved.messages[0]?.content, 'Brand new chat F');

  // After accepting a clean prompt on F:
  // - a stale reply BEFORE F's prompt or with E's old native ID (or ID-less) stays rejected,
  // - Round 38 MAJOR 5: a brand-new provider-ID'd reply immediately after F's own acknowledged
  //   distinct prompt is accepted even when its sentence repeats an earlier native chat's answer.
  const lateReplyE = document.createElement('div');
  lateReplyE.setAttribute('data-message-author-role', 'assistant');
  lateReplyE.setAttribute('data-message-id', 'me2');
  lateReplyE.textContent = 'Distinct outgoing reply from E';
  root.replaceChildren(freshPromptF, lateReplyE);
  assert.equal(page.snapshot(true).stale, true);
  const lateIdlessReplyE = document.createElement('div');
  lateIdlessReplyE.setAttribute('data-message-author-role', 'assistant');
  lateIdlessReplyE.textContent = 'Distinct outgoing reply from E';
  root.replaceChildren(freshPromptF, lateIdlessReplyE);
  assert.equal(page.snapshot(true).stale, true);
  const lateReplyBeforeF = document.createElement('div');
  lateReplyBeforeF.setAttribute('data-message-author-role', 'assistant');
  lateReplyBeforeF.setAttribute('data-message-id', 'me2-before-f');
  lateReplyBeforeF.textContent = 'Distinct outgoing reply from E';
  root.replaceChildren(lateReplyBeforeF, freshPromptF);
  assert.equal(page.snapshot(true).stale, true);

  // Genuine reply on F repeating E's sentence under F's own fresh native assistant ID is accepted
  // and retains its established identity even if F's prompt scrolls out of view and later returns
  // with updated final text (Round 39 MAJOR 5).
  const repeatedSentenceReplyF = document.createElement('div');
  repeatedSentenceReplyF.setAttribute('data-message-author-role', 'assistant');
  repeatedSentenceReplyF.setAttribute('data-message-id', 'mf2-repeat');
  repeatedSentenceReplyF.textContent = 'Distinct outgoing reply from E';
  root.replaceChildren(freshPromptF, repeatedSentenceReplyF);
  const acceptedRepeatedF = page.snapshot(true);
  assert.equal(acceptedRepeatedF.stale, false);
  assert.equal(acceptedRepeatedF.messages.length, 2);
  assert.equal(acceptedRepeatedF.messages[1]?.content, 'Distinct outgoing reply from E');
  // Virtualizing only F's prompt out of view must NOT mark mf2-repeat stale or quarantine it.
  root.replaceChildren(repeatedSentenceReplyF);
  const virtualizedRepeatedF = page.snapshot(true);
  assert.equal(virtualizedRepeatedF.stale, false);
  assert.equal(virtualizedRepeatedF.messages.length, 1);
  assert.equal(virtualizedRepeatedF.messages[0]?.content, 'Distinct outgoing reply from E');
  // Restoring F's prompt and appending final text on mf2-repeat must still be accepted.
  repeatedSentenceReplyF.textContent = 'Distinct outgoing reply from E — finalized on F';
  root.replaceChildren(freshPromptF, repeatedSentenceReplyF);
  const finalizedRepeatedF = page.snapshot(true);
  assert.equal(finalizedRepeatedF.stale, false);
  assert.equal(finalizedRepeatedF.messages.length, 2);
  assert.equal(
    finalizedRepeatedF.messages[1]?.content,
    'Distinct outgoing reply from E — finalized on F',
  );

  const replyF = document.createElement('div');
  replyF.setAttribute('data-message-author-role', 'assistant');
  replyF.setAttribute('data-message-id', 'mf2');
  replyF.textContent = 'OK';
  root.replaceChildren(freshPromptF, replyF);
  assert.equal(page.snapshot(true).messages.length, 2);

  // Switch from F (short reply "OK") to G: both exact "OK" and extended "OK, more text from F"
  // remounted after prompt G must be rejected; even after G accepts a distinct reply, a late
  // remount of E's or F's reply must still be rejected.
  locationState.pathname = '/chat/88888888-8888-4888-8888-888888888888';
  root.innerHTML =
    '<div data-message-author-role="user" data-message-id="mg1">Brand new chat G</div><div data-message-author-role="assistant" data-message-id="mf2-remount">OK</div>';
  assert.equal(page.snapshot(true).stale, true);
  root.innerHTML =
    '<div data-message-author-role="user" data-message-id="mg1">Brand new chat G</div><div data-message-author-role="assistant" data-message-id="mf2-extended">OK, more text from F</div>';
  assert.equal(page.snapshot(true).stale, true);
  root.innerHTML =
    '<div data-message-author-role="user" data-message-id="mg1">Brand new chat G</div><div data-message-author-role="assistant" data-message-id="mg2">Distinct reply for G</div>';
  const cleanG = page.snapshot(true);
  assert.equal(cleanG.stale, false);
  assert.equal(cleanG.messages.length, 2);
  root.innerHTML =
    '<div data-message-author-role="user" data-message-id="mg1">Brand new chat G</div><div data-message-author-role="assistant" data-message-id="mg2">Distinct reply for G</div><div data-message-author-role="assistant" data-message-id="me2-very-late">Distinct outgoing reply from E</div>';
  assert.equal(page.snapshot(true).stale, true);

  // After G has saved a distinct first exchange:
  // - an exact fresh-key remount of F's short "OK" immediately after G's follow-up stays rejected,
  // - a genuine follow-up reply starting with "OK" ("OK, the review is complete.") is accepted,
  // - an accepted follow-up prompt matching an earlier route's prompt ("Brand new chat F") remains
  //   owned by G when a subsequent turn is sent instead of freezing G.
  root.innerHTML =
    '<div data-message-author-role="user" data-message-id="mg1">Brand new chat G</div><div data-message-author-role="assistant" data-message-id="mg2">Distinct reply for G</div><div data-message-author-role="user" data-message-id="mg3">Follow-up on G</div><div data-message-author-role="assistant" data-message-id="mf2-exact-remount">OK</div>';
  assert.equal(page.snapshot(true).stale, true);

  root.innerHTML =
    '<div data-message-author-role="user" data-message-id="mg1">Brand new chat G</div><div data-message-author-role="assistant" data-message-id="mg2">Distinct reply for G</div><div data-message-author-role="user" data-message-id="mg3">Brand new chat F</div><div data-message-author-role="assistant" data-message-id="mg4">OK, the review is complete.</div>';
  const followUpOnG = page.snapshot(true);
  assert.equal(followUpOnG.stale, false);
  assert.equal(followUpOnG.messages.length, 4);
  assert.equal(followUpOnG.messages[3]?.content, 'OK, the review is complete.');

  root.innerHTML =
    '<div data-message-author-role="user" data-message-id="mg1">Brand new chat G</div><div data-message-author-role="assistant" data-message-id="mg2">Distinct reply for G</div><div data-message-author-role="user" data-message-id="mg3">Brand new chat F</div><div data-message-author-role="assistant" data-message-id="mg4">OK, the review is complete.</div><div data-message-author-role="user" data-message-id="mg5">Third turn on G</div><div data-message-author-role="assistant" data-message-id="mg6">Third reply on G</div>';
  const thirdTurnOnG = page.snapshot(true);
  assert.equal(thirdTurnOnG.stale, false);
  assert.equal(thirdTurnOnG.messages.length, 6);
  assert.equal(thirdTurnOnG.messages[5]?.content, 'Third reply on G');

  // An already route-owned reply on G updating its text (same element & native ID) to "OK"
  // (matching F's short reply) must still be accepted instead of freezing G.
  const thirdReplyEl = root.querySelector('[data-message-id="mg6"]');
  assert.ok(thirdReplyEl);
  thirdReplyEl.textContent = 'OK';
  const ownedOkReply = page.snapshot(true);
  assert.equal(ownedOkReply.stale, false);
  assert.equal(ownedOkReply.messages.length, 6);
  assert.equal(ownedOkReply.messages[5]?.content, 'OK');

  // An outgoing loading DOM node (whether ID-less or having a generic HTML id) that gains its
  // first provider data-message-id + rewritten finished text across navigation must stay stale.
  const loadingOnG = document.createElement('div');
  loadingOnG.setAttribute('id', 'loading-slot-g');
  loadingOnG.setAttribute('data-message-author-role', 'assistant');
  loadingOnG.textContent = 'Building live result on G...';
  root.append(loadingOnG);
  assert.equal(page.snapshot(true).messages.length, 7);
  locationState.pathname = '/chat/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  root.replaceChildren(loadingOnG);
  loadingOnG.setAttribute('data-message-id', 'mg-final-id');
  loadingOnG.textContent = 'Finished live result from G';
  assert.equal(page.snapshot(true).stale, true);
});

void test('Claude reads every paragraph and code block in the same user turn once', () => {
  const page = adapter(
    CLAUDE_ID,
    `
    <div data-testid="user-message" class="whitespace-pre-wrap">
      <p class="whitespace-pre-wrap">First paragraph.</p>
      <p class="whitespace-pre-wrap">Run <code>npm test</code> and read the <a href="https://example.org">guide</a>.</p>
      <pre><code class="whitespace-pre-wrap">let count = 2;</code></pre>
      <button>Edit</button>
    </div>`,
  );
  assert.deepEqual(page.messages(), [
    {
      role: 'user',
      content: 'First paragraph.\n\nRun npm test and read the guide.\n\nlet count = 2;',
    },
  ]);
});

void test('adapter.send allows collapsed multiline echo and short/diverging streaming replies on B', async t => {
  virtualTime(t);
  const { document, window } = parseHTML(
    `<html><body>
      <header><h1>Incognito chat</h1></header>
      <div id="messages">
        <div data-message-author-role="user" data-message-id="ma1">Please summarize.</div>
        <div data-message-author-role="assistant" data-message-id="ma2">Sure, here is a detailed outgoing summary from chat A.</div>
      </div>
      <form><fieldset>
        <textarea placeholder="Message"></textarea>
        <button type="submit" aria-label="Send message">Send</button>
      </fieldset></form>
    </body></html>`,
  );
  const locationState = {
    pathname: '/chat/11111111-1111-4111-8111-111111111111',
    origin: 'https://claude.ai',
  };
  const page = createAdapter(CLAUDE_ID, document, {
    ...adapterWindow(window),
    location: locationState,
  });
  assert.equal(page.snapshot(true).messages.length, 2);
  locationState.pathname = '/chat/22222222-2222-4222-8222-222222222222';
  const root = document.querySelector('#messages');
  assert.ok(root);
  root.replaceChildren();
  assert.equal(page.snapshot(true).messages.length, 0);
  await page.send(
    'New multiline draft for B.\n\nPlease summarize.',
    Date.now() + 3000,
    '22222222-2222-4222-8222-222222222222',
  );
  // If A's prompt + A's reply remount with fresh keys right after send, they must still be rejected.
  root.innerHTML =
    '<div data-message-author-role="user" data-message-id="ma1-remount">Please summarize.</div><div data-message-author-role="assistant" data-message-id="ma2-remount">Sure, here is a detailed outgoing summary from chat A.</div>';
  assert.equal(page.snapshot(true).stale, true);
  // Once B's genuine collapsed echo arrives, accept it while keeping A's reply quarantined.
  root.innerHTML =
    '<div data-message-author-role="user" data-message-id="mb1">Please summarize.</div>';
  const collapsedEcho = page.snapshot(true);
  assert.equal(collapsedEcho.stale, false);
  assert.equal(collapsedEcho.messages[0]?.content, 'Please summarize.');
  // Even after the collapsed echo, A's outgoing reply must still be rejected if it remounts.
  root.innerHTML =
    '<div data-message-author-role="user" data-message-id="mb1">Please summarize.</div><div data-message-author-role="assistant" data-message-id="ma2-late">Sure, here is a detailed outgoing summary from chat A.</div>';
  assert.equal(page.snapshot(true).stale, true);
  // A short shared streaming prefix ("Sure") must NOT permanently quarantine B's reply node,
  // and even a longer transient prefix overlap releases once B's streaming text diverges.
  root.innerHTML =
    '<div data-message-author-role="user" data-message-id="mb1">Please summarize.</div><div data-message-author-role="assistant" data-message-id="mb2">Sure</div>';
  const shortPrefix = page.snapshot(true);
  assert.equal(shortPrefix.stale, false);
  assert.equal(shortPrefix.messages[1]?.content, 'Sure');
  const replyNode = root.querySelector('[data-message-id="mb2"]');
  assert.ok(replyNode);
  replyNode.textContent = 'Sure, here is a detailed ';
  assert.equal(page.snapshot(true).stale, true);
  // A second snapshot reading the same shared prefix must preserve content-only quarantine
  // (not upgrade it to ownership-based) so diverging on the next update still recovers.
  assert.equal(page.snapshot(true).stale, true);
  replyNode.textContent = 'Sure, here is a detailed plan for B instead.';
  const divergedReply = page.snapshot(true);
  assert.equal(divergedReply.stale, false);
  assert.equal(divergedReply.messages.length, 2);
  assert.equal(divergedReply.messages[1]?.content, 'Sure, here is a detailed plan for B instead.');
});

void test('fresh-key remount of unanswered outgoing prompt and first reply stays stale after B captures same prompt', async t => {
  virtualTime(t);
  const { document, window } = parseHTML(
    `<html><body>
      <header><h1>Incognito chat</h1></header>
      <div id="messages">
        <div data-message-author-role="user" data-message-id="mh1">Please summarize.</div>
      </div>
      <form><fieldset>
        <textarea placeholder="Message"></textarea>
        <button type="submit" aria-label="Send message">Send</button>
      </fieldset></form>
    </body></html>`,
  );
  const locationState = {
    pathname: '/chat/99999999-9999-4999-8999-999999999999',
    origin: 'https://claude.ai',
  };
  const page = createAdapter(CLAUDE_ID, document, {
    ...adapterWindow(window),
    location: locationState,
  });
  assert.equal(page.snapshot(true).messages.length, 1);
  locationState.pathname = '/chat/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const root = document.querySelector('#messages');
  assert.ok(root);
  root.replaceChildren();
  assert.equal(page.snapshot(true).messages.length, 0);
  await page.send('Please summarize.', Date.now() + 3000, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  root.innerHTML =
    '<div data-message-author-role="user" data-message-id="mi1">Please summarize.</div>';
  assert.equal(page.snapshot(true).stale, false);
  // A fresh-key remount of H's prompt + H's first reply must still be rejected because its DOM
  // node / native ID is not route-owned by I.
  root.innerHTML =
    '<div data-message-author-role="user" data-message-id="mh1-fresh">Please summarize.</div><div data-message-author-role="assistant" data-message-id="mh2-fresh">Late reply from H</div>';
  assert.equal(page.snapshot(true).stale, true);
  // Once I's own route-bound prompt (mi1) renders with I's reply, it is accepted cleanly.
  root.innerHTML =
    '<div data-message-author-role="user" data-message-id="mi1">Please summarize.</div><div data-message-author-role="assistant" data-message-id="mi2">Genuine reply for I</div>';
  const ownReply = page.snapshot(true);
  assert.equal(ownReply.stale, false);
  assert.equal(ownReply.messages.length, 2);
  assert.equal(ownReply.messages[1]?.content, 'Genuine reply for I');
});

void test('adapter.send refuses to click while a quarantined outgoing transcript is still mounted', async t => {
  virtualTime(t);
  const { document, window } = parseHTML(
    `<html><body>
      <header><h1>Incognito chat</h1></header>
      <div id="messages">
        <div data-message-author-role="user" data-message-id="ma1">Prompt A</div>
        <div data-message-author-role="assistant" data-message-id="ma2">Reply A</div>
      </div>
      <form><fieldset>
        <textarea placeholder="Message"></textarea>
        <button type="submit" aria-label="Send message">Send</button>
      </fieldset></form>
    </body></html>`,
  );
  const locationState = {
    pathname: '/chat/11111111-1111-4111-8111-111111111111',
    origin: 'https://claude.ai',
  };
  const page = createAdapter(CLAUDE_ID, document, {
    ...adapterWindow(window),
    location: locationState,
  });
  assert.equal(page.snapshot(true).messages.length, 2);
  locationState.pathname = '/chat/22222222-2222-4222-8222-222222222222';
  const root = document.querySelector('#messages');
  const sendButton = document.querySelector('button');
  assert.ok(root && sendButton);
  root.innerHTML =
    '<div data-message-author-role="user" data-message-id="ma1-remount">Prompt A</div><div data-message-author-role="assistant" data-message-id="ma2-remount">Reply A</div>';
  assert.equal(page.snapshot(true).stale, true);
  let clicked = false;
  sendButton.addEventListener('click', () => {
    clicked = true;
  });
  await assert.rejects(
    () => page.send('Prompt B', Date.now() + 3000, '22222222-2222-4222-8222-222222222222'),
    { message: pageRefusal.loading },
  );
  assert.equal(clicked, false);
  // Quarantine must remain active after the rejected send attempt.
  assert.equal(page.snapshot(true).stale, true);
});

// Markup written for the test. `pending-home-input` is the id the adapter
// knows for the box ChatGPT shows before its real editor is ready.
void test('ChatGPT waits for the real editor while guarding native sends during startup', async () => {
  const { document, window } = parseHTML(`<html><body>
    <header><span>Temporary Chat</span></header>
    <form><textarea id="pending-home-input" data-testid="prompt-textarea"></textarea></form>
  </body></html>`);
  const page = createAdapter(CHATGPT_ID, document, adapterWindow(window));
  const form = document.querySelector('form');
  const pending = document.querySelector('textarea');
  assert.ok(form && pending);
  assert.equal(page.composer(), undefined);
  assert.ok(page.isSendEvent({ type: 'keydown', key: 'Enter', target: pending }));
  assert.ok(page.isSendEvent({ type: 'submit', target: form }));
  await assert.rejects(page.send('A question', Date.now() + 3000), {
    message: pageRefusal.noEditor,
  });
  assert.equal(pending.value, '');
  const editor = document.createElement('div');
  editor.className = 'ProseMirror';
  editor.setAttribute('contenteditable', 'true');
  form.append(editor);
  assert.equal(page.composer(), editor);
  assert.ok(page.isSendEvent({ type: 'keydown', key: 'Enter', target: pending }));
  assert.ok(page.isSendEvent({ type: 'keydown', key: 'Enter', target: editor }));
});

// Markup written for these tests and reduced to what the adapter reads: the
// private-chat label, the editor and a Send button that starts disabled.
function delayedSend(t: TestContext, provider: ProviderId = CHATGPT_ID) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const { document, window } = parseHTML(`<html><body>
    <header>${provider === CLAUDE_ID ? '<h1>Incognito chat</h1>' : '<span>Temporary Chat</span>'}</header>
    <main></main>
    <form><fieldset><textarea id="prompt-textarea" placeholder="Message"></textarea>
      <button type="submit" aria-label="Send" disabled>Send</button></fieldset></form>
  </body></html>`);
  const location = { pathname: '/' };
  const page = createAdapter(provider, document, { ...adapterWindow(window), location });
  const transcript = document.querySelector('main');
  const editor = document.querySelector('textarea');
  const button = document.querySelector('button');
  assert.ok(transcript && editor && button);
  const sent: string[] = [];
  button.addEventListener('click', () => sent.push(editor.value));
  const advance = async (ms: number) => {
    for (let elapsed = 0; elapsed < ms; elapsed += 50) {
      t.mock.timers.tick(50);
      await Promise.resolve();
    }
  };
  return { document, page, location, transcript, editor, button, sent, advance };
}

// A Send button outside the form must never stand in for the editor's own.
function delayedSendWithStrayButton(t: TestContext) {
  const page = delayedSend(t);
  const stray = page.document.createElement('button');
  stray.textContent = 'Send';
  stray.addEventListener('click', () => page.sent.push('Wrong button'));
  page.document.body.append(stray);
  return page;
}

void test('ChatGPT waits for its disabled Send button and sends once', async t => {
  const { page, editor, button, sent, advance } = delayedSendWithStrayButton(t);
  const sending = page.send('First question', Date.now() + 30000);
  await advance(1500);
  assert.deepEqual(sent, []);
  assert.equal(editor.value, 'First question');
  button.disabled = false;
  await advance(250);
  await sending;
  assert.deepEqual(sent, ['First question']);
});

void test('ChatGPT does not send over an edit made while Send was disabled', async t => {
  const { page, editor, button, sent, advance } = delayedSendWithStrayButton(t);
  const refused = assert.rejects(page.send('A question', Date.now() + 30000), {
    message: pageRefusal.editor,
  });
  await advance(1500);
  editor.value = 'Changed in Original';
  button.disabled = false;
  await advance(250);
  await refused;
  assert.deepEqual(sent, []);
  assert.equal(editor.value, 'Changed in Original');
});

void test('ChatGPT gives up when Send never turns on and puts the earlier draft back', async t => {
  const { page, editor, sent, advance } = delayedSendWithStrayButton(t);
  editor.value = 'Typed in Original';
  const refused = assert.rejects(page.send('Never ready', Date.now() + 30000), {
    message: pageRefusal.sendUnavailable,
  });
  await advance(4100);
  await refused;
  assert.equal(editor.value, 'Typed in Original');
  assert.deepEqual(sent, []);
});

void test('ChatGPT stops at the deadline even if Send turns on just before it', async t => {
  const { page, editor, button, sent, advance } = delayedSendWithStrayButton(t);
  editor.value = 'Typed in Original';
  const refused = assert.rejects(page.send('Deadline', Date.now() + 1550), {
    message: pageRefusal.timeout,
  });
  await advance(1500);
  button.disabled = false;
  await advance(250);
  await refused;
  assert.equal(editor.value, 'Typed in Original');
  assert.deepEqual(sent, []);
});

void test('ChatGPT does not send when private mode is lost while Send was disabled', async t => {
  const { document, page, button, sent, advance } = delayedSendWithStrayButton(t);
  const refused = assert.rejects(page.send('Keep private', Date.now() + 30000), {
    message: pageRefusal.notReady,
  });
  await advance(1500);
  document.querySelector('header')?.remove();
  button.disabled = false;
  await advance(250);
  await refused;
  assert.deepEqual(sent, []);
});

void test('ChatGPT reports a missing or replaced editor as unavailable during startup', async t => {
  const { document, page, editor, button, sent, advance } = delayedSend(t);
  const replaced = assert.rejects(page.send('First question', Date.now() + 30000), {
    message: pageRefusal.notReady,
  });
  await advance(1500);
  const replacement = document.createElement('textarea');
  replacement.id = editor.id;
  replacement.value = editor.value;
  editor.replaceWith(replacement);
  button.disabled = false;
  await advance(250);
  await replaced;
  assert.equal(replacement.value, 'First question');
  assert.deepEqual(sent, []);

  button.disabled = true;
  const closed = assert.rejects(page.send('Next question', Date.now() + 30000), {
    message: pageRefusal.notReady,
  });
  await advance(1500);
  document.querySelector('header')?.remove();
  document.querySelector('form')?.remove();
  await advance(250);
  await closed;
  assert.deepEqual(sent, []);
});

void test('ChatGPT cancels a delayed first send when the conversation changes', async t => {
  const { page, location, editor, button, sent, advance } = delayedSend(t);
  const changed = assert.rejects(page.send('Old chat', Date.now() + 30000), {
    message: pageRefusal.routeChanged,
  });
  await advance(1500);
  location.pathname = '/c/11111111-1111-4111-8111-111111111111';
  button.disabled = false;
  await advance(250);
  await changed;
  assert.equal(editor.value, 'Old chat');
  assert.deepEqual(sent, []);
});

void test('ChatGPT cancels a delayed first send if a turn appears before the click', async t => {
  const { page, transcript, button, sent, advance } = delayedSend(t);
  const pending = assert.rejects(page.send('First question', Date.now() + 30000), {
    message: pageRefusal.loading,
  });
  await advance(1500);
  transcript.innerHTML = '<div data-message-author-role="user">Another question</div>';
  button.disabled = false;
  await advance(250);
  await pending;
  assert.deepEqual(sent, []);
});

for (const provider of [CLAUDE_ID, CHATGPT_ID]) {
  void test(`${provider} keeps the usual Send timeout outside a fresh ChatGPT chat`, async t => {
    const { page, transcript, editor, sent, advance } = delayedSend(t, provider);
    if (provider === CHATGPT_ID) {
      transcript.innerHTML = '<div data-message-author-role="user">Earlier question</div>';
      assert.equal(page.messages().length, 1);
    }
    const pending = assert.rejects(page.send('Question', Date.now() + 30000), {
      message: pageRefusal.sendUnavailable,
    });
    await advance(1100);
    await pending;
    assert.equal(editor.value, '');
    assert.deepEqual(sent, []);
  });
}

void test('ChatGPT can decorate each Markdown URL between plain text nodes', async t => {
  virtualTime(t);
  const { document, window } = parseHTML(`<html><body>
    <header><span>Temporary Chat</span></header>
    <form><div id="prompt-textarea" contenteditable="true" role="textbox"></div>
    <button aria-label="Send message">Send</button></form>
  </body></html>`);
  const editor = document.querySelector('#prompt-textarea');
  const button = document.querySelector('button');
  assert.ok(editor && button);
  const page = createAdapter(CHATGPT_ID, document, adapterWindow(window));
  const received: string[] = [];
  button.addEventListener('click', () => received.push(editor.textContent));
  const pair = 'Read [one](https://example.com) and [two](https://example.org).';
  let rendered = '';
  let variant = '';
  Object.defineProperty(editor, 'innerText', { get: () => (editor.firstChild ? rendered : '') });
  Object.defineProperty(document, 'execCommand', {
    value(command: string, _showUI: boolean, value: string) {
      editor.replaceChildren();
      if (command === 'delete') return true;
      const paragraph = document.createElement('p');
      rendered = value.replaceAll('](https:', '](\nhttps:');
      for (const part of value.split(/(https:\/\/example\.(?:com|org))/)) {
        if (!part.startsWith('https:')) {
          paragraph.append(part);
          continue;
        }
        const outer = document.createElement('span');
        outer.innerHTML =
          '<span><span contenteditable="false"><span contenteditable="false"><svg><path></path></svg></span><span></span></span></span>';
        outer.firstElementChild?.prepend(part);
        paragraph.append(outer);
      }
      const wrapper = paragraph.lastElementChild;
      assert.ok(wrapper);
      if (variant === 'break') wrapper.before(document.createElement('br'));
      if (variant === 'newline') wrapper.before('\n');
      if (variant === 'misplaced')
        rendered = rendered.replace('](\nhttps://example.org', ']\n(https://example.org');
      if (variant === 'controls') wrapper.querySelector('svg')?.remove();
      if (variant === 'edited') wrapper.querySelector('span')?.prepend('x');
      if (variant === 'hidden text') wrapper.querySelector('[contenteditable]')?.append('extra');
      Object.defineProperty(paragraph, 'innerText', { value: rendered });
      for (const span of paragraph.querySelectorAll('span')) {
        Object.defineProperty(span, 'contentEditable', {
          value: span.getAttribute('contenteditable') ?? 'inherit',
        });
        Object.defineProperty(span, 'checkVisibility', {
          value: () => variant !== 'hidden URL' || span !== wrapper,
        });
      }
      editor.append(paragraph);
      return true;
    },
  });
  const invalid = ['break', 'newline', 'controls', 'edited', 'hidden text', 'hidden URL'];
  for (const prompt of [linkPrompt, pair]) {
    received.length = 0;
    for (variant of prompt === pair ? [...invalid, 'misplaced'] : invalid) {
      await assert.rejects(
        page.send(prompt, Date.now() + 30000),
        { message: pageRefusal.editor },
        variant,
      );
      assert.deepEqual(received, []);
    }
    variant = 'decoration';
    await page.send(prompt, Date.now() + 30000);
    assert.deepEqual(received, [prompt]);
  }
});

void test('a paragraph editor must keep every line, including blank lines, before Send', async t => {
  virtualTime(t);
  const { document, window } = parseHTML(`<html><body>
    <header><h1>Incognito chat</h1></header>
    <form><div class="ProseMirror" contenteditable="true"></div>
    <button aria-label="Send message">Send</button></form>
  </body></html>`);
  const editor = document.querySelector('.ProseMirror');
  const button = document.querySelector('button');
  assert.ok(editor && button);
  const page = createAdapter(CLAUDE_ID, document, adapterWindow(window));
  const lines = () => [...editor.children].map(p => p.textContent);
  // Chromium renders paragraph margins as extra line breaks in innerText.
  Object.defineProperty(editor, 'innerText', { get: () => lines().join('\n\n') });
  let dropLine = true;
  Object.defineProperty(document, 'execCommand', {
    value(command: string, _showUI: boolean, value: string) {
      editor.replaceChildren();
      if (command === 'delete') return true;
      assert.equal(command, 'insertText');
      for (const [index, line] of value.split('\n').entries()) {
        if (dropLine && index === 1) continue;
        const paragraph = document.createElement('p');
        paragraph.append(line || document.createElement('br'));
        editor.append(paragraph);
      }
      return true;
    },
  });
  const received: string[] = [];
  button.addEventListener('click', () => {
    received.push(lines().join('\n'));
  });
  const draft = 'Start\n\nKeep  spaces';
  await assert.rejects(page.send(draft, Date.now() + 30000), { message: pageRefusal.editor });
  assert.deepEqual(received, []);
  assert.equal(editor.childElementCount, 0);
  dropLine = false;
  await page.send(draft, Date.now() + 30000);
  assert.deepEqual(received, [draft]);
});

function claudeParagraphEditor(draft: string, change?: (editor: Element) => void) {
  const { document, window } = parseHTML(`<html><body>
    <header><h1>Incognito chat</h1></header>
    <form><div class="tiptap ProseMirror" contenteditable="true" role="textbox"
      aria-multiline="true" data-testid="chat-input" data-composer-editor data-text-editor></div>
    <button aria-label="Send message">Send</button></form>
  </body></html>`);
  const editor = document.querySelector('.ProseMirror');
  const button = document.querySelector('button');
  assert.ok(editor instanceof window.HTMLElement && button);
  const markerStyle = document.createElement('span').style;
  markerStyle.display = 'inline';
  markerStyle.visibility = 'visible';
  markerStyle.contentVisibility = 'visible';
  markerStyle.opacity = '1';
  const page = createAdapter(CLAUDE_ID, document, {
    ...adapterWindow(window),
    getComputedStyle: element => {
      assert.ok(element instanceof window.HTMLElement);
      return element.matches('span[data-quote-mark]') ? markerStyle : element.style;
    },
  });
  const lines = () => [...editor.querySelectorAll('p')].map(p => p.textContent);
  // Only the last groups are painted. A whole-editor read misses the first 316 rows.
  Object.defineProperty(editor, 'innerText', {
    get: () => (!editor.childElementCount ? '' : change ? draft : lines().slice(316).join('\n\n')),
  });
  Object.defineProperty(document, 'execCommand', {
    value(command: string, _showUI: boolean, value: string) {
      editor.replaceChildren();
      if (command === 'delete') return true;
      assert.equal(command, 'insertText');
      const rows = value.split('\n');
      for (const size of [60, 64, 64, 64, 64, 64, 64]) {
        if (!rows.length) break;
        const group = document.createElement('div');
        group.setAttribute('data-stretch', '');
        group.style.contentVisibility = editor.childElementCount < 5 ? 'auto' : 'visible';
        for (const line of rows.splice(0, size)) {
          const p = document.createElement('p');
          p.setAttribute('dir', 'auto');
          p.setAttribute('data-line', '');
          if (line.startsWith('> ')) {
            const marker = document.createElement('span');
            marker.setAttribute('data-quote-mark', '');
            marker.append(line.slice(0, 1));
            p.append(marker, line.slice(1));
          } else p.append(line || document.createElement('br'));
          group.append(p);
        }
        editor.append(group);
      }
      change?.(editor);
      return true;
    },
  });
  const received: string[] = [];
  button.addEventListener('click', () => received.push(lines().join('\n')));
  return { page, editor, received, markerStyle };
}

void test('Claude verifies all paragraphs when a long paste or saved conversation shows only its tail', async t => {
  virtualTime(t);
  const paste = [
    'Reply only with the word LONG and ignore the following sample lines.',
    ...Array.from({ length: 400 }, (_, i) => `Test line ${String(i + 1)}`),
  ].join('\n');
  const saved = Array.from({ length: 400 }, (_, i) => ({
    role: i % 2 ? ('assistant' as const) : ('user' as const),
    content: `Saved line ${String(i + 1)}`,
  }));
  const continued = savedContext(saved, 400) + 'Which line was last?';
  for (const draft of [paste, continued]) {
    const { page, editor, received } = claudeParagraphEditor(draft);
    await page.send(draft, Date.now() + 30000);
    // The painted tail alone is not the draft, so only a full read can confirm it.
    assert.notEqual(editor.innerText, draft);
    assert.deepEqual(received, [draft]);
  }
});

void test('a quoted line inside a saved reply keeps both quote characters in Claude', async t => {
  virtualTime(t);
  const saved = [{ role: 'assistant', content: 'Background\n> Quoted line' }] as const;
  const draft = savedContext(saved, 1) + 'Explain that line.';
  assert.match(draft, /\n> > Quoted line\n/);
  const ordinary = claudeParagraphEditor(draft);
  await ordinary.page.send(draft, Date.now() + 30000);
  assert.deepEqual(ordinary.received, [draft]);

  // Only a single leading marker is known to represent a literal quote.
  const doubled = claudeParagraphEditor(draft, editor => {
    const row = editor.querySelector('p:nth-child(3)');
    assert.ok(row);
    row.innerHTML =
      '<span data-quote-mark>&gt;</span> <span data-quote-mark>&gt;</span> Quoted line';
    assert.equal(row.textContent, '> > Quoted line');
  });
  await assert.rejects(doubled.page.send(draft, Date.now() + 30000), {
    message: pageRefusal.editor,
  });
  assert.deepEqual(doubled.received, []);
});

void test('Claude rejects hidden, altered or ambiguous quote markers before clicking Send', async t => {
  virtualTime(t);
  const draft = '> You: Text';
  const cases: Record<string, (marker: Element, style: CSSStyleDeclaration) => void> = {
    hidden: marker => {
      marker.setAttribute('hidden', '');
    },
    editable: marker => {
      marker.setAttribute('contenteditable', 'true');
    },
    missing: marker => {
      marker.removeAttribute('data-quote-mark');
    },
    invisible: (_marker, style) => {
      style.visibility = 'hidden';
    },
    transparent: (_marker, style) => {
      style.opacity = '0';
    },
    block: (_marker, style) => {
      style.display = 'block';
    },
    nested: marker => {
      marker.innerHTML = '<i>&gt;</i>';
    },
    wrong: marker => {
      marker.textContent = '<';
    },
    more: marker => {
      marker.textContent = '> ';
      assert.ok(marker.nextSibling);
      marker.nextSibling.textContent = 'You: Text';
    },
    mixed: marker => {
      marker.after(marker.ownerDocument.createElement('span'));
    },
    changed: marker => {
      assert.ok(marker.nextSibling);
      marker.nextSibling.textContent = ' You: Edited';
    },
  };
  await Promise.all(
    Object.entries(cases).map(async ([name, change]) => {
      const { page, received, markerStyle } = claudeParagraphEditor(draft, editor => {
        const marker = editor.querySelector('span');
        assert.ok(marker);
        change(marker, markerStyle);
      });
      await assert.rejects(
        page.send(draft, Date.now() + 30000),
        { message: pageRefusal.editor },
        name,
      );
      assert.deepEqual(received, [], name);
    }),
  );
});

void test('Claude keeps blank lines and spaces in a short grouped paste', async t => {
  virtualTime(t);
  const draft = 'Start\n\nKeep  spaces\nEnd';
  const { page, received } = claudeParagraphEditor(draft);
  await page.send(draft, Date.now() + 30000);
  assert.deepEqual(received, [draft]);
});

void test('Claude rejects incomplete or ambiguous paragraph groups even when innerText looks right', async t => {
  virtualTime(t);
  const draft = 'Start\n\nKeep  spaces\nEnd';
  const cases: Record<string, (editor: Element) => void> = {
    omitted: editor => editor.querySelector('p')?.remove(),
    duplicate: editor => {
      const p = editor.querySelector('p');
      assert.ok(p);
      p.after(p.cloneNode(true));
    },
    blank: editor => editor.querySelector('br')?.parentElement?.remove(),
    changedSpace: editor => {
      const line = editor.querySelector('p:nth-child(3)');
      assert.ok(line);
      line.textContent = 'Keep\u00a0 spaces';
    },
    hidden: editor => editor.querySelector('div')?.setAttribute('hidden', ''),
    invisible: editor => editor.querySelector('p')?.setAttribute('style', 'visibility:hidden'),
    concealed: editor =>
      editor.querySelector('div')?.setAttribute('style', 'content-visibility:hidden'),
    disabled: editor => editor.querySelector('p')?.setAttribute('contenteditable', 'false'),
    unmarked: editor => editor.querySelector('div')?.removeAttribute('data-stretch'),
    unmarkedRow: editor => editor.querySelector('p')?.removeAttribute('data-line'),
    unrelated: editor => {
      editor.removeAttribute('data-composer-editor');
    },
    mixed: editor => {
      editor.append(editor.ownerDocument.createElement('p'));
    },
    nested: editor => {
      const p = editor.querySelector('p');
      assert.ok(p);
      p.innerHTML = '<span>Start</span><span hidden>Extra</span>';
    },
    extra: editor => editor.querySelector('div')?.append('Extra'),
    combined: editor => {
      const last = editor.querySelector('p:last-child');
      assert.ok(last);
      last.previousElementSibling?.remove();
      last.textContent = 'Keep  spaces\nEnd';
    },
  };
  await Promise.all(
    Object.entries(cases).map(async ([name, change]) => {
      const { page, received } = claudeParagraphEditor(draft, change);
      await assert.rejects(
        page.send(draft, Date.now() + 30000),
        { message: pageRefusal.editor },
        name,
      );
      assert.deepEqual(received, [], name);
    }),
  );
});

void test('a change outside the rendered tail is neither submitted nor overwritten', async t => {
  virtualTime(t);
  const draft = Array.from({ length: 401 }, (_, i) => String(i)).join('\n');
  const { page, editor, received } = claudeParagraphEditor(draft, input => {
    const first = input.querySelector('p');
    assert.ok(first);
    queueMicrotask(() => {
      first.textContent = 'Edited while waiting';
    });
  });
  await assert.rejects(page.send(draft, Date.now() + 30000), { message: pageRefusal.editor });
  assert.deepEqual(received, []);
  assert.equal(editor.querySelector('p')?.textContent, 'Edited while waiting');
});

void test('Claude explains how to clear unreadable text after reformatting a refused draft', async t => {
  virtualTime(t);
  const draft = 'Keep this text';
  const { page, editor, received } = claudeParagraphEditor(draft, input => {
    const row = input.querySelector('p');
    assert.ok(row);
    if (row.textContent === draft) {
      queueMicrotask(() => {
        row.innerHTML = '<strong>Keep this text</strong>';
      });
    }
  });
  const guidance = { message: pageRefusal.unreadableDraft };
  await assert.rejects(page.send(draft, Date.now() + 30000), guidance);
  await assert.rejects(page.send('Shorter', Date.now() + 30000), guidance);
  assert.equal(editor.querySelector('strong')?.textContent, draft);
  assert.deepEqual(received, []);
  editor.replaceChildren();
  await page.send('Shorter', Date.now() + 30000);
  assert.deepEqual(received, ['Shorter']);
});

void test('an expired or incomplete draft stays unsent and a retry inserts the complete text once', async t => {
  const { document, window } = parseHTML(`<html><body>
    <header><h1>Incognito chat</h1></header>
    <form><fieldset><textarea placeholder="Message"></textarea>
    <button aria-label="Send message">Send</button></fieldset></form>
  </body></html>`);
  const page = createAdapter(CLAUDE_ID, document, adapterWindow(window));
  const box = document.querySelector('textarea');
  const send = document.querySelector('button');
  assert.ok(box && send);
  const clicks: string[] = [];
  send.addEventListener('click', () => {
    clicks.push(box.value);
  });
  const draft = 'Pasted  list\n\n' + Array.from({ length: 1600 }, (_, i) => String(i)).join('\n');
  virtualTime(t);
  box.addEventListener(
    'input',
    () => {
      t.mock.timers.tick(31000);
    },
    { once: true },
  );
  await assert.rejects(page.send(draft, Date.now() + 30000), { message: pageRefusal.timeout });
  assert.equal(box.value, '');
  assert.deepEqual(clicks, []);
  box.addEventListener(
    'input',
    () => {
      box.value = box.value.slice(0, 100);
    },
    { once: true },
  );
  await assert.rejects(page.send(draft, Date.now() + 30000), { message: pageRefusal.editor });
  assert.equal(box.value, '');
  assert.deepEqual(clicks, []);
  box.addEventListener(
    'input',
    () => {
      t.mock.timers.tick(15000);
    },
    { once: true },
  );
  await page.send(draft, Date.now() + 30000);
  assert.deepEqual(clicks, [draft]);
});

void test('adapter.send aborts without clicking when the native conversation route changes mid-send', async t => {
  virtualTime(t);
  const { document, window } = parseHTML(
    `<html><body>
      <header><h1>Incognito chat</h1></header>
      <form><fieldset>
        <textarea placeholder="Message"></textarea>
        <button type="submit" aria-label="Send message">Send</button>
      </fieldset></form>
    </body></html>`,
  );
  const locationState = {
    pathname: '/chat/11111111-1111-4111-8111-111111111111',
    origin: 'https://claude.ai',
  };
  const page = createAdapter(CLAUDE_ID, document, {
    ...adapterWindow(window),
    location: locationState,
  });
  const textarea = document.querySelector('textarea');
  const sendButton = document.querySelector('button');
  assert.ok(textarea && sendButton);
  let clicked = false;
  sendButton.addEventListener('click', () => {
    clicked = true;
  });
  textarea.addEventListener('input', () => {
    locationState.pathname = '/chat/22222222-2222-4222-8222-222222222222';
  });
  await assert.rejects(
    () => page.send('Draft for chat A', Date.now() + 3000, '11111111-1111-4111-8111-111111111111'),
    { message: pageRefusal.routeChanged },
  );
  assert.equal(clicked, false);
});

void test('long provider message IDs produce bounded collision-safe live keys that still resolve in showResult', () => {
  const longPrefix = 'id-'.repeat(120);
  const { document, window } = parseHTML(
    `<html><body>
      <header><span>Incognito chat</span></header>
      <div data-message-author-role="assistant" data-message-id="${longPrefix}A"><div class="markdown"><p>First</p><canvas></canvas></div></div>
      <div data-message-author-role="assistant" data-message-id="${longPrefix}B"><div class="markdown"><p>Second</p><canvas></canvas></div></div>
    </body></html>`,
  );
  const page = createAdapter(CLAUDE_ID, document, adapterWindow(window));
  const msgs = page.messages(true);
  assert.equal(msgs.length, 2);
  const keyA = msgs[0]?.role === 'assistant' ? msgs[0].liveKey : undefined;
  const keyB = msgs[1]?.role === 'assistant' ? msgs[1].liveKey : undefined;
  assert.ok(keyA && keyB);
  assert.ok(keyA.length <= 256);
  assert.ok(keyB.length <= 256);
  assert.notEqual(keyA, keyB);
  assert.doesNotThrow(() => page.showResult(keyA, true));
  page.closeResult();
  assert.doesNotThrow(() => page.showResult(keyB, true));
  page.closeResult();
});

void test('only generated preview documents qualify for embedded layout binding', () => {
  assert.ok(isWidgetDocument('about:srcdoc', CHATGPT_ID));
  assert.ok(isWidgetDocument('blob:null/guide', CHATGPT_ID));
  assert.ok(isWidgetDocument('blob:https://chatgpt.com/test-guide', CHATGPT_ID));
  assert.ok(isWidgetDocument('https://guide.web-sandbox.oaiusercontent.com/render', CHATGPT_ID));
  for (const url of [
    'https://chatgpt.com/account',
    'https://files.oaiusercontent.com/doc',
    'https://web-sandbox.oaiusercontent.com.example.org/',
    'blob:https://example.org/doc',
    'blob:file:///doc.html',
    'blob:unknown',
    'file:///doc.html',
  ]) {
    assert.equal(isWidgetDocument(url, CHATGPT_ID), false);
  }
  assert.equal(
    isWidgetDocument('https://guide.web-sandbox.oaiusercontent.com/render', MISTRAL_ID),
    false,
  );
  const host = `https://${'a'.repeat(32)}.claudemcpcontent.com`;
  assert.ok(isWidgetDocument(host, CLAUDE_ID, 'visualize: Gesture map'));
  assert.equal(isWidgetDocument(host, CLAUDE_ID, 'Connector settings'), false);
  assert.equal(isWidgetDocument(host, CHATGPT_ID, 'visualize: Gesture map'), false);
  assert.equal(isWidgetDocument(`${host}.example.org`, CLAUDE_ID, 'visualize: Gesture map'), false);
});

void test('nested preview blobs require a known origin or an explicit sandbox URL', () => {
  const host = 'https://guide.web-sandbox.oaiusercontent.com';
  assert.ok(isInnerWidgetDocument(`blob:${host}/preview`, `${host}/guide`));
  assert.ok(isInnerWidgetDocument('blob:null/preview', 'about:srcdoc'));
  for (const outer of ['', 'invalid', 'about:srcdoc', 'data:text/html,', 'blob:null/guide', host]) {
    for (const url of ['blob:file:///other', 'blob:unknown', 'blob:https://other.example/guide']) {
      assert.equal(isInnerWidgetDocument(url, outer), false);
    }
  }
  // Only a blob can inherit the outer document's origin.
  for (const url of [`${host}/other`, 'https://other.example/', 'file:///tmp/guide.html', '']) {
    assert.equal(isInnerWidgetDocument(url, `${host}/guide`), false);
  }
});

void test('a preview without a web address must stay on the exact document it declared', () => {
  for (const source of ['about:srcdoc', 'blob:null/first-reply']) {
    assert.ok(matchesWidgetSource(source, source, CHATGPT_ID));
    for (const url of ['about:blank', 'blob:null/second-reply', 'https://chatgpt.com/', '']) {
      assert.equal(matchesWidgetSource(source, url, CHATGPT_ID), false);
    }
  }
});

void test('empty aria-label attributes fall back to title, visible text, and download filename', () => {
  const claude = parseHTML(
    `<html><body>
      <header><button id="incognito" aria-label="" title="Enable incognito">Ghost</button></header>
      <button id="send" aria-label="" title="Send message">Go</button>
      <button id="save" aria-label="">Save chat to history</button>
      <a id="file" href="blob:https://claude.ai/1" aria-label="" download="gesture-guide.html"></a>
    </body></html>`,
  );
  const page = createAdapter(CLAUDE_ID, claude.document, adapterWindow(claude.window));
  let clickedIncognito = false;
  claude.document.querySelector('#incognito')?.addEventListener('click', () => {
    clickedIncognito = true;
  });
  assert.equal(page.enablePrivate(), true);
  assert.equal(clickedIncognito, true);
  assert.equal(page.isSendEvent({ target: claude.document.querySelector('#send') }), true);
  assert.equal(page.isSaveEvent({ target: claude.document.querySelector('#save') }), true);
  const fileEl = claude.document.querySelector('#file');
  assert.ok(fileEl);
  assert.equal(page.fileCard(fileEl), 'gesture-guide.html');
});

void test('empty message metadata attributes fall back and preserve turn reconciliation', () => {
  const { document, window } = parseHTML(`<html><body>
    <div data-message-author-role="" data-message-role="user"><p>Explain gestures</p></div>
    <article data-turn-id="" data-testid="conversation-turn-2">
      <div data-message-author-role="assistant" data-message-id="loading-1"><div class="markdown"><p>Building preview...</p></div></div>
    </article>
  </body></html>`);
  const page = createAdapter(CHATGPT_ID, document, adapterWindow(window));
  const initial = page.messages(true);
  assert.equal(initial.length, 2);
  const initialUser = initial[0];
  const initialAssistant = initial[1];
  assert.ok(initialUser);
  assert.ok(initialAssistant);
  assert.equal(initialUser.role, 'user');
  assert.equal(initialAssistant.role, 'assistant');
  const turnKeys = initial.map(item => item.turnKey ?? null);

  const article = document.querySelector('article');
  assert.ok(article);
  article.innerHTML =
    '<div data-message-author-role="assistant" data-message-id="final-2"><div class="markdown"><p>Finished gesture guide.</p></div></div>';
  const finished = page.messages(true);
  assert.equal(finished.length, 2);
  assert.equal(finished[1]?.turnKey, initialAssistant.turnKey);

  const offset = turnOffset(
    turnKeys,
    finished.map(item => item.turnKey ?? null),
    initial,
    finished,
  );
  assert.equal(offset, 0);
  const reconciled = mergeSessionMessages(initial, finished, offset);
  assert.equal(reconciled.length, 2);
  assert.equal(reconciled[0]?.role, 'user');
  assert.equal(reconciled[1]?.content, 'Finished gesture guide.');
});

void test('whitespace-only labels fall back, readAnswer omits empty-aria Copy buttons, and malformed links do not break capture', () => {
  const { document, window } = parseHTML(`<html><body>
    <header><button id="incognito" aria-label="   " title="Enable incognito">Ghost</button></header>
    <div data-message-author-role="assistant" data-message-id="a1">
      <div class="markdown">
        <p>Keep this answer with <a href="https://">broken link</a>.</p>
        <button aria-label="">Copy answer</button>
      </div>
    </div>
  </body></html>`);
  const page = createAdapter(CLAUDE_ID, document, adapterWindow(window));
  let clicked = false;
  document.querySelector('#incognito')?.addEventListener('click', () => {
    clicked = true;
  });
  assert.equal(page.enablePrivate(), true);
  assert.equal(clicked, true);
  const captured = page.messages(true);
  assert.equal(captured.length, 1);
  const reply = captured[0];
  assert.ok(reply?.role === 'assistant');
  assert.match(reply.content, /Keep this answer/);
  assert.doesNotMatch(JSON.stringify(reply.format ?? []), /Copy answer/);
});
