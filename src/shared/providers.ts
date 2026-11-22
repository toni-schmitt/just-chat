import {
  CHATGPT_ID,
  CLAUDE_ID,
  MISTRAL_ID,
  parseProviderId,
  type ProviderId,
  type RawProviderId,
} from './ids.ts';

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
    name: 'Claude',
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
    name: 'ChatGPT',
    signInURL: 'https://chatgpt.com/auth/login',
    url: 'https://chatgpt.com/?temporary-chat=true',
    hosts: ['chatgpt.com'],
    privateName: 'Temporary',
    instruction:
      'Sign in, select Temporary, and choose Unpersonalized when offered. Wait for a Temporary Chat indicator.',
    retention:
      'While a chat is temporary, it stays out of your ChatGPT history and OpenAI doesn’t train on it. OpenAI may keep a copy for up to 30 days for safety.',
    policy: 'https://help.openai.com/en/articles/8914046-temporary-chat-in-chatgpt',
  },
  mistral: {
    id: MISTRAL_ID,
    name: 'Mistral Vibe',
    signInURL: 'https://chat.mistral.ai/login',
    url: 'https://chat.mistral.ai/work/temporary-chat',
    hosts: ['chat.mistral.ai'],
    privateName: 'Temporary',
    instruction:
      'Sign in and start a Temporary Chat in Vibe. Wait for the Temporary Chat indicator.',
    retention:
      'Temporary chats stay out of your Mistral history. Mistral doesn’t train on them, but may keep data when the law requires it.',
    policy: 'https://docs.mistral.ai/vibe',
  },
});

const AUTH_HOSTS: readonly string[] = [
  'accounts.google.com',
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
    return url.protocol === 'https:' && AUTH_HOSTS.includes(url.hostname);
  } catch {
    return false;
  }
}

export function nativeConversationKey(pathname: string, provider?: ProviderId): string {
  const match = /\/(?:chat|c)\/([a-z0-9-]{16,})/i.exec(pathname)?.[1];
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
