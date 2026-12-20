import assert from 'node:assert/strict';
import test from 'node:test';
import { gestureReplyIssue } from './gesture-check.ts';

// The gesture check judges replies from live providers, where nothing else
// verifies the app. It must refuse every reply that is not a finished guide.
void test('the gesture check goes ahead only with a finished reply that has an interactive guide', () => {
  const assistant = { role: 'assistant', content: 'Gesture guide' } as const;
  const ready = {
    sending: false,
    generating: false,
    replyStatus: 'complete' as const,
    messages: [{ ...assistant, hasLiveResult: true as const }],
  };
  assert.equal(gestureReplyIssue(ready), '');

  const closed = gestureReplyIssue(null);
  const working = gestureReplyIssue({ ...ready, sending: true });
  const interrupted = gestureReplyIssue({ ...ready, replyStatus: 'interrupted' });
  const missing = gestureReplyIssue({ ...ready, messages: [] });
  const textOnly = gestureReplyIssue({ ...ready, messages: [assistant] });
  assert.equal(gestureReplyIssue({ ...ready, generating: true }), working);
  const reasons = [closed, working, interrupted, missing, textOnly];
  assert.ok(reasons.every(Boolean));
  // A live run reports which of these happened, so each has its own reason.
  assert.equal(new Set(reasons).size, reasons.length);
});
