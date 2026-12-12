import { answerTags, sourceURL, type AnswerFormatNode } from '../shared/answer-format.ts';
import { continuationLabel, draftLimit, savedContext } from '../shared/continuation.ts';
import { CLAUDE_ID, type ConversationId } from '../shared/ids.ts';
import { type JustChatInvoke } from '../shared/ipc.ts';
import {
  type ChatMessage,
  type ComposerControl,
  type ComposerControlKind,
  type ComposerControlOption,
  type CurrentSessionState,
  type PanelMode,
} from '../shared/models.ts';
import { type ProviderConfig } from '../shared/providers.ts';

function isSeparatePanel(mode: PanelMode): boolean {
  return mode === 'recovery' || mode === 'result' || mode === 'file' || mode === 'original';
}

function replyIssue(chat: CurrentSessionState): string {
  if (chat.crashed) return 'The provider page stopped. Reload it to continue.';
  switch (chat.replyStatus) {
    case 'stopped':
      return 'Reply stopped.';
    case 'empty':
      return 'No reply arrived.';
    case 'unconfirmed':
      return chat.count === chat.baselineCount
        ? 'Your message may not have arrived. You can edit it before sending again.'
        : 'Your message may not have arrived. Check the chat before sending again.';
    case 'interrupted':
      if (chat.generating)
        return chat.stopKey
          ? 'Reply interrupted. You can wait or stop the reply.'
          : 'Reply interrupted. You can wait or reload the provider.';
      return chat.count === chat.baselineCount
        ? 'Reply interrupted. You can edit your message and send it again.'
        : 'Reply interrupted. Check the chat before sending again.';
    case '':
    case 'complete':
      return '';
  }
}

function createEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

const copyIconSVG =
  '<svg class="chat-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const checkIconSVG =
  '<svg class="chat-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>';
const chevronIconSVG =
  '<svg class="chat-icon composer-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg>';
const effortIconSVG =
  '<svg class="chat-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h8m4 0h4M4 17h3m4 0h9"/><circle cx="14" cy="7" r="2"/><circle cx="9" cy="17" r="2"/></svg>';

const copyButtonTimers = new WeakMap<HTMLButtonElement, ReturnType<typeof setTimeout>>();

function copyButton(
  label: string,
  value: string | ((button: HTMLButtonElement) => string),
): HTMLButtonElement {
  const button = createEl('button', 'chat-link chat-copy');
  button.type = 'button';
  button.innerHTML = `${copyIconSVG}<span></span>`;
  const span = button.querySelector('span');
  if (span) span.textContent = label;
  button.onclick = () => {
    void (async () => {
      const labelSpan = button.querySelector('span');
      try {
        await navigator.clipboard.writeText(typeof value === 'function' ? value(button) : value);
        if (button.firstElementChild) button.firstElementChild.outerHTML = checkIconSVG;
        if (labelSpan) labelSpan.textContent = 'Copied';
      } catch {
        if (labelSpan) labelSpan.textContent = 'Select text to copy';
      }
      clearTimeout(copyButtonTimers.get(button));
      copyButtonTimers.set(
        button,
        setTimeout(() => {
          if (button.firstElementChild) button.firstElementChild.outerHTML = copyIconSVG;
          if (labelSpan) labelSpan.textContent = label;
        }, 1400),
      );
    })();
  };
  return button;
}

export function answerBody(message: ChatMessage, invoke: JustChatInvoke): HTMLDivElement {
  const format = message.role === 'assistant' ? message.format : undefined;
  const root = createEl('div', format ? 'answer-body' : 'transcript-text');
  if (!format) {
    root.textContent = message.content;
    return root;
  }
  const sources = new Map<string, HTMLAnchorElement>();
  function append(parent: Element, item: AnswerFormatNode, math = false): void {
    if (typeof item === 'string') {
      parent.append(item);
      return;
    }
    if (!answerTags.has(item.tag)) return;
    const inMath = math || item.tag === 'math';
    const node = inMath
      ? document.createElementNS('http://www.w3.org/1998/Math/MathML', item.tag)
      : document.createElement(item.tag);
    for (const child of item.children) append(node, child, inMath);
    if (typeof item.start === 'number' && Number.isInteger(item.start)) {
      node.setAttribute('start', String(item.start));
    }
    if (typeof item.colspan === 'number' && Number.isInteger(item.colspan)) {
      node.setAttribute('colspan', String(item.colspan));
    }
    if (typeof item.rowspan === 'number' && Number.isInteger(item.rowspan)) {
      node.setAttribute('rowspan', String(item.rowspan));
    }
    if (node instanceof HTMLAnchorElement) {
      const validHref = sourceURL(item.href);
      if (validHref) {
        node.href = validHref;
        if (item.citation) {
          node.className = 'chat-citation';
          sources.set(validHref, node);
        }
        node.onclick = event => {
          event.preventDefault();
          void invoke('source', { url: validHref }).catch(() => undefined);
        };
      }
    }
    if (item.tag === 'pre') {
      const wrap = createEl('div', 'chat-code');
      const codeChild = item.children.find(
        child => typeof child !== 'string' && child.tag === 'code',
      );
      const language =
        codeChild && typeof codeChild !== 'string' && codeChild.language
          ? codeChild.language
          : 'Code';
      const head = createEl('div', 'chat-code-head', language);
      head.append(
        copyButton(
          'Copy code',
          button => button.closest('.chat-code')?.querySelector('pre')?.textContent ?? '',
        ),
      );
      wrap.append(head, node);
      parent.append(wrap);
    } else if (item.tag === 'table') {
      const wrap = createEl('div', 'chat-table');
      wrap.append(node);
      parent.append(wrap);
    } else {
      parent.append(node);
    }
  }
  format.forEach(item => {
    append(root, item);
  });
  if (sources.size) {
    const details = createEl('details', 'chat-sources');
    details.append(
      createEl('summary', '', sources.size === 1 ? '1 source' : `${String(sources.size)} sources`),
    );
    const list = createEl('ul');
    for (const [href, citation] of sources) {
      const link = createEl('a', '', `${citation.textContent.trim()} · ${new URL(href).hostname}`);
      link.href = href;
      link.onclick = citation.onclick;
      const row = createEl('li');
      row.append(link);
      list.append(row);
    }
    details.append(list);
    root.append(details);
  }
  return root;
}

