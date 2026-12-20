import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { attachmentMarkup } from './attachment-fixtures.ts';
import { validateMessages } from '../src/desktop/archive.ts';
import {
  createAdapter,
  type AdapterWindowLike,
  type ProviderDomAdapter,
} from '../src/preload/dom-adapter.ts';
import {
  collectWidget,
  createWidgetIdRegistry,
  type EmbeddedFrameState,
} from '../src/preload/widget-layout.ts';
import {
  CHATGPT_ID,
  CLAUDE_ID,
  GEMINI_ID,
  MISTRAL_ID,
  type ProviderId,
} from '../src/shared/ids.ts';
import {
  parseFrameLayout,
  parseWidgetPayload,
  widgetStyles,
} from '../src/shared/widget-constants.ts';
import { unavailableChoice } from '../src/shared/strings.ts';
import { virtualTime } from './virtual-time.ts';

function create(
  provider: ProviderId,
  html: string,
  pathname = '/',
): { document: Document; window: AdapterWindowLike; adapter: ProviderDomAdapter } {
  const { document, window } = parseHTML(`<html><body>${html}</body></html>`);
  const win: AdapterWindowLike = {
    location: { pathname },
    Event: window.Event,
    MouseEvent: window.MouseEvent,
    KeyboardEvent: window.KeyboardEvent,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
  };
  return { document, window: win, adapter: createAdapter(provider, document, win) };
}

function mustSelect(doc: Document, selector: string): Element {
  const el = doc.querySelector(selector);
  assert.ok(el, `Expected element matching ${selector}`);
  return el;
}

void test('all providers omit raw reply action bars, feedback buttons, reasoning disclosures, and timestamps', () => {
  // Claude: trailing PUA icon bar + feedback + tool activity
  {
    const { document, adapter } = create(
      CLAUDE_ID,
      `
      <div class="font-claude-message">
        <div data-testid="tool-use">Running tool 12s</div>
        <div class="standard-markdown"><p>Use the top corners to close an app.</p></div>
        <div id="action-row">
          <button>\uE001</button>
          <button>\uE002</button>
          <button>\uE003</button>
        </div>
        <button aria-label="Give positive feedback">Helpful</button>
        <button aria-label="Copy answer">Copy</button>
      </div>`,
    );
    const root = mustSelect(document, '.font-claude-message');
    const omit = adapter.activityRoots(root);
    assert.ok(
      omit.has(mustSelect(document, '#action-row')),
      'omits Claude PUA icon-only footer bar',
    );
    assert.ok(omit.has(mustSelect(document, '[data-testid="tool-use"]')));
    assert.ok(omit.has(mustSelect(document, '[aria-label="Give positive feedback"]')));
    assert.ok(omit.has(mustSelect(document, '[aria-label="Copy answer"]')));
    const [msg] = adapter.messages();
    assert.ok(msg?.role === 'assistant');
    assert.equal(msg.content, 'Use the top corners to close an app.');
    assert.equal(msg.hasLiveResult, undefined);
  }

  // ChatGPT: thinking disclosure + turn action buttons
  {
    const { document, adapter } = create(
      CHATGPT_ID,
      `
      <article data-turn-id="turn-1" data-turn="assistant">
        <button aria-expanded="true" aria-controls="gpt-thought">Thought for 4s</button>
        <div id="gpt-thought" role="region">Internal reasoning trace</div>
        <div data-message-author-role="assistant" data-message-id="msg-1">
          <div class="markdown"><p>Swipe from the left edge to peek at Home.</p></div>
        </div>
        <div data-testid="message-actions">
          <button data-testid="copy-turn-action-button" aria-label="Copy">Copy</button>
          <button data-testid="good-response-turn-action-button" aria-label="Good response">Good</button>
          <button data-testid="bad-response-turn-action-button" aria-label="Bad response">Bad</button>
          <button aria-label="Read aloud">Read aloud</button>
        </div>
      </article>`,
    );
    const root = mustSelect(document, 'article');
    const omit = adapter.activityRoots(root);
    assert.ok(omit.has(mustSelect(document, '[aria-controls="gpt-thought"]')));
    assert.ok(omit.has(mustSelect(document, '#gpt-thought')));
    assert.ok(omit.has(mustSelect(document, '[data-testid="message-actions"]')));
    const [msg] = adapter.messages();
    assert.ok(msg?.role === 'assistant');
    assert.equal(msg.content, 'Swipe from the left edge to peek at Home.');
    assert.equal(msg.hasLiveResult, undefined);
  }

  // Mistral: reasoning + Rewrite + More options + trailing timestamp, while keeping diagram toolbar
  {
    const { document, adapter } = create(
      MISTRAL_ID,
      `
      <div data-message-author-role="assistant">
        <button aria-expanded="false">Thought for 1s</button>
        <div class="markdown"><p>See the gesture flow below.</p></div>
        <div id="diagram-card">
          <div class="bar">
            <span>mermaid</span>
            <button id="diag-copy">Copy</button>
            <button id="diag-code" aria-label="Code view" aria-pressed="false">Code</button>
            <button id="diag-preview" aria-label="Preview" aria-pressed="true">Preview</button>
            <button id="diag-expand" aria-label="Expand preview">Expand</button>
          </div>
          <svg viewBox="0 0 200 100" width="200" height="100"><rect width="200" height="100"/></svg>
        </div>
        <button id="table-more" aria-label="More options">More options</button>
        <button id="rewrite">Rewrite</button>
        <span id="ts">10:51pm</span>
      </div>`,
    );
    const root = mustSelect(document, '[data-message-author-role="assistant"]');
    const omit = adapter.activityRoots(root);
    assert.ok(omit.has(mustSelect(document, '#table-more')));
    assert.ok(omit.has(mustSelect(document, '#rewrite')));
    assert.ok(omit.has(mustSelect(document, '#ts')));
    assert.equal(
      omit.has(mustSelect(document, '#diag-copy')),
      false,
      'keeps diagram card Copy button for unified toolbar',
    );
    assert.equal(omit.has(mustSelect(document, '#diag-code')), false);
    assert.equal(omit.has(mustSelect(document, '#diag-preview')), false);
    assert.equal(omit.has(mustSelect(document, '#diag-expand')), false);
    const [msg] = adapter.messages();
    assert.ok(msg?.role === 'assistant');
    assert.equal(msg.hasLiveResult, true);
    assert.doesNotMatch(msg.content, /Thought for 1s|Rewrite|10:51pm|More options/);
  }

  // Gemini: model-thoughts + message-actions + screen-reader prefix
  {
    const { document, adapter } = create(
      GEMINI_ID,
      `
      <model-response>
        <span id="gem-sr" class="cdk-visually-hidden">Gemini said</span>
        <model-thoughts id="gem-thoughts">
          <button aria-expanded="false">Show thinking</button>
          <div class="thoughts-content">Internal reasoning trace</div>
        </model-thoughts>
        <message-content>
          <div class="markdown markdown-main-panel"><p>Swipe from the top edge to close an app.</p></div>
        </message-content>
        <message-actions id="gem-actions">
          <button aria-label="Good response">Good</button>
          <button aria-label="Bad response">Bad</button>
          <button aria-label="Share &amp; export">Share</button>
          <button aria-label="Modify response">Modify</button>
          <button aria-label="Copy">Copy</button>
        </message-actions>
      </model-response>`,
    );
    const root = mustSelect(document, 'model-response');
    const omit = adapter.activityRoots(root);
    assert.ok(omit.has(mustSelect(document, '#gem-thoughts')));
    assert.ok(omit.has(mustSelect(document, '#gem-actions')));
    assert.ok(omit.has(mustSelect(document, '#gem-sr')));
    const [msg] = adapter.messages();
    assert.ok(msg?.role === 'assistant');
    assert.equal(msg.content, 'Swipe from the top edge to close an app.');
    assert.equal(msg.hasLiveResult, undefined);
  }
});

