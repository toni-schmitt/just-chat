import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { createAdapter } from '../desktop/dom-adapter.js';
import { collectWidget } from '../desktop/widget-layout.js';

function create(provider, html, pathname = '/') {
  const { document, window } = parseHTML(`<html><body>${html}</body></html>`);
  const win = Object.create(window, { location: { value: { pathname } } });
  return { document, window: win, adapter: createAdapter(provider, document, win) };
}

test('all providers omit raw reply action bars, feedback buttons, reasoning disclosures, and timestamps', () => {
  // Claude: trailing PUA icon bar + feedback + tool activity
  {
    const { document, adapter } = create('claude', `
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
      </div>`);
    const root = document.querySelector('.font-claude-message');
    const omit = adapter.activityRoots(root);
    assert.ok(omit.has(document.querySelector('#action-row')), 'omits Claude PUA icon-only footer bar');
    assert.ok(omit.has(document.querySelector('[data-testid="tool-use"]')));
    assert.ok(omit.has(document.querySelector('[aria-label="Give positive feedback"]')));
    assert.ok(omit.has(document.querySelector('[aria-label="Copy answer"]')));
    const [msg] = adapter.messages();
    assert.equal(msg.content, 'Use the top corners to close an app.');
    assert.equal(msg.hasLiveResult, undefined);
  }

  // ChatGPT: thinking disclosure + turn action buttons
  {
    const { document, adapter } = create('chatgpt', `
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
      </article>`);
    const root = document.querySelector('article');
    const omit = adapter.activityRoots(root);
    assert.ok(omit.has(document.querySelector('[aria-controls="gpt-thought"]')));
    assert.ok(omit.has(document.querySelector('#gpt-thought')));
    assert.ok(omit.has(document.querySelector('[data-testid="message-actions"]')));
    const [msg] = adapter.messages();
    assert.equal(msg.content, 'Swipe from the left edge to peek at Home.');
    assert.equal(msg.hasLiveResult, undefined);
  }

  // Mistral: reasoning + Rewrite + More options + trailing timestamp, while keeping diagram toolbar
  {
    const { document, adapter } = create('mistral', `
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
      </div>`);
    const root = document.querySelector('[data-message-author-role="assistant"]');
    const omit = adapter.activityRoots(root);
    assert.ok(omit.has(document.querySelector('#table-more')));
    assert.ok(omit.has(document.querySelector('#rewrite')));
    assert.ok(omit.has(document.querySelector('#ts')));
    assert.equal(omit.has(document.querySelector('#diag-copy')), false, 'keeps diagram card Copy button for unified toolbar');
    assert.equal(omit.has(document.querySelector('#diag-code')), false);
    assert.equal(omit.has(document.querySelector('#diag-preview')), false);
    assert.equal(omit.has(document.querySelector('#diag-expand')), false);
    const [msg] = adapter.messages();
    assert.equal(msg.hasLiveResult, true);
    assert.doesNotMatch(msg.content, /Thought for 1s|Rewrite|10:51pm|More options/);
  }

  // Gemini: model-thoughts + message-actions + screen-reader prefix
  {
    const { document, adapter } = create('gemini', `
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
      </model-response>`);
    const root = document.querySelector('model-response');
    const omit = adapter.activityRoots(root);
    assert.ok(omit.has(document.querySelector('#gem-thoughts')));
    assert.ok(omit.has(document.querySelector('#gem-actions')));
    assert.ok(omit.has(document.querySelector('#gem-sr')));
    const [msg] = adapter.messages();
    assert.equal(msg.content, 'Swipe from the top edge to close an app.');
    assert.equal(msg.hasLiveResult, undefined);
  }
});

