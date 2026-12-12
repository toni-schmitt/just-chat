import { z } from 'zod';
import { validateFormat, type AnswerFormatNode } from './answer-format.ts';
import {
  conversationIdSchema,
  providerIdSchema,
  type ConversationId,
  type ProviderId,
} from './ids.ts';
import { type ProviderConfig } from './providers.ts';

export const appearanceModeSchema = z.enum(['system', 'light', 'dark']);
export type AppearanceMode = z.infer<typeof appearanceModeSchema>;

export const setupStepSchema = z.enum(['welcome', 'connect', 'complete']);
export type SetupStep = z.infer<typeof setupStepSchema>;

export const setupStateSchema = z.discriminatedUnion('step', [
  z.object({ step: z.literal('welcome'), confirmed: z.array(providerIdSchema) }),
  z.object({ step: z.literal('connect'), confirmed: z.array(providerIdSchema) }),
  z.object({ step: z.literal('complete'), confirmed: z.array(providerIdSchema) }),
]);
export type SetupState = z.infer<typeof setupStateSchema>;

export type AppScreen = 'setup' | 'home' | 'provider' | 'archive' | 'privacy';

export type PanelMode = '' | 'inline' | 'result' | 'recovery' | 'file' | 'original';

export function isSeparatePanel(mode: PanelMode): boolean {
  return mode !== '' && mode !== 'inline';
}

const replyStatusSchema = z.enum([
  '',
  'complete',
  'stopped',
  'interrupted',
  'unconfirmed',
  'empty',
]);
export type ReplyStatus = z.infer<typeof replyStatusSchema>;

export const providerOverlaySchema = z.enum(['file-viewer', 'download-confirmation']);
export type ProviderOverlay = z.infer<typeof providerOverlaySchema>;

export const composerControlKindSchema = z.enum(['model', 'effort']);
export type ComposerControlKind = z.infer<typeof composerControlKindSchema>;

export type ComposerControl =
  | {
      kind: ComposerControlKind;
      label: string;
      controlType: 'menu';
      disabled: boolean;
    }
  | {
      kind: ComposerControlKind;
      label: string;
      controlType: 'toggle';
      disabled: boolean;
      active: boolean;
    };

export interface ComposerControlOption {
  /** Effort choices can share the provider's model menu. */
  kind?: 'effort' | undefined;
  label: string;
  description: string;
  selected: boolean;
  disabled: boolean;
}

interface UserMessage {
  role: 'user';
  // Present only on the first question in a new chat opened from History.
  includedMessages?: number;
  content: string;
}

export interface AssistantMessage {
  role: 'assistant';
  content: string;
  format?: AnswerFormatNode[];
  hasLiveResult?: true;
  incomplete?: true;
}

export type ChatMessage = UserMessage | AssistantMessage;

interface SnapshotUserMessage extends UserMessage {
  turnKey?: string;
}

export interface SnapshotAssistantMessage extends AssistantMessage {
  turnKey?: string;
  liveKey?: string;
  completeTurn?: true;
}

export type SnapshotMessage = SnapshotUserMessage | SnapshotAssistantMessage;

export interface ConversationRecord {
  version: 1;
  id: ConversationId;
  provider: ProviderId;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
}

export interface RecordSummary {
  id: ConversationId;
  provider: ProviderId;
  title: string;
  createdAt: string;
  updatedAt: string;
  count: number;
  preview: string;
}

export const boundsSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});
export type Bounds = z.infer<typeof boundsSchema>;

export interface AuthViewState {
  id: string;
  provider: ProviderId;
  loading: boolean;
  error: string;
  host: string;
}

export const pageIssueSchema = z.enum(['', 'sign-in', 'consent', 'offline', 'language']);
export type PageIssue = z.infer<typeof pageIssueSchema>;
const providerIssueSchema = pageIssueSchema.or(z.enum(['load', 'connection']));

