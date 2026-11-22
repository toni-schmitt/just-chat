import { z } from 'zod';
import { CHATGPT_ID } from '../shared/ids.ts';
import { isProviderURL, type ProviderConfig } from '../shared/providers.ts';

interface UploadDataPart {
  readonly bytes?: Buffer;
  readonly file?: string;
  readonly blobUUID?: string;
}

export interface RequestDetails {
  readonly url: string;
  readonly method: string;
  readonly uploadData?: readonly UploadDataPart[];
}

export interface RequestDecisionOptions {
  readonly signingIn?: boolean;
}

export interface RequestDecision {
  readonly cancel: boolean;
  readonly reason?: string;
}

const chatgptBodySchema = z.object({
  is_temporary: z.unknown().optional(),
  history_and_training_disabled: z.unknown().optional(),
});

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const MESSAGE_BODY_KEYS = new Set(['prompt', 'messages', 'query', 'user_message', 'message']);
const NEGATIVE_FALSE_KEYS = new Set([
  'is_temporary',
  'is_incognito',
  'temporary',
  'incognito',
  'history_and_training_disabled',
]);
const NEGATIVE_TRUE_KEYS = new Set(['save_to_history', 'is_saved']);

const MAX_INSPECT_BYTES = 8 * 1024 * 1024;
const OVERSIZED_PREFIX_BYTES = 256 * 1024;

function readUploadBody(parts: readonly UploadDataPart[] | undefined): {
  readonly body: string;
  readonly bodyTooLarge: boolean;
  readonly hasUnreadablePart: boolean;
} {
  if (!parts?.length) return { body: '', bodyTooLarge: false, hasUnreadablePart: false };
  let totalBytes = 0;
  let hasUnreadablePart = false;
  for (const part of parts) {
    if (!part.bytes) {
      hasUnreadablePart = true;
      continue;
    }
    totalBytes += part.bytes.byteLength;
  }
  const bodyTooLarge = totalBytes > MAX_INSPECT_BYTES;
  const maxDecode = bodyTooLarge ? OVERSIZED_PREFIX_BYTES : MAX_INSPECT_BYTES;
  const chunks: string[] = [];
  let decoded = 0;
  for (const part of parts) {
    if (!part.bytes || decoded >= maxDecode) continue;
    const remaining = maxDecode - decoded;
    const slice =
      part.bytes.byteLength > remaining ? part.bytes.subarray(0, remaining) : part.bytes;
    chunks.push(slice.toString('utf8'));
    decoded += slice.byteLength;
  }
  return { body: chunks.join(''), bodyTooLarge, hasUnreadablePart };
}

function inspectParsedJson(root: unknown): {
  readonly hasMessageField: boolean;
  readonly explicitSaved: boolean;
  readonly incomplete: boolean;
} {
  let hasMessageField = false;
  let explicitSaved = false;
  const stack: unknown[] = [root];
  let visited = 0;
  while (stack.length > 0 && visited < 10_000) {
    const current = stack.pop();
    visited++;
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item);
      continue;
    }
    if (typeof current !== 'object' || current === null) continue;
    for (const [key, value] of Object.entries(current)) {
      if (MESSAGE_BODY_KEYS.has(key)) hasMessageField = true;
      if (NEGATIVE_FALSE_KEYS.has(key) && value === false) explicitSaved = true;
      if (NEGATIVE_TRUE_KEYS.has(key) && value === true) explicitSaved = true;
      if (typeof value === 'object' && value !== null) stack.push(value);
    }
  }
  return { hasMessageField, explicitSaved, incomplete: stack.length > 0 };
}

export function requestDecision(
  provider: ProviderConfig,
  details: RequestDetails,
  verified: boolean,
  { signingIn = false }: RequestDecisionOptions = {},
): RequestDecision {
  if (!isProviderURL(provider, details.url)) return { cancel: false };
  let url: URL;
  try {
    url = new URL(details.url);
  } catch {
    return { cancel: true, reason: 'The outgoing request could not be verified for private mode.' };
  }
  const method = details.method.toUpperCase();
  if (!MUTATION_METHODS.has(method)) return { cancel: false };
  // Read-only and login requests must work before native private mode is enabled.
  if (
    /^\/(?:api\/|backend-(?:api|anon)\/)?(?:auth|oauth|login|logout|signin|signout|verify)(\/|$)/i.test(
      url.pathname,
    )
  ) {
    return { cancel: false };
  }
  const chatRoute =
    /chat_conversations|\/completion|\/conversations?(?:\/|$)|\/messages(?:\/|$)|\/chat(?:\/|$)/i.test(
      url.pathname,
    );
  // Auth requests can contain generic query or message fields. Apply the URL-based
  // chat guard in sign-in views, where no provider conversation is active.
  if (signingIn) return { cancel: chatRoute };
  const { body, bodyTooLarge, hasUnreadablePart } = readUploadBody(details.uploadData);
  let parsedBody: unknown;
  if (!bodyTooLarge && !hasUnreadablePart) {
    try {
      parsedBody = JSON.parse(body);
    } catch {
      parsedBody = undefined;
    }
  }
  const inspected =
    parsedBody !== undefined
      ? inspectParsedJson(parsedBody)
      : { hasMessageField: false, explicitSaved: false, incomplete: false };
  const isChat =
    chatRoute ||
    inspected.hasMessageField ||
    /"(?:prompt|messages|query|user_message|message)"\s*:/.test(body);
  if (!isChat) return { cancel: false };
  if (bodyTooLarge || hasUnreadablePart || inspected.incomplete) {
    return {
      cancel: true,
      reason: 'The outgoing request could not be fully verified for private mode.',
    };
  }
  // Never permit a request that explicitly opts into ordinary history.
  const explicitSaved =
    inspected.explicitSaved ||
    /"(?:is_temporary|is_incognito|temporary|incognito)"\s*:\s*false/.test(body) ||
    /"(?:history_and_training_disabled)"\s*:\s*false/.test(body) ||
    /"(?:save_to_history|is_saved)"\s*:\s*true/.test(body);
  if (explicitSaved) {
    return { cancel: true, reason: 'The provider requested a saved conversation.' };
  }
  if (provider.id === CHATGPT_ID && method === 'POST' && /\/conversation\/?$/.test(url.pathname)) {
    const parsed = chatgptBodySchema.safeParse(parsedBody);
    if (
      !parsed.success ||
      (parsed.data.is_temporary !== true && parsed.data.history_and_training_disabled !== true)
    ) {
      return {
        cancel: true,
        reason:
          'ChatGPT did not confirm Temporary Chat on the outgoing message. Sending was blocked.',
      };
    }
  }
  return verified
    ? { cancel: false }
    : { cancel: true, reason: 'Sending is blocked until native private mode is verified.' };
}
