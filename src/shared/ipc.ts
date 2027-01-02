import * as z from 'zod';
import { conversationIdSchema, providerIdSchema, type ConversationId } from './ids.ts';
import {
  appearanceModeSchema,
  boundsSchema,
  composerControlKindSchema,
  composerControlOptionSchema,
  conversationRecordSchema,
  includedMessagesSchema,
  MAX_CONVERSATION_MESSAGES,
  pageIssueSchema,
  providerOverlaySchema,
  shellStateSchema,
  type Bounds,
  type ComposerControlOption,
  type ConversationRecord,
  type ShellState,
} from './models.ts';
import { liveFrameHeightSchema } from './widget-constants.ts';

export const IPC_CHANNELS = {
  // Shell <-> Main
  appAction: 'app:action',
  appState: 'app:state',
  appDockIcon: 'app:dock-icon',
  appMountProvider: 'app:mount-provider',
  appUnmountProvider: 'app:unmount-provider',
  appWidgetLayout: 'app:widget-layout',
  appParkProvider: 'app:park-provider',
  appShortcut: 'app:shortcut',
  appProviderBounds: 'app:provider-bounds',
  appWidgetOffsets: 'app:widget-offsets',
  appFocusWidget: 'app:focus-widget',
  appFocusProvider: 'app:focus-provider',
  appHistoryToggle: 'app:history-toggle',
  appHistoryVisibility: 'app:history-visibility',
  appHistorySelect: 'app:history-select',
  appHistoryRecords: 'app:history-records',
  appHistoryPanel: 'app:history-panel',
  appHistoryAction: 'app:history-action',

  // Provider preload <-> Main
  providerState: 'provider:state',
  providerBlocked: 'provider:blocked',
  providerSnapshot: 'provider:snapshot',
  providerResultClosed: 'provider:result-closed',
  providerFileOpening: 'provider:file-opening',
  providerFileReady: 'provider:file-ready',
  providerFileEnded: 'provider:file-ended',
  providerWidgetLayout: 'provider:widget-layout',
  providerImage: 'provider:image',
  providerResultHeight: 'provider:result-height',
  providerReply: 'provider:reply',
  providerFlushed: 'provider:flushed',
  providerFrameRequest: 'provider:frame-request',
  providerFrameConfirm: 'provider:frame-confirm',
  providerCommand: 'provider:command',
  providerCloseResult: 'provider:close-result',
  providerCancelLink: 'provider:cancel-link',
  providerFileCancel: 'provider:file-cancel',
  providerCheck: 'provider:check',
  providerFlush: 'provider:flush',
  providerSnapshotAccepted: 'provider:snapshot-accepted',
  providerFrameBound: 'provider:frame-bound',
  providerFrameFailed: 'provider:frame-failed',
  providerWidgetOffsets: 'provider:widget-offsets',
} as const;

const emptyPayloadSchema = z.custom<Record<string, never> | undefined>(value => {
  if (value === undefined) return true;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return (proto === Object.prototype || proto === null) && Reflect.ownKeys(value).length === 0;
});

const actionPayloadSchemas = {
  state: emptyPayloadSchema,
  appearance: z.object({ mode: appearanceModeSchema }),
  new: z.object({ provider: providerIdSchema }),
  resume: z.object({ id: conversationIdSchema }),
  screen: z.object({ screen: z.enum(['home', 'provider', 'archive', 'privacy']) }),
  'provider-sign-out': z.object({ provider: providerIdSchema }),
  read: z.object({ id: conversationIdSchema }),
  'claude-sign-in': z.object({ id: conversationIdSchema, url: z.string() }),
  source: z.object({ url: z.string() }),
  send: z.object({
    id: conversationIdSchema,
    text: z.string(),
    context: z.object({ sessionId: z.string(), count: includedMessagesSchema }).optional(),
  }),
  stop: z.object({ id: conversationIdSchema, key: z.string().min(1).max(240) }),
  'widget-control': z.object({
    sessionId: z.string(),
    version: z.number().int(),
    key: z.string(),
    control: z.number().int(),
    value: z.string().optional(),
  }),
  'control-options': z.object({
    id: conversationIdSchema,
    kind: composerControlKindSchema,
  }),
  'control-select': z.object({
    id: conversationIdSchema,
    kind: composerControlKindSchema,
    label: z.string(),
  }),
  panel: z.object({
    id: conversationIdSchema,
    mode: z.enum(['', 'inline', 'result', 'recovery', 'original']),
    key: z.string().optional(),
  }),
  check: emptyPayloadSchema,
  reload: emptyPayloadSchema,
  rename: z.object({ id: conversationIdSchema, title: z.string() }),
  delete: z.object({ id: conversationIdSchema }),
  export: z.object({ id: conversationIdSchema }),
  folder: emptyPayloadSchema,
  policy: z.object({ provider: providerIdSchema }),
  'setup-start': emptyPayloadSchema,
  'setup-welcome': emptyPayloadSchema,
  'setup-connect': z.object({ provider: providerIdSchema }),
  'setup-close': emptyPayloadSchema,
  'setup-retry': emptyPayloadSchema,
  'setup-link': z.object({ id: z.string(), url: z.string() }),
  'setup-confirm': emptyPayloadSchema,
  'setup-finish': emptyPayloadSchema,
} as const;

