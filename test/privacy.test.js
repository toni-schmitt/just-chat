import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { createAdapter } from '../desktop/dom-adapter.js';
import { PROVIDERS, isProviderURL, isAuthURL } from '../desktop/providers.js';
import { isWidgetDocument } from '../desktop/widget-frames.js';
import { requestDecision } from '../desktop/network-policy.js';

function adapter(provider, html, pathname = '/') {
  const { document, window } = parseHTML(`<html><body>${html}</body></html>`);
  return createAdapter(provider, document, { ...window, location: { pathname } });
}

test('a private launch URL or an inactive toggle does not unlock sending', () => {
  assert.equal(adapter('chatgpt', '<header><button aria-pressed="false">Temporary</button></header><h1>What can I help with?</h1>').privateState().verified, false);
  assert.equal(adapter('claude', '<header><button aria-label="Enable incognito">Incognito</button></header>').privateState().verified, false);
  assert.equal(adapter('mistral', '<button>Temporary chat</button>').privateState().verified, false);
  assert.equal(adapter('gemini', '<nav><button data-test-id="temp-chat-button" aria-label="Temporary chat">Temporary chat</button></nav><h1>Hello</h1>').privateState().verified, false);
});

test('recognizes active native controls and private labels for each provider', () => {
  assert.equal(adapter('claude', '<header><span>Incognito chat</span></header>').privateState().verified, true);
  assert.equal(adapter('chatgpt', '<header><button aria-pressed="true">Temporary</button></header>').privateState().verified, true);
  assert.equal(adapter('mistral', '<div><a href="/work" aria-label="Exit temporary chat"></a></div>', '/work/temporary-chat').privateState().verified, true);
  assert.equal(adapter('gemini', '<header><span data-test-id="temporary-chat-label">Temporary chat</span></header>').privateState().verified, true);
});

test('Claude status stays out of the answer before, between and after prose', () => {
  const { document, window } = parseHTML(`<div class="font-claude-message">
    <div id="activity" data-cds="TurnStatus" data-state="pending">
      <div tabindex="-1"><span>Picturing</span><button>›</button></div>
      <span role="status">running Claude is thinking</span>
    </div>
  </div>`);
  const page = createAdapter('claude', document, window);
  const block = document.querySelector('#activity');
  assert.deepEqual(page.messages(), []);
  assert.equal(page.claudeActivity(), '');
  block.setAttribute('data-state', 'busy');
  block.firstElementChild.setAttribute('data-cds-row-title', 'Building the guide');
  block.firstElementChild.insertAdjacentHTML('beforeend','<span>Building the guideBuilding the guide</span><span>2m 5 8 s2m 5 9s</span>');
  block.insertAdjacentHTML('beforebegin','<div class="markdown"><p>Here is the guide.</p></div>');
  block.insertAdjacentHTML('afterend','<div class="markdown"><details><summary>Notification banners 5s</summary><ul><li>Banner duration</li></ul></details></div>');
  assert.equal(page.claudeActivity(), 'Building the guide');
  block.firstElementChild.removeAttribute('data-cds-row-title');
  block.firstElementChild.setAttribute('data-cds-row', '');
  block.querySelector('[role="status"]').textContent = 'Creating a file';
  assert.equal(page.claudeActivity(), 'Creating a file');
  assert.equal(page.generating(), true);
  const completed = block.cloneNode(true);
  completed.setAttribute('data-state','done');
  completed.insertAdjacentHTML('beforeend', '<ul><li><p>Provider-only step</p></li></ul>');
  block.replaceWith(completed);
  assert.equal(page.claudeActivity(), '');
  assert.equal(page.generating(), false);
  const [answer] = page.messages();
  assert.match(answer.content, /Here is the guide/);
  assert.match(answer.content, /Notification banners 5s/);
  assert.doesNotMatch(answer.content, /Building the guide|Provider-only step|Claude is thinking/);
  assert.equal(answer.hasLiveResult, undefined);
});

test('Mistral requires both the native route and the visible exit control', () => {
  const path = '/work/temporary-chat';
  const exit = '<a href="/work" aria-label="Exit temporary chat"></a>';
  assert.equal(adapter('mistral', exit, '/work').privateState().verified, false);
  assert.equal(adapter('mistral', '<a href="/work/temporary-chat" aria-label="Temporary Chat"></a>', path).privateState().verified, false);
  assert.equal(adapter('mistral', `<div hidden>${exit}</div>`, path).privateState().verified, false);
  assert.equal(adapter('mistral', `<div data-message-role="assistant">${exit}</div>`, path).privateState().verified, false);
  assert.equal(adapter('mistral', '<a href="/chat" aria-label="Exit incognito chat"></a>', '/incognito').privateState().verified, true);
});

