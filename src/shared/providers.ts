import {
  CHATGPT_ID,
  CLAUDE_ID,
  GEMINI_ID,
  MISTRAL_ID,
  parseProviderId,
  type ProviderId,
  type RawProviderId,
} from './ids.ts';
import { PROVIDER_NAMES } from './provider-names.ts';

export interface ProviderConfig {
  readonly id: ProviderId;
  readonly name: string;
  readonly signInURL: string;
  readonly url: string;
  readonly hosts: readonly string[];
  readonly privateName: string;
  readonly instruction: string;
  readonly retention: string;
  readonly policy: string;
}

export const PROVIDERS: Readonly<Record<RawProviderId, ProviderConfig>> = Object.freeze({
  claude: {
    id: CLAUDE_ID,
    name: PROVIDER_NAMES.claude,
    signInURL: 'https://claude.ai/login',
    url: 'https://claude.ai/new?incognito',
    hosts: ['claude.ai'],
    privateName: 'Incognito',
    instruction:
      'Sign in, then enable the ghost icon to start an Incognito chat. Wait for the Incognito chat label.',
    retention:
      'Incognito chats stay out of your Claude history. Anthropic doesn’t train on them and normally keeps a copy for 30 days. Your organization may keep them longer.',
    policy: 'https://support.claude.com/en/articles/12260368-use-incognito-chats',
  },
  chatgpt: {
    id: CHATGPT_ID,
    name: PROVIDER_NAMES.chatgpt,
    signInURL: 'https://chatgpt.com/auth/login',
    url: 'https://chatgpt.com/?temporary-chat=true',
    hosts: ['chatgpt.com'],
    privateName: 'Temporary',
    instruction:
      'Sign in, select Temporary, and choose Unpersonalized when offered. Wait for a Temporary chat indicator.',
    retention:
      'While a chat is temporary, it stays out of your ChatGPT history and OpenAI doesn’t train on it. OpenAI may keep a copy for up to 30 days for safety.',
    policy: 'https://help.openai.com/en/articles/8914046-temporary-chat-in-chatgpt',
  },
  mistral: {
    id: MISTRAL_ID,
    name: PROVIDER_NAMES.mistral,
    signInURL: 'https://chat.mistral.ai/login',
    url: 'https://chat.mistral.ai/work/temporary-chat',
    hosts: ['chat.mistral.ai'],
    privateName: 'Temporary',
    instruction:
      'Sign in and start a Temporary chat in Vibe. Wait for the Temporary chat indicator.',
    retention:
      'Temporary chats stay out of your Mistral history. Mistral doesn’t train on them, but may keep data when the law requires it.',
    policy:
      'https://docs.mistral.ai/vibe#how-vibe-works:~:text=Temporary%20Chat%20starts%20a%20conversation',
  },
  gemini: {
    id: GEMINI_ID,
    name: PROVIDER_NAMES.gemini,
    signInURL: 'https://gemini.google.com/app',
    url: 'https://gemini.google.com/app',
    hosts: ['gemini.google.com'],
    privateName: 'Temporary',
    instruction:
      'Sign in with a personal Google Account, open the menu, and select Temporary chat next to New chat. Wait for the Temporary chat label.',
    retention:
      'Temporary chats stay out of your Gemini history and Google doesn’t train on them. Google keeps a copy for about two months for safety. Personal Google Accounts only.',
    policy: 'https://support.google.com/gemini/answer/13594961#retention',
  },
});

const AUTH_HOSTS: readonly string[] = [
  'accounts.google.com',
  'accounts.youtube.com',
  'consent.google.com',
  'gds.google.com',
  'appleid.apple.com',
  'auth.openai.com',
  'auth0.openai.com',
  'console.anthropic.com',
  'auth.mistral.ai',
  'v2.auth.mistral.ai',
  'login.microsoftonline.com',
];

export function providerFor(id: unknown): ProviderConfig {
  const validId: RawProviderId = parseProviderId(id);
  return PROVIDERS[validId];
}

export function isProviderURL(provider: ProviderConfig, input: string): boolean {
  try {
    const url = new URL(input);
    return url.protocol === 'https:' && provider.hosts.includes(url.hostname);
  } catch {
    return false;
  }
}

export function claudeSignInURL(input: unknown): string {
  const url = typeof input === 'string' ? URL.parse(input.trim()) : null;
  if (
    url?.origin !== 'https://claude.ai' ||
    url.username ||
    url.password ||
    !/^\/magic-link\/?$/.test(url.pathname) ||
    !(url.search || url.hash)
  ) {
    throw new Error('Copy the full sign-in link from your Claude email and paste it here.');
  }
  return url.href;
}

// Only sign-in pages may navigate the embedded view away from its provider.
export function isAuthURL(input: string): boolean {
  try {
    const url = new URL(input);
    if (url.protocol !== 'https:') return false;
    if (
      url.hostname === 'www.google.com' &&
      /^\/sorry(?:\/|$)/.test(url.pathname) &&
      !url.username &&
      !url.password &&
      !url.port
    ) {
      const next = url.searchParams.get('continue');
      return (
        !next ||
        isProviderURL(PROVIDERS.gemini, next) ||
        (new URL(next).hostname !== 'www.google.com' && isAuthURL(next))
      );
    }
    return AUTH_HOSTS.includes(url.hostname);
  } catch {
    return false;
  }
}

export function nativeConversationKey(pathname: string, provider?: ProviderId): string {
  const match = /\/(?:chat|c|app)\/([a-z0-9-]{16,})/i.exec(pathname)?.[1];
  if (match) return match;
  if (provider === MISTRAL_ID) {
    const normalized = pathname.replace(/\/$/, '') || '/';
    if (normalized === '/work/temporary-chat' || normalized === '/incognito') {
      return 'temporary';
    }
    return `other:${normalized}`;
  }
  return 'new';
}
