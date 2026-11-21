import { isProviderURL } from './providers.js';

const SAVED_FLAG_FALSE_KEYS = new Set([
  'is_temporary', 'is_incognito', 'temporary', 'incognito',
  'temporary_chat', 'is_temporary_chat', 'temporarychat',
  'ephemeral', 'is_ephemeral', 'history_and_training_disabled', 'disable_history',
]);
const SAVED_FLAG_TRUE_KEYS = new Set([
  'save_to_history', 'is_saved', 'save_history', 'persist_chat',
]);
const CHAT_OBJECT_KEYS = new Set([
  'prompt', 'messages', 'query', 'user_message', 'message',
]);
const GEMINI_WRITE_RPC_IDS = /^(?:XqA3Ic|aPya6c|cOYIDe|StreamGenerate|Generate(?:Content)?|SendMessage|CreateConversation|ContinueConversation)$/i;

function scanStructuredValue(value, flags, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 24 || ++flags.steps > 256) return;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item && typeof item === 'object') scanStructuredValue(item, flags, depth + 1);
    }
    return;
  }
  for (const [key, val] of Object.entries(value)) {
    const lower = key.toLowerCase();
    if (CHAT_OBJECT_KEYS.has(lower)) flags.hasChatKey = true;
    if (SAVED_FLAG_FALSE_KEYS.has(lower) && val === false) flags.explicitSaved = true;
    if (SAVED_FLAG_TRUE_KEYS.has(lower) && val === true) flags.explicitSaved = true;
    if (val && typeof val === 'object') scanStructuredValue(val, flags, depth + 1);
  }
}

