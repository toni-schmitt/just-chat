import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { createAdapter } from '../desktop/dom-adapter.js';
import { PROVIDERS, isProviderURL, isAuthURL } from '../desktop/providers.js';
import { requestDecision } from '../desktop/network-policy.js';

function adapter(provider, html, pathname = '/') {
  const { document, window } = parseHTML(`<html><body>${html}</body></html>`);
  return createAdapter(provider, document, { ...window, location: { pathname } });
}

test('a private launch URL or an inactive toggle does not unlock sending', () => {
  assert.equal(adapter('chatgpt', '<header><button aria-pressed="false">Temporary</button></header><h1>What can I help with?</h1>').privateState().verified, false);
  assert.equal(adapter('claude', '<header><button aria-label="Enable incognito">Incognito</button></header>').privateState().verified, false);
  assert.equal(adapter('mistral', '<button>Temporary chat</button>').privateState().verified, false);
});

test('recognizes active native controls and private labels for each provider', () => {
  assert.equal(adapter('claude', '<header><span>Incognito chat</span></header>').privateState().verified, true);
  assert.equal(adapter('chatgpt', '<header><button aria-pressed="true">Temporary</button></header>').privateState().verified, true);
  assert.equal(adapter('mistral', '<div><a href="/work" aria-label="Exit temporary chat"></a></div>', '/work/temporary-chat').privateState().verified, true);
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

test('messages, dialogs, hidden labels, and menu items cannot spoof native private mode', () => {
  for (const html of [
    '<div data-message-author-role="assistant"><h1>Temporary Chat</h1></div>',
    '<article data-testid="conversation-turn-1"><header>Temporary Chat</header></article>',
    '<div role="dialog"><h1>Temporary Chat</h1></div>',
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

test('network guard rejects unverified chat requests and explicitly saved history', () => {
  for (const [id, url] of [
    ['claude', 'https://claude.ai/api/organizations/org/chat_conversations/chat/completion'],
    ['chatgpt', 'https://chatgpt.com/backend-api/conversation'],
    ['mistral', 'https://chat.mistral.ai/api/chat/123'],
  ]) {
    assert.equal(requestDecision(PROVIDERS[id], { url, method: 'POST' }, false).cancel, true);
    assert.equal(requestDecision(PROVIDERS[id], { url, method: 'POST' }, true).cancel, false);
    assert.equal(requestDecision(PROVIDERS[id], { url, method: 'POST', uploadData: [{ bytes: Buffer.from('{"is_temporary":false}') }] }, true).cancel, true);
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