export type ActionName = keyof typeof actionPayloadSchemas;

export interface ActionMap {
  state: { payload: undefined; result: ShellState };
  appearance: {
    payload: z.infer<(typeof actionPayloadSchemas)['appearance']>;
    result: ShellState;
  };
  new: { payload: z.infer<(typeof actionPayloadSchemas)['new']>; result: ShellState };
  resume: { payload: z.infer<(typeof actionPayloadSchemas)['resume']>; result: ShellState };
  screen: { payload: z.infer<(typeof actionPayloadSchemas)['screen']>; result: ShellState };
  'provider-sign-out': {
    payload: z.infer<(typeof actionPayloadSchemas)['provider-sign-out']>;
    result: ShellState;
  };
  read: { payload: z.infer<(typeof actionPayloadSchemas)['read']>; result: ConversationRecord };
  'claude-sign-in': {
    payload: z.infer<(typeof actionPayloadSchemas)['claude-sign-in']>;
    result: ShellState;
  };
  source: { payload: z.infer<(typeof actionPayloadSchemas)['source']>; result: undefined };
  send: { payload: z.infer<(typeof actionPayloadSchemas)['send']>; result: ShellState };
  stop: { payload: z.infer<(typeof actionPayloadSchemas)['stop']>; result: undefined };
  'widget-control': {
    payload: z.infer<(typeof actionPayloadSchemas)['widget-control']>;
    result: undefined;
  };
  'control-options': {
    payload: z.infer<(typeof actionPayloadSchemas)['control-options']>;
    result: { options: ComposerControlOption[] };
  };
  'control-select': {
    payload: z.infer<(typeof actionPayloadSchemas)['control-select']>;
    result: ShellState;
  };
  panel: { payload: z.infer<(typeof actionPayloadSchemas)['panel']>; result: ShellState };
  check: { payload: undefined; result: ShellState };
  reload: { payload: undefined; result: ShellState };
  rename: { payload: z.infer<(typeof actionPayloadSchemas)['rename']>; result: ShellState };
  delete: {
    payload: z.infer<(typeof actionPayloadSchemas)['delete']>;
    result: ShellState & { deleted: boolean };
  };
  export: { payload: z.infer<(typeof actionPayloadSchemas)['export']>; result: ShellState };
  folder: { payload: undefined; result: ShellState };
  policy: { payload: z.infer<(typeof actionPayloadSchemas)['policy']>; result: ShellState };
  'setup-start': { payload: undefined; result: ShellState };
  'setup-welcome': { payload: undefined; result: ShellState };
  'setup-connect': {
    payload: z.infer<(typeof actionPayloadSchemas)['setup-connect']>;
    result: ShellState;
  };
  'setup-close': { payload: undefined; result: ShellState };
  'setup-retry': { payload: undefined; result: ShellState };
  'setup-link': {
    payload: z.infer<(typeof actionPayloadSchemas)['setup-link']>;
    result: ShellState;
  };
  'setup-confirm': { payload: undefined; result: ShellState };
  'setup-finish': { payload: undefined; result: ShellState };
}

export type ParsedActionRequest = {
  [K in ActionName]: { action: K; payload: ActionMap[K]['payload'] };
}[ActionName];

const actionNameSet: ReadonlySet<string> = new Set(Object.keys(actionPayloadSchemas));

function isActionName(value: unknown): value is ActionName {
  return typeof value === 'string' && actionNameSet.has(value);
}

