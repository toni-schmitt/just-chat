import { GEMINI_ID, type ProviderId } from '../shared/ids.ts';
import { type ProviderStatePayload } from '../shared/ipc.ts';
import { type ChatMessage, type ReplyStatus } from '../shared/models.ts';

// The provider reports activity before sending the corresponding transcript.
// Only accepted changes to the current answer can confirm that more text arrived.
export class Reply {
  private outcome: ReplyStatus | 'offline' = '';
  stopKey = '';
  private prompt = '';
  private awaitingPrompt = false;
  private hasAnswer = false;
  private active = false;
  private sawGeneration = false;
  private stopRequested = false;
  private interrupted = false;
  private settling: ReturnType<typeof setTimeout> | undefined;
  private readonly delay: number;
  private readonly changed: (notify: boolean) => void;

  constructor(provider: ProviderId, changed: (notify: boolean) => void) {
    // Providers can drop the busy indicator before a notice or the last lines arrive.
    this.delay = provider === GEMINI_ID ? 2000 : 1800;
    this.changed = changed;
  }

  get status(): ReplyStatus {
    if (this.outcome !== 'offline') return this.outcome;
    // On reconnect the provider may still be writing. Show progress, but keep
    // the interruption if generation ends without another line.
    return !this.interrupted && (this.active || this.settling) ? '' : 'interrupted';
  }

  get writing(): boolean {
    return !this.status && (this.active || this.settling !== undefined);
  }

  // A new send can start generating before its prompt appears. Until then
  // the last archived answer belongs to the previous exchange.
  updateIncomplete(messages: readonly ChatMessage[]): boolean {
    const last = messages.at(-1);
    if (!this.hasAnswer || last?.role !== 'assistant') return false;
    const incomplete = this.status !== 'complete';
    let changed = Boolean(last.incomplete) !== incomplete;
    if (incomplete) last.incomplete = true;
    else delete last.incomplete;
    // Some providers split one answer into several streamed rows.
    for (let i = messages.length - 2; i >= 0; i--) {
      const fragment = messages[i];
      if (fragment?.role !== 'assistant') break;
      if (fragment.incomplete) {
        delete fragment.incomplete;
        changed = true;
      }
    }
    return changed;
  }

  get recovery(): string {
    return this.status && this.status !== 'complete' ? this.prompt : '';
  }

  begin(text: string): () => void {
    const { prompt, status, hasAnswer, awaitingPrompt } = this;
    this.reset(text);
    // A provider can refuse Send before clicking, leaving the same reply open.
    return () => {
      this.reset(prompt, status);
      this.hasAnswer = hasAnswer;
      this.awaitingPrompt = awaitingPrompt;
    };
  }

  reset(prompt = '', status: ReplyStatus = ''): void {
    this.cancel();
    this.prompt = prompt;
    this.awaitingPrompt = Boolean(prompt);
    this.outcome = status;
    this.hasAnswer = false;
    this.active = false;
    this.sawGeneration = false;
    this.stopRequested = false;
    this.interrupted = false;
    this.stopKey = '';
  }

  pageStopped(): void {
    if (!this.status && (this.prompt || this.writing)) {
      this.outcome = this.awaitingPrompt ? 'unconfirmed' : 'interrupted';
    }
    this.active = false;
    this.stopRequested = false;
    this.stopKey = '';
    this.cancel();
  }

  observe(state: ProviderStatePayload): void {
    if (state.stopped) this.stopRequested = true;
    if (state.generating === undefined) return;
    this.stopKey = state.verified ? (state.stopKey ?? '') : '';
    const wasWriting = this.writing;
    this.interrupted = state.interruption !== undefined;
    const wasActive = this.active;
    this.active = state.generating;
    this.sawGeneration ||= this.active;
    if (this.stopRequested && !this.active) {
      this.cancel();
      this.outcome = 'stopped';
      this.stopRequested = false;
    } else if (
      // A page-wide connection problem says nothing about an answer already received.
      (state.interruption === 'reply' && this.status === 'complete') ||
      (this.interrupted &&
        (wasActive || this.settling || (!this.status && (this.active || this.prompt))))
    ) {
      this.cancel();
      this.outcome =
        state.interruption === 'page' &&
        state.pageIssue === 'offline' &&
        this.outcome !== 'interrupted'
          ? 'offline'
          : 'interrupted';
    } else if (this.active && !wasActive && !this.interrupted) {
      this.cancel();
      if (this.outcome !== 'offline') this.outcome = '';
    } else if (
      !this.active &&
      (wasWriting || !this.status) &&
      (wasActive ||
        (state.emptyReply &&
          !this.awaitingPrompt &&
          this.prompt &&
          !this.hasAnswer &&
          !this.settling))
    ) {
      this.settle();
    }
  }

  snapshot(
    previous: readonly ChatMessage[],
    messages: readonly ChatMessage[],
    confirmedPromptIndex?: number,
  ): void {
    const last = messages.at(-1);
    const prior = previous.at(-1);
    if (
      !last ||
      (confirmedPromptIndex === undefined &&
        previous.length === messages.length &&
        prior?.role === last.role &&
        prior.content === last.content)
    )
      return;
    const index = messages.findLastIndex(message => message.role === 'user');
    const prompt = messages[index];
    if (!prompt) return;
    if (index >= previous.length) {
      if (!this.awaitingPrompt) {
        this.cancel();
        this.prompt = prompt.content;
        if (!this.interrupted) this.outcome = '';
      }
      this.awaitingPrompt = false;
      this.hasAnswer = false;
    } else if (this.awaitingPrompt) {
      // Delivery already identified an in-place retry, even if the saved
      // prompt omits its context. A reload can also restore an older answer.
      if (index !== confirmedPromptIndex && prompt.content !== this.prompt) return;
      this.awaitingPrompt = false;
    } else if (this.status === 'complete' && last.role === 'assistant' && last.hasLiveResult) {
      // Interacting with a finished widget can change the text in the same turn.
      return;
    } else if (!this.prompt) {
      this.prompt = prompt.content;
    }
    if (last.role !== 'assistant') return;
    this.hasAnswer = true;
    if (this.interrupted || this.status === 'stopped') return;
    this.outcome = '';
    if (!this.active) this.settle();
  }

  private cancel(): void {
    clearTimeout(this.settling);
    this.settling = undefined;
  }

  private settle(): void {
    this.cancel();
    this.settling = setTimeout(() => {
      this.settling = undefined;
      if (this.outcome === 'offline') {
        this.outcome = 'interrupted';
        this.changed(false);
        return;
      }
      this.outcome = this.hasAnswer ? 'complete' : this.prompt ? 'empty' : '';
      this.changed(this.sawGeneration && this.status === 'complete');
      this.sawGeneration = false;
    }, this.delay);
  }
}
