import type { BaseWindow, WebContents, WebContentsView } from 'electron';
import { type ConversationId, type ProviderId } from '../shared/ids.ts';
import { type JustChatInvoke, type SnapshotBatchBuffer, type SnapshotRow } from '../shared/ipc.ts';
import {
  type ChatMessage,
  type ComposerControl,
  type ConversationRecord,
  type PageIssue,
  type PanelMode,
  type ProviderOverlay,
  type PublicState,
} from '../shared/models.ts';
import { type Archive, type Continuation, type EchoRetryState } from './archive.ts';
import { type DownloadedPreview } from './downloaded-preview.ts';
import { type Reply } from './reply.ts';

export interface ActiveDelivery {
  readonly text: string;
  start: number;
  retry?: EchoRetryState;
  commandDone?: boolean;
  missing?: boolean;
  readonly authRecovery?: boolean;
  readonly routeRecovery?: { readonly id: ConversationId; readonly text: string };
  readonly authContinuation?: Continuation;
  timer?: ReturnType<typeof setTimeout>;
  onEcho?: () => void;
}

export interface SnapshotAckTarget {
  readonly routeKey: string;
  readonly seq: number;
  readonly recordId: ConversationId;
  readonly documentVersion: number;
  readonly rows?: readonly SnapshotRow[];
}

interface TrackedRecordSave {
  readonly revision: number;
  readonly record: ConversationRecord;
  readonly ack?: SnapshotAckTarget;
  readonly clearsOverflowId?: string;
}

interface ActiveFlushState {
  readonly id: string;
  snapshotAccepted: boolean;
  emptySnapshot: boolean;
  pendingDelivery: boolean;
  routeTransition: boolean;
  archiveLimit: boolean;
  snapshotError: string | null;
}

export interface StaleRouteEntry {
  readonly originRouteKey: string | null;
  readonly transcript: readonly (readonly [string, string])[];
  readonly endsInFailedPrompt: boolean;
}

export interface StaleTurnKeyEntry {
  readonly originRouteKey: string | null;
  readonly contentOnly: boolean;
  readonly content?: string;
}

export interface ArchiveLimitOverflow {
  readonly id: string;
  readonly minSessionIndex: number;
  readonly turnKeys: ReadonlySet<string>;
}

export interface RouteRecordState {
  readonly record: ConversationRecord;
  readonly baseline: ChatMessage[];
  readonly sessionMessages: ChatMessage[];
  readonly turnKeys: (string | null)[];
  readonly establishedAssistantKeys: ReadonlySet<string>;
  readonly retiredEchoKeys: ReadonlySet<string>;
  readonly submittedEchoes: ReadonlyMap<string, string>;
  readonly blockedRequest: {
    readonly issue: Exclude<RequestFailure, 'connection'>;
    readonly text: string;
    readonly start: number;
  } | null;
  readonly continuation: Continuation | null;
  readonly savedAt: string | null;
}

export interface UnsavedCloseGuard {
  readonly recordId: ConversationId;
  readonly baselineSignature: string;
  readonly baselineCount: number;
}

export type RequestFailure = 'connection' | 'blocked' | { readonly reason: string };

