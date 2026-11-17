import { isProviderURL } from './providers.js';

export function requestDecision(provider, details, verified) {
  if (!isProviderURL(provider, details.url)) return { cancel: false };
  const url = new URL(details.url);
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(details.method)) return { cancel: false };
  // Read-only and login requests must work before the native mode is enabled.
  if (/^\/(?:api\/)?(?:auth|oauth|login|logout|signin|signout)(\/|$)/i.test(url.pathname)) return { cancel: false };
  const body = (details.uploadData || []).map(part => part.bytes?.toString('utf8') || '').join('');
  const isChat = /chat_conversations|\/completion|\/conversation(?:\/|$)|\/conversations(?:\/|$)|\/messages(?:\/|$)|\/chat(?:\/|$)/i.test(url.pathname)
    || /"(?:prompt|messages|query|user_message|message)"\s*:/.test(body);
  if (!isChat) return { cancel: false };
  // Never permit a request that explicitly opts into ordinary history.
  if (/"(?:is_temporary|is_incognito|temporary|incognito)"\s*:\s*false/.test(body)
    || /"(?:history_and_training_disabled)"\s*:\s*false/.test(body)
    || /"(?:save_to_history|is_saved)"\s*:\s*true/.test(body)) {
    return { cancel: true, reason: 'The provider requested a saved conversation.' };
  }
  return verified ? { cancel: false } : { cancel: true, reason: 'Sending is blocked until native private mode is verified.' };
}
