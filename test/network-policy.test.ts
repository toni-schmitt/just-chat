import assert from 'node:assert/strict';
import test from 'node:test';
import { requestDecision, type RequestDetails } from '../src/desktop/network-policy.ts';
import {
  CHATGPT_ID,
  CLAUDE_ID,
  GEMINI_ID,
  MISTRAL_ID,
  type ProviderId,
} from '../src/shared/ids.ts';
import { providerFor } from '../src/shared/providers.ts';
import { blockedSaveNotice, blockedSendNotice } from '../src/shared/strings.ts';

type Fields = Record<string, unknown>;
type Upload = NonNullable<RequestDetails['uploadData']>;

interface SendRoute {
  readonly name: string;
  readonly provider: ProviderId;
  readonly url: string;
  // Builds the request a provider page makes for one message. `fields` are
  // added beside the message, where the page keeps its own settings.
  readonly body: (fields: Fields, text?: string) => Upload;
}

const bytes = (text: string): Upload => [{ bytes: Buffer.from(text) }];
const json = (value: unknown): Upload => bytes(JSON.stringify(value));
const geminiStream = (fields: Fields, text: string): string =>
  JSON.stringify([null, JSON.stringify([[text], fields, ['en']])]);
const geminiURL =
  'https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate?rt=c';
const geminiBatch = 'https://gemini.google.com/_/BardChatUi/data/batchexecute';

const routes: readonly SendRoute[] = [
  {
    name: 'Claude',
    provider: CLAUDE_ID,
    url: 'https://claude.ai/api/organizations/org/chat_conversations/chat/completion',
    body: (fields, text = 'Hello') => json({ prompt: text, ...fields }),
  },
  {
    name: 'ChatGPT',
    provider: CHATGPT_ID,
    url: 'https://chatgpt.com/backend-api/conversation',
    body: (fields, text = 'Hello') =>
      json({ is_temporary: true, messages: [{ content: text }], ...fields }),
  },
  {
    name: 'Mistral',
    provider: MISTRAL_ID,
    url: 'https://chat.mistral.ai/api/chat/123',
    body: (fields, text = 'Hello') => json({ messages: [{ content: text }], ...fields }),
  },
  {
    name: 'Gemini form',
    provider: GEMINI_ID,
    url: geminiURL,
    body: (fields, text = 'Hello') =>
      bytes(`f.req=${encodeURIComponent(geminiStream(fields, text))}&at=token`),
  },
  {
    name: 'Gemini JSON',
    provider: GEMINI_ID,
    url: geminiURL,
    body: (fields, text = 'Hello') => bytes(geminiStream(fields, text)),
  },
  {
    name: 'Gemini multipart form',
    provider: GEMINI_ID,
    url: geminiURL,
    body: (fields, text = 'Hello') =>
      bytes(
        `--part\r\nContent-Disposition: form-data; name="f.req"\r\n\r\n${geminiStream(fields, text)}\r\n--part--\r\n`,
      ),
  },
  {
    name: 'Gemini batch',
    provider: GEMINI_ID,
    url: `${geminiBatch}?rpcids=XqA3Ic`,
    body: (fields, text = 'Hello') =>
      bytes(
        `f.req=${encodeURIComponent(
          JSON.stringify([[['XqA3Ic', JSON.stringify([[text], fields]), null, 'generic']]]),
        )}&at=token`,
      ),
  },
];

// Settings a provider uses to keep a chat in the account's history.
const keepsHistory: readonly Record<string, boolean>[] = [
  { is_temporary: false },
  { is_incognito: false },
  { temporary: false },
  { incognito: false },
  { temporary_chat: false },
  { is_temporary_chat: false },
  { ephemeral: false },
  { is_ephemeral: false },
  { history_and_training_disabled: false },
  { disable_history: false },
  { save_to_history: true },
  { is_saved: true },
  { save_history: true },
  { persist_chat: true },
];

