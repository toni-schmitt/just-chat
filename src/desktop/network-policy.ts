import * as z from 'zod';
import { CHATGPT_ID, GEMINI_ID } from '../shared/ids.ts';
import { isProviderURL, type ProviderConfig } from '../shared/providers.ts';
import { blockedSaveNotice, blockedSendNotice } from '../shared/strings.ts';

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
  'temporary_chat',
  'is_temporary_chat',
  'temporarychat',
  'ephemeral',
  'is_ephemeral',
  'history_and_training_disabled',
  'disable_history',
]);
const NEGATIVE_TRUE_KEYS = new Set(['save_to_history', 'is_saved', 'save_history', 'persist_chat']);
const GEMINI_WRITE_RPC_IDS =
  /^(?:XqA3Ic|StreamGenerate|Generate(?:Content)?|SendMessage|CreateConversation|ContinueConversation)$/i;

interface GeminiInspection {
  readonly rpcIds: Set<string>;
  hasChatKey: boolean;
  explicitSaved: boolean;
  malformed: boolean;
  opaque: boolean;
  steps: number;
}

function scanStructuredValue(value: unknown, flags: GeminiInspection, depth = 0): void {
  if (!value || typeof value !== 'object' || depth > 24 || ++flags.steps > 256) return;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item && typeof item === 'object') scanStructuredValue(item, flags, depth + 1);
    }
    return;
  }
  for (const [key, val] of Object.entries(value)) {
    const lower = key.toLowerCase();
    if (MESSAGE_BODY_KEYS.has(lower)) flags.hasChatKey = true;
    if (NEGATIVE_FALSE_KEYS.has(lower) && val === false) flags.explicitSaved = true;
    if (NEGATIVE_TRUE_KEYS.has(lower) && val === true) flags.explicitSaved = true;
    if (val && typeof val === 'object') scanStructuredValue(val, flags, depth + 1);
  }
}

function inspectGeminiEnvelope(rawJson: string, isBatch: boolean, flags: GeminiInspection): void {
  let outer: unknown;
  try {
    outer = JSON.parse(rawJson);
  } catch {
    flags.malformed = true;
    return;
  }
  if (!Array.isArray(outer)) {
    scanStructuredValue(outer, flags);
    return;
  }
  if (isBatch) {
    // batchexecute envelopes are [[[rpcId, innerJson, ...], ...]] (or [[rpcId, innerJson, ...]]).
    const first: unknown = outer[0];
    const batches: unknown[] = Array.isArray(first) && Array.isArray(first[0]) ? first : outer;
    for (const entry of batches) {
      if (!Array.isArray(entry)) {
        if (entry && typeof entry === 'object') scanStructuredValue(entry, flags);
        continue;
      }
      const rpcId: unknown = entry[0];
      const payload: unknown = entry[1];
      if (typeof rpcId === 'string' && rpcId.trim()) flags.rpcIds.add(rpcId.trim());
      if (typeof payload === 'string' && payload.trim()) {
        try {
          const inner: unknown = JSON.parse(payload);
          if (Array.isArray(inner) && Array.isArray(inner[0]) && typeof inner[0][0] === 'string') {
            // Skip inner[0] positional prompt text array so user-pasted JSON is not treated as flags.
            for (let i = 1; i < inner.length; i++) scanStructuredValue(inner[i], flags);
          } else {
            scanStructuredValue(inner, flags);
          }
        } catch {
          flags.malformed = true;
        }
      } else if (payload && typeof payload === 'object') {
        scanStructuredValue(payload, flags);
      }
    }
    return;
  }
  // StreamGenerate envelopes are [null, "<inner-json>"] where inner[0] holds positional user prompt text.
  const second: unknown = outer[1];
  if (outer.length >= 2 && typeof second === 'string') {
    try {
      const inner: unknown = JSON.parse(second);
      if (Array.isArray(inner)) {
        for (let i = 1; i < inner.length; i++) scanStructuredValue(inner[i], flags);
      } else {
        scanStructuredValue(inner, flags);
      }
    } catch {
      flags.malformed = true;
    }
  } else {
    scanStructuredValue(outer, flags);
  }
}