void test('currentActivity extracts clean live task labels for ChatGPT and Mistral without timers or duplicates', () => {
  const gpt = create(
    CHATGPT_ID,
    `
    <div data-message-author-role="user">Explain gestures</div>
    <article data-turn="assistant">
      <div data-testid="thinking-status">Searching the webSearching the web</div>
    </article>`,
  );
  assert.equal(gpt.adapter.currentActivity(), 'Searching the web');

  const mistral = create(
    MISTRAL_ID,
    `
    <div data-message-author-role="user">Explain gestures</div>
    <div data-message-author-role="assistant">
      <button aria-expanded="false">Thinking 14s</button>
    </div>`,
  );
  assert.equal(mistral.adapter.currentActivity(), 'Thinking');

  const gemini = create(
    GEMINI_ID,
    `
    <user-query><div class="query-text">Explain gestures</div></user-query>
    <model-response>
      <model-thoughts><button aria-expanded="false">Show thinking</button></model-thoughts>
    </model-response>`,
  );
  assert.equal(gemini.adapter.currentActivity(), 'Thinking');
});

void test('fileCardInfo classifies HTML, SVG, and interactive artifact cards across providers without hijacking external links', () => {
  const claude = create(
    CLAUDE_ID,
    `
    <button id="html-card">Gesture map\nCode · HTML</button>
    <button id="react-card">Gesture explorer\nCode · React</button>
    <button id="svg-card">Phone layout\nCode · SVG</button>
    <a id="ext" href="https://other.example/map.html">External doc.html</a>`,
  );
  assert.deepEqual(claude.adapter.fileCardInfo(mustSelect(claude.document, '#html-card')), {
    title: 'Gesture map',
    subtitle: 'HTML preview',
  });
  assert.deepEqual(claude.adapter.fileCardInfo(mustSelect(claude.document, '#react-card')), {
    title: 'Gesture explorer',
    subtitle: 'Interactive preview',
  });
  assert.deepEqual(claude.adapter.fileCardInfo(mustSelect(claude.document, '#svg-card')), {
    title: 'Phone layout',
    subtitle: 'SVG preview',
  });
  assert.equal(claude.adapter.fileCardInfo(mustSelect(claude.document, '#ext')), null);

  const chatgpt = create(
    CHATGPT_ID,
    `
    <a id="sandbox-html" href="sandbox:/mnt/data/guide.html">Open gesture guide</a>
    <a id="dl-svg" download="phone.svg" href="blob:https://chatgpt.com/1">Download phone.svg</a>`,
  );
  assert.deepEqual(chatgpt.adapter.fileCardInfo(mustSelect(chatgpt.document, '#sandbox-html')), {
    title: 'Open gesture guide',
    subtitle: 'Interactive HTML',
  });
  assert.deepEqual(chatgpt.adapter.fileCardInfo(mustSelect(chatgpt.document, '#dl-svg')), {
    title: 'Download phone.svg',
    subtitle: 'SVG preview',
  });

  const mistral = create(
    MISTRAL_ID,
    `<a id="m-dl" download="guide.html" href="blob:https://chat.mistral.ai/1">Open guide.html</a>`,
  );
  assert.deepEqual(mistral.adapter.fileCardInfo(mustSelect(mistral.document, '#m-dl')), {
    title: 'Open guide.html',
    subtitle: 'Interactive HTML',
  });
});

void test('usageLimit detects provider quota banners with reset times and ignores transcript text or privacy notices', () => {
  // Real Claude banner wording with PUA icons and trailing link
  {
    const { adapter } = create(
      CLAUDE_ID,
      `
      <div>Incognito sessions stay out of your history and search, and aren’t used to train Claude. Learn more</div>
      <div id="limit-banner">
        <span>\uE10F You’ve hit your limit for Claude messages.</span>
        <span>Resets Nov 25 at 5:00 AM.</span>
        <a href="/settings/usage">View your usage details.</a>
      </div>`,
    );
    assert.equal(
      adapter.usageLimit(),
      'You’ve hit your limit for Claude messages. Resets Nov 25 at 5:00 AM.',
    );
  }
  // ChatGPT alert banner
  {
    const { adapter } = create(
      CHATGPT_ID,
      `<div role="alert">You've reached our limit of messages per hour. Please try again later. Upgrade to Plus</div>`,
    );
    assert.equal(
      adapter.usageLimit(),
      "You've reached our limit of messages per hour. Please try again later.",
    );
  }
  // Transcript text discussing limits must NEVER trigger usageLimit
  {
    const { adapter } = create(
      CLAUDE_ID,
      `
      <div class="font-user-message">Why does Claude say You’ve hit your limit for Claude messages?</div>
      <div class="font-claude-message"><div class="standard-markdown"><p>You’ve hit your limit for Claude messages means you reached the rate limit.</p></div></div>`,
    );
    assert.equal(adapter.usageLimit(), '');
  }
});

