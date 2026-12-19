import * as z from 'zod';

export const CONVERSATION_ID_PATTERN =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

export type RawProviderId = 'claude' | 'chatgpt' | 'mistral' | 'gemini';
export const providerIdSchema = z
  .enum(['claude', 'chatgpt', 'mistral', 'gemini'])
  .brand<'ProviderId'>();
export type ProviderId = z.infer<typeof providerIdSchema>;

export const conversationIdSchema = z
  .string()
  .regex(CONVERSATION_ID_PATTERN, 'Invalid conversation ID.')
  .brand<'ConversationId'>();
export type ConversationId = z.infer<typeof conversationIdSchema>;

export const CLAUDE_ID: ProviderId = providerIdSchema.parse('claude');
export const CHATGPT_ID: ProviderId = providerIdSchema.parse('chatgpt');
export const MISTRAL_ID: ProviderId = providerIdSchema.parse('mistral');
export const GEMINI_ID: ProviderId = providerIdSchema.parse('gemini');

export const PROVIDER_IDS: readonly [ProviderId, ProviderId, ProviderId, ProviderId] = [
  CLAUDE_ID,
  CHATGPT_ID,
  MISTRAL_ID,
  GEMINI_ID,
];

export function isProviderId(value: unknown): value is ProviderId {
  return providerIdSchema.safeParse(value).success;
}

export function parseProviderId(value: unknown): ProviderId {
  const parsed = providerIdSchema.safeParse(value);
  if (!parsed.success) throw new Error('Unknown provider.');
  return parsed.data;
}

export function parseConversationId(value: unknown): ConversationId {
  const parsed = conversationIdSchema.safeParse(value);
  if (!parsed.success) throw new Error('Invalid conversation ID.');
  return parsed.data;
}