export function parseActionRequest(action: unknown, rawPayload: unknown): ParsedActionRequest {
  if (!isActionName(action)) throw new Error('Unknown action.');
  switch (action) {
    case 'state':
    case 'check':
    case 'reload':
    case 'folder':
    case 'setup-start':
    case 'setup-welcome':
    case 'setup-close':
    case 'setup-retry':
    case 'setup-confirm':
    case 'setup-finish': {
      const parsed = emptyPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) throw new Error('Invalid action payload.');
      return { action, payload: undefined };
    }
    case 'appearance': {
      const parsed = actionPayloadSchemas.appearance.safeParse(rawPayload);
      if (!parsed.success) throw new Error('Choose “Use system setting”, “Light” or “Dark”.');
      return { action, payload: parsed.data };
    }
    case 'new': {
      const parsed = actionPayloadSchemas.new.safeParse(rawPayload);
      if (!parsed.success) throw new Error('Unknown provider.');
      return { action, payload: parsed.data };
    }
    case 'resume': {
      const parsed = actionPayloadSchemas.resume.safeParse(rawPayload);
      if (!parsed.success) throw new Error('Invalid conversation ID.');
      return { action, payload: parsed.data };
    }
    case 'screen': {
      const parsed = actionPayloadSchemas.screen.safeParse(rawPayload);
      if (!parsed.success) throw new Error('Invalid screen.');
      return { action, payload: parsed.data };
    }
    case 'provider-sign-out': {
      const parsed = actionPayloadSchemas['provider-sign-out'].safeParse(rawPayload);
      if (!parsed.success) throw new Error('Unknown provider.');
      return { action, payload: parsed.data };
    }
    case 'read': {
      const parsed = actionPayloadSchemas.read.safeParse(rawPayload);
      if (!parsed.success) throw new Error('Invalid conversation ID.');
      return { action, payload: parsed.data };
    }
    case 'claude-sign-in': {
      const parsed = actionPayloadSchemas['claude-sign-in'].safeParse(rawPayload);
      if (!parsed.success) throw new Error('Open the Claude sign-in screen to use this link.');
      return { action, payload: parsed.data };
    }
    case 'source': {
      const parsed = actionPayloadSchemas.source.safeParse(rawPayload);
      if (!parsed.success) throw new Error('Unsupported source link.');
      return { action, payload: parsed.data };
    }
    case 'send': {
      const parsed = actionPayloadSchemas.send.safeParse(rawPayload);
      if (!parsed.success) throw new Error('Check your message and the saved messages you chose.');
      return { action, payload: parsed.data };
    }
    case 'stop': {
      const parsed = actionPayloadSchemas.stop.safeParse(rawPayload);
      if (!parsed.success) throw new Error('This reply can’t be stopped.');
      return { action, payload: parsed.data };
    }
    case 'widget-control': {
      const parsed = actionPayloadSchemas['widget-control'].safeParse(rawPayload);
      if (!parsed.success) throw new Error('Invalid widget control payload.');
      return { action, payload: parsed.data };
    }
    case 'control-options': {
      const parsed = actionPayloadSchemas['control-options'].safeParse(rawPayload);
      if (!parsed.success) throw new Error('Controls aren’t available right now.');
      return { action, payload: parsed.data };
    }
    case 'control-select': {
      const parsed = actionPayloadSchemas['control-select'].safeParse(rawPayload);
      if (!parsed.success) throw new Error('Controls aren’t available right now.');
      return { action, payload: parsed.data };
    }
    case 'panel': {
      const parsed = actionPayloadSchemas.panel.safeParse(rawPayload);
      if (!parsed.success) throw new Error('Invalid panel request.');
      return { action, payload: parsed.data };
    }
    case 'rename': {
      const parsed = actionPayloadSchemas.rename.safeParse(rawPayload);
      if (!parsed.success) throw new Error('Invalid conversation rename request.');
      return { action, payload: parsed.data };
    }
    case 'delete': {
      const parsed = actionPayloadSchemas.delete.safeParse(rawPayload);
      if (!parsed.success) throw new Error('Invalid conversation ID.');
      return { action, payload: parsed.data };
    }
    case 'export': {
      const parsed = actionPayloadSchemas.export.safeParse(rawPayload);
      if (!parsed.success) throw new Error('Invalid conversation ID.');
      return { action, payload: parsed.data };
    }
    case 'policy': {
      const parsed = actionPayloadSchemas.policy.safeParse(rawPayload);
      if (!parsed.success) throw new Error('Unknown provider.');
      return { action, payload: parsed.data };
    }
    case 'setup-connect': {
      const parsed = actionPayloadSchemas['setup-connect'].safeParse(rawPayload);
      if (!parsed.success) throw new Error('Unknown provider.');
      return { action, payload: parsed.data };
    }
    case 'setup-link': {
      const parsed = actionPayloadSchemas['setup-link'].safeParse(rawPayload);
      if (!parsed.success) {
        throw new Error('Copy the full sign-in link from your Claude email and paste it here.');
      }
      return { action, payload: parsed.data };
    }
  }
}

