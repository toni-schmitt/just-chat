import { randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { chmod, mkdir, open, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as z from 'zod';
import { messageText } from '../shared/message-text.ts';
import { continuationLabel } from '../shared/continuation.ts';
import { validateFormat } from '../shared/answer-format.ts';
import {
  CONVERSATION_ID_PATTERN,
  conversationIdSchema,
  parseConversationId,
  providerIdSchema,
  type ConversationId,
} from '../shared/ids.ts';
import { type SnapshotRow } from '../shared/ipc.ts';
import {
  includedMessagesSchema,
  MAX_CONVERSATION_MESSAGES,
  MAX_CONVERSATION_TEXT,
  type AssistantMessage,
  type ChatMessage,
  type ConversationRecord,
  type RecordSummary,
  type SnapshotMessage,
} from '../shared/models.ts';
import { providerFor } from '../shared/providers.ts';
import {
  isExactSubmittedMatch,
  matchesRenderedPrompt,
  matchesSubmittedText,
} from '../shared/strings.ts';

export { isExactSubmittedMatch, matchesSubmittedText };

const MAX_TEXT = MAX_CONVERSATION_TEXT;

const rawMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  includedMessages: includedMessagesSchema.optional(),
  format: z.unknown().optional(),
  hasLiveResult: z.unknown().optional(),
  incomplete: z.unknown().optional(),
});

const rawArchiveRecordSchema = z.object({
  version: z.literal(1),
  id: conversationIdSchema,
  provider: providerIdSchema,
  title: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  messages: z.unknown(),
});

export interface EchoRetryState {
  readonly continuation?: Continuation;
  readonly index: number;
  readonly key: string;
  readonly content: string;
}

export interface PendingDeliveryInfo {
  readonly text: string;
  readonly start: number;
  readonly retry?: EchoRetryState;
}

export interface ReconcileResult<T extends SnapshotMessage> {
  readonly messages: T[];
  readonly replacementOffset: number | undefined;
}

export function recordSummary(record: ConversationRecord): RecordSummary {
  const { id, provider, title, createdAt, updatedAt, messages } = record;
  const followUp = messages.find((message, index) => index > 0 && message.role === 'user');
  const preview = followUp ?? messages.at(-1);
  return {
    id,
    provider,
    title,
    createdAt,
    updatedAt,
    count: messages.length,
    opening:
      messages
        .find(message => message.role === 'user')
        ?.content.trimStart()
        .slice(0, 120)
        .split(/[\r\n]/u, 1)[0]
        ?.trimEnd() ?? '',
    preview: preview?.content.replace(/\s+/gu, ' ').trim().slice(0, 120) ?? '',
  };
}

export function validateMessages(messages: unknown, enforceLimits = true): ChatMessage[] {
  if (!Array.isArray(messages) || (enforceLimits && messages.length > MAX_CONVERSATION_MESSAGES)) {
    throw new Error('Invalid conversation.');
  }
  let length = 0;
  let formatLength = 0;
  return messages.map((raw): ChatMessage => {
    const parsed = rawMessageSchema.safeParse(raw);
    if (!parsed.success) throw new Error('Invalid message.');
    const message = parsed.data;
    length += message.content.length;
    if (enforceLimits && length > MAX_TEXT) {
      throw new Error('This conversation exceeds the limit of 2,000,000 characters.');
    }
    if (message.role === 'user') {
      return {
        role: 'user',
        content: message.content,
        ...(message.includedMessages !== undefined
          ? { includedMessages: message.includedMessages }
          : {}),
      };
    }
    const result: AssistantMessage = { role: 'assistant', content: message.content };
    if (message.format !== undefined) {
      try {
        const sanitized = validateFormat(message.format);
        const size = JSON.stringify(sanitized).length;
        if (formatLength + size <= MAX_TEXT) {
          result.format = sanitized;
          formatLength += size;
        }
      } catch (error: unknown) {
        if (!(error instanceof Error) || error.message !== 'Answer formatting is too large.') {
          throw error;
        }
      }
    }
    if (message.incomplete === true) result.incomplete = true;
    if (message.hasLiveResult === true) result.hasLiveResult = true;
    return result;
  });
}

export function newConversation(provider: unknown): ConversationRecord {
  const validProvider = providerFor(provider);
  const now = new Date().toISOString();
  return {
    version: 1,
    id: parseConversationId(randomUUID()),
    provider: validProvider.id,
    title: 'New conversation',
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
}

export interface Continuation {
  readonly text: string;
  readonly question: string;
  readonly count: number;
}

// Claude can keep a bullet in a paragraph or render the list as its own block.
// Keep the quote depth and every item, including the original list numbers.
function claudeNestedQuote(prefix: string, renderLists: boolean): string | undefined {
  const lines = prefix.split('\n');
  const body: string[] = [];
  let previousQuote = '';
  let previousList = false;
  let hasList = false;
  for (const raw of lines.slice(1, -2)) {
    if (!raw.startsWith('> ')) return undefined;
    const line = raw.slice(2);
    const marks = /^(?:> ?)+/.exec(line)?.[0] ?? '';
    const quote = marks.replaceAll(' ', '').replaceAll('>', '> ');
    let value = line.slice(marks.length);
    const marker = quote && /^([-*+]|\d+[.)]) /.exec(value)?.[1];
    if (marker) hasList = true;
    const list = renderLists && Boolean(marker);
    if ((quote !== previousQuote || list !== previousList) && body.at(-1)) body.push('');
    if (list && marker) {
      const bullet = marker.length === 1 ? '-' : marker.slice(0, -1) + '.';
      value = bullet + value.slice(marker.length);
    }
    body.push(quote + value);
    previousQuote = quote;
    previousList = list;
  }
  return hasList ? [lines[0], '', ...body, '', lines.at(-2), ''].join('\n') : undefined;
}