test('only the matching Mistral announcement can be deferred on a temporary chat route',()=>{
  const markup='<div role="dialog"><h2>New Connectors, powered by MCP</h2><button>Later</button><button>View Connectors</button></div>';
  for(const [path,html,expected] of [['/work/temporary-chat',markup,1],['/work',markup,0],['/incognito',markup.replace('New Connectors, powered by MCP','Sign in'),0],['/incognito','<div data-message-author-role="assistant">'+markup+'</div>',0]]) {
    const {document,window}=parseHTML('<html><body>'+html+'</body></html>');
    const page=createAdapter('mistral',document,{...window,location:{pathname:path}});
    let clicks=0;document.querySelector('button').onclick=()=>clicks++;
    page.enablePrivate();page.enablePrivate();
    assert.equal(clicks,expected);assert.equal(page.privateState().verified,false);
  }
});

test('messages, dialogs, hidden labels, and menu items cannot spoof native private mode', () => {
  for (const html of [
    '<div data-message-author-role="assistant"><h1>Temporary Chat</h1></div>',
    '<article data-testid="conversation-turn-1"><header>Temporary Chat</header></article>',
    '<div role="dialog"><h1>Temporary Chat</h1></div>',
    '<dialog open><h1>Temporary Chat</h1></dialog>',
    '<div aria-modal="true"><h1>Temporary Chat</h1></div>',
    '<header hidden><span>Temporary Chat</span></header>',
    '<header><button>Temporary Chat</button></header>',
    '<nav><span role="menuitem">Temporary Chat</span></nav>',
  ]) assert.equal(adapter('chatgpt', html).privateState().verified, false, html);
});

test('turning private mode off re-locks immediately', () => {
  const { document, window } = parseHTML('<html><body><header><button aria-pressed="true">Temporary</button></header></body></html>');
  const instance = createAdapter('chatgpt', document, window);
  assert.equal(instance.privateState().verified, true);
  document.querySelector('button').setAttribute('aria-pressed', 'false');
  assert.equal(instance.privateState().verified, false);
});

test('extracts ordered messages once, without nested duplicate text', () => {
  const instance = adapter('chatgpt', '<div data-message-author-role="user"><div class="whitespace-pre-wrap">A question</div></div><div data-message-author-role="assistant"><div class="markdown">An answer</div></div>');
  assert.deepEqual(instance.messages(), [{ role: 'user', content: 'A question' }, { role: 'assistant', content: 'An answer' }]);
  assert.equal(adapter('claude', '<div class="font-claude-message">One<span class="font-claude-message"> answer</span></div>').messages().length, 1);
});

test('ChatGPT combines streamed blocks and detects their HTML file action', () => {
  const { document, window } = parseHTML(`<article data-turn-id="answer-1">
    <div data-message-author-role="assistant" data-message-id="stream-1"><div class="markdown"><p>Explore the gestures.</p></div></div>
    <div data-message-author-role="assistant" data-message-id="stream-2"><div class="markdown"><p><a href="sandbox:/mnt/data/gesture-map.html">Open the guide</a></p></div></div>
  </article>`);
  const page = createAdapter('chatgpt', document, window);
  const streaming = page.messages(true);
  assert.equal(streaming.length, 1);
  assert.equal(streaming[0].content, 'Explore the gestures.\n\nOpen the guide');
  assert.equal(streaming[0].hasLiveResult, true);
  document.querySelector('article').innerHTML = `<div data-message-author-role="assistant" data-message-id="finished"><div class="markdown"><p>Explore the gestures.</p><p><a href="sandbox:/mnt/data/gesture-map.html">Open the guide</a></p></div></div>`;
  const final = page.messages(true);
  assert.equal(final.length, 1);
  assert.equal(final[0].turnKey, streaming[0].turnKey);
});

test('network guard rejects unverified chat requests and explicitly saved history', () => {
  for (const [id, url] of [
    ['claude', 'https://claude.ai/api/organizations/org/chat_conversations/chat/completion'],
    ['chatgpt', 'https://chatgpt.com/backend-api/conversation'],
    ['mistral', 'https://chat.mistral.ai/api/chat/123'],
    ['gemini', 'https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate'],
  ]) {
    assert.equal(requestDecision(PROVIDERS[id], { url, method: 'POST' }, false).cancel, true);
    const uploadData = id === 'chatgpt' ? [{ bytes: Buffer.from('{"is_temporary":true}') }]
      : id === 'gemini' ? [{ bytes: Buffer.from('f.req=' + encodeURIComponent(JSON.stringify([null, JSON.stringify([['Hello']])]))) }]
        : [];
    assert.equal(requestDecision(PROVIDERS[id], { url, method: 'POST', uploadData }, true).cancel, false);
    const saved = id === 'gemini'
      ? [{ bytes: Buffer.from('f.req=' + encodeURIComponent(JSON.stringify([null, JSON.stringify({ is_temporary: false })]))) }]
      : [{ bytes: Buffer.from('{"is_temporary":false}') }];
    assert.equal(requestDecision(PROVIDERS[id], { url, method: 'POST', uploadData: saved }, true).cancel, true);
  }
});