test('currentActivity extracts clean live task labels for ChatGPT and Mistral without timers or duplicates', () => {
  const gpt = create('chatgpt', `
    <div data-message-author-role="user">Explain gestures</div>
    <article data-turn="assistant">
      <div data-testid="thinking-status">Searching the webSearching the web</div>
    </article>`);
  assert.equal(gpt.adapter.currentActivity(), 'Searching the web');

  const mistral = create('mistral', `
    <div data-message-author-role="user">Explain gestures</div>
    <div data-message-author-role="assistant">
      <button aria-expanded="false">Thinking 14s</button>
    </div>`);
  assert.equal(mistral.adapter.currentActivity(), 'Thinking');

  const gemini = create('gemini', `
    <user-query><div class="query-text">Explain gestures</div></user-query>
    <model-response>
      <model-thoughts><button aria-expanded="false">Show thinking</button></model-thoughts>
    </model-response>`);
  assert.equal(gemini.adapter.currentActivity(), 'Thinking');
});

test('fileCardInfo classifies HTML, SVG, and interactive artifact cards across providers without hijacking external links', () => {
  const claude = create('claude', `
    <button id="html-card">Gesture map\nCode · HTML</button>
    <button id="react-card">Gesture explorer\nCode · React</button>
    <button id="svg-card">Phone layout\nCode · SVG</button>
    <a id="ext" href="https://other.example/map.html">External doc.html</a>`);
  assert.deepEqual(claude.adapter.fileCardInfo(claude.document.querySelector('#html-card')), { title: 'Gesture map', subtitle: 'HTML preview' });
  assert.deepEqual(claude.adapter.fileCardInfo(claude.document.querySelector('#react-card')), { title: 'Gesture explorer', subtitle: 'Interactive preview' });
  assert.deepEqual(claude.adapter.fileCardInfo(claude.document.querySelector('#svg-card')), { title: 'Phone layout', subtitle: 'SVG preview' });
  assert.equal(claude.adapter.fileCardInfo(claude.document.querySelector('#ext')), null);

  const chatgpt = create('chatgpt', `
    <a id="sandbox-html" href="sandbox:/mnt/data/guide.html">Open gesture guide</a>
    <a id="dl-svg" download="phone.svg" href="blob:https://chatgpt.com/1">Download phone.svg</a>`);
  assert.deepEqual(chatgpt.adapter.fileCardInfo(chatgpt.document.querySelector('#sandbox-html')), { title: 'Open gesture guide', subtitle: 'Interactive HTML' });
  assert.deepEqual(chatgpt.adapter.fileCardInfo(chatgpt.document.querySelector('#dl-svg')), { title: 'Download phone.svg', subtitle: 'SVG preview' });

  const mistral = create('mistral', `<a id="m-dl" download="guide.html" href="blob:https://chat.mistral.ai/1">Open guide.html</a>`);
  assert.deepEqual(mistral.adapter.fileCardInfo(mistral.document.querySelector('#m-dl')), { title: 'Open guide.html', subtitle: 'Interactive HTML' });

  const gemini = create('gemini', `
    <immersive-entry-chip id="g-wrap"><button id="g-html">Gesture map\nCode · HTML</button></immersive-entry-chip>
    <button id="g-canvas" data-test-id="immersive-entry-chip">Phone simulator\nCanvas · Interactive</button>
    <a id="g-ext" href="https://other.example/map.html">External map.html</a>`);
  assert.equal(gemini.adapter.fileCardInfo(gemini.document.querySelector('#g-wrap')), null);
  assert.deepEqual(gemini.adapter.fileCardInfo(gemini.document.querySelector('#g-html')), { title: 'Gesture map', subtitle: 'HTML preview' });
  assert.deepEqual(gemini.adapter.fileCardInfo(gemini.document.querySelector('#g-canvas')), { title: 'Phone simulator', subtitle: 'Interactive preview' });
  assert.equal(gemini.adapter.fileCardInfo(gemini.document.querySelector('#g-ext')), null);
});