// Untrusted IPC send channel schemas (renderer -> main & provider -> main)
export const historyActionArgsSchema = z.union([
  z.tuple([z.literal('select'), conversationIdSchema]),
  z.tuple([z.literal('search'), z.string().max(1024)]),
  z.tuple([z.enum(['close', 'folder']), z.undefined().optional()]),
]);

export const historyRecordsSchema = z.object({
  query: z.string(),
  total: z.number().int().nonnegative(),
  records: z.array(
    z.object({
      id: conversationIdSchema,
      provider: providerIdSchema,
      title: z.string(),
      updatedAt: z.string(),
      count: z.number().int().nonnegative(),
      opening: z.string().max(120),
      preview: z.string(),
    }),
  ),
  selected: conversationIdSchema.nullable(),
});
export type HistoryRecordsPayload = z.infer<typeof historyRecordsSchema>;

export type ShortcutCommand = 'search' | 'new' | 'toolbar';

interface MountProviderPayload {
  src: string;
  partition: string;
}

const widgetUpdateSchema = z.union([
  z.string().max(1_600_000),
  z.strictObject({ liveFrameHeight: liveFrameHeightSchema }),
]);

interface WidgetLayoutEventPayload {
  sessionId: string;
  version: number;
  key: string;
  layout: z.infer<typeof widgetUpdateSchema> | { released: true };
}

interface ParkProviderPayload {
  sessionId: string;
  version: number;
}

export interface RendererEventPayloads {
  readonly [IPC_CHANNELS.appState]: ShellState;
  readonly [IPC_CHANNELS.appMountProvider]: MountProviderPayload;
  readonly [IPC_CHANNELS.appWidgetLayout]: WidgetLayoutEventPayload;
  readonly [IPC_CHANNELS.appParkProvider]: ParkProviderPayload;
  readonly [IPC_CHANNELS.appShortcut]: ShortcutCommand;
  readonly [IPC_CHANNELS.appHistoryVisibility]: boolean;
  readonly [IPC_CHANNELS.appHistorySelect]: ConversationId;
  readonly [IPC_CHANNELS.appHistoryRecords]: HistoryRecordsPayload;
  readonly [IPC_CHANNELS.appHistoryPanel]: boolean;
}

export type VoidRendererEventChannel = typeof IPC_CHANNELS.appUnmountProvider;

export const dockPhotoSize = 256;
export const dockLandscapeSchema = z.strictObject({
  scene: z.enum(['lake', 'meadow', 'coast']),
  style: z.enum(['normal', 'painting']),
  theme: z.enum(['sunrise', 'dusk']),
  motion: z.boolean(),
});
export const dockIconSchema = z.discriminatedUnion('scene', [
  dockLandscapeSchema,
  z.strictObject({
    scene: z.literal('photo'),
    pixels: z.instanceof(Uint8Array).refine(data => data.byteLength === dockPhotoSize ** 2 * 4),
    motion: z.boolean(),
  }),
]);
export type DockIcon = z.infer<typeof dockIconSchema>;

export const providerBoundsArgsSchema = z.tuple([z.string().min(1), boundsSchema]);
const widgetKeySchema = z.string().min(1).max(256);
export const canFocusWidgetSchema = z.boolean();
export const widgetFocusArgsSchema = z.tuple([
  z.string().min(1),
  z.number().int().nonnegative(),
  widgetKeySchema,
]);
export const providerFocusWidgetSchema = z.strictObject({
  key: widgetKeySchema,
  slot: z.string().min(1).max(60),
});
export const widgetOffsetsSchema = z
  .array(
    z.strictObject({
      key: widgetKeySchema,
      top: z.number().int().min(0).max(2_000_000),
    }),
  )
  .max(MAX_CONVERSATION_MESSAGES)
  .refine(offsets => new Set(offsets.map(({ key }) => key)).size === offsets.length);