// These layouts only identify the quoted part of a known continuation.
// Check the new question separately from any changes to the quoted history.
function matchesReflowedContext(echo: string, { text, question }: Continuation): boolean {
  const prefix = text.slice(0, -question.length);
  const matches = (quote: string): boolean =>
    echo.startsWith(quote) && matchesRenderedPrompt(echo.slice(quote.length), question);

  // Mistral escapes the quote marks and backticks and separates paragraphs.
  if (echo.includes('\n\n\\> ')) {
    const mistralEcho = (value: string): string =>
      value.replace(/^>|`/gm, '\\$&').replaceAll('\n', '\n\n');
    const quote = mistralEcho(prefix);
    if (!echo.startsWith(quote)) return false;
    const tail = echo.slice(quote.length);
    return tail === question || tail === mistralEcho(question);
  }
  if (prefix.includes('\n> >') && !prefix.includes('`') && !prefix.includes('~~~')) {
    for (const renderLists of [false, true]) {
      const quote = claudeNestedQuote(prefix, renderLists);
      if (quote && matches(quote)) return true;
    }
  }
  // Inline code in the question also disables whitespace folding for the full prompt.
  if (!text.includes('`')) return false;
  // Gemini can collapse the quote into one paragraph.
  if (matches(prefix.replace(/\s+/g, ' '))) return true;
  const lines = prefix.split('\n');
  // Gemini trims the end of each query line and can fold the indentation
  // before a nested list marker. Keep quoted code and the question separate.
  const trimmed = lines.map(line => line.trimEnd()).join('\n');
  if (matches(trimmed)) return true;
  if (
    !prefix.includes('`') &&
    !prefix.includes('~~~') &&
    matches(trimmed.replace(/^> {2,}(?=(?:-|\d+\.) )/gm, '> '))
  )
    return true;
  // Claude can put each line in a separate paragraph or render the quote and its code.
  if (matches(lines.map(line => line.trim().replace(/\s+/g, ' ')).join('\n\n'))) return true;

  const body: string[] = [];
  let fence = '';
  for (const raw of lines.slice(1, -2)) {
    if (!raw.startsWith('> ')) return false;
    const line = raw.slice(2);
    const opening = /^(`{3,})[\w+#.-]*$/.exec(line)?.[1];
    if (!fence && opening) fence = opening;
    else if (fence && line === fence) fence = '';
    else body.push(line);
  }
  return !fence && matches([lines[0], '', ...body, '', lines.at(-2), ''].join('\n'));
}

// Keep the provider's full text for matching live turns. Only the local copy
// replaces the quoted history with the question and a link to the preceding rows.
export function mergeSnapshot(
  baseline: readonly ChatMessage[],
  snapshot: readonly (ChatMessage | SnapshotMessage)[],
  continuation: Continuation | null = null,
  enforceLimits = true,
): ChatMessage[] {
  const messages = validateMessages(snapshot, false);
  const first = messages[0];
  if (baseline.length && first?.role === 'user') {
    if (
      continuation &&
      (matchesRenderedPrompt(first.content, continuation.text) ||
        matchesReflowedContext(first.content, continuation))
    ) {
      first.content = continuation.question;
      first.includedMessages = continuation.count;
    } else {
      first.includedMessages = 0;
    }
  }
  return validateMessages([...baseline, ...messages], enforceLimits);
}

export function markdown(conversation: ConversationRecord): string {
  return (
    `# ${conversation.title}\n\nProvider: ${providerFor(conversation.provider).name}\nSaved locally: ${conversation.updatedAt}\n\n` +
    conversation.messages
      .map(message => {
        const boundary =
          message.role === 'user' && message.includedMessages !== undefined
            ? `## ${continuationLabel(message.includedMessages)}\n\n`
            : '';
        return `${boundary}## ${message.role === 'user' ? 'You' : 'Reply'}\n\n${messageText(message)}\n`;
      })
      .join('\n')
  );
}

// A provider can retain the rejected user bubble after an account change.
// Replace that particular failed attempt only when its resend has a new echo.
// Keys are scoped to the live document and never written into an archive.
export function reconcileUserEchoes<T extends SnapshotMessage>(
  snapshot: readonly T[],
  previousKeys: readonly (string | null)[],
  retiredKeys: Set<string>,
  retry?: EchoRetryState,
): ReconcileResult<T> {
  let replacement: T | undefined;
  if (retry) {
    const failed = snapshot.findIndex(message => message.turnKey === retry.key);
    const failedMessage = failed >= 0 ? snapshot[failed] : undefined;
    const expectedContent = retry.continuation?.text ?? failedMessage?.content ?? retry.content;
    const isReplacement = (message: T | undefined): message is T =>
      message?.role === 'user' &&
      typeof message.turnKey === 'string' &&
      !previousKeys.includes(message.turnKey) &&
      !retiredKeys.has(message.turnKey) &&
      message.content === expectedContent;
    if (failed < 0) replacement = snapshot.find(isReplacement);
    else if (isReplacement(snapshot[failed + 1])) replacement = snapshot[failed + 1];
    if (replacement) retiredKeys.add(retry.key);
  }
  const messages = snapshot.filter((message, index) => {
    if (message.role !== 'user' || !message.turnKey) return true;
    const preceding = snapshot[index - 1];
    return (
      !retiredKeys.has(message.turnKey) &&
      !(
        preceding?.role === 'user' &&
        preceding.turnKey === message.turnKey &&
        preceding.content === message.content
      )
    );
  });
  return {
    messages,
    replacementOffset:
      replacement && retry ? retry.index - messages.indexOf(replacement) : undefined,
  };
}

interface ResolvedAnchor {
  readonly offset: number;
  readonly byKey: boolean;
}

function uniquePositions(keys: readonly (string | null)[]): Map<string, number | null> {
  const positions = new Map<string, number | null>();
  keys.forEach((key, i) => {
    if (key) positions.set(key, positions.has(key) ? null : i);
  });
  return positions;
}

function sameDocument(before: string, after: string): boolean {
  return before.slice(0, before.indexOf('/') + 1) === after.slice(0, after.indexOf('/') + 1);
}

// Only a provider ID or an observed submission distinguishes a repeated prompt
// from a remounted DOM node. All keys expire with the provider document.
function distinctTurns(
  before: string | null | undefined,
  after: string | null | undefined,
): boolean {
  return Boolean(
    before && after && before !== after && !after.includes('/node/') && sameDocument(before, after),
  );
}

// These forms identify an already submitted turn. They are too lossy to
// verify an editor before sending, or to identify the chat after navigation.
function matchesUserEcho(echo: string, draft: string | undefined): draft is string {
  if (!draft || !echo) return false;
  if (matchesRenderedPrompt(echo, draft)) return true;
  // ChatGPT showed only the first 10,240 characters of a 26,048-character
  // message. Match that observed cutoff, not an arbitrary partial echo.
  const foldedLength = 10_240;
  if (draft.length > foldedLength && isExactSubmittedMatch(echo, draft.slice(0, foldedLength))) {
    return true;
  }
  // Claude can show only the paragraph before a code block.
  const fence = draft.indexOf('\n```');
  return fence > 0 && isExactSubmittedMatch(echo, draft.slice(0, fence));
}

function resolveAnchorOffset(
  messages: readonly {
    readonly role: 'user' | 'assistant';
    readonly content: string;
    readonly turnKey?: string | undefined;
  }[],
  previousKeys: readonly (string | null)[],
  previous: readonly ChatMessage[],
): ResolvedAnchor | undefined {
  const positions = uniquePositions(previousKeys);
  let offset: number | undefined;
  for (const [i, message] of messages.entries()) {
    const key = message.turnKey;
    if (!key) continue;
    const at = positions.get(key);
    if (typeof at !== 'number' || !Number.isInteger(at)) continue;
    const candidate = at - i;
    if (candidate < 0 || (offset !== undefined && offset !== candidate)) {
      offset = undefined;
      break;
    }
    offset = candidate;
  }
  if (
    offset !== undefined &&
    messages.every((m, i) => {
      const prev = previous[offset + i];
      return !prev || prev.role === m.role;
    })
  ) {
    return { offset, byKey: true };
  }
  // If all turn keys were refreshed on remount, align using a unique non-collapsed anchor turn
  // (e.g. a matching assistant reply alongside a collapsed user bubble).
  if (!previous.length || messages.length < 2) return undefined;
  let matchedOffset: number | undefined;
  for (let candidate = 0; candidate < previous.length; candidate++) {
    let hasExactAnchor = false;
    let compatible = true;
    for (let i = 0; i < messages.length; i++) {
      const prev = previous[candidate + i];
      const msg = messages[i];
      if (!prev || !msg) break;
      if (prev.role !== msg.role) {
        compatible = false;
        break;
      }
      if (prev.content === msg.content) {
        hasExactAnchor = true;
      } else if (msg.role === 'user' && matchesUserEcho(msg.content, prev.content)) {
        // Collapsed user echo compatible with prev.content.
      } else {
        compatible = false;
        break;
      }
    }
    if (compatible && hasExactAnchor) {
      if (matchedOffset !== undefined) return undefined;
      matchedOffset = candidate;
    }
  }
  return matchedOffset !== undefined ? { offset: matchedOffset, byKey: false } : undefined;
}

function repliesCouldBeSameTurn(a: string, b: string): boolean {
  return a === b || a.startsWith(b) || b.startsWith(a);
}

export interface RestoreSubmittedResult {
  readonly ambiguous: ReadonlySet<number>;
  readonly restoredPriorOffset: number | undefined;
}

// A provider may collapse a fenced block and echo only the last paragraph.
// Returns ambiguous user-turn indices and any prior-turn offset resolved via
// a collapsed echo aligned with an existing unchanged reply.
export function restoreSubmittedText(
  messages: readonly SnapshotMessage[],
  submitted: Map<string, string>,
  pending: { readonly text: string; readonly start?: number } | null | undefined,
  previousKeys: readonly (string | null)[],
  previous: readonly ChatMessage[] = [],
  continuation: Continuation | null = null,
): RestoreSubmittedResult {
  const visibleKeys = new Set(messages.map(m => m.turnKey));
  const anchored = resolveAnchorOffset(messages, previousKeys, previous);
  const anchoredOffset = anchored?.offset;
  // Mistral replaces the optimistic bubble with a new formatted element.
  // Only consider submitted or prior user turns that have actually left this viewport.
  const displacedEntries: { readonly content: string; readonly reply: string | undefined }[] = [];
  for (const [i, key] of previousKeys.entries()) {
    const representedByAnchor =
      anchoredOffset !== undefined && i >= anchoredOffset && i < anchoredOffset + messages.length;
    if (representedByAnchor) continue;
    const nextPrev = previous[i + 1];
    const reply = nextPrev?.role === 'assistant' ? nextPrev.content : undefined;
    const fromSubmitted = key && !visibleKeys.has(key) ? submitted.get(key) : undefined;
    if (fromSubmitted) {
      displacedEntries.push({ content: fromSubmitted, reply });
      continue;
    }
    const prev = previous[i];
    if (
      prev?.role === 'user' &&
      (!key || !visibleKeys.has(key)) &&
      (pending?.start === undefined || i < pending.start)
    ) {
      displacedEntries.push({ content: prev.content, reply });
    }
  }
  const ambiguous = new Set<number>();
  let restoredPriorOffset: number | undefined;
  for (const [index, item] of messages.entries()) {
    if (item.role !== 'user' || !item.turnKey) continue;
    const matchesEcho = (draft: string | undefined): draft is string => {
      if (index === 0 && continuation?.count && draft === continuation.text) {
        // A header alone can confirm prose, but lists need visible items even inside blockquotes.
        if (item.content === draft.slice(0, draft.indexOf('\n'))) {
          const prefix = draft.slice(0, -continuation.question.length);
          return !/^> (?:(?:You|Assistant): )?[ \t]*(?:>[ \t]*)*(?:[-*+]|\d+[.)])(?:[ \t]|$)/m.test(
            prefix,
          );
        }
        if (matchesReflowedContext(item.content, continuation)) return true;
      }
      return matchesUserEcho(item.content, draft);
    };
    let draft = submitted.get(item.turnKey);
    const priorIndex = previousKeys.indexOf(item.turnKey);
    // An observed send can produce the same rendered prompt and reply as
    // the exchange that just scrolled away. A text match alone cannot.
    if (
      !draft &&
      priorIndex < 0 &&
      !anchored?.byKey &&
      pending &&
      item.turnKey.includes('/sent/') &&
      matchesRenderedPrompt(item.content, pending.text)
    ) {
      draft = pending.text;
    }
    // The saved question omits replayed context. A stable reply can still
    // identify the original submission after the prompt itself is remounted.
    if (!draft && priorIndex < 0 && anchored?.byKey) {
      const previousKey = previousKeys[anchored.offset + index];
      const original = previousKey ? submitted.get(previousKey) : undefined;
      if (matchesEcho(original)) draft = original;
    }
    if (!draft && priorIndex >= 0) {
      const anchoredPrev = previous[priorIndex];
      if (
        anchoredPrev?.role === 'user' &&
        !isExactSubmittedMatch(item.content, anchoredPrev.content) &&
        matchesEcho(anchoredPrev.content)
      ) {
        draft = anchoredPrev.content;
      }
    }
    if (!draft && priorIndex < 0) {
      const anchoredIndex = anchoredOffset !== undefined ? anchoredOffset + index : undefined;
      const anchoredPrev =
        anchoredIndex !== undefined && anchoredIndex < previous.length
          ? previous[anchoredIndex]
          : undefined;
      const keylessPendingConflict =
        anchored !== undefined &&
        !anchored.byKey &&
        pending !== null &&
        pending !== undefined &&
        anchoredPrev?.role === 'user' &&
        !isExactSubmittedMatch(item.content, anchoredPrev.content) &&
        matchesEcho(anchoredPrev.content) &&
        isExactSubmittedMatch(item.content, pending.text) &&
        (pending.start === undefined || anchored.offset + messages.length <= pending.start);
      if (keylessPendingConflict) {
        // Without a matching key, a viewport whose prompt matches the pending send verbatim and
        // whose reply matches an earlier exchange cannot be separated from a remount; preserve the
        // competing delivery identity instead of overwriting the prior exchange.
        ambiguous.add(index);
      } else if (
        anchoredPrev?.role === 'user' &&
        !isExactSubmittedMatch(item.content, anchoredPrev.content) &&
        matchesEcho(anchoredPrev.content)
      ) {
        draft = anchoredPrev.content;
        restoredPriorOffset = anchoredOffset;
      } else if (
        anchoredPrev?.role === 'user' &&
        isExactSubmittedMatch(item.content, anchoredPrev.content) &&
        (pending?.start === undefined ||
          anchoredIndex === undefined ||
          !isExactSubmittedMatch(item.content, pending.text))
      ) {
        draft = anchoredPrev.content;
      } else {
        const allowPending =
          pending &&
          (anchoredIndex === undefined ||
            pending.start === undefined ||
            anchoredIndex >= pending.start ||
            isExactSubmittedMatch(item.content, pending.text));
        const matchingDisplaced = displacedEntries.filter(entry => matchesEcho(entry.content));
        const pendingMatches = Boolean(allowPending && matchesEcho(pending.text));
        if (matchingDisplaced.length > 0 && pendingMatches && pending) {
          const accompanyingReply =
            messages[index + 1]?.role === 'assistant' ? messages[index + 1]?.content : undefined;
          const distinguishedByReply =
            isExactSubmittedMatch(item.content, pending.text) &&
            accompanyingReply !== undefined &&
            matchingDisplaced.every(
              entry =>
                entry.reply !== undefined &&
                !repliesCouldBeSameTurn(accompanyingReply, entry.reply),
            );
          // Track turn identities separately from text: a collapsed echo (or an earlier turn with
          // different text) can belong to either the displaced turn or the pending send, even when
          // the user repeated the exact same multiline prompt.
          const allExactSame =
            isExactSubmittedMatch(item.content, pending.text) &&
            matchingDisplaced.every(
              entry =>
                entry.content === pending.text &&
                isExactSubmittedMatch(item.content, entry.content),
            );
          if (allExactSame || distinguishedByReply) {
            draft = pending.text;
          } else {
            ambiguous.add(index);
          }
        } else if (pendingMatches && pending) {
          draft = pending.text;
        } else if (matchingDisplaced.length > 0) {
          const uniqueDisplaced = new Set(matchingDisplaced.map(entry => entry.content));
          if (uniqueDisplaced.size === 1) {
            draft = matchingDisplaced[0]?.content;
          } else {
            ambiguous.add(index);
          }
        }
      }
    }
    if (matchesEcho(draft)) {
      submitted.set(item.turnKey, draft);
      item.content = draft;
    }
  }
  return { ambiguous, restoredPriorOffset };
}

export function turnOffset(
  previousKeys: readonly (string | null)[],
  keys: readonly (string | null)[],
  previous: readonly ChatMessage[],
  snapshot: readonly ChatMessage[],
  delivery?: PendingDeliveryInfo | null,
  ambiguousIndices?: ReadonlySet<number>,
  restoredPriorOffset?: number,
): number | undefined {
  const positions = uniquePositions(previousKeys);
  let offset: number | undefined;
  for (const [i, key] of keys.entries()) {
    if (!key) continue;
    const at = positions.get(key);
    if (typeof at !== 'number' || !Number.isInteger(at)) continue;
    const candidate = at - i;
    if (candidate < 0 || (offset !== undefined && offset !== candidate)) return undefined;
    offset = candidate;
  }
  if (
    offset !== undefined &&
    snapshot.every((m, i) => {
      const prev = previous[offset + i];
      if (!prev) return true;
      if (prev.role !== m.role) return false;
      // Skipping a whole exchange leaves the roles in the same order.
      if (keys[i] && previousKeys[offset + i] === keys[i]) return true;
      if (m.role === 'assistant')
        return prev.content === m.content || offset + i === previous.length - 1;
      return prev.content === m.content && !distinctTurns(previousKeys[offset + i], keys[i]);
    })
  ) {
    return offset;
  }
  // If restoreSubmittedText anchored a collapsed echo to an earlier turn (via an unchanged
  // adjacent reply), preserve that prior-turn offset instead of appending it as a new delivery.
  if (
    restoredPriorOffset !== undefined &&
    restoredPriorOffset >= 0 &&
    restoredPriorOffset < previous.length &&
    snapshot.every((m, i) => {
      const prev = previous[restoredPriorOffset + i];
      return !prev || prev.role === m.role;
    })
  ) {
    return restoredPriorOffset;
  }
  const firstKey = keys[0];
  const firstMessage = snapshot[0];
  if (
    ambiguousIndices?.has(0) ||
    !firstKey ||
    // An earlier remounted prompt is not the pending send when a later row
    // has its own delivery key or the viewport still contains known rows.
    offset !== undefined ||
    (firstKey.includes('/node/') && keys.some(key => key?.includes('/sent/'))) ||
    positions.has(firstKey) ||
    firstMessage?.role !== 'user'
  )
    return undefined;
  if (delivery) {
    return !delivery.retry &&
      delivery.start === previous.length &&
      firstMessage.content === delivery.text
      ? previous.length
      : undefined;
  }
  // Original view has no pending delivery. A new prompt key can still distinguish a
  // repeat from the completed exchange that just scrolled out of view.
  if (
    previous.at(-1)?.role === 'assistant' &&
    previous.some(
      (prev, i) =>
        prev.role === 'user' &&
        prev.content === firstMessage.content &&
        distinctTurns(previousKeys[i], firstKey),
    )
  ) {
    return previous.length;
  }
  return undefined;
}

// Provider snapshots carry no local completion state. Keep it on matched
// replies when the provider redraws earlier turns during a follow-up.
type AlignedRow = SnapshotRow & { incomplete?: true };

function sourceRow(source: number, previous?: ChatMessage): AlignedRow {
  return previous?.role === 'assistant' && previous.incomplete
    ? { source, incomplete: true }
    : { source };
}

// A viewport can contain holes in the middle as well as at either end. Keep the
// source of each row so the transcript, turn keys and live controls stay aligned.
export function alignSessionMessages(
  previous: readonly SnapshotMessage[],
  snapshot: readonly SnapshotMessage[],
  previousKeys: readonly (string | null)[] = previous.map(m => m.turnKey ?? null),
  keys: readonly (string | null)[] = snapshot.map(m => m.turnKey ?? null),
  anchoredOffset?: number,
): AlignedRow[] {
  const rows: AlignedRow[] = [];
  let cursor = 0;
  const retainUntil = (end: number): void => {
    while (cursor < end) rows.push({ previous: cursor++ });
  };

  // After a reload the entire saved sequence can return with new keys.
  // Its order identifies even the rows with identical text.
  if (
    anchoredOffset === 0 &&
    snapshot.length >= previous.length &&
    previous.every(
      (saved, i) => saved.role === snapshot[i]?.role && saved.content === snapshot[i].content,
    )
  ) {
    return snapshot.map((_, source) => sourceRow(source, previous[source]));
  }

  // A text match can preserve the transcript without identifying a live control.
  // Keep the saved row and its key when several copies could own the new node.
  let byText: Map<string, number | null> | undefined;
  const repeated = (saved: SnapshotMessage): boolean => {
    byText ??= uniquePositions(previous.map(m => m.role + m.content));
    return byText.get(saved.role + saved.content) === null;
  };
  const useMatch = (source: number, at: number): void => {
    const saved = previous[at];
    const ambiguous =
      saved &&
      keys[source] !== previousKeys[at] &&
      saved.content === snapshot[source]?.content &&
      repeated(saved);
    rows.push(ambiguous ? { previous: at } : sourceRow(source, saved));
  };
  // The last prompt may have been saved before the provider redrew the page
  // with its reply. Reserve that exchange before inferring a contiguous offset
  // from older rows. Neither new node may already belong to an earlier turn.
  const positions = uniquePositions(previousKeys);
  const unanswered = previous.at(-1);
  const promptIndex = snapshot.length - 2;
  const prompt = snapshot[promptIndex];
  const promptKey = keys[promptIndex];
  const replyKey = keys.at(-1);
  const unansweredKey = previousKeys.at(-1);
  // A reload can restore only the beginning of a chat if the last send failed.
  // Its last visible reply belongs to that saved prefix, not to the missing send.
  const restoredPrefix =
    unansweredKey &&
    promptKey &&
    !sameDocument(unansweredKey, promptKey) &&
    snapshot.length < previous.length &&
    snapshot.every((m, i) => m.role === previous[i]?.role && m.content === previous[i].content);
  const finishesPending =
    unanswered?.role === 'user' &&
    prompt?.role === 'user' &&
    prompt.content === unanswered.content &&
    snapshot.at(-1)?.role === 'assistant' &&
    !(promptKey && positions.has(promptKey)) &&
    !(replyKey && positions.has(replyKey)) &&
    !distinctTurns(unansweredKey, promptKey) &&
    !restoredPrefix;

  if (
    !finishesPending &&
    anchoredOffset !== undefined &&
    Number.isInteger(anchoredOffset) &&
    anchoredOffset >= 0 &&
    anchoredOffset <= previous.length
  ) {
    retainUntil(anchoredOffset);
    for (const index of snapshot.keys()) useMatch(index, cursor++);
    retainUntil(previous.length);
    return rows;
  }

  // Known keys delimit the gaps. Match by text only inside the current gap.
  let source = 0;
  const mergeUntil = (end: number, limit: number): void => {
    for (; source < end; source++) {
      const incoming = snapshot[source];
      if (!incoming) continue;
      let match = cursor;
      let continuation: number | null | undefined;
      for (; match < limit; match++) {
        const saved = previous[match];
        if (saved?.role !== incoming.role) continue;
        if (saved.content !== incoming.content) {
          if (
            incoming.role === 'assistant' &&
            !distinctTurns(previousKeys[match], keys[source]) &&
            repliesCouldBeSameTurn(saved.content, incoming.content)
          ) {
            continuation = continuation === undefined ? match : null;
          }
          continue;
        }
        if (
          incoming.role === 'user' &&
          previous[match + 1]?.role === 'assistant' &&
          !(keys[source + 1] && keys[source + 1] === previousKeys[match + 1]) &&
          distinctTurns(previousKeys[match], keys[source])
        )
          continue;
        break;
      }
      // Prefer an exact match, then a unique continuation. A rewritten
      // answer belongs beside its prompt only if we identified that prompt.
      if (match === limit && cursor < limit && incoming.role === 'assistant') {
        const prompt = rows.at(-1);
        if (typeof continuation === 'number') match = continuation;
        else if (
          previous[cursor]?.role === 'assistant' &&
          prompt &&
          'source' in prompt &&
          snapshot[prompt.source]?.role === 'user' &&
          !distinctTurns(previousKeys[cursor], keys[source])
        ) {
          match = cursor;
        } else if (
          continuation === null ||
          (prompt && 'previous' in prompt && snapshot[source - 1]?.role === 'user')
        ) {
          // A repeated prompt alone cannot identify which saved reply changed.
          continue;
        }
      }
      retainUntil(match);
      if (match < limit) useMatch(source, cursor++);
      else rows.push({ source });
    }
    retainUntil(limit);
  };
  for (const [i, key] of keys.entries()) {
    const at = key ? positions.get(key) : undefined;
    if (typeof at !== 'number' || at < cursor) continue;
    const saved = previous[at];
    if (!saved || saved.role !== snapshot[i]?.role) continue;
    // A repeated prompt on a reused node may have been matched by text on an earlier scroll.
    if (saved.role === 'user' && key?.includes('/node/')) {
      if (repeated(saved)) continue;
      // The repeat may have been the only visible prompt. If the saved
      // exchange returns just before it, match that pair by text instead
      // of carrying the old reply over to the repeat.
      const savedReply = previous[at + 1];
      const precedingPrompt = snapshot[i - 2];
      const precedingReply = snapshot[i - 1];
      if (
        i === snapshot.length - 1 &&
        i - 2 >= source &&
        snapshot[i].content === saved.content &&
        precedingPrompt?.role === 'user' &&
        precedingPrompt.content === saved.content &&
        savedReply?.role === 'assistant' &&
        precedingReply?.role === 'assistant' &&
        precedingReply.content === savedReply.content &&
        !distinctTurns(key, keys[i - 2]) &&
        !distinctTurns(previousKeys[at + 1], keys[i - 1])
      ) {
        mergeUntil(i - 2, at);
        continue;
      }
    }
    mergeUntil(i, at);
    rows.push(sourceRow(i, saved));
    source = i + 1;
    cursor = at + 1;
  }
  if (finishesPending) {
    mergeUntil(promptIndex, previous.length - 1);
    rows.push({ source: promptIndex }, { source: promptIndex + 1 });
  } else {
    mergeUntil(snapshot.length, previous.length);
  }
  return rows;
}

// ChatGPT replaces several streamed blocks with one body. A follow-up can
// arrive in that same snapshot, so the finished reply may be in the middle.
// Keep the original row indices for live controls and the save acknowledgement.
export function chatGPTReplyRows(
  rows: AlignedRow[],
  previous: readonly ChatMessage[],
  previousKeys: readonly (string | null)[],
  source: readonly SnapshotMessage[],
  anchor?: number,
): { rows: AlignedRow[]; removed: number[] } {
  const positions = uniquePositions(previousKeys);
  const fragments = new Set<number>();
  for (const row of rows) {
    if (!('source' in row)) continue;
    const reply = source[row.source];
    const prompt = source[row.source - 1];
    if (
      reply?.role !== 'assistant' ||
      !reply.completeTurn ||
      prompt?.role === 'assistant' ||
      source[row.source + 1]?.role === 'assistant'
    )
      continue;
    // The final body can reuse the first or the last block's ID, or get
    // a new ID. Only a known prompt or reply can identify a noncontiguous turn.
    const promptAt = prompt?.turnKey ? positions.get(prompt.turnKey) : undefined;
    const replyAt = reply.turnKey ? positions.get(reply.turnKey) : undefined;
    const start =
      anchor !== undefined
        ? anchor + row.source
        : typeof promptAt === 'number'
          ? promptAt + 1
          : replyAt;
    if (typeof start !== 'number' || previous[start]?.role !== 'assistant') continue;
    let end = start + 1;
    while (previous[end]?.role === 'assistant') end++;
    if (end === start + 1 || (typeof replyAt === 'number' && (replyAt < start || replyAt >= end)))
      continue;
    for (let i = start; i < end; i++) fragments.add(i);
  }
  const removed: number[] = [];
  const kept = rows.filter(row => {
    if ('source' in row || !fragments.has(row.previous)) return true;
    removed.push(row.previous);
    return false;
  });
  return { rows: kept, removed };
}

export function mergeSessionMessages(
  previous: readonly ChatMessage[],
  snapshot: readonly SnapshotMessage[],
  alignment?: number | readonly AlignedRow[],
  enforceLimits = true,
): ChatMessage[] {
  const rows =
    typeof alignment === 'number' || alignment === undefined
      ? alignSessionMessages(previous, snapshot, undefined, undefined, alignment)
      : alignment;
  return validateMessages(
    rows.map(row => {
      if ('previous' in row) return previous[row.previous];
      const message = snapshot[row.source];
      return row.incomplete && message?.role === 'assistant'
        ? { ...message, incomplete: true }
        : message;
    }),
    enforceLimits,
  );
}

// Fits worst-case compact JSON for 2M escaped content chars + 2M multibyte format chars.
const MAX_ARCHIVE_FILE_BYTES = 20 * 1024 * 1024;
// Upper bound for legacy pretty-printed files written before compact serialization
// (2M escaped chars + 2M compact format nodes indented up to depth 40).
const MAX_LEGACY_ARCHIVE_FILE_BYTES = 128 * 1024 * 1024;
const ARCHIVE_READ_CHUNK_BYTES = 256 * 1024;
const ARCHIVE_LIST_CONCURRENCY = 8;

function serializeArchiveRecord(record: ConversationRecord): {
  readonly copy: ConversationRecord;
  readonly serialized: string;
} {
  const copy = structuredClone(record);
  providerFor(copy.provider);
  copy.messages = validateMessages(copy.messages);
  copy.title = copy.title.slice(0, 160);
  let serialized = `${JSON.stringify(copy)}\n`;
  if (Buffer.byteLength(serialized, 'utf8') > MAX_ARCHIVE_FILE_BYTES) {
    copy.messages = copy.messages.map(message =>
      message.role === 'assistant'
        ? {
            role: 'assistant',
            content: message.content,
            ...(message.incomplete ? { incomplete: true } : {}),
            ...(message.hasLiveResult ? { hasLiveResult: true } : {}),
          }
        : message,
    );
    serialized = `${JSON.stringify(copy)}\n`;
    if (Buffer.byteLength(serialized, 'utf8') > MAX_ARCHIVE_FILE_BYTES) {
      throw new Error('This conversation exceeds the local archive file size limit.');
    }
  }
  return { copy, serialized };
}

export class Archive {
  readonly directory: string;
  private queues: Map<ConversationId, Promise<unknown>>;

  constructor(directory: string) {
    this.directory = directory;
    this.queues = new Map();
  }

  private enqueue<T>(id: ConversationId, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(id) ?? Promise.resolve();
    const operation = previous.then(task);
    const settled = operation.catch(() => undefined);
    const tracked = settled.finally(() => {
      if (this.queues.get(id) === tracked) {
        this.queues.delete(id);
      }
    });
    this.queues.set(id, tracked);
    return operation;
  }

  async init(): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await chmod(this.directory, 0o700);
  }

  file(id: string): string {
    const validId = parseConversationId(id);
    return path.join(this.directory, `${validId}.json`);
  }

  async get(id: string): Promise<ConversationRecord> {
    const validId = parseConversationId(id);
    const filePath = this.file(validId);
    const openFlags =
      typeof fsConstants.O_NONBLOCK === 'number'
        ? fsConstants.O_RDONLY | fsConstants.O_NONBLOCK
        : fsConstants.O_RDONLY;
    const handle = await open(filePath, openFlags);
    let text: string;
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > MAX_LEGACY_ARCHIVE_FILE_BYTES) {
        throw new Error('Invalid archive file.');
      }
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let isLegacyPretty: boolean | null = null;
      let limit = MAX_ARCHIVE_FILE_BYTES;
      for (;;) {
        // Most chats are much smaller than a chunk. Size the buffer for the
        // file, but still read to EOF and enforce the limit if the file grows.
        const remainingPlusOne = limit - totalBytes + 1;
        const expected = info.size - totalBytes;
        const maxToRead = Math.min(
          ARCHIVE_READ_CHUNK_BYTES,
          remainingPlusOne,
          expected >= 0 ? expected + 1 : remainingPlusOne,
        );
        const buf = Buffer.allocUnsafe(maxToRead);
        const { bytesRead } = await handle.read(buf, 0, maxToRead, totalBytes);
        if (bytesRead === 0) break;
        const slice = bytesRead === buf.length ? buf : buf.subarray(0, bytesRead);
        chunks.push(slice);
        totalBytes += bytesRead;
        if (isLegacyPretty === null && totalBytes >= 2) {
          const first = chunks[0];
          const secondByte = first && first.length >= 2 ? first[1] : chunks[1]?.[0];
          isLegacyPretty = first?.[0] === 0x7b && secondByte === 0x0a;
          if (isLegacyPretty) limit = MAX_LEGACY_ARCHIVE_FILE_BYTES;
        }
        if (totalBytes > limit) {
          throw new Error('Invalid archive file.');
        }
      }
      const contents =
        chunks.length === 1 && chunks[0] ? chunks[0] : Buffer.concat(chunks, totalBytes);
      text = contents.toString('utf8');
    } finally {
      await handle.close();
    }
    const raw: unknown = JSON.parse(text);
    const parsed = rawArchiveRecordSchema.safeParse(raw);
    if (!parsed.success || parsed.data.id !== validId) throw new Error('Invalid archive file.');
    providerFor(parsed.data.provider);
    return {
      version: parsed.data.version,
      id: parsed.data.id,
      provider: parsed.data.provider,
      title: parsed.data.title,
      createdAt: parsed.data.createdAt,
      updatedAt: parsed.data.updatedAt,
      messages: validateMessages(parsed.data.messages),
    };
  }

  async list(): Promise<RecordSummary[]> {
    const names = (await readdir(this.directory)).filter(
      name => name.endsWith('.json') && CONVERSATION_ID_PATTERN.test(name.slice(0, -5)),
    );
    const records: RecordSummary[] = [];
    let cursor = 0;
    const workerCount = Math.min(ARCHIVE_LIST_CONCURRENCY, names.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (cursor < names.length) {
        const name = names[cursor++];
        if (!name) break;
        try {
          const record = await this.get(name.slice(0, -5));
          records.push(recordSummary(record));
        } catch {
          // A damaged or oversized file must not hide the rest of the archive.
        }
      }
    });
    await Promise.all(workers);
    return records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async save(record: ConversationRecord): Promise<ConversationRecord> {
    const validId = parseConversationId(record.id);
    this.file(validId);
    const { copy, serialized } = serializeArchiveRecord(record);
    return this.enqueue(validId, async (): Promise<ConversationRecord> => {
      const destination = this.file(copy.id);
      const temporary = `${destination}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, serialized, {
          mode: 0o600,
          flag: 'wx',
        });
        await rename(temporary, destination);
      } finally {
        await unlink(temporary).catch(() => undefined);
      }
      return copy;
    });
  }

  async rename(id: ConversationId | string, title: string): Promise<ConversationRecord> {
    const validId = parseConversationId(id);
    return this.enqueue(validId, async (): Promise<ConversationRecord> => {
      const latest = await this.get(validId);
      latest.title = title;
      const { copy, serialized } = serializeArchiveRecord(latest);
      const destination = this.file(copy.id);
      const temporary = `${destination}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, serialized, {
          mode: 0o600,
          flag: 'wx',
        });
        await rename(temporary, destination);
      } finally {
        await unlink(temporary).catch(() => undefined);
      }
      return copy;
    });
  }

  async remove(id: ConversationId | string): Promise<void> {
    const validId = parseConversationId(id);
    await this.enqueue(validId, async (): Promise<void> => {
      await unlink(this.file(validId));
    });
  }
}
