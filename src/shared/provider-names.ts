import type { RawProviderId } from './ids.ts';

// History only needs display names. Keep this module free of runtime
// imports so the renderer does not load the preload's validation code again.
export const PROVIDER_NAMES: Readonly<Record<RawProviderId, string>> = Object.freeze({
  claude: 'Claude',
  chatgpt: 'ChatGPT',
  mistral: 'Mistral Vibe',
  gemini: 'Gemini',
});