export const widgetOffsetsArgsSchema = z.tuple([
  z.string().min(1),
  z.number().int().nonnegative(),
  widgetOffsetsSchema,
]);
export const historyToggleArgsSchema = z.tuple([z.boolean(), z.number()]);

export const providerStatePayloadSchema = z.object({
  verified: z.boolean(),
  overlay: providerOverlaySchema.optional(),
  evidence: z.string(),
  pageIssue: pageIssueSchema.optional(),
  accountChanged: z.boolean().optional(),
  composerReady: z.boolean().optional(),
  generating: z.boolean().optional(),
  stopKey: z.string().max(240).optional(),
  stopped: z.boolean().optional(),
  interruption: z.enum(['page', 'reply']).optional(),
  emptyReply: z.boolean().optional(),
  activity: z.string().optional(),
  usageLimit: z.string().optional(),
  controls: z.array(z.unknown()).optional(),
});
export type ProviderStatePayload = z.infer<typeof providerStatePayloadSchema>;

export const providerBlockedPayloadSchema = z.string();

export const MAX_SNAPSHOT_MESSAGE_CHARS = 4_500_000;
export const MAX_SNAPSHOT_BATCH_CHARS = 4_500_000;
export const MAX_SNAPSHOT_TOTAL_CHARS = 5_000_000;

const rawSnapshotMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().max(MAX_SNAPSHOT_MESSAGE_CHARS),
  format: z.unknown().optional(),
  hasLiveResult: z.boolean().optional(),
  turnKey: z.string().max(256).optional(),
  liveKey: z.string().max(256).optional(),
  completeTurn: z.boolean().optional(),
});
export type RawSnapshotMessage = z.infer<typeof rawSnapshotMessageSchema>;

export function estimateSnapshotMessageSize(
  message: {
    readonly content: string;
    readonly format?: unknown;
    readonly turnKey?: string | undefined;
    readonly liveKey?: string | undefined;
  },
  limit: number,
): number {
  let total =
    message.content.length + (message.turnKey?.length ?? 0) + (message.liveKey?.length ?? 0) + 64;
  if (total > limit || message.format === undefined) return total;
  const stack: unknown[] = [message.format];
  let visited = 0;
  while (stack.length > 0) {
    const node = stack.pop();
    if (++visited > 15_000) return limit + 1;
    if (typeof node === 'string') {
      total += node.length + 4;
    } else if (Array.isArray(node)) {
      total += 2;
      for (let i = node.length - 1; i >= 0; i--) stack.push(node[i]);
    } else if (typeof node === 'object' && node !== null) {
      total += 24;
      for (const [key, value] of Object.entries(node)) {
        total += key.length + 4;
        if (typeof value === 'string') total += value.length + 2;
        else if (typeof value === 'number' || typeof value === 'boolean') total += 8;
        else if (typeof value === 'object' && value !== null) stack.push(value);
        if (total > limit) return total;
      }
    }
    if (total > limit) return total;
  }
  return total;
}

function withinSnapshotSize(messages: readonly RawSnapshotMessage[], limit: number): boolean {
  let total = 0;
  for (const message of messages) {
    total += estimateSnapshotMessageSize(message, limit - total);
    if (total > limit) return false;
  }
  return true;
}

const MAX_SNAPSHOT_MESSAGES = MAX_CONVERSATION_MESSAGES + 250;
export const MAX_SNAPSHOT_BATCH = 500;

const providerSnapshotEnvelopeSchema = z
  .object({
    messages: z
      .array(rawSnapshotMessageSchema)
      .max(MAX_SNAPSHOT_BATCH)
      .refine(
        list => withinSnapshotSize(list, MAX_SNAPSHOT_BATCH_CHARS),
        'Snapshot batch too large',
      ),
    routeKey: z.string().min(1).max(128),
    seq: z.number().int().min(1).optional(),
    flushId: z.string().max(64).optional(),
    batchId: z.string().min(1).max(64).optional(),
    batchIndex: z.number().int().min(0).max(50).optional(),
    batchTotal: z.number().int().min(2).max(50).optional(),
    truncated: z.boolean().optional(),
  })
  .refine(env => {
    const count =
      Number(env.batchId !== undefined) +
      Number(env.batchIndex !== undefined) +
      Number(env.batchTotal !== undefined);
    if (count === 0) return true;
    if (count !== 3) return false;
    return (env.batchIndex ?? -1) < (env.batchTotal ?? 0);
  }, 'Incomplete or invalid snapshot batch metadata');
