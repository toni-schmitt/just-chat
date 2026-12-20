import { CLAUDE_ID, GEMINI_ID, type ProviderId, type RawProviderId } from './ids.ts';

const PROVIDER_HOSTS: Readonly<Record<RawProviderId, readonly string[]>> = {
  chatgpt: ['chatgpt.com'],
  claude: ['claude.ai'],
  mistral: ['chat.mistral.ai'],
  gemini: ['gemini.google.com'],
};

const WIDGET_ZONES: Readonly<Record<RawProviderId, readonly string[]>> = {
  chatgpt: ['web-sandbox.oaiusercontent.com'],
  claude: [],
  mistral: [],
  gemini: ['scf.usercontent.goog'],
};

// Admit only self-contained previews or the provider's dedicated output origin.
// A frame must also prove it is the exact iframe inside the verified answer.
export function isWidgetDocument(url: string, provider: ProviderId, title = ''): boolean {
  const providerKey: RawProviderId = provider;
  try {
    const parsed = new URL(url);
    if (url === 'about:srcdoc' || /^data:text\/html[;,]/i.test(url)) return true;
    if (parsed.protocol === 'blob:') {
      return (
        url.startsWith('blob:null/') ||
        (parsed.origin !== 'null' &&
          PROVIDER_HOSTS[providerKey].includes(new URL(parsed.origin).hostname))
      );
    }
    if (parsed.protocol !== 'https:') return false;
    if (provider === CLAUDE_ID) {
      return (
        !parsed.username &&
        !parsed.password &&
        !parsed.port &&
        /^[a-f0-9]{32}\.claudemcpcontent\.com$/i.test(parsed.hostname) &&
        /^visualize:/i.test(title)
      );
    }
    return WIDGET_ZONES[providerKey].some(
      zone => parsed.hostname === zone || parsed.hostname.endsWith('.' + zone),
    );
  } catch {
    return false;
  }
}

// Sandboxed documents can create blob:null/ URLs. Other opaque origins
// also serialize to "null", which cannot establish that two origins match.
export function isInnerWidgetDocument(url: string, outer: string): boolean {
  if (/^(?:about:(?:blank|srcdoc)$|data:text\/html[;,]|blob:null\/)/i.test(url)) return true;
  if (!url.startsWith('blob:')) return false;
  const origin = URL.parse(outer)?.origin;
  return origin !== undefined && origin !== 'null' && URL.parse(url)?.origin === origin;
}

// Check the committed document and later navigations against the same
// declared source. A valid sandbox for another reply is not interchangeable.
export function matchesWidgetSource(
  source: string,
  url: string,
  provider: ProviderId,
  title = '',
): boolean {
  if (!isWidgetDocument(source, provider, title)) return false;
  // The preload sends only the media type for inline data documents.
  if (source.startsWith('data:')) return /^data:text\/html[;,]/i.test(url);
  if (!source.startsWith('https:')) return url === source;
  const destination = URL.parse(url);
  if (destination?.origin !== new URL(source).origin) return false;
  // Gemini's mini-app loader replaces itself with a blob on its own
  // exact origin without changing the source attribute of the iframe.
  if (destination.protocol === 'blob:') return provider === GEMINI_ID;
  return destination.protocol === 'https:' && isWidgetDocument(url, provider, title);
}