function inspectGeminiEnvelope(rawJson, isBatch, flags) {
  let outer;
  try { outer = JSON.parse(rawJson); } catch { flags.malformed = true; return; }
  if (!Array.isArray(outer)) {
    scanStructuredValue(outer, flags);
    return;
  }
  if (isBatch) {
    // batchexecute envelopes are [[[rpcId, innerJson, ...], ...]] (or [[rpcId, innerJson, ...]]).
    const batches = Array.isArray(outer[0]) && Array.isArray(outer[0][0]) ? outer[0] : outer;
    for (const entry of batches) {
      if (!Array.isArray(entry)) {
        if (entry && typeof entry === 'object') scanStructuredValue(entry, flags);
        continue;
      }
      const [rpcId, payload] = entry;
      if (typeof rpcId === 'string' && rpcId.trim()) flags.rpcIds.add(rpcId.trim());
      if (typeof payload === 'string' && payload.trim()) {
        try {
          const inner = JSON.parse(payload);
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
  if (outer.length >= 2 && typeof outer[1] === 'string') {
    try {
      const inner = JSON.parse(outer[1]);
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

function inspectGeminiBody(uploadData, isBatch) {
  const flags = { rpcIds: new Set(), hasChatKey: false, explicitSaved: false, malformed: false, opaque: false, steps: 0 };
  const parts = uploadData || [];
  for (const part of parts) {
    if (!part?.bytes && (part?.file || part?.blobUUID)) flags.opaque = true;
  }
  const raw = parts.map(part => part?.bytes?.toString('utf8') || '').join('');
  if (!raw.trim()) return flags;
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    inspectGeminiEnvelope(trimmed, isBatch, flags);
    return flags;
  }
  // Handle multipart/form-data parts if Gemini or a caller submits form-data instead of urlencoded.
  const boundaryMatch = raw.match(/^--([^\r\n]+)\r?\n/);
  if (boundaryMatch && /Content-Disposition:\s*form-data;/i.test(raw)) {
    const sections = raw.split('--' + boundaryMatch[1]);
    let foundField = false;
    for (const section of sections) {
      const nameMatch = section.match(/name="([^"]+)"/i);
      const split = section.indexOf('\r\n\r\n') >= 0 ? '\r\n\r\n' : '\n\n';
      const idx = section.indexOf(split);
      if (!nameMatch || idx < 0) continue;
      const fieldName = nameMatch[1];
      const value = section.slice(idx + split.length).replace(/\r?\n$/, '').trim();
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

export function requestDecision(provider, details, verified, { signingIn = false } = {}) {
  if (!isProviderURL(provider, details.url)) return { cancel: false };
  const url = new URL(details.url);
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(details.method)) return { cancel: false };
  // Read-only and login requests must work before the native mode is enabled.
  if (/^\/(?:api\/)?(?:auth|oauth|login|logout|signin|signout)(\/|$)/i.test(url.pathname)) return { cancel: false };
  const isGemini = provider.id === 'gemini';
  if (isGemini) {
    const geminiStreamRoute = /\/_\/[^/]+\/data\/(?:[^/]*\/)?(?:StreamGenerate|Generate(?:Content)?|SendMessage|CreateConversation|ContinueConversation)(?:\/|$)/i.test(url.pathname)
      || /chat_conversations|\/completion|\/conversations?(?:\/|$)|\/messages(?:\/|$)|\/chat(?:\/|$)/i.test(url.pathname);
    const geminiBatchRoute = /\/_\/[^/]+\/data\/batchexecute(?:\/|$)/i.test(url.pathname);
    const queryRpcIds = geminiBatchRoute ? (url.searchParams.get('rpcids') || '').split(',').map(id => id.trim()).filter(Boolean) : [];
    const inspected = inspectGeminiBody(details.uploadData, geminiBatchRoute);
    const allRpcIds = new Set([...queryRpcIds, ...inspected.rpcIds]);
    const hasWriteRpc = [...allRpcIds].some(id => GEMINI_WRITE_RPC_IDS.test(id));
    if (inspected.explicitSaved) {
      return { cancel: true, reason: 'The provider requested a saved conversation.' };
    }
    const isChatOrWrite = geminiStreamRoute || hasWriteRpc || inspected.hasChatKey
      || ((geminiStreamRoute || geminiBatchRoute) && (inspected.opaque || inspected.malformed));
    if (signingIn) return { cancel: isChatOrWrite };
    if (!isChatOrWrite) return { cancel: false };
    return verified ? { cancel: false } : { cancel: true, reason: 'Sending is blocked until native private mode is verified.' };
  }
  const chatRoute = /chat_conversations|\/completion|\/conversations?(?:\/|$)|\/messages(?:\/|$)|\/chat(?:\/|$)/i.test(url.pathname);
  // Auth requests can contain generic query or message fields. Apply the URL-based
  // chat guard in sign-in views, where no provider conversation is active.
  if (signingIn) return { cancel: chatRoute };
  const body = (details.uploadData || []).map(part => part.bytes?.toString('utf8') || '').join('');
  const isChat = chatRoute || /"(?:prompt|messages|query|user_message|message)"\s*:/.test(body);
  if (!isChat) return { cancel: false };
  // Never permit a request that explicitly opts into ordinary history.
  if (/"(?:is_temporary|is_incognito|temporary|incognito)"\s*:\s*false/.test(body)
    || /"(?:history_and_training_disabled)"\s*:\s*false/.test(body)
    || /"(?:save_to_history|is_saved)"\s*:\s*true/.test(body)) {
    return { cancel: true, reason: 'The provider requested a saved conversation.' };
  }
  if (provider.id === 'chatgpt' && details.method === 'POST' && /\/conversation\/?$/.test(url.pathname)) {
    let data;
    try { data = JSON.parse(body); } catch {}
    if (data?.is_temporary !== true && data?.history_and_training_disabled !== true) {
      return { cancel: true, reason: 'ChatGPT did not confirm Temporary Chat on the outgoing message. Sending was blocked.' };
    }
  }
  return verified ? { cancel: false } : { cancel: true, reason: 'Sending is blocked until native private mode is verified.' };
}