type ProviderSnapshotEnvelope = z.infer<typeof providerSnapshotEnvelopeSchema>;

export const providerSnapshotPayloadSchema = providerSnapshotEnvelopeSchema;

const snapshotRowSchema = z.union([
  z.object({ previous: z.number().int().nonnegative() }),
  z.object({ source: z.number().int().nonnegative() }),
]);
export type SnapshotRow = z.infer<typeof snapshotRowSchema>;

export const providerSnapshotAcceptedPayloadSchema = z.object({
  routeKey: z.string().min(1).max(128),
  seq: z.number().int().min(1),
  recordId: conversationIdSchema,
  rows: z.array(snapshotRowSchema).max(MAX_CONVERSATION_MESSAGES).optional(),
});

export const providerFlushPayloadSchema = z.object({
  flushId: z.string().max(64),
  recordId: conversationIdSchema,
  checkOnly: z.boolean().optional(),
});

export interface SnapshotBatchBuffer {
  readonly id: string;
  readonly routeKey: string;
  readonly total: number;
  nextIndex: number;
  totalSize: number;
  readonly items: RawSnapshotMessage[];
}

export function assembleSnapshotPayload(
  rawValue: unknown,
  currentBatch: SnapshotBatchBuffer | null,
):
  | {
      readonly status: 'pending';
      readonly batch: SnapshotBatchBuffer;
      readonly flushId: string | undefined;
    }
  | {
      readonly status: 'ready';
      readonly batch: null;
      readonly messages: RawSnapshotMessage[];
      readonly routeKey: string;
      readonly seq: number | undefined;
      readonly flushId: string | undefined;
      readonly truncated: boolean;
    } {
  const parsed = providerSnapshotPayloadSchema.safeParse(rawValue);
  if (!parsed.success) throw new Error('Invalid conversation.');
  const envelope: ProviderSnapshotEnvelope = parsed.data;
  let chunkSize = 0;
  for (const item of envelope.messages) {
    chunkSize += estimateSnapshotMessageSize(item, MAX_SNAPSHOT_TOTAL_CHARS - chunkSize);
    if (chunkSize > MAX_SNAPSHOT_TOTAL_CHARS) throw new Error('Invalid conversation.');
  }
  if (
    envelope.batchId !== undefined &&
    envelope.batchIndex !== undefined &&
    envelope.batchTotal !== undefined
  ) {
    const batchIndex = envelope.batchIndex;
    if (batchIndex === 0) {
      return {
        status: 'pending',
        batch: {
          id: envelope.batchId,
          routeKey: envelope.routeKey,
          total: envelope.batchTotal,
          nextIndex: 1,
          totalSize: chunkSize,
          items: [...envelope.messages],
        },
        flushId: envelope.flushId,
      };
    }
    if (
      currentBatch?.id !== envelope.batchId ||
      currentBatch.total !== envelope.batchTotal ||
      currentBatch.nextIndex !== batchIndex ||
      currentBatch.routeKey !== envelope.routeKey
    ) {
      throw new Error('Invalid conversation.');
    }
    currentBatch.items.push(...envelope.messages);
    currentBatch.nextIndex = batchIndex + 1;
    currentBatch.totalSize += chunkSize;
    if (
      currentBatch.items.length > MAX_SNAPSHOT_MESSAGES ||
      currentBatch.totalSize > MAX_SNAPSHOT_TOTAL_CHARS
    ) {
      throw new Error('Invalid conversation.');
    }
    if (currentBatch.nextIndex < currentBatch.total) {
      return { status: 'pending', batch: currentBatch, flushId: envelope.flushId };
    }
    return {
      status: 'ready',
      batch: null,
      messages: currentBatch.items,
      routeKey: envelope.routeKey,
      seq: envelope.seq,
      flushId: envelope.flushId,
      truncated: envelope.truncated === true,
    };
  }
  return {
    status: 'ready',
    batch: null,
    messages: envelope.messages,
    routeKey: envelope.routeKey,
    seq: envelope.seq,
    flushId: envelope.flushId,
    truncated: envelope.truncated === true,
  };
}

export const providerFlushedPayloadSchema = z.object({
  flushId: z.string().max(64),
  sentSnapshot: z.boolean(),
  skippedReason: z.string().max(64).optional(),
});