test('usageLimit detects provider quota banners with reset times and ignores transcript text or privacy notices', () => {
  // Real Claude banner wording with PUA icons and trailing link
  {
    const { adapter } = create('claude', `
      <div>Incognito sessions stay out of your history and search, and aren’t used to train Claude. Learn more</div>
      <div id="limit-banner">
        <span>\uE10F You’ve hit your limit for Claude messages.</span>
        <span>Resets Nov 25 at 5:00 AM.</span>
        <a href="/settings/usage">View your usage details.</a>
      </div>`);
    assert.equal(adapter.usageLimit(), 'You’ve hit your limit for Claude messages. Resets Nov 25 at 5:00 AM.');
  }
  // ChatGPT alert banner
  {
    const { adapter } = create('chatgpt', `
      <div role="alert">You've reached our limit of messages per hour. Please try again later. Upgrade to Plus</div>`);
    assert.equal(adapter.usageLimit(), "You've reached our limit of messages per hour. Please try again later.");
  }
  // Transcript text discussing limits must NEVER trigger usageLimit
  {
    const { adapter } = create('claude', `
      <div class="font-user-message">Why does Claude say You’ve hit your limit for Claude messages?</div>
      <div class="font-claude-message"><div class="standard-markdown"><p>You’ve hit your limit for Claude messages means you reached the rate limit.</p></div></div>`);
    assert.equal(adapter.usageLimit(), '');
  }
});

test('composerControls reads and switches model and effort controls across providers while skipping promo items', async () => {
  // Claude: model menu + effort menu
  {
    const { document, adapter } = create('claude', `
      <header><h1>Incognito chat</h1></header>
      <form>
        <button id="m-btn" data-testid="model-selector-dropdown" aria-haspopup="menu" aria-expanded="false">Opus 5.5</button>
        <button id="e-btn" aria-label="Thinking effort" aria-haspopup="menu" aria-expanded="false">Medium</button>
      </form>`);
    const mBtn = document.querySelector('#m-btn');
    const eBtn = document.querySelector('#e-btn');
    let menuEl = null;
    mBtn.onclick = () => {
      if (menuEl) { menuEl.remove(); menuEl = null; mBtn.setAttribute('aria-expanded', 'false'); return; }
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
        opt.onclick = () => { mBtn.textContent = opt.firstElementChild.textContent; menuEl?.remove(); menuEl = null; mBtn.setAttribute('aria-expanded', 'false'); };
      });
      document.body.append(menuEl);
    };
    eBtn.onclick = () => {
      if (menuEl) { menuEl.remove(); menuEl = null; eBtn.setAttribute('aria-expanded', 'false'); return; }
      eBtn.setAttribute('aria-expanded', 'true');
      menuEl = document.createElement('div');
      menuEl.setAttribute('role', 'menu');
      menuEl.innerHTML = `
        <button role="menuitemradio" aria-checked="false">Low</button>
        <button role="menuitemradio" aria-checked="true">Medium</button>
        <button role="menuitemradio" aria-checked="false">High</button>`;
      menuEl.querySelectorAll('[role="menuitemradio"]').forEach(opt => {
        opt.onclick = () => { eBtn.textContent = opt.textContent; menuEl?.remove(); menuEl = null; eBtn.setAttribute('aria-expanded', 'false'); };
      });
      document.body.append(menuEl);
    };
    assert.deepEqual(adapter.composerControls(), [
      { kind: 'model', label: 'Opus 5.5', controlType: 'menu', disabled: false },
      { kind: 'effort', label: 'Medium', controlType: 'menu', disabled: false },
    ]);
    const options = await adapter.readControlOptions('model');
    assert.deepEqual(options.map(o => o.label), ['Opus 5.5', 'Sonnet 4.6']);
    assert.equal(options[0].selected, true);
    await assert.rejects(() => adapter.selectControl('model', 'Sonnet'), /isn’t available/);
    await assert.rejects(() => adapter.selectControl('model', 'Upgrade to Pro'), /isn’t available/);
    await assert.rejects(() => adapter.selectControl('model', 'Compare plans'), /isn’t available/);
    await adapter.selectControl('model', 'Sonnet 4.6');
    await adapter.selectControl('effort', 'High');
    assert.deepEqual(adapter.composerControls().map(c => c.label), ['Sonnet 4.6', 'High']);
  }

  // Mistral: model select + Think toggle
  {
    const { document, adapter } = create('mistral', `
      <a href="/" aria-label="Exit temporary chat">Exit</a>
      <form>
        <select aria-label="Select model">
          <option value="large" selected>Mistral Large</option>
          <option value="small">Mistral Small</option>
        </select>
        <button id="think" aria-pressed="false">Think</button>
      </form>`, '/work/temporary-chat');
    const think = document.querySelector('#think');
    think.onclick = () => think.setAttribute('aria-pressed', String(think.getAttribute('aria-pressed') !== 'true'));
    assert.deepEqual(adapter.composerControls(), [
      { kind: 'model', label: 'Mistral Large', controlType: 'menu', disabled: false },
      { kind: 'effort', label: 'Think', controlType: 'toggle', disabled: false, active: false },
    ]);
    const options = await adapter.readControlOptions('model');
    assert.deepEqual(options.map(o => o.label), ['Mistral Large', 'Mistral Small']);
    await adapter.selectControl('model', 'Mistral Small');
    await adapter.selectControl('effort', 'Think');
    assert.deepEqual(adapter.composerControls(), [
      { kind: 'model', label: 'Mistral Small', controlType: 'menu', disabled: false },
      { kind: 'effort', label: 'Think', controlType: 'toggle', disabled: false, active: true },
    ]);
  }
});