void test('composerControls reads and switches model and effort controls across providers while skipping promo items', async t => {
  virtualTime(t);
  // Claude: model menu + effort menu
  {
    const { document, adapter } = create(
      CLAUDE_ID,
      `
      <header><h1>Incognito chat</h1></header>
      <form>
        <button id="m-btn" data-testid="model-selector-dropdown" aria-haspopup="menu" aria-expanded="false">Opus 5.5</button>
        <button id="e-btn" aria-label="Thinking effort" aria-haspopup="menu" aria-expanded="false">Medium</button>
      </form>`,
    );
    const mBtn = mustSelect(document, '#m-btn');
    const eBtn = mustSelect(document, '#e-btn');
    let menuEl: HTMLElement | null = null;
    if ('onclick' in mBtn) {
      mBtn.onclick = () => {
        if (menuEl) {
          menuEl.remove();
          menuEl = null;
          mBtn.setAttribute('aria-expanded', 'false');
          return;
        }
        mBtn.setAttribute('aria-expanded', 'true');
        menuEl = document.createElement('div');
        menuEl.setAttribute('role', 'menu');
        menuEl.innerHTML = `
          <button role="menuitemradio" aria-checked="true"><span>Opus 5.5</span><span>Most capable</span></button>
          <button role="menuitemradio" aria-checked="false"><span>Sonnet 4.6</span><span>Fast everyday work</span></button>
          <button role="menuitem">Upgrade to Pro</button>
          <button role="menuitem">Manage subscription</button>
          <button type="button">Compare plans</button>`;
        menuEl.querySelectorAll('[role="menuitemradio"]').forEach(opt => {
          if ('onclick' in opt) {
            opt.onclick = () => {
              mBtn.textContent = opt.firstElementChild?.textContent ?? '';
              menuEl?.remove();
              menuEl = null;
              mBtn.setAttribute('aria-expanded', 'false');
            };
          }
        });
        document.body.append(menuEl);
      };
    }
    if ('onclick' in eBtn) {
      eBtn.onclick = () => {
        if (menuEl) {
          menuEl.remove();
          menuEl = null;
          eBtn.setAttribute('aria-expanded', 'false');
          return;
        }
        eBtn.setAttribute('aria-expanded', 'true');
        menuEl = document.createElement('div');
        menuEl.setAttribute('role', 'menu');
        menuEl.innerHTML = `
          <button role="menuitemradio" aria-checked="false">Low</button>
          <button role="menuitemradio" aria-checked="true">Medium</button>
          <button role="menuitemradio" aria-checked="false">High</button>`;
        menuEl.querySelectorAll('[role="menuitemradio"]').forEach(opt => {
          if ('onclick' in opt) {
            opt.onclick = () => {
              eBtn.textContent = opt.textContent;
              menuEl?.remove();
              menuEl = null;
              eBtn.setAttribute('aria-expanded', 'false');
            };
          }
        });
        document.body.append(menuEl);
      };
    }
    assert.deepEqual(adapter.composerControls(), [
      { kind: 'model', label: 'Opus 5.5', controlType: 'menu', disabled: false },
      { kind: 'effort', label: 'Medium', controlType: 'menu', disabled: false },
    ]);
    const options = await adapter.readControlOptions('model');
    assert.deepEqual(
      options.map(o => o.label),
      ['Opus 5.5', 'Sonnet 4.6'],
    );
    assert.equal(options[0]?.selected, true);
    await assert.rejects(() => adapter.selectControl('model', 'Sonnet'), {
      message: unavailableChoice('Sonnet'),
    });
    await assert.rejects(() => adapter.selectControl('model', 'Upgrade to Pro'), {
      message: unavailableChoice('Upgrade to Pro'),
    });
    await assert.rejects(() => adapter.selectControl('model', 'Compare plans'), {
      message: unavailableChoice('Compare plans'),
    });
    await adapter.selectControl('model', 'Sonnet 4.6');
    await adapter.selectControl('effort', 'High');
    assert.deepEqual(
      adapter.composerControls().map(c => c.label),
      ['Sonnet 4.6', 'High'],
    );
  }

  // Mistral: model select + Think toggle
  {
    const { document, adapter } = create(
      MISTRAL_ID,
      `
      <a href="/" aria-label="Exit temporary chat">Exit</a>
      <form>
        <select aria-label="Select model">
          <option value="large" selected>Mistral Large</option>
          <option value="small">Mistral Small</option>
        </select>
        <button id="think" aria-pressed="false">Think</button>
      </form>`,
      '/work/temporary-chat',
    );
    const think = mustSelect(document, '#think');
    if ('onclick' in think) {
      think.onclick = () => {
        think.setAttribute('aria-pressed', String(think.getAttribute('aria-pressed') !== 'true'));
      };
    }
    assert.deepEqual(adapter.composerControls(), [
      { kind: 'model', label: 'Mistral Large', controlType: 'menu', disabled: false },
      { kind: 'effort', label: 'Think', controlType: 'toggle', disabled: false, active: false },
    ]);
    const options = await adapter.readControlOptions('model');
    assert.deepEqual(
      options.map(o => o.label),
      ['Mistral Large', 'Mistral Small'],
    );
    await adapter.selectControl('model', 'Mistral Small');
    await adapter.selectControl('effort', 'Think');
    assert.deepEqual(adapter.composerControls(), [
      { kind: 'model', label: 'Mistral Small', controlType: 'menu', disabled: false },
      { kind: 'effort', label: 'Think', controlType: 'toggle', disabled: false, active: true },
    ]);
  }
});

void test('send aborts without clicking when a usage limit is present and generating detects outer streaming wrappers', async t => {
  virtualTime(t);
  let clicks = 0;
  const { document, adapter } = create(
    CLAUDE_ID,
    `
    <header><h1>Incognito chat</h1></header>
    <div id="banner">You’ve hit your limit for Claude messages. Resets Nov 25 at 5:00 AM.</div>
    <form>
      <textarea placeholder="Message"></textarea>
      <button aria-label="Send message">Send</button>
    </form>`,
  );
  const sendBtn = mustSelect(document, 'button');
  if ('onclick' in sendBtn) {
    sendBtn.onclick = () => {
      clicks++;
    };
  }
  await assert.rejects(
    () => adapter.send('Hello', Date.now() + 5000),
    /hit your limit for Claude messages/,
  );
  assert.equal(clicks, 0, 'send must never click the provider button when limited');

  // Limit appearing mid-send while the provider Send button is still disabled must abort without clicking once enabled.
  let midClicks = 0;
  const mid = create(
    CLAUDE_ID,
    `
    <header><h1>Incognito chat</h1></header>
    <form><fieldset>
      <textarea placeholder="Message"></textarea>
      <button aria-label="Send message" disabled>Send</button>
    </fieldset></form>`,
  );
  const midBtn = mustSelect(mid.document, 'button');
  if ('onclick' in midBtn) {
    midBtn.onclick = () => {
      midClicks++;
    };
  }
  setTimeout(() => {
    const banner = mid.document.createElement('div');
    banner.textContent = 'You’ve hit your limit for Claude messages. Resets Nov 25 at 5:00 AM.';
    mid.document.body.append(banner);
    if ('disabled' in midBtn) midBtn.disabled = false;
  }, 80);
  await assert.rejects(
    () => mid.adapter.send('Mid-flight', Date.now() + 5000),
    /hit your limit for Claude messages/,
  );
  assert.equal(midClicks, 0, 'in-flight send aborts before clicking when a usage limit arrives');

  const streaming = create(
    CHATGPT_ID,
    `<div data-is-streaming="true"><div data-message-author-role="assistant"><div class="markdown"><p>Streaming chunk…</p></div></div></div>`,
  );
  assert.equal(
    streaming.adapter.generating(),
    true,
    'detects data-is-streaming on outer turn wrapper',
  );
});