// Keep the streamed paragraph, selection and disclosure controls in place.
function patchBody(current: ChildNode, next: ChildNode): void {
  if (current.isEqualNode(next)) return;
  if (current.nodeType !== next.nodeType || current.nodeName !== next.nodeName) {
    current.replaceWith(next);
    return;
  }
  if (current instanceof Text && next instanceof Text) {
    if (current.data !== next.data) current.data = next.data;
    return;
  }
  if (!(current instanceof Element) || !(next instanceof Element)) {
    current.replaceWith(next);
    return;
  }
  for (const name of current.getAttributeNames()) {
    if (!next.hasAttribute(name) && !(current.localName === 'details' && name === 'open')) {
      current.removeAttribute(name);
    }
  }
  for (const attr of next.attributes) {
    if (current.getAttribute(attr.name) !== attr.value) {
      current.setAttribute(attr.name, attr.value);
    }
  }
  if (current.localName === 'button') {
    current.replaceWith(next);
    return;
  }
  if (current instanceof HTMLElement && next instanceof HTMLElement) {
    current.onclick = next.onclick;
  }
  const children = [...next.childNodes];
  children.forEach((child, index) => {
    const existing = current.childNodes[index];
    if (existing) patchBody(existing, child);
    else current.append(child);
  });
  while (current.childNodes.length > children.length) current.lastChild?.remove();
}

export function continuationDivider(
  messages: readonly ChatMessage[],
  index: number,
  count: number,
): HTMLElement {
  const label = continuationLabel(count);
  if (!count || count > index) return createEl('p', 'chat-boundary', label);
  const divider = createEl('details', 'chat-boundary');
  const preview = createEl('pre', 'saved-preview');
  preview.tabIndex = 0;
  divider.append(createEl('summary', '', label), preview);
  divider.ontoggle = () => {
    preview.textContent = divider.open ? savedContext(messages.slice(0, index), count) : '';
  };
  return divider;
}

export function chatPage(): string {
  return `<section class="unified-chat">
    <div class="chat-scroll"><div class="chat-thread"></div>
    <section class="live-panel" hidden><header><strong id="panel-title"></strong><button type="button" id="close-panel" class="shell-tool"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5m5-5-5 5 5 5"/></svg>Back to conversation</button></header><div id="live-region"></div></section></div>
    <div class="reply-progress">
    <div class="typing-row" hidden><span class="typing-mark" aria-hidden="true">
      <svg class="typing-orb" viewBox="0 0 80 64"><circle cx="40" cy="27" r="18"/></svg>
      <svg viewBox="0 0 80 64"><ellipse cx="40" cy="36" rx="33" ry="6"/><path d="M16 46q24 8 48 0M24 54q16 4 32 0"/></svg></span>
      <span class="reply-label"></span>
      <time class="reply-timer"></time>
    </div>
    <button type="button" class="chat-link" id="stop-reply" hidden>Stop</button>
    </div>
    <span class="chat-sr" id="reply-state" role="status"></span>
    <div class="chat-bottom"><p id="chat-status" role="status"></p><button type="button" class="chat-link" id="edit-missing" hidden>Edit message</button><button type="button" class="chat-link" id="recover-chat" hidden>Open provider setup</button>
    <div class="saved-context" hidden>
      <label>Include saved messages <select id="context-count" aria-describedby="context-note"></select></label>
      <span id="context-note"></span>
      <details hidden><summary>Review text added before your message</summary><pre class="saved-preview" tabindex="0"></pre></details>
    </div>
    <p id="draft-limit" role="status"></p>
    <div class="composer-menu" role="menu" hidden></div>
    <form class="chat-composer"><textarea id="chat-draft" rows="2" aria-label="Message" aria-describedby="chat-status draft-limit"></textarea><div class="composer-bar"><button class="send-chat" type="submit" aria-label="Send message" title="Send message">↑</button><div class="composer-controls" hidden></div></div></form></div>
    </section>`;
}

interface ActivityEntry {
  readonly promptIndex: number;
  readonly row: HTMLDetailsElement;
  readonly label: HTMLSpanElement;
  readonly tasks: HTMLUListElement;
}

interface OpenControlMenu {
  readonly kind: ComposerControlKind;
  button: HTMLButtonElement;
  readonly seq: number;
}

interface SlotRebindState {
  rebindTimer: ReturnType<typeof setTimeout> | null;
  expiredLayout: boolean;
}

export interface ChatController {
  update(chatState: CurrentSessionState, currentProvider: ProviderConfig): void;
  hide(): void;
}

interface ChatProblem {
  badge: string;
  message: string;
  action: 'reload' | 'original' | 'recovery' | null;
}

// The last request can fail while the current page is still ready for a retry.
function providerReady(chat: CurrentSessionState): boolean {
  return (
    chat.verified && !chat.loading && (!chat.providerIssue || chat.providerIssue === 'connection')
  );
}

function chatProblem(chat: CurrentSessionState, name: string): ChatProblem | null {
  if (chat.overlay) {
    return {
      badge: chat.evidence,
      message:
        chat.overlay === 'file-viewer'
          ? 'Open Original view and close the file viewer to keep chatting.'
          : 'Open Original view and choose Cancel or Download to keep chatting.',
      action: 'original',
    };
  }
  switch (chat.providerIssue) {
    case 'load':
      return {
        badge: 'Couldn’t load',
        message: `Couldn’t load ${name}. Check your connection, then reload.`,
        action: 'reload',
      };
    case 'connection':
      return {
        badge: 'Request failed',
        message:
          chat.count > 0
            ? `Couldn’t reach ${name}. Check your connection and try again. Reloading may open a new chat.`
            : `Couldn’t reach ${name}. Check your connection and try again.`,
        action: 'reload',
      };
    case 'offline':
      return {
        badge: 'Offline',
        message: 'You’re offline. Reconnect to keep chatting.',
        action: null,
      };
    case 'sign-in':
      return { badge: 'Sign in', message: `Sign in to ${name} to continue.`, action: 'recovery' };
    case 'consent':
      return {
        badge: 'Review choices',
        message: `Review the terms or privacy choices on ${name} to continue.`,
        action: 'recovery',
      };
    case '':
      return null;
  }
}