const placements: readonly (readonly [string, (setting: Fields) => Fields])[] = [
  ['beside the message', setting => setting],
  ['inside an object', setting => ({ options: setting })],
  ['inside a list', setting => ({ parts: [{ kind: 'text' }, setting] })],
  ['inside a nested list', setting => ({ parts: [[{ options: setting }]] })],
];

function decide(route: SendRoute, uploadData: Upload, verified: boolean) {
  return requestDecision(
    providerFor(route.provider),
    { url: route.url, method: 'POST', uploadData },
    verified,
  );
}

for (const route of routes) {
  void test(`${route.name}: a message is sent only after private mode is verified`, () => {
    assert.deepEqual(decide(route, route.body({}), true), { cancel: false });
    assert.deepEqual(decide(route, route.body({}), false), {
      cancel: true,
      reason: blockedSendNotice,
    });
  });

  void test(`${route.name}: a message that keeps history is blocked wherever the setting sits`, () => {
    for (const setting of keepsHistory) {
      for (const [place, wrap] of placements) {
        assert.deepEqual(
          decide(route, route.body(wrap(setting)), true),
          { cancel: true, reason: blockedSendNotice },
          `${JSON.stringify(setting)} ${place}`,
        );
      }
    }
  });

  void test(`${route.name}: the private value of each setting and unrelated settings do not block a message`, () => {
    for (const [key, value] of keepsHistory.flatMap(setting => Object.entries(setting))) {
      const harmless: readonly Fields[] = [{ [key]: !value }, { stream: value }];
      for (const [place, wrap] of placements) {
        for (const allowed of harmless) {
          assert.deepEqual(
            decide(route, route.body(wrap(allowed)), true),
            { cancel: false },
            `${JSON.stringify(allowed)} ${place}`,
          );
        }
      }
    }
  });

  void test(`${route.name}: settings typed into the message are not read as settings`, () => {
    const typed = 'Explain {"is_temporary": false, "save_to_history": true}';
    assert.deepEqual(decide(route, route.body({}, typed), true), { cancel: false });
  });
}

void test('a request that keeps history without a message names the provider whose history it is', () => {
  for (const provider of [CLAUDE_ID, CHATGPT_ID, MISTRAL_ID]) {
    const config = providerFor(provider);
    assert.deepEqual(
      requestDecision(
        config,
        {
          url: new URL('/api/chat/123', config.url).href,
          method: 'PATCH',
          uploadData: json({ settings: [{ save_to_history: true }] }),
        },
        true,
      ),
      { cancel: true, reason: blockedSaveNotice(config.name) },
    );
  }
  const gemini = providerFor(GEMINI_ID);
  assert.deepEqual(
    requestDecision(
      gemini,
      {
        url: `${geminiBatch}?rpcids=cOYIDe`,
        method: 'POST',
        uploadData: bytes(
          `f.req=${encodeURIComponent(
            JSON.stringify([
              [['cOYIDe', JSON.stringify({ save_to_history: true }), null, 'generic']],
            ]),
          )}&at=token`,
        ),
      },
      true,
    ),
    { cancel: true, reason: blockedSaveNotice(gemini.name) },
  );
});

void test('a Gemini background request is allowed before private mode only when it can be read', () => {
  const gemini = providerFor(GEMINI_ID);
  const background = (payload: string): Upload =>
    bytes(
      `f.req=${encodeURIComponent(JSON.stringify([[['ESY5D', payload, null, 'generic']]]))}&at=token`,
    );
  const request = (uploadData: Upload) =>
    requestDecision(
      gemini,
      { url: `${geminiBatch}?rpcids=ESY5D`, method: 'POST', uploadData },
      false,
    );
  assert.deepEqual(request(background('[]')), { cancel: false });
  for (const unreadable of [
    background('{not json'),
    bytes('--part\r\nContent-Disposition: form-data; name="f.req"\r\n\r\n\r\n--part--\r\n'),
    bytes('unexpected'),
    [{ file: '/tmp/request.bin' }],
  ]) {
    assert.deepEqual(request(unreadable), { cancel: true, reason: blockedSendNotice });
  }
});
