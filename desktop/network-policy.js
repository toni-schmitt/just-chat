import { isProviderURL } from './providers.js';

export function requestDecision(provider, details, verified, { signingIn = false } = {}) {
  if (!isProviderURL(provider, details.url)) return { cancel: false };
  const url = new URL(details.url);
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(details.method)) return { cancel: false };
  // Read-only and login requests must work before the native mode is enabled.
  if (/^\/(?:api\/)?(?:auth|oauth|login|logout|signin|signout)(\/|$)/i.test(url.pathname)) return { cancel: false };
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
