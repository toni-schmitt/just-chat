import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { createAdapter } from '../desktop/dom-adapter.js';

function create(provider, html, pathname = '/') {
  const { document, window } = parseHTML(`<html><body>${html}</body></html>`);
  return { document, window, adapter: createAdapter(provider, document, { ...window, location: { pathname } }) };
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
});