void test('collectWidget rejects malformed bound frame layouts cleanly instead of throwing', () => {
  const { document, window } = parseHTML(
    '<html><body><div id="root"><iframe title="Bad frame" src="about:srcdoc"></iframe><button>Keep</button></div></body></html>',
  );
  const mockStyle: Pick<CSSStyleDeclaration, 'display' | 'visibility' | 'getPropertyValue'> = {
    display: 'block',
    visibility: 'visible',
    getPropertyValue: () => '',
  };
  Object.defineProperty(window, 'getComputedStyle', {
    value: () => mockStyle,
    configurable: true,
  });
  const root = mustSelect(document, '#root');
  Object.defineProperty(root, 'getBoundingClientRect', {
    value: () => ({ width: 640, height: 120 }),
    configurable: true,
  });
  const ids = createWidgetIdRegistry();
  const makeMalformedFrame = (node: HTMLIFrameElement, badLayout: unknown): EmbeddedFrameState => {
    const state: EmbeddedFrameState = {
      node,
      url: 'about:srcdoc',
      slot: 'slot-1',
      live: false,
      handles: new Map(),
      attempts: 0,
    };
    Object.defineProperty(state, 'layout', { value: badLayout, configurable: true });
    return state;
  };
  const result = collectWidget(root, ids, node =>
    makeMalformedFrame(node, { styles: null, tree: {} }),
  );
  assert.ok(result && !result.pending);
  assert.equal(result.layout.partial, true);
  assert.ok(JSON.stringify(result.layout.tree).includes('Bad frame'));

  // Invalid style index inside an otherwise shaped frame layout also falls back cleanly instead of throwing
  const badStyle = collectWidget(root, ids, node =>
    makeMalformedFrame(node, {
      styles: [],
      tree: { tag: 'div', attrs: {}, style: 99, control: 0, input: null, children: [] },
      partial: false,
      width: 640,
    }),
  );
  assert.equal(badStyle, null);
});

void test('only the top preload can reserve a bounded live frame in a layout', () => {
  const layout = {
    tree: {
      tag: 'div',
      attrs: {},
      style: 0,
      control: 0,
      input: null,
      embedded: true,
      children: [],
    },
    styles: [widgetStyles.map(() => '')],
    partial: false,
    width: 640,
  };
  assert.ok(parseFrameLayout(layout));
  const live = { ...layout, liveFrameHeight: 450 };
  assert.equal(parseFrameLayout(live), null);
  assert.deepEqual(parseWidgetPayload(live), live);
  for (const liveFrameHeight of [-1, 0, 0.5, 32_769, Number.NaN, Infinity, '450']) {
    assert.equal(parseWidgetPayload({ ...layout, liveFrameHeight }), null);
  }
});

void test('widget layout parsers enforce depth budgets iteratively and align renderer style limits', () => {
  const emptyStyle = widgetStyles.map(() => '');
  let deep: Record<string, unknown> = {
    tag: 'span',
    attrs: {},
    style: 0,
    control: 0,
    input: null,
    children: ['leaf'],
  };
  for (let i = 0; i < 1500; i++) {
    deep = {
      tag: 'div',
      attrs: {},
      style: 0,
      control: 0,
      input: null,
      children: [deep],
    };
  }
  const deepPayload = { tree: deep, styles: [emptyStyle], partial: false, width: 640 };
  assert.equal(parseFrameLayout(deepPayload), null);
  assert.equal(parseWidgetPayload(deepPayload), null);

  const leaf = {
    tag: 'div',
    attrs: {},
    style: 0,
    control: 0,
    input: null,
    children: ['ok'],
  };
  const styles2001 = Array.from({ length: 2001 }, () => emptyStyle);
  const payload2001 = { tree: leaf, styles: styles2001, partial: false, width: 640 };
  assert.equal(parseFrameLayout(payload2001), null);
  assert.notEqual(parseWidgetPayload(payload2001), null);

  // Unsupported widget tags are rejected up front by both parsers
  const unsupportedTagPayload = {
    tree: { tag: 'script', attrs: {}, style: 0, control: 0, input: null, children: ['x'] },
    styles: [emptyStyle],
    partial: false,
    width: 640,
  };
  assert.equal(parseFrameLayout(unsupportedTagPayload), null);
  assert.equal(parseWidgetPayload(unsupportedTagPayload), null);

  // Text nodes count toward the 2,500-node budget
  const manyTextChildren = Array.from({ length: 2500 }, () => 't');
  const textFloodPayload = {
    tree: { tag: 'div', attrs: {}, style: 0, control: 0, input: null, children: manyTextChildren },
    styles: [emptyStyle],
    partial: false,
    width: 640,
  };
  assert.equal(parseFrameLayout(textFloodPayload), null);
  assert.equal(parseWidgetPayload(textFloodPayload), null);

  // Oversized style rows are rejected up front before Zod inspects cells
  const oversizedRowPayload = {
    tree: leaf,
    styles: [Array.from({ length: 50000 }, () => '')],
    partial: false,
    width: 640,
  };
  assert.equal(parseFrameLayout(oversizedRowPayload), null);
  assert.equal(parseWidgetPayload(oversizedRowPayload), null);
});

void test('malformed SVG use references fall back cleanly and multi-block replies share one format budget', () => {
  const { document, window } = parseHTML(
    '<html><body><div id="root"><svg viewBox="0 0 120 120" width="120" height="120"><use href="https://"></use></svg><button>Keep</button></div></body></html>',
  );
  const mockStyle: Pick<CSSStyleDeclaration, 'display' | 'visibility' | 'getPropertyValue'> = {
    display: 'block',
    visibility: 'visible',
    getPropertyValue: () => '',
  };
  Object.defineProperty(window, 'getComputedStyle', {
    value: () => mockStyle,
    configurable: true,
  });
  const root = mustSelect(document, '#root');
  Object.defineProperty(root, 'getBoundingClientRect', {
    value: () => ({ width: 640, height: 140 }),
    configurable: true,
  });
  const collected = collectWidget(root, createWidgetIdRegistry());
  assert.ok(collected && !collected.pending);
  assert.equal(collected.layout.partial, true);

  const block1 = '<p><span>a</span></p>'.repeat(3500);
  const block2 = '<p><span>b</span></p>'.repeat(250);
  const { adapter } = create(
    CHATGPT_ID,
    `<article data-turn-id="t-big"><div data-message-author-role="assistant"><div class="markdown">${block1}</div><div class="markdown"><div data-testid="thinking-summary">Thought for 2s</div>${block2}<p>Final conclusion survives.</p></div></div></article>`,
  );
  const msgs = adapter.messages(true);
  assert.equal(msgs.length, 1);
  assert.match(msgs[0]?.content ?? '', /Final conclusion survives\./);
  assert.doesNotMatch(msgs[0]?.content ?? '', /Thought for 2s/);
  assert.ok(msgs[0]?.role === 'assistant' && msgs[0].format);
  assert.match(JSON.stringify(msgs[0].format), /Final conclusion survives\./);
  assert.doesNotMatch(JSON.stringify(msgs[0].format), /Thought for 2s/);
  assert.doesNotThrow(() => validateMessages(msgs));

  // Depth-cutoff formatting falls back to plain text so deep closing paragraphs are never hidden,
  // and deep activity-containing roots walk iteratively without overflowing the call stack.
  const deepOpen = '<div>'.repeat(45);
  const deepClose = '</div>'.repeat(45);
  const { adapter: deepAdapter } = create(
    CHATGPT_ID,
    `<article data-turn-id="t-deep"><div data-message-author-role="assistant"><div class="markdown"><div data-testid="thinking-summary">Hidden thought</div><p>Opening paragraph.</p>${deepOpen}<p>Deep closing paragraph.</p>${deepClose}</div></div></article>`,
  );
  const deepMsgs = deepAdapter.messages(true);
  assert.equal(deepMsgs.length, 1);
  assert.match(deepMsgs[0]?.content ?? '', /Opening paragraph\./);
  assert.match(deepMsgs[0]?.content ?? '', /Deep closing paragraph\./);
  assert.doesNotMatch(deepMsgs[0]?.content ?? '', /Hidden thought/);
  assert.equal(deepMsgs[0]?.role === 'assistant' ? deepMsgs[0].format : undefined, undefined);
});