test('send aborts without clicking when a usage limit is present and generating detects outer streaming wrappers', async () => {
  let clicks = 0;
  const { document, adapter } = create('claude', `
    <header><h1>Incognito chat</h1></header>
    <div id="banner">You’ve hit your limit for Claude messages. Resets Nov 25 at 5:00 AM.</div>
    <form>
      <textarea placeholder="Message"></textarea>
      <button aria-label="Send message">Send</button>
    </form>`);
  document.querySelector('button').onclick = () => { clicks++; };
  await assert.rejects(() => adapter.send('Hello', Date.now() + 5000), /hit your limit for Claude messages/);
  assert.equal(clicks, 0, 'send must never click the provider button when limited');

  // Limit appearing mid-send while the provider Send button is still disabled must abort without clicking once enabled.
  let midClicks = 0;
  const mid = create('claude', `
    <header><h1>Incognito chat</h1></header>
    <form><fieldset>
      <textarea placeholder="Message"></textarea>
      <button aria-label="Send message" disabled>Send</button>
    </fieldset></form>`);
  const midBtn = mid.document.querySelector('button');
  midBtn.onclick = () => { midClicks++; };
  setTimeout(() => {
    const banner = mid.document.createElement('div');
    banner.textContent = 'You’ve hit your limit for Claude messages. Resets Nov 25 at 5:00 AM.';
    mid.document.body.append(banner);
    midBtn.disabled = false;
  }, 80);
  await assert.rejects(() => mid.adapter.send('Mid-flight', Date.now() + 5000), /hit your limit for Claude messages/);
  assert.equal(midClicks, 0, 'in-flight send aborts before clicking when a usage limit arrives');

  const streaming = create('chatgpt', `
    <div data-is-streaming="true"><div data-message-author-role="assistant"><div class="markdown"><p>Streaming chunk…</p></div></div></div>`);
  assert.equal(streaming.adapter.generating(), true, 'detects data-is-streaming on outer turn wrapper');
});

test('collectWidget rejects malformed bound frame layouts cleanly instead of throwing', () => {
  const { document, window } = parseHTML('<html><body><div id="root"><iframe title="Bad frame" src="about:srcdoc"></iframe><button>Keep</button></div></body></html>');
  window.getComputedStyle = () => ({ display: 'block', visibility: 'visible', getPropertyValue: () => '' });
  const root = document.querySelector('#root');
  root.getBoundingClientRect = () => ({ width: 640, height: 120 });
  const ids = new WeakMap(); ids.next = 1; ids.images = new WeakMap();
  const result = collectWidget(root, ids, () => ({ layout: { styles: null, tree: {} }, handles: new Map() }));
  assert.equal(result.layout.partial, true);
  assert.ok(JSON.stringify(result.layout.tree).includes('Bad frame'));
  // Invalid style index inside an otherwise shaped frame layout also falls back cleanly instead of throwing
  const badStyle = collectWidget(root, ids, () => ({ layout: { styles: [], tree: { tag: 'div', attrs: {}, style: 99, children: [] } }, handles: new Map() }));
  assert.equal(badStyle, null);
});

