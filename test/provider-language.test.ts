import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { createAdapter } from '../src/preload/dom-adapter.ts';
import { CHATGPT_ID, PROVIDER_IDS, type ProviderId } from '../src/shared/ids.ts';
import { providerStatePayloadSchema } from '../src/shared/ipc.ts';
import { providerFor } from '../src/shared/providers.ts';
import { languageNotice, pageRefusal } from '../src/shared/strings.ts';
import { virtualTime } from './virtual-time.ts';

function page(provider: ProviderId, body: string) {
  const { document, window } = parseHTML(`<html><body>${body}</body></html>`);
  const location = new URL(providerFor(provider).url);
  const adapter = createAdapter(provider, document, {
    location,
    Event: window.Event,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
  });
  return { root: document.documentElement, adapter };
}

for (const provider of PROVIDER_IDS) {
  void test(`${provider} explains an unsupported page language without inferring private mode`, async () => {
    const { root, adapter } = page(
      provider,
      '<header><span>…</span></header><textarea></textarea>',
    );
    for (const language of ['de', 'fr-CA', 'zh-Hant-TW']) {
      root.setAttribute('lang', language);
      assert.equal(adapter.privateState().verified, false);
      await assert.rejects(adapter.send('Draft', Date.now() + 1000), {
        message: pageRefusal.unverified,
      });
      assert.equal(adapter.pageIssue(), 'language');
      providerStatePayloadSchema.parse({
        ...adapter.privateState(),
        pageIssue: adapter.pageIssue(),
      });
    }
    root.setAttribute('lang', 'en-GB');
    assert.equal(adapter.pageIssue(), '');
    assert.equal(adapter.privateState().verified, false);
  });

  void test(`${provider} ignores message languages and preserves account and offline prompts`, () => {
    const { root, adapter } = page(provider, '<article lang="de">…</article>');
    assert.equal(adapter.pageIssue(), '');
    for (const language of ['', 'en', 'EN-us', 'und', 'mul', 'zxx', 'zz', 'invalid tag']) {
      root.setAttribute('lang', language);
      assert.equal(adapter.pageIssue(), '');
    }
    for (const [body, issue] of [
      ['<form><input type="email"></form>', 'sign-in'],
      ['<h1>Terms of service</h1><button>I agree</button>', 'consent'],
      ['<div role="alert">You’re offline.</div>', 'offline'],
    ] as const) {
      const prompt = page(provider, body);
      prompt.root.setAttribute('lang', 'de');
      assert.equal(prompt.adapter.pageIssue(), issue);
    }
  });
}

void test('a language change while filling the editor cancels the send and restores the draft', async t => {
  virtualTime(t);
  const { root, adapter } = page(
    CHATGPT_ID,
    `<header><span>Temporary chat</span></header>
     <textarea id="prompt-textarea">Original</textarea><button aria-label="Send message">Send</button>`,
  );
  const box = root.querySelector('textarea');
  const button = root.querySelector('button');
  assert.ok(box && button);
  let clicked = false;
  button.addEventListener('click', () => {
    clicked = true;
  });
  box.addEventListener('input', () => {
    root.setAttribute('lang', 'de');
  });
  await assert.rejects(adapter.send('Draft', Date.now() + 3000), { message: languageNotice });
  assert.equal(adapter.privateState().verified, true);
  assert.equal(adapter.pageIssue(), 'language');
  assert.equal(box.value, 'Original');
  await assert.rejects(adapter.send('Another draft', Date.now() + 3000), {
    message: languageNotice,
  });
  assert.equal(box.value, 'Original');
  assert.equal(clicked, false);
});