function inspectGeminiBody(
  uploadData: readonly UploadDataPart[] | undefined,
  isBatch: boolean,
): GeminiInspection {
  const flags: GeminiInspection = {
    rpcIds: new Set<string>(),
    hasChatKey: false,
    explicitSaved: false,
    malformed: false,
    opaque: false,
    steps: 0,
  };
  const { body: raw, bodyTooLarge, hasUnreadablePart } = readUploadBody(uploadData);
  if (bodyTooLarge || hasUnreadablePart) flags.opaque = true;
  if (!raw.trim()) return flags;
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    inspectGeminiEnvelope(trimmed, isBatch, flags);
    return flags;
  }
  // Handle multipart/form-data parts if Gemini or a caller submits form-data instead of urlencoded.
  const boundaryMatch = /^--([^\r\n]+)\r?\n/.exec(raw);
  const boundary = boundaryMatch?.[1];
  if (boundary && /Content-Disposition:\s*form-data;/i.test(raw)) {
    const sections = raw.split('--' + boundary);
    let foundField = false;
    for (const section of sections) {
      const nameMatch = /name="([^"]+)"/i.exec(section);
      const split = section.includes('\r\n\r\n') ? '\r\n\r\n' : '\n\n';
      const idx = section.indexOf(split);
      if (!nameMatch?.[1] || idx < 0) continue;
      const fieldName = nameMatch[1];
      const value = section
        .slice(idx + split.length)
        .replace(/\r?\n$/, '')
        .trim();
      if (!value) continue;
      foundField = true;
      if (fieldName === 'f.req' || value.startsWith('[') || value.startsWith('{')) {
        inspectGeminiEnvelope(value, isBatch, flags);
      }
    }
    if (!foundField) flags.malformed = true;
    return flags;
  }
  // Standard application/x-www-form-urlencoded body: inspect ALL f.req and any JSON-valued fields.
  try {
    const params = new URLSearchParams(raw);
    const reqValues = params.getAll('f.req');
    for (const req of reqValues) inspectGeminiEnvelope(req, isBatch, flags);
    for (const [key, value] of params.entries()) {
      if (key === 'f.req' || key === 'at' || !value) continue;
      const v = value.trim();
      if (v.startsWith('[') || v.startsWith('{')) inspectGeminiEnvelope(v, isBatch, flags);
    }
    if (!reqValues.length && !params.has('at')) flags.malformed = true;
  } catch {
    flags.malformed = true;
  }
  return flags;
}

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
  if (provider.id === GEMINI_ID) {
    const geminiStreamRoute =
      /\/_\/[^/]+\/data\/(?:[^/]*\/)?(?:StreamGenerate|Generate(?:Content)?|SendMessage|CreateConversation|ContinueConversation)(?:\/|$)/i.test(
        url.pathname,
      ) ||
      /chat_conversations|\/completion|\/conversations?(?:\/|$)|\/messages(?:\/|$)|\/chat(?:\/|$)/i.test(
        url.pathname,
      );
    const geminiBatchRoute = /\/_\/[^/]+\/data\/batchexecute(?:\/|$)/i.test(url.pathname);
    const queryRpcIds = geminiBatchRoute
      ? (url.searchParams.get('rpcids') ?? '')
          .split(',')
          .map(id => id.trim())
          .filter(Boolean)
      : [];
    const inspected = inspectGeminiBody(details.uploadData, geminiBatchRoute);
    const allRpcIds = new Set([...queryRpcIds, ...inspected.rpcIds]);
    const hasWriteRpc = [...allRpcIds].some(id => GEMINI_WRITE_RPC_IDS.test(id));
    const sending = geminiStreamRoute || hasWriteRpc || inspected.hasChatKey;
    if (inspected.explicitSaved) {
      return {
        cancel: true,
        reason: sending ? blockedSendNotice : blockedSaveNotice(provider.name),
      };
    }
    const isChatOrWrite =
      sending || (geminiBatchRoute && (inspected.opaque || inspected.malformed));
    if (signingIn) return { cancel: isChatOrWrite };
    if (!isChatOrWrite) return { cancel: false };
    return verified ? { cancel: false } : { cancel: true, reason: blockedSendNotice };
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
  const hasMessage =
    inspected.hasMessageField || /"(?:prompt|messages|query|user_message|message)"\s*:/.test(body);
  if (!chatRoute && !hasMessage) return { cancel: false };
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
    return {
      cancel: true,
      reason: hasMessage ? blockedSendNotice : blockedSaveNotice(provider.name),
    };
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
          'ChatGPT did not confirm Temporary chat on the outgoing message. Sending was blocked.',
      };
    }
  }
  return verified ? { cancel: false } : { cancel: true, reason: blockedSendNotice };
}