test('collectWidget preserves native pixels for blob bitmaps and uses high single-image budget while upscaling SVGs', () => {
  const { document, window } = parseHTML('<html><body><div id="root"><img id="photo" alt="Infographic"><img id="icon" alt="Icon"></div></body></html>');
  window.devicePixelRatio = 2;
  window.getComputedStyle = () => ({ display: 'block', visibility: 'visible', getPropertyValue: () => '' });
  const root = document.querySelector('#root');
  root.getBoundingClientRect = () => ({ width: 700, height: 400 });
  const photo = document.querySelector('#photo');
  Object.defineProperties(photo, {
    complete: { value: true },
    naturalWidth: { value: 1024 },
    naturalHeight: { value: 559 },
    currentSrc: { value: 'blob:https://gemini.google.com/generated-1' }
  });
  photo.getBoundingClientRect = () => ({ width: 648, height: 354 });
  const icon = document.querySelector('#icon');
  Object.defineProperties(icon, {
    complete: { value: true },
    naturalWidth: { value: 24 },
    naturalHeight: { value: 24 },
    currentSrc: { value: 'data:image/png;base64,AA==' }
  });
  icon.getBoundingClientRect = () => ({ width: 24, height: 24 });

  const draws = [];
  const origCreate = document.createElement.bind(document);
  document.createElement = tag => {
    const el = origCreate(tag);
    if (tag === 'canvas') {
      el.getContext = () => ({ drawImage: (_node, _x, _y, w, h) => { draws.push({ w, h }); } });
      el.toDataURL = (mime, quality) => {
        if (mime === 'image/png') return 'data:image/png;base64,' + 'A'.repeat(600000);
        return `data:image/webp;base64,${quality === 0.94 ? 'B'.repeat(200000) : 'C'.repeat(100000)}`;
      };
    }
    return el;
  };

  const ids = new WeakMap(); ids.next = 1; ids.images = new WeakMap();
  const result = collectWidget(root, ids);
  assert.ok(result?.layout);
  assert.deepEqual(draws[0], { w: 1024, h: 559 }, 'blob bitmap stays at exact 1:1 native pixels on 2x display');
  assert.ok(result.layout.tree.children[0].raster.startsWith('data:image/png;base64,'), 'single large image keeps lossless PNG within 1.1 MB budget');

  // Vector SVG images still sample at displayScale * dpr
  const { document: svgDoc, window: svgWin } = parseHTML('<html><body><div id="root"><img id="vec" alt="Diagram"></div></body></html>');
  svgWin.devicePixelRatio = 2;
  svgWin.getComputedStyle = () => ({ display: 'block', visibility: 'visible', getPropertyValue: () => '' });
  const svgRoot = svgDoc.querySelector('#root');
  svgRoot.getBoundingClientRect = () => ({ width: 700, height: 500 });
  const vec = svgDoc.querySelector('#vec');
  Object.defineProperties(vec, {
    complete: { value: true },
    naturalWidth: { value: 80 },
    naturalHeight: { value: 100 },
    currentSrc: { value: 'data:image/svg+xml,%3Csvg%3E%3C/svg%3E' }
  });
  vec.getBoundingClientRect = () => ({ width: 360, height: 450 });
  const svgDraws = [];
  const origSvgCreate = svgDoc.createElement.bind(svgDoc);
  svgDoc.createElement = tag => {
    const el = origSvgCreate(tag);
    if (tag === 'canvas') {
      el.getContext = () => ({ drawImage: (_node, _x, _y, w, h) => { svgDraws.push({ w, h }); } });
      el.toDataURL = () => 'data:image/png;base64,AAAA';
    }
    return el;
  };
  const svgIds = new WeakMap(); svgIds.next = 1; svgIds.images = new WeakMap();
  collectWidget(svgRoot, svgIds);
  assert.deepEqual(svgDraws[0], { w: 720, h: 900 }, 'SVG image still upscales to display pixels on 2x display');
});