// A page whose elements all count as visible, with the widget root given a size.
function widgetPage(html: string): { document: Document; root: Element } {
  const { document, window } = parseHTML(`<html><body><div id="root">${html}</div></body></html>`);
  const style: Pick<CSSStyleDeclaration, 'display' | 'visibility' | 'getPropertyValue'> = {
    display: 'block',
    visibility: 'visible',
    getPropertyValue: () => '',
  };
  Object.defineProperty(window, 'getComputedStyle', { value: () => style, configurable: true });
  const root = mustSelect(document, '#root');
  Object.defineProperty(root, 'getBoundingClientRect', {
    value: () => ({ width: 640, height: 220 }),
    configurable: true,
  });
  return { document, root };
}

void test('collectWidget classifies custom role=button expand controls in diagram cards', () => {
  const { document, root } = widgetPage(`<div id="card">
      <div id="bar">
        <span>mermaid</span>
        <div id="expand" role="button" aria-label="Expand preview">Expand</div>
      </div>
      <svg viewBox="0 0 200 120" width="200" height="120"><rect width="200" height="120"/></svg>
    </div>`);
  Object.defineProperty(mustSelect(document, 'svg'), 'getBoundingClientRect', {
    value: () => ({ width: 200, height: 120 }),
    configurable: true,
  });
  const collected = collectWidget(root, createWidgetIdRegistry());
  assert.ok(collected && !collected.pending);
  assert.match(JSON.stringify(collected.layout.tree), /"diagramAction":"expand"/);
});

void test('a widget nested deeper than the layout allows is not shown', () => {
  const { document, root } = widgetPage('');
  const nest = (levels: number): Element => {
    let host = document.createElement('div');
    const outer = host;
    for (let i = 0; i < levels; i++) {
      const child = document.createElement('div');
      if (i === levels - 1) child.innerHTML = '<button>Expand preview</button>';
      const shadow = document.createElement('div');
      shadow.append(child);
      Object.defineProperty(host, 'shadowRoot', { value: shadow, configurable: true });
      host = child;
    }
    return outer;
  };
  root.replaceChildren(nest(10));
  assert.ok(collectWidget(root, createWidgetIdRegistry()));
  root.replaceChildren(nest(75));
  assert.equal(collectWidget(root, createWidgetIdRegistry()), null);
});

void test('a widget with too many elements is rejected without reading the rest', () => {
  const { document, root } = widgetPage('');
  let readsPastLimit = 0;
  for (let i = 0; i < 6000; i++) {
    const button = document.createElement('button');
    button.textContent = `Item ${String(i)}`;
    if (i >= 2500) {
      const matches = button.matches.bind(button);
      Object.defineProperty(button, 'matches', {
        value: (selector: string): boolean => {
          readsPastLimit++;
          return matches(selector);
        },
        configurable: true,
      });
    }
    root.append(button);
  }
  assert.equal(collectWidget(root, createWidgetIdRegistry()), null);
  assert.equal(readsPastLimit, 0);
});

void test('a diagram card is searched for its diagram once, however many control bars it has', () => {
  // Counts every selector the layout tries on the diagram, however it is spelled.
  const questions = (bars: number): number => {
    const { document, root } = widgetPage('<div id="card"></div>');
    const card = mustSelect(document, '#card');
    for (let i = 0; i < bars; i++) {
      const bar = document.createElement('div');
      const button = document.createElement('button');
      button.setAttribute('aria-label', 'Expand preview');
      bar.append(button);
      card.append(bar);
    }
    const diagram = document.createElement('svg');
    diagram.setAttribute('width', '240');
    diagram.setAttribute('height', '160');
    let asked = 0;
    const matches = diagram.matches.bind(diagram);
    Object.defineProperty(diagram, 'matches', {
      value: (selector: string): boolean => {
        asked++;
        return matches(selector);
      },
      configurable: true,
    });
    card.append(diagram);
    const collected = collectWidget(root, createWidgetIdRegistry());
    assert.ok(collected && !collected.pending);
    assert.match(JSON.stringify(collected.layout.tree), /"diagramAction":"expand"/);
    return asked;
  };
  const forOne = questions(1);
  assert.ok(forOne > 0);
  const forMany = questions(400);
  assert.ok(
    forMany <= forOne,
    `${String(forMany)} lookups for 400 bars, ${String(forOne)} for one`,
  );
});

void test('thousands of answer blocks, flat or deeply wrapped, are read in full as one reply', () => {
  const lines = (count: number): string[] =>
    Array.from({ length: count }, (_, i) => `Line ${String(i + 1)}`);
  const blocks = (count: number): string =>
    lines(count)
      .map(line => `<div class="markdown"><p>${line}</p></div>`)
      .join('');
  for (const [html, count] of [
    [blocks(3000), 3000],
    ['<div class="wrapper">'.repeat(200) + blocks(1500) + '</div>'.repeat(200), 1500],
  ] as const) {
    const { adapter } = create(
      CHATGPT_ID,
      `<article data-turn-id="t"><div data-message-author-role="assistant">${html}</div></article>`,
    );
    const messages = adapter.messages(true);
    assert.equal(messages.length, 1);
    assert.equal(messages[0]?.content, lines(count).join('\n\n'));
  }
});

