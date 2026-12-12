import { messageText } from './message-text.ts';
import { MAX_CONVERSATION_MESSAGES, MAX_CONVERSATION_TEXT, type ChatMessage } from './models.ts';

export const CONTINUATION_HEADER = 'Earlier conversation (quoted for context)';

export function savedContext(messages: readonly ChatMessage[], count: number): string {
  if (!Number.isInteger(count) || count < 0 || count > messages.length) {
    throw new Error('Choose how many saved messages to include.');
  }
  if (!count) return '';
  const lines = messages
    .slice(-count)
    .map(
      message =>
        `> ${message.role === 'user' ? 'You' : 'Assistant'}: ${messageText(message).replace(/\r\n?|\n/g, '\n> ')}`,
    );
  return `${CONTINUATION_HEADER}\n${lines.join('\n')}\nMy new message\n`;
}

export function continuationLabel(included: number): string {
  if (included === 0) return 'New chat · No saved messages included';
  return included === 1
    ? 'New chat · Last saved message included'
    : `New chat · Last ${String(included)} saved messages included`;
}

export function draftLimit(
  messages: readonly ChatMessage[],
  question: string,
  contextLength: number,
  replacing = false,
): string {
  const retained = replacing ? messages.slice(0, -1) : messages;
  if (retained.length + 2 > MAX_CONVERSATION_MESSAGES) {
    return 'This chat has no room for another reply. Copy your message and start a new chat.';
  }
  if (question.length + contextLength > MAX_CONVERSATION_TEXT) {
    return contextLength
      ? 'The limit is 2,000,000 characters. Include fewer saved messages or shorten your message.'
      : 'The limit is 2,000,000 characters. Send your message in smaller parts.';
  }
  if (
    retained.reduce((total, message) => total + message.content.length, question.length) >
    MAX_CONVERSATION_TEXT
  ) {
    return 'This chat has reached its text limit. Shorten your message or copy it to a new chat.';
  }
  return '';
}
