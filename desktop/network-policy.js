import { isProviderURL } from './providers.js';

function decodeGeminiBody(raw) {
  if (!raw) return { formReq: '', decoded: '' };
  let formReq = '';
  try {
    const params = new URLSearchParams(raw);
    if (params.has('f.req')) formReq = params.get('f.req') || '';
  } catch {}
  const parts = [raw];
  if (formReq) {
    parts.push(formReq);
    try {
      const stack = [JSON.parse(formReq)];
      let steps = 0;
      while (stack.length && ++steps < 64) {
        const current = stack.pop();
        if (typeof current === 'string' && (current.startsWith('[') || current.startsWith('{'))) {
          parts.push(current);
          try { stack.push(JSON.parse(current)); } catch {}
        } else if (Array.isArray(current)) {
          for (const item of current) if (item && (typeof item === 'string' || typeof item === 'object')) stack.push(item);
        }
      }
    } catch {}
  }
  return { formReq, decoded: parts.join('\n') };
}

export function requestDecision(provider, details, verified, { signingIn = false } = {}) {
  if (!isProviderURL(provider, details.url)) return { cancel: false };
  const url = new URL(details.url);
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(details.method)) return { cancel: false };
  // Read-only and login requests must work before the native mode is enabled.
  if (/^\/(?:api\/)?(?:auth|oauth|login|logout|signin|signout)(\/|$)/i.test(url.pathname)) return { cancel: false };
  const isGemini = provider.id === 'gemini';
  const geminiStreamRoute = isGemini && /\/_\/[^/]+\/data\/(?:[^/]*\/)?(?:StreamGenerate|Generate(?:Content)?|SendMessage|CreateConversation|ContinueConversation)(?:\/|$)/i.test(url.pathname);
  const geminiBatchRoute = isGemini && /\/_\/[^/]+\/data\/batchexecute(?:\/|$)/i.test(url.pathname);
  const geminiRpcIds = geminiBatchRoute ? (url.searchParams.get('rpcids') || '').split(',').map(id => id.trim()).filter(Boolean) : [];
  const geminiBatchChatRoute = geminiRpcIds.some(id => /^(?:XqA3Ic|StreamGenerate)$/i.test(id));
  const chatRoute = /chat_conversations|\/completion|\/conversations?(?:\/|$)|\/messages(?:\/|$)|\/chat(?:\/|$)/i.test(url.pathname) || geminiStreamRoute || geminiBatchChatRoute;
  // Auth requests can contain generic query or message fields. Apply the URL-based
  // chat guard in sign-in views, where no provider conversation is active.
  if (signingIn) return { cancel: chatRoute };
  const body = (details.uploadData || []).map(part => part.bytes?.toString('utf8') || '').join('');
  const inspected = isGemini ? decodeGeminiBody(body).decoded : body;
  const explicitSaved = /"(?:is_temporary|is_incognito|temporary|incognito|temporary_chat|is_temporary_chat|temporaryChat|ephemeral|is_ephemeral)"\s*:\s*false/i.test(inspected)
    || /"(?:history_and_training_disabled|disable_history)"\s*:\s*false/i.test(inspected)
    || /"(?:save_to_history|is_saved|save_history|persist_chat)"\s*:\s*true/i.test(inspected);
  // Never permit a Gemini RPC batch or chat request that explicitly opts into ordinary history.
  if (geminiBatchRoute && explicitSaved) {
    return { cancel: true, reason: 'The provider requested a saved conversation.' };
  }
  const isChat = chatRoute || /"(?:prompt|messages|query|user_message|message)"\s*:/.test(inspected);
  if (!isChat) return { cancel: false };
  // Never permit a request that explicitly opts into ordinary history.
  if (explicitSaved) {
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