void test('fileCardInfo classifies Gemini Canvas and immersive chips without hijacking external links', () => {
  const gemini = create(
    GEMINI_ID,
    `
    <immersive-entry-chip id="g-wrap"><button id="g-html">Gesture map\nCode · HTML</button></immersive-entry-chip>
    <button id="g-canvas" data-test-id="immersive-entry-chip">Phone simulator\nCanvas · Interactive</button>
    <a id="g-ext" href="https://other.example/map.html">External map.html</a>`,
  );
  assert.equal(gemini.adapter.fileCardInfo(mustSelect(gemini.document, '#g-wrap')), null);
  assert.deepEqual(gemini.adapter.fileCardInfo(mustSelect(gemini.document, '#g-html')), {
    title: 'Gesture map',
    subtitle: 'HTML preview',
  });
  assert.deepEqual(gemini.adapter.fileCardInfo(mustSelect(gemini.document, '#g-canvas')), {
    title: 'Phone simulator',
    subtitle: 'Interactive preview',
  });
  assert.equal(gemini.adapter.fileCardInfo(mustSelect(gemini.document, '#g-ext')), null);
});

void test('collectWidget preserves native pixels for blob bitmaps and uses high single-image budget while upscaling SVGs', () => {
  const { document, window } = parseHTML(
    '<html><body><div id="root"><img id="photo" alt="Infographic"><img id="icon" alt="Icon"></div></body></html>',
  );
  Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
  Object.defineProperty(window, 'getComputedStyle', {
    value: () => ({ display: 'block', visibility: 'visible', getPropertyValue: () => '' }),
    configurable: true,
  });
  const root = mustSelect(document, '#root');
  Object.defineProperty(root, 'getBoundingClientRect', {
    value: () => ({ width: 700, height: 400 }),
    configurable: true,
  });
  const photo = mustSelect(document, '#photo');
  Object.defineProperties(photo, {
    complete: { value: true, configurable: true },
    naturalWidth: { value: 1024, configurable: true },
    naturalHeight: { value: 559, configurable: true },
    currentSrc: { value: 'blob:https://gemini.google.com/generated-1', configurable: true },
    getBoundingClientRect: { value: () => ({ width: 648, height: 354 }), configurable: true },
  });
  const icon = mustSelect(document, '#icon');
  Object.defineProperties(icon, {
    complete: { value: true, configurable: true },
    naturalWidth: { value: 24, configurable: true },
    naturalHeight: { value: 24, configurable: true },
    currentSrc: { value: 'data:image/png;base64,AA==', configurable: true },
    getBoundingClientRect: { value: () => ({ width: 24, height: 24 }), configurable: true },
  });

  const draws: { w: number; h: number }[] = [];
  const fakeCanvas = document.createElement('canvas');
  Object.defineProperty(fakeCanvas, 'getContext', {
    value: () => ({
      drawImage: (_node: unknown, _x: number, _y: number, w: number, h: number) => {
        draws.push({ w, h });
      },
    }),
    configurable: true,
  });
  Object.defineProperty(fakeCanvas, 'toDataURL', {
    value: (mime?: string, quality?: number) => {
      if (mime === 'image/png') return `data:image/png;base64,${'A'.repeat(600000)}`;
      return `data:image/webp;base64,${quality === 0.94 ? 'B'.repeat(200000) : 'C'.repeat(100000)}`;
    },
    configurable: true,
  });
  Object.defineProperty(document, 'createElement', {
    value: (): HTMLCanvasElement => fakeCanvas,
    configurable: true,
  });

  const result = collectWidget(root, createWidgetIdRegistry());
  assert.ok(result && 'layout' in result && result.layout);
  assert.deepEqual(
    draws[0],
    { w: 1024, h: 559 },
    'blob bitmap stays at exact 1:1 native pixels on 2x display',
  );
  assert.ok(typeof result.layout.tree !== 'string');
  const firstChild = result.layout.tree.children[0];
  assert.ok(firstChild && typeof firstChild !== 'string' && typeof firstChild.raster === 'string');
  assert.ok(
    firstChild.raster.startsWith('data:image/png;base64,'),
    'single large image keeps lossless PNG within 1.1 MB budget',
  );

  // Vector SVG images still sample at displayScale * dpr
  const { document: svgDoc, window: svgWin } = parseHTML(
    '<html><body><div id="root"><img id="vec" alt="Diagram"></div></body></html>',
  );
  Object.defineProperty(svgWin, 'devicePixelRatio', { value: 2, configurable: true });
  Object.defineProperty(svgWin, 'getComputedStyle', {
    value: () => ({ display: 'block', visibility: 'visible', getPropertyValue: () => '' }),
    configurable: true,
  });
  const svgRoot = mustSelect(svgDoc, '#root');
  Object.defineProperty(svgRoot, 'getBoundingClientRect', {
    value: () => ({ width: 700, height: 500 }),
    configurable: true,
  });
  const vec = mustSelect(svgDoc, '#vec');
  Object.defineProperties(vec, {
    complete: { value: true, configurable: true },
    naturalWidth: { value: 80, configurable: true },
    naturalHeight: { value: 100, configurable: true },
    currentSrc: { value: 'data:image/svg+xml,%3Csvg%3E%3C/svg%3E', configurable: true },
    getBoundingClientRect: { value: () => ({ width: 360, height: 450 }), configurable: true },
  });
  const svgDraws: { w: number; h: number }[] = [];
  const fakeSvgCanvas = svgDoc.createElement('canvas');
  Object.defineProperty(fakeSvgCanvas, 'getContext', {
    value: () => ({
      drawImage: (_node: unknown, _x: number, _y: number, w: number, h: number) => {
        svgDraws.push({ w, h });
      },
    }),
    configurable: true,
  });
  Object.defineProperty(fakeSvgCanvas, 'toDataURL', {
    value: () => 'data:image/png;base64,AAAA',
    configurable: true,
  });
  Object.defineProperty(svgDoc, 'createElement', {
    value: (): HTMLCanvasElement => fakeSvgCanvas,
    configurable: true,
  });
  collectWidget(svgRoot, createWidgetIdRegistry());
  assert.deepEqual(
    svgDraws[0],
    { w: 720, h: 900 },
    'SVG image still upscales to display pixels on 2x display',
  );
});

void test('reply notices come from the provider, outside prompts and answer text', () => {
  for (const [provider, notice] of [
    [CLAUDE_ID, '<span role="status">Checking for a response…</span>'],
    [CHATGPT_ID, '<div role="alert">Connection interrupted. Waiting for the complete answer</div>'],
    [
      MISTRAL_ID,
      '<div>You appear to be offline. Please try again later. <button>Retry</button></div>',
    ],
    [GEMINI_ID, '<button>Try again</button>'],
  ] as const) {
    const { document, adapter } = create(
      provider,
      `
      <div data-message-author-role="user">${notice}</div>
      <div data-message-author-role="assistant"><div class="markdown">${notice}</div></div>
      <div hidden>${notice}</div>`,
    );
    assert.equal(adapter.interruption(), undefined, provider);
    document.body.insertAdjacentHTML('beforeend', notice);
    assert.equal(
      adapter.interruption(),
      provider === MISTRAL_ID || provider === GEMINI_ID ? 'page' : 'reply',
      provider,
    );
    const inline = create(
      provider,
      `<div data-message-author-role="assistant">
        <div class="markdown">Partial reply</div>
        <section role="alert">${notice}</section>
      </div>`,
    );
    assert.equal(inline.adapter.interruption(), 'reply', provider);
    inline.document.body.insertAdjacentHTML(
      'beforeend',
      '<div data-message-author-role="user">Next question</div>',
    );
    assert.equal(inline.adapter.interruption(), undefined, provider);
  }
  const { adapter } = create(
    MISTRAL_ID,
    `<div data-message-author-role="user">Name a fruit</div>
    <div data-message-author-role="assistant"><button>Thought for 1s</button>
    <button aria-label="Try again"></button><button aria-label="Copy"></button>
    <button aria-label="Read aloud"></button></div>`,
  );
  assert.equal(adapter.emptyReply(), true);
  assert.deepEqual(adapter.messages(), [{ role: 'user', content: 'Name a fruit' }]);
});

