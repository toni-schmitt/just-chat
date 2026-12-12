import assert from 'node:assert/strict';
import test from 'node:test';
import { gestureReplyIssue } from './gesture-check.ts';

void test('the widget check distinguishes unfinished, absent and ready replies before clicking', () => {
  const assistant = { role: 'assistant', content: 'Gesture guide' } as const;
  const chat = {
    sending: false,
    generating: false,
    replyStatus: 'complete' as const,
    messages: [{ ...assistant, hasLiveResult: true as const }],
  };
  assert.match(gestureReplyIssue({ ...chat, sending: true }), /still working/);
  assert.match(gestureReplyIssue({ ...chat, generating: true }), /still working/);
  assert.match(gestureReplyIssue({ ...chat, replyStatus: 'interrupted' }), /did not finish/);
  assert.match(gestureReplyIssue({ ...chat, messages: [] }), /did not return a reply/);
  assert.match(
    gestureReplyIssue({ ...chat, messages: [assistant] }),
    /without an interactive result/,
  );
  assert.equal(gestureReplyIssue(chat), '');
});