export interface LiveSession {
  readonly contents: WebContents;
  record: ConversationRecord;
  documentVersion: number;
  sentDocumentVersion: number;
  sessionId: string;
  panel: PanelMode;
  panelVersion: number;
  liveKeys: Record<number, string>;
  sending: boolean;
  generating: boolean;
  readonly reply: Reply;
  activity: string;
  usageLimit: string;
  controls: ComposerControl[];
  baseline: ChatMessage[];
  verified: boolean;
  overlay: ProviderOverlay | null;
  everVerified: boolean;
  routeVerified: boolean;
  reloadPending: boolean;
  claudeReload: {
    readonly url: string;
    readonly record: ConversationRecord;
    readonly turnKeys: readonly (string | null)[];
  } | null;
  pendingNavigation: boolean;
  signInNavigation: boolean;
  crashed: boolean;
  pageIssue: PageIssue | 'load';
  requestIssue: '' | 'retry' | RequestFailure;
  readonly sendRequests: Set<number>;
  readonly replyPhotos: Set<string>;
  evidence: string;
  loading: boolean;
  savedAt: string | null;
  pending: Promise<unknown>;
  pendingByRecord: Map<ConversationId, Promise<unknown>>;
  unsavedCloseGuard: UnsavedCloseGuard | null;
  lastUnsavedCloseGuard: UnsavedCloseGuard | null;
  sessionMessages: ChatMessage[];
  continuation: Continuation | null;
  resultKey: string;
  resultHeight: number;
  resultStyle: string | null;
  composerReady: boolean;
  accountChanged: boolean;
  submittedText: string;
  lastSubmittedStart: number;
  sentAt: number;
  delivery: ActiveDelivery | null;
  deliveryIssue: string;
  verificationTimer: ReturnType<typeof setTimeout> | null;
  turnKeys: (string | null)[];
  establishedAssistantKeys: Set<string>;
  retiredEchoKeys: Set<string>;
  submittedEchoes: Map<string, string>;
  nativeKey: string;
  fileOpening: 'csv' | 'document' | null;
  fileTitle: string;
  fileFrameTreeNodeId: number | null;
  fileDownload: { cancel: () => void } | null;
  filePreview: DownloadedPreview | null;
  activatingKey: string | null;
  saveError: string | null;
  saveRevision: number;
  latestRecords: Map<ConversationId, TrackedRecordSave>;
  failedRecords: Map<ConversationId, TrackedRecordSave>;
  savedAckSeqByRecord: Map<ConversationId, number>;
  staleTurnKeys: Map<string, StaleTurnKeyEntry>;
  staleRouteTranscripts: StaleRouteEntry[];
  routeRecords: Map<string, RouteRecordState>;
  lastRawSnapshotTranscript: readonly (readonly [string, string])[] | null;
  pendingSnapshotBatch: SnapshotBatchBuffer | null;
  activeFlush: ActiveFlushState | null;
  flushPromise: Promise<void> | null;
  flushMode: 'read' | 'close' | null;
  flushRecordId: ConversationId | null;
  readonly overflows: Map<ConversationId, ArchiveLimitOverflow>;
  readonly archiveLimitReached: boolean;
  readonly archiveLimitOverflow: ArchiveLimitOverflow | null;
}

export type TypedDispatch = JustChatInvoke;

export interface SmokeContext {
  readonly win: BaseWindow;
  readonly hiddenCheck: boolean;
  readonly shellContents: WebContents;
  readonly shellView: WebContentsView;
  readonly archive: Archive;
  readonly dispatch: TypedDispatch;
  readonly state: () => PublicState;
  readonly current: () => LiveSession | null;
  readonly authView: () => WebContentsView | null;
  readonly historyView: () => WebContentsView | null;
  readonly developmentRoot: string;
  readonly refresh: () => Promise<void>;
}

export interface LiveCheckContext {
  readonly win: BaseWindow;
  readonly dispatch: TypedDispatch;
  readonly current: () => LiveSession | null;
  readonly state: () => PublicState;
  readonly developmentRoot: string;
}

export interface PrivateCheckContext {
  readonly dispatch: TypedDispatch;
  readonly state: () => PublicState;
  readonly current: () => LiveSession | null;
  readonly developmentRoot: string;
  readonly shellContents: WebContents;
  readonly reveal: (() => void) | null;
}

export interface SmokeHarnessModule {
  readonly fixture: (provider: ProviderId, signingIn?: boolean) => string;
  // Resolves when the smoke run lets a page with `hold` in its address load.
  readonly heldNavigation: () => Promise<void>;
  readonly runSmoke: (context: SmokeContext) => Promise<void>;
  readonly runLiveCheck: (context: LiveCheckContext) => Promise<void>;
}

export interface PrivateProvidersHarnessModule {
  readonly verifyPrivateSessions: (context: PrivateCheckContext) => Promise<boolean>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isSmokeHarnessModule(value: unknown): value is SmokeHarnessModule {
  return (
    isRecord(value) &&
    typeof value['fixture'] === 'function' &&
    typeof value['heldNavigation'] === 'function' &&
    typeof value['runSmoke'] === 'function' &&
    typeof value['runLiveCheck'] === 'function'
  );
}

function isPrivateProvidersHarnessModule(value: unknown): value is PrivateProvidersHarnessModule {
  return isRecord(value) && typeof value['verifyPrivateSessions'] === 'function';
}

export async function loadSmokeHarness(): Promise<SmokeHarnessModule> {
  const url = new URL('../test/electron-smoke.js', import.meta.url).href;
  const loaded: unknown = await import(url);
  if (!isSmokeHarnessModule(loaded)) {
    throw new Error('Smoke test harness module is invalid.');
  }
  return loaded;
}

export async function loadPrivateProvidersHarness(): Promise<PrivateProvidersHarnessModule> {
  const url = new URL('../test/private-providers.js', import.meta.url).href;
  const loaded: unknown = await import(url);
  if (!isPrivateProvidersHarnessModule(loaded)) {
    throw new Error('Private provider test harness module is invalid.');
  }
  return loaded;
}