export interface CurrentSessionState {
  id: ConversationId;
  sessionId: string;
  provider: ProviderId;
  title: string;
  verified: boolean;
  overlay: ProviderOverlay | null;
  evidence: string;
  loading: boolean;
  messages: ChatMessage[];
  liveKeys: Record<number, string>;
  panel: PanelMode;
  fileTitle: string;
  filePreviewId?: string;
  openingFile?: string;
  panelVersion: number;
  resultKey: string;
  resultHeight: number;
  composerReady: boolean;
  generating: boolean;
  stopKey: string;
  replyStatus: ReplyStatus;
  crashed: boolean;
  sending: boolean;
  activity: string;
  usageLimit: string;
  controls: ComposerControl[];
  providerIssue: z.infer<typeof providerIssueSchema>;
  missingMessage: string;
  deliveryIssue: string;
  savedAt: string | null;
  count: number;
  baselineCount: number;
  retryKind: 'continuation' | 'message' | null;
}

export interface PublicState {
  providers: ProviderConfig[];
  records: RecordSummary[];
  screen: AppScreen;
  noticeId: number;
  notice: string;
  error: string;
  archivePath: string;
  appearance: AppearanceMode;
  setup: SetupState;
  auth: AuthViewState | null;
  current: CurrentSessionState | null;
}

const providerConfigSchema: z.ZodType<ProviderConfig> = z.object({
  id: providerIdSchema,
  name: z.string(),
  signInURL: z.string(),
  url: z.string(),
  hosts: z.array(z.string()).readonly(),
  privateName: z.string(),
  instruction: z.string(),
  retention: z.string(),
  policy: z.string(),
});

const composerControlSchema: z.ZodType<ComposerControl> = z.discriminatedUnion('controlType', [
  z.object({
    kind: composerControlKindSchema,
    label: z.string(),
    controlType: z.literal('menu'),
    disabled: z.boolean(),
  }),
  z.object({
    kind: composerControlKindSchema,
    label: z.string(),
    controlType: z.literal('toggle'),
    disabled: z.boolean(),
    active: z.boolean(),
  }),
]);

export const composerControlOptionSchema: z.ZodType<ComposerControlOption> = z.object({
  kind: z.literal('effort').optional(),
  label: z.string(),
  description: z.string(),
  selected: z.boolean(),
  disabled: z.boolean(),
});

export const DELIVERY_TIMEOUT_MS = 12_000;
export const MAX_CONVERSATION_MESSAGES = 2000;
export const MAX_CONVERSATION_TEXT = 2_000_000;

export const includedMessagesSchema = z.number().int().min(0).max(MAX_CONVERSATION_MESSAGES);

const rawChatMessageSchema = z.discriminatedUnion('role', [
  z.object({
    role: z.literal('user'),
    content: z.string(),
    includedMessages: includedMessagesSchema.optional(),
  }),
  z.object({
    role: z.literal('assistant'),
    content: z.string(),
    format: z.unknown().optional(),
    hasLiveResult: z.literal(true).optional(),
    incomplete: z.literal(true).optional(),
  }),
]);

const chatMessageSchema: z.ZodType<ChatMessage> = rawChatMessageSchema.transform(
  (item, ctx): ChatMessage => {
    if (item.role === 'user')
      return {
        role: 'user',
        content: item.content,
        ...(item.includedMessages !== undefined ? { includedMessages: item.includedMessages } : {}),
      };
    const message: AssistantMessage = { role: 'assistant', content: item.content };
    if (item.format !== undefined) {
      try {
        const format = validateFormat(item.format);
        if (format.length) message.format = format;
      } catch {
        ctx.addIssue({ code: 'custom', message: 'Invalid rich text format.' });
        return z.NEVER;
      }
    }
    if (item.incomplete) message.incomplete = true;
    if (item.hasLiveResult === true) message.hasLiveResult = true;
    return message;
  },
);

const chatMessagesSchema: z.ZodType<ChatMessage[]> = z
  .array(chatMessageSchema)
  .max(MAX_CONVERSATION_MESSAGES)
  .superRefine((messages, ctx) => {
    let totalText = 0;
    for (const msg of messages) {
      totalText += msg.content.length;
      if (totalText > MAX_CONVERSATION_TEXT) {
        ctx.addIssue({
          code: 'custom',
          message: 'Conversation exceeds the limit of 2,000,000 characters.',
        });
        return;
      }
    }
  });