export const providerResultClosedPayloadSchema = z.strictObject({
  key: z.string().min(1).max(256),
  retained: z.string().min(1).max(256).optional(),
  detached: z.boolean().optional(),
});
export const providerFileOpeningPayloadSchema = z.object({
  key: z.string().min(1),
  kind: z.enum(['csv', 'document']),
});
export const providerFileReadyArgsSchema = z.tuple([
  z.string(),
  z.string(),
  z.string().nullable(),
  z.string(),
]);
export const providerFileEndedPayloadSchema = z.string();
export const providerWidgetLayoutArgsSchema = z.tuple([z.string(), widgetUpdateSchema]);
export const providerImageRequestSchema = z.strictObject({
  key: z.string().min(1).max(256),
  url: z
    .string()
    .max(8192)
    .refine(value => {
      const url = URL.parse(value);
      return (
        url?.origin === 'https://images.openai.com' &&
        !url.username &&
        !url.password &&
        /^\/static-rsc-\d+\//.test(url.pathname)
      );
    }),
});
export const maxProviderImageBytes = 4 * 1024 * 1024;
export const providerImageSchema = z
  .instanceof(Uint8Array)
  .refine(bytes => bytes.byteLength > 0 && bytes.byteLength <= maxProviderImageBytes);
export const providerCancelLinkSchema = z.uuid();
export const providerResultHeightArgsSchema = z.tuple([z.string(), z.number()]);
const providerReplyDataSchema = z.object({
  canFocusWidget: canFocusWidgetSchema.optional(),
  options: z.array(z.unknown()).optional(),
  activateLink: z.literal(true).optional(),
  showOriginal: z.literal(true).optional(),
});
export type ProviderReplyData = z.infer<typeof providerReplyDataSchema>;
export const providerReplyArgsSchema = z.tuple([
  z.string(),
  z.string(),
  providerReplyDataSchema.optional(),
]);
export const providerFrameRequestArgsSchema = z.tuple([
  z.string(),
  z.string().max(60),
  z.string(),
  z.string().nullable(),
  z.string(),
  z.strictObject({
    live: z.boolean(),
    wrapped: z.boolean(),
    index: z.number().int().nonnegative().nullable(),
  }),
]);
export const providerFrameConfirmArgsSchema = z.tuple([z.string(), z.string().max(60), z.string()]);

export const providerCommandRequestSchema = z.discriminatedUnion('action', [
  z.object({
    id: z.string(),
    action: z.literal('prepare-widget-focus'),
    value: providerFocusWidgetSchema,
    expiresAt: z.number(),
  }),
  z.object({
    id: z.string(),
    action: z.literal('stop'),
    value: z.object({ key: z.string().min(1).max(240), expectedRouteKey: z.string() }),
    expiresAt: z.number(),
  }),
  z.object({
    id: z.string(),
    action: z.literal('send'),
    value: z.object({ text: z.string(), expectedRouteKey: z.string() }),
    expiresAt: z.number(),
  }),
  z.object({
    id: z.string(),
    action: z.literal('verify'),
    expiresAt: z.number(),
  }),
  z.object({
    id: z.string(),
    action: z.literal('verify-now'),
    expiresAt: z.number(),
  }),
  z.object({
    id: z.string(),
    action: z.literal('widget-control'),
    value: z.object({ key: z.string(), control: z.number().int(), value: z.string() }),
    expiresAt: z.number(),
  }),
  z.object({
    id: z.string(),
    action: z.literal('result'),
    value: z.object({ key: z.string(), inline: z.boolean() }),
    expiresAt: z.number(),
  }),
  z.object({
    id: z.string(),
    action: z.literal('control-options'),
    value: z.object({ kind: composerControlKindSchema }),
    expiresAt: z.number(),
  }),
  z.object({
    id: z.string(),
    action: z.literal('control-select'),
    value: z.object({ kind: composerControlKindSchema, label: z.string() }),
    expiresAt: z.number(),
  }),
]);
export type ProviderCommandRequest = z.infer<typeof providerCommandRequestSchema>;

export const providerFrameBoundPayloadSchema = z.object({
  slot: z.string(),
  key: z.string(),
  token: z.string(),
});

export const providerFrameFailedPayloadSchema = z.object({
  slot: z.string(),
  key: z.string(),
  token: z.string(),
});