void test('a nested ChatGPT alert belongs to the outermost turn until the next prompt', () => {
  const { document, adapter } = create(
    CHATGPT_ID,
    `
    <article data-turn="assistant">
      <div data-message-author-role="assistant">
        <div class="markdown">Partial reply</div>
        <div role="alert">Connection interrupted. <b>Waiting for the complete answer</b></div>
      </div>
    </article>`,
  );
  assert.equal(adapter.interruption(), 'reply');
  document.body.insertAdjacentHTML(
    'beforeend',
    '<article data-turn="user">Next question</article>',
  );
  assert.equal(adapter.interruption(), undefined);
});

void test('reply alerts keep the notice separate from the Retry action', () => {
  for (const [provider, notice, action] of [
    [
      CHATGPT_ID,
      '<div>Connection interrupted. <b>Waiting for the complete answer</b></div>',
      '<button>Retry</button>',
    ],
    [CLAUDE_ID, '<p>Checking for a response…</p>', '<div role="button"><span>Retry</span></div>'],
  ] as const) {
    const { document, adapter } = create(
      provider,
      `<div data-message-author-role="assistant">
        <div class="markdown">Partial reply</div>
        <div role="alert">${notice}${action}</div>
      </div>`,
    );
    assert.equal(adapter.interruption(), 'reply', provider);
    mustSelect(document, '[role="alert"]').firstElementChild?.remove();
    assert.equal(adapter.interruption(), undefined, provider);
  }
});

void test('reply notices can start with icons and span inline elements without an alert role', () => {
  for (const [provider, notice] of [
    [
      MISTRAL_ID,
      '<div><svg><title>Offline</title></svg>You appear to be offline. Please try again later.</div>',
    ],
    [CHATGPT_ID, '<div>Connection interrupted. <b>Waiting for the complete answer</b></div>'],
    [CLAUDE_ID, '<p><span>Checking for </span><em>a response…</em></p>'],
    [GEMINI_ID, '<button><mat-icon>refresh</mat-icon>Try <span>again</span></button>'],
  ] as const) {
    const { document, adapter } = create(
      provider,
      `
      <div><span hidden>${notice}</span></div>
      <div data-message-author-role="assistant"><div class="markdown">${notice}</div></div>
      <div data-message-author-role="user">${notice}</div>`,
    );
    assert.equal(adapter.interruption(), undefined, provider);
    document.body.insertAdjacentHTML('beforeend', notice);
    assert.equal(
      adapter.interruption(),
      provider === MISTRAL_ID || provider === GEMINI_ID ? 'page' : 'reply',
      provider,
    );
  }
});

void test('the notice scan skips ordinary paragraphs in earlier turns', () => {
  const { document, adapter } = create(
    CHATGPT_ID,
    `
    <article data-turn="assistant"><p id="old">Earlier reply</p></article>
    <article data-turn="assistant"><div role="alert">Connection interrupted. Waiting for the complete answer</div></article>`,
  );
  const old = mustSelect(document, '#old');
  Object.defineProperty(old, 'firstChild', { get: () => assert.fail('Read an old paragraph') });
  assert.equal(adapter.interruption(), 'reply');
});

void test('the notice scan stops before reading an entire conversation wrapper', () => {
  const { document, adapter } = create(
    CHATGPT_ID,
    `<div role="alert"><b>${'<i></i>'.repeat(17)}<i id="end">End</i></b></div>`,
  );
  const root = mustSelect(document, 'div');
  Object.defineProperty(root, 'textContent', { get: () => assert.fail('Read the whole wrapper') });
  const last = mustSelect(document, '#end');
  Object.defineProperty(last, 'childNodes', {
    get: () => assert.fail('Read past the notice budget'),
  });
  assert.equal(adapter.interruption(), undefined);
});

void test('a Stop button in a toolbar can signal generation without exposing a click', () => {
  const { adapter } = create(CLAUDE_ID, '<div role="toolbar"><button>Stop response</button></div>');
  assert.equal(adapter.generating(), true);
  assert.equal(adapter.generation(null).stopKey, '');
});

void test('Original recognizes a click inside a labelled Stop control without exposing it to Unified', () => {
  const { document, adapter } = create(
    CLAUDE_ID,
    `<div role="toolbar">
       <div role="button" aria-label="Stop response"><button id="inner"></button></div>
       <button id="other"></button>
     </div>`,
  );
  assert.equal(adapter.isStopEvent(mustSelect(document, '#inner')), true);
  assert.equal(adapter.isStopEvent(mustSelect(document, '#other')), false);
  assert.deepEqual(adapter.generation(null), { generating: true, stopKey: '' });
});

void test('Unified clicks only the labelled Stop wrapper outside a toolbar', () => {
  const { document, adapter } = create(
    CLAUDE_ID,
    `<header><span>Incognito chat</span></header>
     <div role="button" aria-label="Stop response"><button id="inner"></button></div>`,
  );
  const wrapper = mustSelect(document, '[role="button"]');
  const inner = mustSelect(document, '#inner');
  const clicks: (EventTarget | null)[] = [];
  wrapper.addEventListener('click', event => clicks.push(event.target));
  assert.ok(adapter.isStopEvent(inner));
  const { stopKey } = adapter.generation(null);
  assert.ok(stopKey);
  adapter.stop(stopKey, Date.now() + 1000, 'new');
  assert.equal(clicks.length, 1);
  assert.equal(clicks[0], wrapper);
  wrapper.replaceWith(inner);
  assert.equal(adapter.generation(null).stopKey, '');
  assert.throws(() => {
    adapter.stop(stopKey, Date.now() + 1000, 'new');
  }, /can’t be stopped/);
});

void test('unrelated Stop buttons neither block Send nor receive a reply click', () => {
  for (const provider of [CLAUDE_ID, CHATGPT_ID, MISTRAL_ID, GEMINI_ID]) {
    const { document, adapter } = create(
      provider,
      `
      <a href="/elsewhere"><button>Stop response</button></a>
      <nav><button>Stop</button></nav>
      <div role="menu"><button>Stop generating</button></div>
      <div role="toolbar"><button>Stop</button></div>
      <button>Stop</button>
      <button data-testid="stop-button" aria-label="Stop playback">Stop response</button>`,
    );
    for (const button of document.querySelectorAll('button')) {
      button.addEventListener('click', () => assert.fail('Unexpected click'));
      assert.equal(adapter.isStopEvent(button), false, provider);
    }
    assert.deepEqual(adapter.generation(null), { generating: false, stopKey: '' }, provider);
  }
});