export const conversationRecordSchema: z.ZodType<ConversationRecord> = z.object({
  version: z.literal(1),
  id: conversationIdSchema,
  provider: providerIdSchema,
  title: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  messages: chatMessagesSchema,
});

const recordSummarySchema: z.ZodType<RecordSummary> = z.object({
  id: conversationIdSchema,
  provider: providerIdSchema,
  title: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  count: z.number(),
  preview: z.string(),
});

const authViewStateSchema: z.ZodType<AuthViewState> = z.object({
  id: z.string(),
  provider: providerIdSchema,
  loading: z.boolean(),
  error: z.string(),
  host: z.string(),
});

const rawCurrentSessionStateSchema = z.object({
  id: conversationIdSchema,
  sessionId: z.string(),
  provider: providerIdSchema,
  title: z.string(),
  verified: z.boolean(),
  overlay: providerOverlaySchema.nullable(),
  evidence: z.string(),
  loading: z.boolean(),
  messages: chatMessagesSchema,
  liveKeys: z.record(z.string(), z.string()),
  panel: z.enum(['', 'inline', 'result', 'recovery', 'file', 'original']),
  fileTitle: z.string(),
  filePreviewId: z.string().optional(),
  openingFile: z.string().optional(),
  panelVersion: z.number(),
  resultKey: z.string(),
  resultHeight: z.number(),
  composerReady: z.boolean(),
  generating: z.boolean(),
  stopKey: z.string(),
  replyStatus: replyStatusSchema,
  crashed: z.boolean(),
  sending: z.boolean(),
  activity: z.string(),
  usageLimit: z.string(),
  controls: z.array(composerControlSchema),
  providerIssue: providerIssueSchema,
  missingMessage: z.string(),
  deliveryIssue: z.string(),
  savedAt: z.string().nullable(),
  count: z.number(),
  baselineCount: z.number(),
  retryKind: z.enum(['continuation', 'message']).nullable(),
});

const currentSessionStateSchema: z.ZodType<CurrentSessionState> =
  rawCurrentSessionStateSchema.transform((raw): CurrentSessionState => {
    const liveKeys: Record<number, string> = {};
    for (const [key, value] of Object.entries(raw.liveKeys)) {
      const idx = Number(key);
      if (Number.isInteger(idx) && idx >= 0) liveKeys[idx] = value;
    }
    const base: CurrentSessionState = {
      id: raw.id,
      sessionId: raw.sessionId,
      provider: raw.provider,
      title: raw.title,
      verified: raw.verified,
      overlay: raw.overlay,
      evidence: raw.evidence,
      loading: raw.loading,
      messages: raw.messages,
      liveKeys,
      panel: raw.panel,
      fileTitle: raw.fileTitle,
      panelVersion: raw.panelVersion,
      resultKey: raw.resultKey,
      resultHeight: raw.resultHeight,
      composerReady: raw.composerReady,
      generating: raw.generating,
      stopKey: raw.stopKey,
      replyStatus: raw.replyStatus,
      crashed: raw.crashed,
      sending: raw.sending,
      activity: raw.activity,
      usageLimit: raw.usageLimit,
      controls: raw.controls,
      providerIssue: raw.providerIssue,
      missingMessage: raw.missingMessage,
      deliveryIssue: raw.deliveryIssue,
      savedAt: raw.savedAt,
      count: raw.count,
      baselineCount: raw.baselineCount,
      retryKind: raw.retryKind,
    };
    if (raw.filePreviewId !== undefined) base.filePreviewId = raw.filePreviewId;
    if (raw.openingFile !== undefined) base.openingFile = raw.openingFile;
    return base;
  });

export const publicStateSchema: z.ZodType<PublicState> = z.object({
  providers: z.array(providerConfigSchema),
  records: z.array(recordSummarySchema),
  screen: z.enum(['setup', 'home', 'provider', 'archive', 'privacy']),
  noticeId: z.number().int().nonnegative(),
  notice: z.string(),
  error: z.string(),
  archivePath: z.string(),
  appearance: appearanceModeSchema,
  setup: setupStateSchema,
  auth: authViewStateSchema.nullable(),
  current: currentSessionStateSchema.nullable(),
});
