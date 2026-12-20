import assert from 'node:assert/strict';
import test from 'node:test';
import { MISTRAL_ID, PROVIDER_IDS } from '../src/shared/ids.ts';
import {
  claudeSignInURL,
  isProviderURL,
  nativeConversationKey,
  providerFor,
} from '../src/shared/providers.ts';

void test('each provider page is recognized only on its own secure host', () => {
  for (const id of PROVIDER_IDS) {
    const provider = providerFor(id);
    const home = new URL(provider.url);
    assert.equal(isProviderURL(provider, home.href), true, id);
    for (const other of [
      `http://${home.host}${home.pathname}`,
      `https://${home.hostname}.example.org/`,
      `https://example.org/?next=${encodeURIComponent(home.href)}`,
      `https://${home.hostname}@example.org/`,
      'not a link',
    ]) {
      assert.equal(isProviderURL(provider, other), false, other);
    }
    for (const otherID of PROVIDER_IDS) {
      if (otherID !== id) assert.equal(isProviderURL(provider, providerFor(otherID).url), false);
    }
  }
});

void test('a pasted Claude sign-in link is opened only when it is a complete claude.ai link', () => {
  for (const [pasted, opened] of [
    ['https://claude.ai/magic-link#token', 'https://claude.ai/magic-link#token'],
    ['  https://claude.ai/magic-link?code=1\n', 'https://claude.ai/magic-link?code=1'],
    ['https://claude.ai/magic-link/#token', 'https://claude.ai/magic-link/#token'],
  ] as const) {
    assert.equal(claudeSignInURL(pasted), opened);
  }
  for (const refused of [
    'https://claude.ai/magic-link',
    'http://claude.ai/magic-link#token',
    'https://claude.ai:8443/magic-link#token',
    'https://claude.ai.example.org/magic-link#token',
    'https://example.org/magic-link#token',
    'https://user@claude.ai/magic-link#token',
    'https://user:secret@claude.ai/magic-link#token',
    'https://claude.ai/magic-link/next#token',
    'https://claude.ai/login#token',
    'javascript:location="https://claude.ai/magic-link#token"',
    'claude.ai/magic-link#token',
    '',
    null,
    42,
    ['https://claude.ai/magic-link#token'],
  ]) {
    assert.throws(() => claudeSignInURL(refused), JSON.stringify(refused));
  }
});

void test('a chat address identifies its conversation and Mistral’s two private addresses are one chat', () => {
  const id = '0123456789abcdef-0123';
  for (const provider of PROVIDER_IDS) {
    for (const pathname of [`/chat/${id}`, `/c/${id}`, `/app/${id}`, `/u/1/app/${id}/`]) {
      assert.equal(nativeConversationKey(pathname, provider), id, pathname);
    }
  }
  const mistral = (pathname: string): string => nativeConversationKey(pathname, MISTRAL_ID);
  assert.equal(mistral('/work/temporary-chat'), mistral('/incognito/'));
  assert.notEqual(mistral('/work'), mistral('/incognito'));
  assert.notEqual(mistral('/work'), mistral('/'));
  assert.equal(mistral('/work/'), mistral('/work'));
});