test('body detection catches renamed chat endpoints; login and reads remain available', () => {
  const p = PROVIDERS.chatgpt;
  assert.equal(requestDecision(p, { url: 'https://chatgpt.com/backend-api/new-endpoint', method: 'POST', uploadData: [{ bytes: Buffer.from('{"messages":[]}') }] }, false).cancel, true);
  assert.equal(requestDecision(p, { url: 'https://chatgpt.com/api/auth/session', method: 'POST' }, false).cancel, false);
  assert.equal(requestDecision(p, { url: 'https://chatgpt.com/', method: 'GET' }, false).cancel, false);
  assert.equal(isProviderURL(p, 'https://chatgpt.com.attacker.test/'), false);
  assert.equal(isProviderURL(p, 'http://chatgpt.com/'), false);
  assert.equal(isAuthURL('javascript:alert(1)'), false);
  assert.equal(isAuthURL('https://v2.auth.mistral.ai/login'), true);
  assert.equal(isAuthURL('https://v2.auth.mistral.ai.example.org/login'), false);
});

test('sign-in views allow account requests without opening known chat routes', () => {
  const accountRequest = {
    url: 'https://chatgpt.com/backend-anon/account/check',
    method: 'POST',
    uploadData: [{ bytes: Buffer.from('{"query":"account"}') }],
  };
  const signingIn = { signingIn: true };
  assert.deepEqual(requestDecision(PROVIDERS.chatgpt, accountRequest, false, signingIn), { cancel: false });
  assert.deepEqual(requestDecision(PROVIDERS.chatgpt, {
    ...accountRequest, url: 'https://chatgpt.com/backend-api/conversation',
  }, false, signingIn), { cancel: true });
});

test('structured answers preserve code, sources and widget presence without storing executable markup', () => {
  const message = adapter('chatgpt', '<div data-message-author-role="assistant"><div class="markdown"><p>Choose <b>one</b>.</p><pre><code class="language-js">  left()</code></pre><table><tr><th><button>Left</button></th></tr></table><math><mfrac><mi>x</mi><mn>2</mn></mfrac></math></div><iframe srcdoc="secret runtime"></iframe></div>').messages()[0];
  assert.equal(message.hasLiveResult, true);
  const code = message.format.find(item => item.tag === 'pre').children[0];
  assert.deepEqual(code, { tag: 'code', language: 'js', children: ['  left()'] });
  assert.deepEqual(message.format.find(item => item.tag === 'table').children[0].children[0].children, ['Left']);
  assert.equal(message.format.at(-1).tag, 'math');
  assert.doesNotMatch(JSON.stringify(message), /secret runtime/);
});

test('ChatGPT message submissions require an affirmative request-level privacy flag', () => {
  const decide = value => requestDecision(PROVIDERS.chatgpt, {
    url: 'https://chatgpt.com/backend-api/f/conversation', method: 'POST',
    uploadData: [{ bytes: Buffer.from(JSON.stringify(value)) }],
  }, true);
  assert.equal(decide({ messages: [] }).cancel, true);
  assert.equal(decide({ messages: [{ is_temporary: true }] }).cancel, true);
  assert.equal(decide({ is_temporary: true }).cancel, false);
  assert.equal(decide({ history_and_training_disabled: true }).cancel, false);
});

test('only generated preview documents qualify for embedded layout binding', () => {
  assert.ok(isWidgetDocument('about:srcdoc','chatgpt'));
  assert.ok(isWidgetDocument('blob:https://chatgpt.com/test-guide','chatgpt'));
  assert.ok(isWidgetDocument('https://guide.web-sandbox.oaiusercontent.com/render','chatgpt'));
  for (const url of ['https://chatgpt.com/account', 'https://files.oaiusercontent.com/doc',
    'https://web-sandbox.oaiusercontent.com.example.org/', 'blob:https://example.org/doc', 'file:///doc.html']) {
    assert.equal(Boolean(isWidgetDocument(url,'chatgpt')),false);
  }
  assert.equal(Boolean(isWidgetDocument('https://guide.web-sandbox.oaiusercontent.com/render','mistral')),false);
  const host='https://'+'a'.repeat(32)+'.claudemcpcontent.com';
  assert.ok(isWidgetDocument(host,'claude','visualize: Gesture map'));
  assert.equal(isWidgetDocument(host,'claude','Connector settings'),false);
  assert.equal(isWidgetDocument(host,'chatgpt','visualize: Gesture map'),false);
  assert.equal(isWidgetDocument(host+'.example.org','claude','visualize: Gesture map'),false);
});