void test('a toolbar signal does not hide the single safe reply control', () => {
  const { document, adapter } = create(
    CLAUDE_ID,
    `
    <header><span>Incognito chat</span></header>
    <div role="toolbar"><button>Stop response</button></div>
    <button id="native">Stop response</button>`,
  );
  const toolbar = mustSelect(document, 'div button');
  const native = mustSelect(document, '#native');
  toolbar.addEventListener('click', () => assert.fail('Clicked a toolbar button'));
  let clicked = false;
  native.addEventListener('click', () => {
    clicked = true;
  });
  const { generating, stopKey } = adapter.generation(null);
  assert.ok(generating && stopKey);
  assert.equal(adapter.isStopEvent(toolbar), true);
  adapter.stop(stopKey, Date.now() + 1000, 'new');
  assert.ok(clicked);
  native.remove();
  assert.deepEqual(adapter.generation(null), { generating: true, stopKey: '' });
  assert.throws(() => {
    adapter.stop(stopKey, Date.now() + 1000, 'new');
  }, /can’t be stopped/);
});

void test('a bare ChatGPT Stop must belong to the prompt form', () => {
  const { document, adapter } = create(
    CHATGPT_ID,
    `
    <form><textarea id="prompt-textarea"></textarea><button id="reply">Stop</button></form>
    <form><button id="audio">Stop</button></form>`,
  );
  assert.ok(adapter.generation(null).stopKey);
  assert.ok(adapter.isStopEvent(mustSelect(document, '#reply')));
  assert.equal(adapter.isStopEvent(mustSelect(document, '#audio')), false);
  mustSelect(document, '#reply').remove();
  assert.equal(adapter.generating(), false);
});

void test('Stop only clicks the same enabled provider control on the verified route', () => {
  const { document, adapter } = create(
    CLAUDE_ID,
    `
    <header><span>Incognito chat</span></header>
    <div data-message-author-role="assistant"><button>Stop response</button></div>
    <button disabled>Stop response</button><button hidden>Stop response</button>
    <button id="native" aria-label="Stop response"><span></span></button>`,
  );
  const native = mustSelect(document, '#native');
  let clicks = 0;
  native.addEventListener('click', () => {
    clicks++;
  });
  const key = adapter.generation(null).stopKey;
  assert.ok(key);
  assert.equal(adapter.isStopEvent(mustSelect(document, '#native span')), true);
  assert.equal(adapter.isStopEvent(mustSelect(document, 'div button')), false);
  const stop = () => {
    adapter.stop(key, Date.now() + 1000, 'new');
  };
  native.setAttribute('data-testid', 'stop-button');
  native.setAttribute('aria-label', 'Stop playback');
  assert.throws(stop, /can’t be stopped/);
  native.setAttribute('aria-label', 'Stop response');
  assert.throws(() => {
    adapter.stop(key, 0, 'new');
  });
  assert.throws(() => {
    adapter.stop(key, Date.now() + 1000, 'other');
  });
  assert.equal(clicks, 0);
  stop();
  assert.equal(clicks, 1);
  const duplicate = native.cloneNode(true);
  document.body.append(duplicate);
  assert.equal(adapter.generating(), true);
  assert.equal(adapter.generation(null).stopKey, '');
  assert.equal(adapter.isStopEvent(duplicate), true);
  assert.equal(adapter.isStopEvent(native), true);
  assert.throws(stop);
  document.body.removeChild(duplicate);
  native.replaceWith(native.cloneNode(true));
  assert.notEqual(adapter.generation(null).stopKey, key);
  assert.throws(stop);
  const current = adapter.generation(null).stopKey;
  mustSelect(document, 'header').remove();
  assert.throws(() => {
    adapter.stop(current, Date.now() + 1000, 'new');
  });
  assert.equal(clicks, 1);
});

void test('ChatGPT links and cards use the download control for that attachment in the same response', () => {
  const { document, adapter } = create(
    CHATGPT_ID,
    `
    <header><span>Temporary Chat</span></header>
    <div data-talvt-turn-state>
      <div data-user-message-bubble>Make two guides</div>
      <div data-markdown-text-style>Creating files</div>
    </div>`,
  );
  const streamed = adapter.messages(true)[1];
  assert.ok(streamed?.role === 'assistant');
  const block = mustSelect(document, '[data-markdown-text-style]');
  block.outerHTML = `<div data-chatgpt-assistant-response data-final-response><div data-response-body>
    ${attachmentMarkup('html')}${attachmentMarkup('csv')}
  </div></div>`;
  const final = adapter.messages(true)[1];
  assert.ok(final?.role === 'assistant' && final.hasLiveResult && final.liveKey);
  assert.equal(final.turnKey, streamed.turnKey);
  const root = adapter.showResult(final.liveKey, true);
  assert.equal(root, mustSelect(document, '[data-response-body]'));
  for (const type of ['html', 'csv']) {
    const download = mustSelect(document, `#card-${type} [aria-label="Download file"]`);
    for (const id of ['link', 'card']) {
      const node = mustSelect(document, `#${id}-${type}`);
      assert.equal(adapter.fileCard(node), `guide.${type}`);
      assert.equal(adapter.fileControl(node, root), download);
    }
  }
});

void test('ChatGPT recognizes ready file buttons and sandbox CSV links without taking over external links', () => {
  const { document, adapter } = create(
    CHATGPT_ID,
    `
    <button id="ready" aria-label="Download guide.html">guide.html<br>HTML file · Ready to open</button>
    <a id="sheet" href="sandbox:/mnt/data/table.csv">Get the table</a>
    <a id="external" role="button" download="guide.csv" href="https://example.com/guide.csv">Download guide.csv</a>
    <span role="link" id="ordinary">View documentation</span>`,
  );
  assert.equal(adapter.fileCard(mustSelect(document, '#ready')), 'guide.html');
  assert.equal(adapter.fileCardInfo(mustSelect(document, '#sheet'))?.csv, true);
  assert.equal(adapter.fileCard(mustSelect(document, '#external')), undefined);
  assert.equal(adapter.fileCard(mustSelect(document, '#ordinary')), undefined);
});

void test('a CSV filename alone does not turn a hosted result into a download', () => {
  for (const provider of [CLAUDE_ID, GEMINI_ID]) {
    const { document, adapter } = create(
      provider,
      `
      <button id="hosted">guide.csv</button>
      <a id="download" download="guide.csv" href="blob:null/1">Download</a>`,
    );
    assert.equal(adapter.fileCardInfo(mustSelect(document, '#hosted')), null);
    assert.equal(adapter.fileCardInfo(mustSelect(document, '#download'))?.csv, true);
  }
});