// Drafts belong to the active provider session, including trips to Settings or History.
export function createChat(
  invoke: JustChatInvoke,
  showSessionStatus: (
    chat: CurrentSessionState,
    provider: ProviderConfig,
    busy: boolean,
    problem: ChatProblem | null,
  ) => void,
): ChatController {
  let draft = '';
  let contextCount = 0;
  let preview = '';
  let currentId: ConversationId | null = null;
  let sessionId = '';
  let pending = false;
  let chat: CurrentSessionState | null = null;
  let provider: ProviderConfig | null = null;
  let mounted: HTMLElement | null = null;
  let rendered: (string | null)[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastTurn = '';
  let recoveryText = '';
  let wasGenerating = false;
  let waitingAt = 0;
  let recheckUntil = 0;
  let displayedControls: ComposerControl[] = [];
  let composerMissingAt = 0;
  let visible = false;
  let restored = '';
  let failedText = '';
  let editedMissing = '';
  let writing = false;
  let echo: ChatMessage | null = null;
  let echoIndex = 0;
  const activities = new Map<number, ActivityEntry>();
  let activeActivity: ActivityEntry | undefined;
  let replyClock: ReturnType<typeof setInterval> | undefined;
  let startedAt = 0;
  let openMenu: OpenControlMenu | null = null;
  let controlBusy = false;
  let menuSeq = 0;
  let controlsSig = '';
  let pendingControlFocus: ComposerControlKind | '' = '';
  let wasSeparate = false;
  let savedScroll: { readonly top: number; readonly atBottom: boolean } | null = null;
  const optionsCache = new Map<ComposerControlKind, ComposerControlOption[]>();
  const slotRebind = new WeakMap<HTMLElement, SlotRebindState>();

  function getSlotRebind(slot: HTMLElement): SlotRebindState {
    let state = slotRebind.get(slot);
    if (!state) {
      state = { rebindTimer: null, expiredLayout: false };
      slotRebind.set(slot, state);
    }
    return state;
  }

  function stopReplyClock(): void {
    clearInterval(replyClock);
    replyClock = undefined;
  }

  function updateReplyClock(clock: Element | null, busy: boolean): void {
    if (!clock) return;
    if (!busy) {
      stopReplyClock();
      if (clock.textContent) clock.textContent = '';
    } else if (replyClock === undefined) {
      startedAt ||= performance.now();
      const tick = (): void => {
        const seconds = Math.floor((performance.now() - startedAt) / 1000);
        clock.textContent = `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`;
      };
      tick();
      replyClock = setInterval(tick, 1000);
    }
  }

  function stopActivity(keep: boolean): void {
    if (!activeActivity) return;
    const { promptIndex, row, label, tasks } = activeActivity;
    if (keep && chat?.replyStatus && (provider?.id === CLAUDE_ID || tasks.children.length > 0)) {
      label.textContent =
        chat.replyStatus === 'stopped'
          ? 'Reply stopped'
          : chat.replyStatus === 'complete'
            ? 'Reply complete'
            : 'Reply interrupted';
      label.removeAttribute('title');
      row.classList.remove('active');
    } else {
      row.remove();
      activities.delete(promptIndex);
    }
    activeActivity = undefined;
  }

  function updateActivity(
    thread: Element,
    turns: HTMLElement[],
    displayed: readonly ChatMessage[],
    busy: boolean,
  ): HTMLDetailsElement | null {
    if (!chat || !provider) return null;
    const promptIndex = displayed.findLastIndex(message => message.role === 'user');
    // Wait for this question before placing activity. The previous turn may
    // be in History or have a stopped reply that should keep its own status.
    if (
      (chat.baselineCount && promptIndex < chat.baselineCount) ||
      ((pending || chat.sending) && promptIndex < echoIndex)
    ) {
      stopActivity(false);
      return null;
    }
    if (activeActivity && (activeActivity.promptIndex !== promptIndex || !busy)) {
      stopActivity(displayed[activeActivity.promptIndex + 1]?.role === 'assistant');
    }
    // A provider can report an interruption after the activity row has closed.
    const latest = activities.get(promptIndex);
    if (latest && chat.replyStatus === 'interrupted')
      latest.label.textContent = 'Reply interrupted';
    const wantsRow =
      provider.id === CLAUDE_ID ? promptIndex >= 0 || chat.generating : Boolean(chat.activity);
    if (busy && !activeActivity && wantsRow) {
      activeActivity = activities.get(promptIndex);
      if (activeActivity) {
        const { label, tasks } = activeActivity;
        label.textContent = tasks.lastElementChild?.textContent ?? '';
      } else {
        const row = createEl('details', 'reply-activity');
        const summary = createEl('summary');
        const label = createEl('span', 'current-task');
        const indicator = createEl('span', 'activity-indicator');
        indicator.setAttribute('aria-hidden', 'true');
        const chevron = createEl('i');
        indicator.append(chevron);
        const tasks = createEl('ul');
        summary.setAttribute('aria-disabled', 'true');
        summary.tabIndex = -1;
        summary.onclick = event => {
          if (!tasks.children.length) event.preventDefault();
        };
        summary.append(label, indicator);
        row.append(summary, tasks);
        activeActivity = { promptIndex, row, label, tasks };
        activities.set(promptIndex, activeActivity);
      }
      activeActivity.row.classList.add('active');
    }
    if (activeActivity && chat.activity) {
      const { label, tasks } = activeActivity;
      if (label.textContent !== chat.activity) {
        label.textContent = label.title = chat.activity;
        tasks.append(createEl('li', '', chat.activity));
        if (tasks.children.length > 8) tasks.firstElementChild?.remove();
        tasks.previousElementSibling?.removeAttribute('aria-disabled');
        tasks.previousElementSibling?.removeAttribute('tabindex');
      }
    }
    for (const [index, { row }] of activities) {
      const next = turns[index + 1] ?? null;
      if (row.parentElement !== thread || row.nextElementSibling !== next) {
        thread.insertBefore(row, next);
      }
    }
    return activeActivity?.row ?? null;
  }

  function restore(text: string): void {
    draft = text;
    if (mounted?.isConnected) {
      const input = mounted.querySelector('textarea');
      if (input) {
        input.value = draft;
        input.focus();
      }
      syncSend();
    }
  }

  async function panel(mode: '' | 'result' | 'recovery' | 'original', key?: string): Promise<void> {
    if (!currentId) return;
    closeControlMenu();
    try {
      await invoke(
        'panel',
        key !== undefined ? { id: currentId, mode, key } : { id: currentId, mode },
      );
      if (mode === 'original') {
        const view = document.querySelector('webview[data-mounted="original"]');
        if (view instanceof HTMLElement) view.focus();
      } else if (mode) {
        const closeBtn = mounted?.querySelector('#close-panel');
        if (closeBtn instanceof HTMLElement) closeBtn.focus();
      } else {
        mounted?.querySelector('textarea')?.focus();
      }
    } catch {
      // handled by invoke toast
    }
  }

  function closeControlMenu(restoreFocus = false): void {
    if (!openMenu) return;
    const trigger = openMenu.button;
    openMenu = null;
    const menu = mounted?.querySelector('.composer-menu');
    if (menu instanceof HTMLElement) {
      menu.hidden = true;
      menu.replaceChildren();
    }
    if (trigger.isConnected) {
      trigger.setAttribute('aria-expanded', 'false');
      if (restoreFocus) trigger.focus();
    }
  }

  function positionControlMenu(menu: HTMLElement, button: HTMLButtonElement): void {
    const bottom = mounted?.querySelector('.chat-bottom');
    if (!bottom || !button.isConnected) return;
    const bRect = bottom.getBoundingClientRect();
    const tRect = button.getBoundingClientRect();
    const maxLeft = Math.max(0, bRect.width - 260);
    const left = Math.min(maxLeft, Math.max(0, tRect.left - bRect.left));
    menu.style.left = `${String(left)}px`;
    menu.style.bottom = `${String(Math.max(48, Math.round(bRect.bottom - tRect.top + 8)))}px`;
  }

  function paintMenuOptions(
    menu: HTMLElement,
    kind: ComposerControlKind,
    options: readonly ComposerControlOption[],
    loading = false,
  ): void {
    const active = document.activeElement;
    const activeEl =
      active instanceof Element && menu.contains(active)
        ? active.closest('.composer-option')
        : null;
    const focusedLabel =
      activeEl instanceof HTMLElement ? (activeEl.dataset['optionLabel'] ?? '') : '';
    menu.replaceChildren();
    if (loading && !options.length) {
      menu.append(createEl('div', 'composer-menu-empty', 'Loading options…'));
      return;
    }
    if (!options.length) {
      menu.append(createEl('div', 'composer-menu-empty', 'No other options available'));
      return;
    }
    let restoreTarget: HTMLButtonElement | null = null;
    for (const option of options) {
      const btn = createEl('button', 'composer-option');
      btn.type = 'button';
      btn.dataset['optionLabel'] = option.label;
      btn.setAttribute('role', 'menuitemradio');
      btn.setAttribute('aria-checked', String(option.selected));
      btn.disabled = option.disabled;
      const copy = createEl('span', 'composer-option-copy');
      copy.append(createEl('span', 'composer-option-label', option.label));
      if (option.description)
        copy.append(createEl('span', 'composer-option-desc', option.description));
      btn.append(copy);
      if (option.selected) {
        const check = createEl('span', 'composer-option-check');
        check.setAttribute('aria-hidden', 'true');
        check.innerHTML = checkIconSVG;
        btn.append(check);
      }
      btn.onclick = () => {
        void chooseControl(kind, option.label, true);
      };
      if (focusedLabel && option.label === focusedLabel && !btn.disabled) restoreTarget = btn;
      menu.append(btn);
    }
    if (focusedLabel) {
      const fallback = menu.querySelector('.composer-option:not(:disabled)');
      if (restoreTarget) restoreTarget.focus();
      else if (fallback instanceof HTMLElement) fallback.focus();
    }
  }

  async function chooseControl(
    kind: ComposerControlKind,
    label: string,
    restoreTriggerFocus = false,
  ): Promise<void> {
    const id = currentId;
    const session = sessionId;
    if (!id) return;
    if (restoreTriggerFocus) pendingControlFocus = kind;
    closeControlMenu();
    controlBusy = true;
    controlsSig = '';
    if (mounted && chat && provider) {
      renderControls(mounted, isSeparatePanel(chat.panel));
    }
    try {
      await invoke('control-select', { id, kind, label });
      if (session === sessionId) optionsCache.clear();
    } catch {
      // handled by invoke toast
    } finally {
      if (session === sessionId) {
        controlBusy = false;
        controlsSig = '';
        if (chat && provider) update(chat, provider);
        if (pendingControlFocus === kind) {
          pendingControlFocus = '';
          const trigger = mounted?.querySelector(
            `.composer-pill[data-control-kind="${kind}"]:not(:disabled)`,
          );
          if (trigger instanceof HTMLElement) trigger.focus();
        }
      }
    }
  }

  async function toggleControlMenu(
    kind: ComposerControlKind,
    button: HTMLButtonElement,
  ): Promise<void> {
    if (openMenu?.kind === kind) {
      closeControlMenu();
      return;
    }
    closeControlMenu();
    const menu = mounted?.querySelector('.composer-menu');
    const id = currentId;
    if (!(menu instanceof HTMLElement) || !id) return;
    const seq = ++menuSeq;
    const session = sessionId;
    openMenu = { kind, button, seq };
    button.setAttribute('aria-expanded', 'true');
    menu.setAttribute('aria-label', kind === 'model' ? 'Choose model' : 'Choose thinking effort');
    const cached = optionsCache.get(kind) ?? [];
    paintMenuOptions(menu, kind, cached, true);
    menu.hidden = false;
    positionControlMenu(menu, button);
    const currentMenu = (): OpenControlMenu | null => openMenu;
    try {
      const result = await invoke('control-options', { id, kind });
      if (session !== sessionId || currentMenu()?.seq !== seq) return;
      const options = result.options;
      optionsCache.set(kind, options);
      paintMenuOptions(menu, kind, options, false);
      positionControlMenu(menu, button);
    } catch {
      if (session === sessionId && currentMenu()?.seq === seq) closeControlMenu();
    }
  }

  function renderControls(root: Element, separate: boolean): void {
    const host = root.querySelector('.composer-controls');
    if (!(host instanceof HTMLElement) || !chat) return;
    // Keep the labels in place only while the whole row is locked for this reply.
    // A cached control is never passed back to the provider.
    if (!writing || chat.controls.some(item => item.kind === 'model')) {
      displayedControls = chat.controls;
    }
    const list = separate ? [] : displayedControls;
    const locked =
      pending ||
      writing ||
      chat.sending ||
      chat.generating ||
      !providerReady(chat) ||
      controlBusy ||
      separate;
    if (locked || !list.some(item => item.kind === openMenu?.kind)) closeControlMenu();
    const sig = JSON.stringify([list, locked, openMenu?.kind ?? '', controlBusy]);
    if (sig === controlsSig) return;
    controlsSig = sig;
    host.hidden = !list.length;
    host.replaceChildren();
    for (const control of list) {
      const btn = createEl('button', 'composer-pill');
      btn.type = 'button';
      btn.dataset['controlKind'] = control.kind;
      btn.disabled = locked || control.disabled;
      const labelPrefix = control.kind === 'model' ? 'Model' : 'Thinking';
      btn.setAttribute('aria-label', `${labelPrefix}: ${control.label}`);
      btn.title = `${labelPrefix}: ${control.label}`;
      if (control.kind === 'effort') {
        const ico = createEl('span', 'composer-pill-icon');
        ico.setAttribute('aria-hidden', 'true');
        ico.innerHTML = effortIconSVG;
        btn.append(ico);
      }
      btn.append(createEl('span', 'composer-pill-label', control.label));
      if (control.controlType === 'toggle') {
        btn.setAttribute('aria-pressed', String(control.active));
        btn.onclick = () => {
          void chooseControl(control.kind, control.label);
        };
      } else {
        btn.setAttribute('aria-haspopup', 'menu');
        const isOpen = openMenu?.kind === control.kind;
        btn.setAttribute('aria-expanded', String(isOpen));
        if (isOpen && openMenu) openMenu.button = btn;
        const chev = createEl('span', 'composer-pill-icon');
        chev.setAttribute('aria-hidden', 'true');
        chev.innerHTML = chevronIconSVG;
        btn.append(chev);
        btn.onclick = () => {
          void toggleControlMenu(control.kind, btn);
        };
      }
      host.append(btn);
    }
  }

  function update(chatState: CurrentSessionState, currentProvider: ProviderConfig): void {
    if (!visible) return;
    chat = chatState;
    provider = currentProvider;
    const root = document.querySelector('.unified-chat');
    if (!(root instanceof HTMLElement)) return;
    const input = root.querySelector('textarea');
    const form = root.querySelector('form');
    const scroll = root.querySelector('.chat-scroll');
    const thread = root.querySelector('.chat-thread');
    if (
      !(input instanceof HTMLTextAreaElement) ||
      !(form instanceof HTMLFormElement) ||
      !(scroll instanceof HTMLElement) ||
      !(thread instanceof HTMLElement)
    ) {
      return;
    }

    // A late restore can reconnect this composer to its saved record while the user types.
    currentId = chat.id;
    if (sessionId !== chat.sessionId) {
      thread.replaceChildren();
      rendered = [];
      scroll.scrollTop = 0;
      sessionId = chat.sessionId;
      if (!recoveryText || recoveryText !== chat.missingMessage) {
        draft = '';
        editedMissing = '';
      }
      pending = false;
      contextCount = 0;
      preview = '';
      lastTurn = '';
      wasGenerating = false;
      waitingAt = 0;
      recheckUntil = 0;
      displayedControls = [];
      composerMissingAt = 0;
      echo = null;
      echoIndex = 0;
      restored = '';
      failedText = '';
      closeControlMenu();
      optionsCache.clear();
      controlBusy = false;
      controlsSig = '';
      pendingControlFocus = '';
      wasSeparate = false;
      savedScroll = null;
      stopReplyClock();
      startedAt = 0;
      stopActivity(false);
      activities.clear();
    }

    if (root !== mounted) {
      stopReplyClock();
      mounted = root;
      rendered = [];
      controlsSig = '';
      document.addEventListener('pointerdown', event => {
        if (!openMenu || !mounted?.isConnected) return;
        const target = event.target;
        if (
          target instanceof Node &&
          (mounted.querySelector('.composer-menu')?.contains(target) ||
            (target instanceof Element && target.closest('.composer-pill')))
        ) {
          return;
        }
        closeControlMenu();
      });
      document.addEventListener('keydown', event => {
        if (!openMenu || !mounted?.isConnected) return;
        const menu = mounted.querySelector('.composer-menu');
        if (event.key === 'Escape') {
          event.preventDefault();
          closeControlMenu(true);
          return;
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          if (
            !menu?.contains(document.activeElement) &&
            document.activeElement !== openMenu.button
          ) {
            return;
          }
          const items = [
            ...(menu?.querySelectorAll('.composer-option:not(:disabled)') ?? []),
          ].filter((el): el is HTMLElement => el instanceof HTMLElement);
          if (!items.length) return;
          event.preventDefault();
          const active = document.activeElement;
          const idx = active instanceof HTMLElement ? items.indexOf(active) : -1;
          const nextIdx =
            idx < 0
              ? event.key === 'ArrowDown'
                ? 0
                : items.length - 1
              : (idx + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
          items[nextIdx]?.focus();
        }
      });
      input.oninput = () => {
        draft = input.value;
        restored = '';
        syncSend();
      };
      input.onkeydown = event => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          form.requestSubmit();
        }
      };
      form.onsubmit = event => {
        event.preventDefault();
        const submitBtn = form.querySelector('button');
        if (
          !chat ||
          !provider ||
          !currentId ||
          (submitBtn instanceof HTMLButtonElement && submitBtn.disabled)
        ) {
          return;
        }
        closeControlMenu();
        const sent = draft;
        const id = currentId;
        const session = sessionId;
        const included = contextCount;
        echoIndex = chat.messages.length;
        echo = !(chat.missingMessage === sent && chat.messages.at(-1)?.content === sent)
          ? { role: 'user', content: sent }
          : null;
        pending = true;
        input.value = '';
        draft = '';
        editedMissing = '';
        restored = '';
        failedText = '';
        input.focus({ preventScroll: true });
        update(chat, provider);
        void (async () => {
          try {
            await window.justChat.invoke('send', {
              id,
              text: sent,
              ...(included ? { context: { sessionId: session, count: included } } : {}),
            });
          } catch (error: unknown) {
            if (session === sessionId) {
              echo = null;
              if (draft) {
                failedText = sent;
                contextCount = 0;
                preview = '';
              } else restore(sent);
              const msg = error instanceof Error ? error.message : String(error);
              restored = msg.replace(/^Error invoking remote method '[^']+': Error: /, '');
            }
          } finally {
            if (session === sessionId) {
              pending = false;
              const activeChat = chat;
              const activeProvider = provider;
              update(activeChat, activeProvider);
            }
          }
        })();
      };
      const editMissingBtn = root.querySelector('#edit-missing');
      if (editMissingBtn instanceof HTMLButtonElement) {
        editMissingBtn.onclick = event => {
          void (async () => {
            if (!chat || !provider) return;
            const value = failedText || recoveryText;
            if (!value) return;
            if (draft) {
              const target = event.target;
              try {
                await navigator.clipboard.writeText(value);
                if (target instanceof HTMLElement) target.textContent = 'Copied';
              } catch {
                if (target instanceof HTMLElement) target.textContent = 'Copy failed. Try again';
              }
            } else {
              editedMissing = recoveryText;
              failedText = '';
              restore(value);
              update(chat, provider);
            }
          })();
        };
      }
      const stopBtn = root.querySelector('#stop-reply');
      if (stopBtn instanceof HTMLButtonElement) {
        stopBtn.onclick = () => {
          if (!chat?.stopKey) return;
          stopBtn.disabled = true;
          void invoke('stop', { id: chat.id, key: chat.stopKey })
            .catch(() => undefined)
            .finally(() => {
              stopBtn.disabled = false;
            });
        };
      }
      const closePanelBtn = root.querySelector('#close-panel');
      if (closePanelBtn instanceof HTMLButtonElement) {
        closePanelBtn.onclick = () => {
          void panel('');
        };
      }
    }

    const previousCount = rendered.length;
    const atBottom = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 2;
    let newestPrompt: HTMLElement | undefined;
    let contentChanged = false;
    const didContentChange = (): boolean => contentChanged;
    const turns = [...thread.querySelectorAll<HTMLElement>('.chat-turn')];
    let saved = thread.querySelector('.saved-copy');
    if (chat.baselineCount && !saved) {
      saved = createEl('details', 'saved-copy');
      saved.append(
        createEl(
          'summary',
          '',
          `Saved on this device · ${String(chat.baselineCount)} ${chat.baselineCount === 1 ? 'message' : 'messages'}`,
        ),
      );
      thread.append(saved, createEl('p', 'chat-boundary', `New chat with ${provider.name}`));
    }
    const first = chat.messages[chat.baselineCount];
    if (
      saved &&
      first?.role === 'user' &&
      first.includedMessages !== undefined &&
      saved.nextElementSibling?.getAttribute('data-included') !== String(first.includedMessages)
    ) {
      const divider = continuationDivider(
        chat.messages,
        chat.baselineCount,
        first.includedMessages,
      );
      divider.dataset['included'] = String(first.includedMessages);
      saved.nextElementSibling?.replaceWith(divider);
    }
    if (chat.messages.length > echoIndex || chat.missingMessage || chat.deliveryIssue) echo = null;
    const displayed = echo ? [...chat.messages, echo] : chat.messages;
    if (!displayed.length) {
      if (!thread.querySelector('.chat-empty')) {
        turns.length = 0;
        const empty = createEl('div', 'chat-empty');
        const mark = createEl('img');
        mark.src = '../../assets/stillpoint.svg';
        mark.alt = '';
        empty.append(mark, createEl('h2', '', `Chat with ${provider.name}`));
        thread.replaceChildren(empty);
        rendered = [];
      }
    } else {
      thread.querySelector('.chat-empty')?.remove();
      const activeChat = chat;
      const activeProvider = provider;
      displayed.forEach((message, i) => {
        const key = activeChat.liveKeys[i];
        const signature = JSON.stringify([message, key]);
        if (rendered[i] === signature) return;
        contentChanged = true;
        const turn = createEl('article', `chat-turn ${message.role}`);
        turn.setAttribute('aria-label', message.role === 'user' ? 'You' : 'Reply');
        const body = answerBody(message, invoke);
        const actions = createEl('div', 'answer-actions');
        const hasLiveResult = message.role === 'assistant' && message.hasLiveResult === true;
        if (hasLiveResult && key) {
          const slot = createEl('div', 'inline-result');
          slot.dataset['key'] = key;
          slot.tabIndex = 0;
          slot.setAttribute('role', 'group');
          slot.setAttribute('aria-label', 'Interactive result');
          slot.onkeydown = event => {
            if (event.target === slot && (event.key === 'Enter' || event.key === ' ')) {
              event.preventDefault();
              slot.dispatchEvent(new Event('activate-result', { bubbles: true }));
            }
          };
          const activate = createEl('button', 'chat-link', 'Show controls');
          activate.onclick = () => {
            slot.dispatchEvent(new Event('activate-result', { bubbles: true }));
          };
          slot.append(body, activate);
          turn.append(slot);
        } else {
          turn.append(body);
          if (hasLiveResult && i < activeChat.baselineCount) {
            actions.append(
              createEl(
                'span',
                'chat-link',
                'Interactive controls are unavailable in this saved reply.',
              ),
            );
          }
        }
        if (key && message.role === 'assistant') {
          const original = createEl('button', 'chat-link', 'View original answer');
          original.classList.toggle('partial-original', hasLiveResult);
          original.onclick = () => {
            void panel('result', key);
          };
          actions.append(original);
        }
        if (message.role === 'assistant') {
          actions.append(copyButton('Copy answer', message.content));
          turn.append(actions);
        }
        const previous = turns[i];
        if (previous?.className === turn.className) {
          const oldSlot = previous.querySelector('.inline-result');
          const newSlot = turn.querySelector('.inline-result');
          const oldBody = previous.querySelector('.answer-body,.transcript-text');
          // The provider may replace the streaming node with a new final node.
          // Keep the displayed card in this turn until that node supplies its layout.
          const oldSlotHtml = oldSlot instanceof HTMLElement ? oldSlot : null;
          const oldSlotState = oldSlotHtml ? getSlotRebind(oldSlotHtml) : null;
          const hasWidget = Boolean(
            activeChat.verified && oldSlotHtml?.querySelector('.widget-content'),
          );
          const awaitingSource =
            hasWidget && !newSlot && message.role === 'assistant' && !oldSlotState?.expiredLayout;
          if (
            oldSlotHtml &&
            oldSlotState &&
            awaitingSource &&
            !oldSlotState.rebindTimer &&
            !activeChat.generating &&
            key &&
            !hasLiveResult
          ) {
            oldSlotState.rebindTimer = setTimeout(() => {
              const latestMsg = chat?.messages[i];
              if (
                oldSlotHtml.isConnected &&
                !(latestMsg?.role === 'assistant' && latestMsg.hasLiveResult)
              ) {
                oldSlotState.expiredLayout = true;
                rendered[i] = null;
                if (chat && provider) update(chat, activeProvider);
              }
            }, 1500);
          } else if (oldSlotState && hasWidget && newSlot) {
            if (oldSlotState.rebindTimer) clearTimeout(oldSlotState.rebindTimer);
            oldSlotState.rebindTimer = null;
          }
          if (
            (!oldSlotHtml && !newSlot) ||
            (oldSlotHtml && newSlot && (hasWidget || oldSlotHtml.dataset['key'] === key)) ||
            awaitingSource
          ) {
            if (newSlot && oldSlotHtml && key && oldSlotHtml.dataset['key'] !== key) {
              oldSlotHtml.dataset['key'] = key;
            }
            if (oldBody) patchBody(oldBody, body);
            const existing = previous.querySelector('.answer-actions');
            if (existing) existing.replaceWith(actions);
          } else {
            previous.replaceChildren(...turn.childNodes);
          }
        } else {
          if (previous) previous.replaceWith(turn);
          else if (saved && i < activeChat.baselineCount) {
            if (message.role === 'user' && message.includedMessages !== undefined) {
              saved.append(continuationDivider(activeChat.messages, i, message.includedMessages));
            }
            saved.append(turn);
          } else thread.append(turn);
          turns[i] = turn;
        }
        if (i >= Math.max(previousCount, activeChat.baselineCount) && message.role === 'user')
          newestPrompt = turns[i];
        rendered[i] = signature;
      });
      for (const turn of turns.splice(displayed.length)) turn.remove();
      rendered.length = displayed.length;
    }

    const separate = isSeparatePanel(chat.panel);
    if (!wasSeparate && separate) {
      savedScroll = {
        top: scroll.scrollTop,
        atBottom: scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 4,
      };
    }
    const chatBottom = root.querySelector('.chat-bottom');
    if (chatBottom instanceof HTMLElement) chatBottom.hidden = separate;
    thread.hidden = separate;
    scroll.classList.toggle('panel-open', separate);
    const livePanel = root.querySelector('.live-panel');
    if (livePanel instanceof HTMLElement) {
      livePanel.hidden = !separate;
      livePanel.dataset['mode'] = chat.panel;
      const panelHeader = livePanel.querySelector('header');
      if (panelHeader instanceof HTMLElement) panelHeader.hidden = chat.panel === 'original';
    }
    const panelTitle = root.querySelector('#panel-title');
    if (panelTitle) {
      panelTitle.textContent =
        chat.panel === 'recovery'
          ? `${provider.name} setup`
          : chat.panel === 'original'
            ? `${provider.name} webpage`
            : chat.fileTitle || 'Original answer';
    }
    const problem = chatProblem(chat, provider.name);
    const emptyEl = thread.querySelector('.chat-empty');
    if (emptyEl instanceof HTMLElement) {
      emptyEl.hidden = Boolean(pending || chat.sending || chat.missingMessage);
    }

    const last = chat.messages.length > chat.baselineCount ? chat.messages.at(-1) : undefined;
    const signature = JSON.stringify([chat.count, last?.content]);
    const now = Date.now();
    // The provider may replace both the privacy indicator and the stop button
    // together. Bridge that gap for display only, even late in a reply.
    if (
      (!chat.verified || (recheckUntil && wasGenerating && !chat.generating)) &&
      !problem &&
      !chat.loading &&
      !chat.deliveryIssue &&
      !chat.missingMessage &&
      (pending || chat.sending || replyClock !== undefined)
    ) {
      recheckUntil ||= now + 2500;
    } else recheckUntil = 0;
    const checkingSend = now < recheckUntil;
    if (signature !== lastTurn) {
      lastTurn = signature;
      waitingAt = last?.role === 'user' ? now : 0;
    }
    if (!checkingSend) wasGenerating = chat.generating;
    const limited = Boolean(chat.usageLimit) && !chat.generating;
    const issue = replyIssue(chat);
    if (limited || issue || problem || chat.loading) waitingAt = 0;
    const waiting = waitingAt > 0;
    const stalled =
      waiting && !chat.generating && !chat.sending && !pending && now >= waitingAt + 90000;
    const busy =
      !issue &&
      !problem &&
      !chat.loading &&
      !chat.deliveryIssue &&
      !chat.missingMessage &&
      !restored &&
      !limited &&
      (checkingSend ||
        (chat.verified && (pending || chat.sending || chat.generating || (waiting && !stalled))));
    showSessionStatus(chat, provider, busy, problem);
    const missingComposerIdle =
      chat.verified && !chat.composerReady && !chat.loading && !busy && !checkingSend;
    if (missingComposerIdle) composerMissingAt ||= now;
    else composerMissingAt = 0;
    const composerLost = Boolean(composerMissingAt && now >= composerMissingAt + 1500);
    const interruptedWhileActive = chat.replyStatus === 'interrupted' && chat.generating;
    const recoverEl = root.querySelector('#recover-chat');
    if (recoverEl instanceof HTMLButtonElement) {
      const action =
        chat.crashed || (!problem && interruptedWhileActive && !chat.stopKey)
          ? 'reload'
          : problem?.action;
      if (action === 'reload') {
        recoverEl.textContent = 'Reload provider';
        recoverEl.dataset['action'] = 'reload';
        recoverEl.onclick = null;
      } else {
        const mode = action ?? 'recovery';
        recoverEl.textContent =
          mode === 'original' ? 'Open Original view' : (problem?.badge ?? 'Open provider setup');
        delete recoverEl.dataset['action'];
        recoverEl.onclick = () => {
          void panel(mode);
        };
      }
      recoverEl.hidden =
        separate ||
        action === null ||
        (!action && (chat.loading || checkingSend || (chat.verified && !composerLost)));
    }
    const typing = !separate && busy;
    if (!busy) startedAt = 0;
    const stopEl = root.querySelector('#stop-reply');
    if (stopEl instanceof HTMLElement)
      stopEl.hidden = separate || !chat.stopKey || (!typing && !interruptedWhileActive);
    const activity = updateActivity(thread, turns, displayed, busy);
    const dots = root.querySelector('.typing-row');
    const announcement = root.querySelector('#reply-state');
    if (dots instanceof HTMLElement) {
      dots.hidden = !typing;
      updateReplyClock(dots.querySelector('.reply-timer'), typing);
    }
    const progress = wasGenerating ? 'Writing a reply' : 'Waiting for a reply';
    const progressLabel = dots?.querySelector('.reply-label');
    if (progressLabel && progressLabel.textContent !== progress)
      progressLabel.textContent = progress;
    const label = typing
      ? progress
      : !separate &&
          !issue &&
          !problem &&
          chat.replyStatus === 'complete' &&
          chat.verified &&
          !chat.deliveryIssue &&
          !chat.missingMessage &&
          !restored &&
          last?.role === 'assistant'
        ? 'Reply complete'
        : '';
    if (announcement && announcement.textContent !== label) announcement.textContent = label;
    writing = typing;
    thread.classList.toggle('writing', writing);
    clearTimeout(timer);
    const deadlines = [
      recheckUntil,
      waiting && !stalled ? waitingAt + 90000 : 0,
      composerMissingAt && !composerLost ? composerMissingAt + 1500 : 0,
    ].filter(d => d > now);
    if (deadlines.length) {
      timer = setTimeout(
        () => {
          if (mounted?.isConnected && chat && provider) update(chat, provider);
        },
        Math.min(...deadlines) - now + 1,
      );
    }
    recoveryText = chat.missingMessage || (stalled && last?.role === 'user' ? last.content : '');
    const missing = Boolean(recoveryText && recoveryText !== editedMissing);
    const editMissingEl = root.querySelector('#edit-missing');
    if (editMissingEl instanceof HTMLElement)
      editMissingEl.hidden = interruptedWhileActive || (!missing && !failedText);
    const statusText =
      (chat.crashed ? issue : problem?.message) ??
      (chat.deliveryIssue ||
        restored ||
        issue ||
        (chat.usageLimit
          ? chat.usageLimit
          : missing && !stalled
            ? 'Your message hasn’t appeared in this chat yet.'
            : chat.loading
              ? 'Opening private chat…'
              : !chat.verified && !checkingSend
                ? 'Open provider setup to check private mode.'
                : composerLost
                  ? 'Just Chat couldn’t find the message box. Open provider setup to check.'
                  : !busy && !chat.composerReady && chat.count === chat.baselineCount
                    ? 'Opening the message box…'
                    : stalled
                      ? 'No reply yet.'
                      : ''));
    const statusEl = root.querySelector('#chat-status');
    if (statusEl instanceof HTMLElement) {
      statusEl.textContent = statusText;
      statusEl.dataset['tone'] =
        chat.usageLimit && (statusText === chat.usageLimit || statusText === chat.deliveryIssue)
          ? 'limit'
          : '';
    }
    input.placeholder = `Message ${provider.name}…`;
    if (input.value !== draft) input.value = draft;
    renderControls(root, separate);
    updateContext(root, chat, currentProvider);
    syncSend();
    let effectiveAtBottom = atBottom;
    if (wasSeparate && !separate && savedScroll && !root.closest('[hidden]')) {
      effectiveAtBottom = savedScroll.atBottom;
      scroll.scrollTop = savedScroll.atBottom ? scroll.scrollHeight : savedScroll.top;
      savedScroll = null;
    }
    wasSeparate = separate;
    if (newestPrompt && !separate && !root.closest('[hidden]')) {
      const distance =
        (activity ?? newestPrompt).getBoundingClientRect().bottom -
        scroll.getBoundingClientRect().bottom;
      if (distance > 0) scroll.scrollTop += distance + 16;
    } else if (
      effectiveAtBottom &&
      !separate &&
      !root.closest('[hidden]') &&
      (provider.id !== CLAUDE_ID ||
        (didContentChange() && !turns.at(-1)?.querySelector('.inline-result'))) &&
      (chat.generating || writing)
    ) {
      scroll.scrollTop = scroll.scrollHeight;
    }
  }

  function updateContext(
    root: HTMLElement,
    session: CurrentSessionState,
    service: ProviderConfig,
  ): void {
    const scope = root.querySelector('.saved-context');
    const select = scope?.querySelector('select');
    const details = scope?.querySelector('details');
    const text = details?.querySelector('pre');
    const note = scope?.querySelector('#context-note');
    if (!(scope instanceof HTMLElement) || !select || !details || !text || !note) return;
    const total = session.baselineCount;
    const retryContinuation = session.retryKind === 'continuation';
    scope.hidden = session.crashed || !total || (session.count > total && !retryContinuation);
    if (scope.hidden) {
      contextCount = 0;
      preview = '';
      text.textContent = '';
      details.open = false;
      return;
    }
    const choiceId = session.sessionId + (retryContinuation ? '/retry' : '');
    if (select.dataset['session'] !== choiceId) {
      select.dataset['session'] = choiceId;
      if (retryContinuation) {
        contextCount = 0;
        preview = '';
      }
      select.replaceChildren(new Option('None', '0'));
      if (total > 1) select.add(new Option('Last message', '1'));
      for (const n of [2, 10, 50, 100]) {
        if (n < total) select.add(new Option(`Last ${String(n)}`, String(n)));
      }
      select.add(new Option(total === 1 ? 'One message' : `All ${String(total)}`, String(total)));
      details.open = false;
      select.onchange = () => {
        contextCount = Number(select.value);
        preview = savedContext(session.messages.slice(0, total), contextCount);
        details.open = contextCount > 0;
        updateContext(root, session, service);
        syncSend();
      };
    }
    select.value = String(contextCount);
    select.disabled = pending || session.sending;
    details.hidden = !contextCount;
    if (text.textContent !== preview) text.textContent = preview;
    note.textContent = contextCount
      ? 'Only text is included. Files, formatting and interactive controls are left out.'
      : `${service.name} starts with an empty chat. Only your new message will be sent.`;
  }

  function syncSend(): void {
    if (!mounted || !chat) return;
    const editMissingEl = mounted.querySelector('#edit-missing');
    if (editMissingEl) editMissingEl.textContent = draft ? 'Copy message' : 'Edit message';
    const replacing =
      chat.retryKind === 'continuation' ||
      (chat.retryKind === 'message' && draft === chat.missingMessage);
    const issue = draftLimit(chat.messages, draft, preview.length, replacing);
    const warning = mounted.querySelector('#draft-limit');
    if (warning && warning.textContent !== issue) warning.textContent = issue;
    const sendBtn = mounted.querySelector('.send-chat');
    if (sendBtn instanceof HTMLButtonElement) {
      sendBtn.disabled =
        pending ||
        writing ||
        chat.sending ||
        chat.generating ||
        !providerReady(chat) ||
        !chat.composerReady ||
        Boolean(issue) ||
        !draft.trim() ||
        isSeparatePanel(chat.panel);
    }
  }

  return {
    update(chatState, currentProvider) {
      visible = true;
      update(chatState, currentProvider);
    },
    hide() {
      visible = false;
      clearTimeout(timer);
      stopReplyClock();
      const stop = mounted?.querySelector('#stop-reply');
      if (stop instanceof HTMLElement) stop.hidden = true;
      const row = mounted?.querySelector('.typing-row');
      if (row instanceof HTMLElement) {
        row.hidden = true;
        updateReplyClock(row.querySelector('.reply-timer'), false);
      }
    },
  };
}