export type JustChatInvoke = <K extends ActionName>(
  action: K,
  ...args: ActionMap[K]['payload'] extends undefined ? [] : [payload: ActionMap[K]['payload']]
) => Promise<ActionMap[K]['result']>;

const deletionSchema = z.object({ deleted: z.boolean() });
const controlOptionsResultSchema = z.object({
  options: z.array(composerControlOptionSchema),
});

function parseShellStateResult(raw: unknown): ShellState {
  const parsed = shellStateSchema.safeParse(raw);
  if (!parsed.success) throw new Error('Invalid application state reply.');
  return parsed.data;
}

function parseConversationRecordResult(raw: unknown): ConversationRecord {
  const parsed = conversationRecordSchema.safeParse(raw);
  if (!parsed.success) throw new Error('Invalid conversation record reply.');
  return parsed.data;
}

function parseControlOptionsResult(raw: unknown): { options: ComposerControlOption[] } {
  const parsed = controlOptionsResultSchema.safeParse(raw);
  if (!parsed.success) throw new Error('Invalid control options reply.');
  return parsed.data;
}

function parseUndefinedResult(raw: unknown): undefined {
  if (raw !== undefined) throw new Error('Unexpected IPC reply payload.');
  return undefined;
}

type ActionResultParsers = {
  readonly [K in ActionName]: (raw: unknown) => ActionMap[K]['result'];
};

const actionResultParsers: ActionResultParsers = {
  state: parseShellStateResult,
  appearance: parseShellStateResult,
  new: parseShellStateResult,
  resume: parseShellStateResult,
  screen: parseShellStateResult,
  'provider-sign-out': parseShellStateResult,
  read: parseConversationRecordResult,
  'claude-sign-in': parseShellStateResult,
  source: parseUndefinedResult,
  send: parseShellStateResult,
  stop: parseUndefinedResult,
  'widget-control': parseUndefinedResult,
  'control-options': parseControlOptionsResult,
  'control-select': parseShellStateResult,
  panel: parseShellStateResult,
  check: parseShellStateResult,
  reload: parseShellStateResult,
  rename: parseShellStateResult,
  delete: raw => ({ ...parseShellStateResult(raw), ...deletionSchema.parse(raw) }),
  export: parseShellStateResult,
  folder: parseShellStateResult,
  policy: parseShellStateResult,
  'setup-start': parseShellStateResult,
  'setup-welcome': parseShellStateResult,
  'setup-connect': parseShellStateResult,
  'setup-close': parseShellStateResult,
  'setup-retry': parseShellStateResult,
  'setup-link': parseShellStateResult,
  'setup-confirm': parseShellStateResult,
  'setup-finish': parseShellStateResult,
};

export function parseActionResult<K extends ActionName>(
  action: K,
  raw: unknown,
): ActionMap[K]['result'] {
  return actionResultParsers[action](raw);
}

export interface JustChatBridge {
  readonly invoke: JustChatInvoke;
  readonly subscribe: (callback: (state: ShellState) => void) => () => void;
  readonly platform: string;
  readonly setDockIcon: (icon: DockIcon) => void;
  readonly onMountProvider: (callback: (payload: MountProviderPayload) => void) => () => void;
  readonly onUnmountProvider: (callback: () => void) => () => void;
  readonly onWidgetLayout: (callback: (payload: WidgetLayoutEventPayload) => void) => () => void;
  readonly onParkProvider: (callback: (payload: ParkProviderPayload) => void) => () => void;
  readonly onShortcut: (callback: (command: ShortcutCommand) => void) => () => void;
  readonly toggleHistory: (open: boolean, anchor: number) => void;
  readonly onHistoryVisibility: (callback: (open: boolean) => void) => () => void;
  readonly onHistorySelect: (callback: (id: ConversationId) => void) => () => void;
  readonly onHistoryRecords: (callback: (payload: HistoryRecordsPayload) => void) => () => void;
  readonly onHistoryPanel: (callback: (open: boolean) => void) => () => void;
  readonly historyAction: (...args: z.infer<typeof historyActionArgsSchema>) => void;
  readonly setProviderBounds: (id: string, bounds: Bounds) => void;
  readonly setWidgetOffsets: (...args: z.infer<typeof widgetOffsetsArgsSchema>) => void;
  readonly focusWidget: (...args: z.infer<typeof widgetFocusArgsSchema>) => Promise<boolean>;
  readonly focusProvider: () => void;
}
