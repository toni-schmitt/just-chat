import { CLAUDE_ID, type ProviderId, type RawProviderId } from './ids.ts';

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
        parsed.origin === 'null' ||
        PROVIDER_HOSTS[providerKey].includes(new URL(parsed.origin).hostname)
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
