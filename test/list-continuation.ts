import assert from 'node:assert/strict';
import { newConversation } from '../src/desktop/archive.ts';
import { type SmokeContext } from '../src/desktop/test-hooks.ts';
import { CLAUDE_ID, GEMINI_ID, MISTRAL_ID, type ProviderId } from '../src/shared/ids.ts';
import { evalBool, evalString, evalVoid } from './eval-helpers.ts';
import { type UntilFn } from './inline-result.ts';

export async function checkListContinuation(
  provider: ProviderId,
  { archive, refresh, dispatch, current, state, shellContents }: SmokeContext,
  until: UntilFn,
): Promise<void> {
  const record = newConversation(provider);
  record.messages = [
    { role: 'user', content: 'Give a short greeting.' },
    {
      role: 'assistant',
      content: 'Apple\nBanana\nYellow',
      format: [
        { tag: 'p', children: ['Apple'] },
        {
          tag: 'ol',
          start: 3,
          children: [
            {
              tag: 'li',
              children: ['Banana', { tag: 'ul', children: [{ tag: 'li', children: ['Yellow'] }] }],
            },
          ],
        },
      ],
    },
  ];
  await archive.save(record);
  await refresh();
  await dispatch('resume', { id: record.id });
  const session = current();
  assert.ok(session);
  await until(
    () =>
      session.verified &&
      session.composerReady &&
      evalBool(shellContents, 'document.querySelector("#context-count")?.options.length === 3'),
    'the saved list is available to send',
  );
  await evalVoid(
    shellContents,
    `
    (() => {
    const choice = document.querySelector('#context-count');
    choice.value = '2';
    choice.dispatchEvent(new Event('change'));
    })()
  `,
  );
  const preview = await evalString(
    shellContents,
    'document.querySelector(".saved-context pre").textContent',
  );
  assert.ok(preview.includes('> Assistant: Apple\n> \n> 3. Banana\n>    - Yellow\n'));
  const question = 'Keep `x` intact. Reply only DONE.';
  const claude =
    '<p class="whitespace-pre-wrap">Earlier conversation (quoted for context)</p>' +
    '<blockquote><p class="whitespace-pre-wrap">You: Give a short greeting.<br>Assistant: Apple</p>' +
    '<ol start="3"><li>Banana<ul><li>Yellow</li></ul></li></ol></blockquote>' +
    '<p class="whitespace-pre-wrap">My new message<br>Keep <code class="whitespace-pre-wrap">x</code> intact. Reply only DONE.</p>';
  await evalVoid(
    session.contents,
    `window.received = []; window.fixtureQueryLines = 'normal'; window.fixtureReply = 'DONE';
    window.fixtureQuotedList = ${JSON.stringify(provider === CLAUDE_ID ? claude : '')};
    window.fixtureEscapedQuote = ${String(provider === MISTRAL_ID)};`,
  );
  await dispatch('send', {
    id: record.id,
    text: question,
    context: { sessionId: session.sessionId, count: 2 },
  });
  await until(
    () =>
      !session.delivery &&
      session.record.messages.length === 4 &&
      session.reply.status === 'complete',
    `${provider} confirms the list continuation`,
  );
  assert.equal(await evalString(session.contents, 'window.received[0]'), preview + question);
  if (provider === GEMINI_ID) {
    assert.equal(
      await evalString(
        session.contents,
        "document.querySelectorAll('.query-text-line')[5].innerText",
      ),
      '> - Yellow',
    );
    assert.equal(session.lastRawSnapshotTranscript?.[0]?.[1], preview + question);
  }
  if (provider === CLAUDE_ID)
    assert.ok(
      session.lastRawSnapshotTranscript?.[0]?.[1].includes(
        'Apple\n\n3. Banana\n   - Yellow\n\nMy new message',
      ),
    );
  if (provider === MISTRAL_ID)
    assert.ok(
      session.lastRawSnapshotTranscript?.[0]?.[1].endsWith('Keep \\`x\\` intact. Reply only DONE.'),
    );
  assert.equal(state().current?.missingMessage, '');
  assert.equal(state().current?.deliveryIssue, '');
  await session.pending;
  assert.deepEqual((await archive.get(record.id)).messages.slice(2), [
    { role: 'user', content: question, includedMessages: 2 },
    { role: 'assistant', content: 'DONE' },
  ]);
}
