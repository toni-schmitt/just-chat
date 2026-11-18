export const PROVIDERS = Object.freeze({
  claude: {
    id: 'claude', name: 'Claude', mark: '✳', color: '#ba7356',
    signInURL: 'https://claude.ai/login',
    url: 'https://claude.ai/new?incognito', hosts: ['claude.ai'],
    privateName: 'Incognito',
    instruction: 'Sign in, then enable the ghost icon to start an Incognito chat. Wait for the Incognito chat label.',
    retention: 'Claude excludes Incognito chats from history and training. Copies are normally retained for 30 days; organization policies may differ.',
    policy: 'https://support.claude.com/en/articles/12260368-use-incognito-chats',
  },
  chatgpt: {
    id: 'chatgpt', name: 'ChatGPT', mark: '◎', color: '#438576',
    signInURL: 'https://chatgpt.com/auth/login',
    url: 'https://chatgpt.com/?temporary-chat=true', hosts: ['chatgpt.com'],
    privateName: 'Temporary',
    instruction: 'Sign in, select Temporary, and choose Unpersonalized when offered. Wait for a Temporary Chat indicator.',
    retention: 'Temporary chats stay out of history and model training while temporary. OpenAI may keep a copy for up to 30 days for safety.',
    policy: 'https://help.openai.com/en/articles/8914046-temporary-chat-in-chatgpt',
  },
  mistral: {
    id: 'mistral', name: 'Mistral Vibe', mark: '▥', color: '#ce842e',
    signInURL: 'https://chat.mistral.ai/login',
    url: 'https://chat.mistral.ai/work/temporary-chat', hosts: ['chat.mistral.ai'],
    privateName: 'Temporary',
    instruction: 'Sign in and start a Temporary Chat in Vibe. Wait for the Temporary Chat indicator.',
    retention: 'Mistral says Temporary Chat is excluded from history and model training. Legally required retention may still apply.',
    policy: 'https://docs.mistral.ai/vibe',
  },
});

export function providerFor(id) {
  const provider = Object.hasOwn(PROVIDERS, id) && PROVIDERS[id];
  if (!provider) throw new Error('Unknown provider.');
  return provider;
}

export function isProviderURL(provider, input) {
  try {
    const url = new URL(input);
    return url.protocol === 'https:' && provider.hosts.includes(url.hostname);
  } catch { return false; }
}

export function claudeSignInURL(input) {
  const url = typeof input === 'string' ? URL.parse(input.trim()) : null;
  if (!url || url.origin !== 'https://claude.ai' || url.username || url.password
    || !/^\/magic-link\/?$/.test(url.pathname) || !(url.search || url.hash)) {
    throw new Error('Copy the full sign-in link from your Claude email and paste it here.');
  }
  return url.href;
}

// Only sign-in pages may navigate the embedded view away from its provider.
export function isAuthURL(input) {
  try {
    const url = new URL(input);
    return url.protocol === 'https:' && [
      'accounts.google.com', 'appleid.apple.com', 'auth.openai.com',
      'auth0.openai.com', 'console.anthropic.com', 'auth.mistral.ai', 'v2.auth.mistral.ai',
      'login.microsoftonline.com',
    ].includes(url.hostname);
  } catch { return false; }
}
