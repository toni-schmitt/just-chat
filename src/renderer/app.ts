import { setAttribute, setText } from './dom.ts';
import { CLAUDE_ID, parseProviderId, type ConversationId, type ProviderId } from '../shared/ids.ts';
import { type JustChatInvoke, type ShortcutCommand } from '../shared/ipc.ts';
import {
  appearanceModeSchema,
  isSeparatePanel,
  type ConversationRecord,
  type CurrentSessionState,
  type ShellState,
} from '../shared/models.ts';
import { type ProviderConfig } from '../shared/providers.ts';
import { previewError } from '../shared/strings.ts';
import { parseWidgetPayload } from '../shared/widget-constants.ts';
import { answerBody, chatPage, continuationDivider, createChat } from './chat.ts';
import { landscapeControls, setupLandscape } from './landscape.ts';
import { renderHome } from './home.ts';
import { renderOnboarding, renderProviderList, updateAuthStatus } from './onboarding.ts';
import { paintWidget, type WidgetHostElement, type WidgetPacket } from './widget.ts';

const icons: Readonly<Record<string, string>> = {
  unified: '<path d="M6 11a6 6 0 0 1 12 0M2 12q10-2 20 0M3 16q9-2 18 0M7 20q5-1 10 0"/>',
  browser:
    '<rect x="2.5" y="4" width="19" height="16" rx="3"/><path d="M3 9h18M6 6.5h.2M9 6.5h.2"/>',
  history: '<path d="M3 9a9 9 0 1 1 .6 7M3 3v6h6M12 7v5l3 2"/>',
  system: '<rect x="3" y="4" width="18" height="13" rx="2.5"/><path d="M12 17v3m-4 0h8"/>',
  moon: '<path d="M20.8 14.1A9 9 0 0 1 9.9 3.2a9 9 0 1 0 10.9 10.9Z"/>',
  sun: '<path d="M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM12 1v2m0 18v2M1 12h2m18 0h2M4.2 4.2l1.5 1.5m12.6 12.6 1.5 1.5M4.2 19.8l1.5-1.5M18.3 5.7l1.5-1.5"/>',
  picture:
    '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="1.7"/><path d="M5 19l5-5 3 3 4-6 4 5"/>',
  brush:
    '<path d="M10 13c1-3 6-8 9-10 2-1 3 0 2 2-2 3-7 8-10 9M10 13c-6-2-4 5-8 6 6 3 12-1 8-6Z"/>',
  settings:
    '<path d="M4 7h8m4 0h4M4 17h3m4 0h9"/><circle cx="14" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  drive: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 13h18M16 16h1M7 16h3"/>',
  'arrow-up-right': '<path d="M7 17 17 7M7 7h10v10"/>',
  arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
  shield: '<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z"/><path d="m8 12 3 3 5-6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/>',
  ghost: '<path d="M5 21V10a7 7 0 0 1 14 0v11l-3-2-4 2-4-2-3 2Z"/><path d="M9 10v2m6-2v2"/>',
  reload:
    '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.3 6.3A8 8 0 0 1 20 12M4 12a8 8 0 0 0 13.7 5.7"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9H3V7Z"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  edit: '<path d="m15 4 5 5M4 20l5-1L21 7l-5-5L4 14v6Z"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  back: '<path d="M19 12H5m5-5-5 5 5 5"/>',
};

const icon = (name: string): string =>
  `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name] ?? icons['ghost'] ?? ''}</svg>`;

const htmlEntities: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, character => htmlEntities[character] ?? character);

function requireHTMLElement(selector: string, root: ParentNode = document): HTMLElement {
  const el = root.querySelector(selector);
  if (!(el instanceof HTMLElement)) throw new Error(`Missing element: ${selector}`);
  return el;
}

function requireDialog(selector: string): HTMLDialogElement {
  const el = document.querySelector(selector);
  if (!(el instanceof HTMLDialogElement)) throw new Error(`Missing dialog: ${selector}`);
  return el;
}

function requireForm(selector: string): HTMLFormElement {
  const el = document.querySelector(selector);
  if (!(el instanceof HTMLFormElement)) throw new Error(`Missing form: ${selector}`);
  return el;
}

function requireInput(selector: string): HTMLInputElement {
  const el = document.querySelector(selector);
  if (!(el instanceof HTMLInputElement)) throw new Error(`Missing input: ${selector}`);
  return el;
}

function errorText(error: unknown): string {
  const msg = error instanceof Error ? error.message : String(error);
  return msg.replace(/^Error invoking remote method '[^']+': Error: /, '');
}

let state: ShellState | null = null;
let selectedRecord: ConversationRecord | null = null;
let lastScreenKey = '';
let shownNoticeId = 0;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let renameId: ConversationId | null = null;
let busy = false;
let historyOpen = false;
let historyPending = false;
let switchingFrom: string | null = null;
let openingDraft: { provider: ProviderId; text: string; shown: () => void } | null = null;
let interruptedProvider: ProviderId | null = null;
let settingsReturn: 'home' | 'provider' | 'archive' = 'home';

const signInDialog = requireDialog('#claude-link-dialog');
const signInForm = requireForm('#claude-sign-in');
const claudeLinkInput = requireInput('#claude-link');
const claudeLinkError = requireHTMLElement('#claude-link-error');
const renameDialog = requireDialog('#rename-dialog');
const renameForm = requireForm('#rename-form');
const renameInput = requireInput('#rename-input');
const renameError = requireHTMLElement('#rename-error');
const shellNotice = requireHTMLElement('#shell-notice');
const noticeText = requireHTMLElement('#notice-text');
const chatOptions = requireHTMLElement('#chat-options');
const historyToggle = requireHTMLElement('#history-toggle');
const newChatBtn = requireHTMLElement('#new-chat');
const themeButton = requireHTMLElement('[data-action="theme"]');
const dark = matchMedia('(prefers-color-scheme: dark)');
const shellBar = requireHTMLElement('.shell-bar');
const setupTitlebar = requireHTMLElement('.setup-titlebar');
const toolbarTitle = requireHTMLElement('#toolbar-title');
const toolbarActions = requireHTMLElement('.shell-actions');
const viewToggle = requireHTMLElement('#view-toggle');
const unifiedViewBtn = requireHTMLElement(
  '[data-action="view-mode"][data-mode="unified"]',
  viewToggle,
);
const originalViewBtn = requireHTMLElement(
  '[data-action="view-mode"][data-mode="original"]',
  viewToggle,
);
const sessionStatus = requireHTMLElement('#session-status');
const statusLabel = requireHTMLElement('#status-label');
const statusIcon = requireHTMLElement('#status-icon');
const sessionOptionsPanel = requireHTMLElement('#session-options');
const sessionHeading = requireHTMLElement('#session-heading');
const sessionFlower = requireHTMLElement('#session-flower');
const providerInstruction = requireHTMLElement('#provider-instruction');
const providerRetention = requireHTMLElement('#provider-retention');
const saveStatus = requireHTMLElement('#save-status');

function closeSignIn(): void {
  signInDialog.close();
  signInForm.reset();
  claudeLinkError.textContent = '';
}

function providerOf(id: ProviderId): ProviderConfig {
  const found = state?.providers.find(value => value.id === id);
  if (!found) throw new Error(`Unknown provider: ${id}`);
  return found;
}

function toast(message: string, error = false): void {
  if (!message) return;
  noticeText.textContent = message;
  shellNotice.classList.toggle('error', error);
  shellNotice.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(
    () => {
      shellNotice.hidden = true;
    },
    error ? 15000 : 9000,
  );
}

const invoke: JustChatInvoke = async (action, ...args) => {
  try {
    return await window.justChat.invoke(action, ...args);
  } catch (error: unknown) {
    toast(errorText(error), true);
    throw error;
  }
};

function setHistory(open: boolean): void {
  historyPending = open && !historyOpen;
  if (historyPending) historyToggle.setAttribute('aria-busy', 'true');
  else historyToggle.removeAttribute('aria-busy');
  presentLandscape();
  window.justChat.toggleHistory(open, 0);
}

function home(currentState: ShellState): string {
  return renderHome(
    currentState.providers.filter(p => currentState.setup.confirmed.includes(p.id)),
    { escape: escapeHtml, icon },
  );
}

function focusProviders(id?: string): void {
  const rowAction = id
    ? workspace.querySelector(`#settings-providers button[data-provider="${CSS.escape(id)}"]`)
    : null;
  const target = rowAction ?? document.querySelector('#settings-providers-title');
  if (target instanceof HTMLElement) target.focus();
}

function privacy(currentState: ShellState): string {
  return `<div class="settings-layout">
    <div class="reading-preview" aria-hidden="true">
      <div>Plan a slow Sunday by the lake.</div>
      <p>Pack a book and a thermos. Walk along the shore, then find a shady spot for breakfast.</p>
    </div>
    <section class="privacy-page" aria-label="Settings">
    <header><h2>Settings</h2><button class="shell-tool shell-primary" data-action="done">Done</button></header>
    <div class="privacy-card appearance-card"><fieldset aria-describedby="appearance-help">
      <legend>Appearance</legend>
      <div class="appearance-options">${Object.entries({
        system: 'System',
        light: 'Sunrise',
        dark: 'Dusk',
      })
        .map(
          ([mode, label]) =>
            `<label><input type="radio" name="appearance" value="${mode}" ${currentState.appearance === mode ? 'checked' : ''}>${icon(mode === 'light' ? 'sun' : mode === 'dark' ? 'moon' : 'system')}<span>${label}</span></label>`,
        )
        .join('')}</div>
      <p id="appearance-help">Live results and sign-in pages may use the website’s theme.</p>
    </fieldset>${landscapeControls(icon)}</div>
    <section id="settings-providers" aria-labelledby="settings-providers-title">
      <h3 class="settings-group-title" id="settings-providers-title" tabindex="-1">Accounts</h3>
      ${renderProviderList(currentState.providers, currentState.setup.confirmed, { escape: escapeHtml, icon })}
      <p class="accounts-help">Just Chat stores each account’s sign-in separately on this computer.</p>
    </section>
    <h3 class="settings-group-title">Privacy and storage</h3>
    <div class="privacy-details">
      <details><summary>Private chats and what each service keeps</summary>
        <p>Just Chat checks for Incognito or Temporary mode before you send a message.</p>
        <p>Your messages go directly to the service you choose. Just Chat saves your history on this computer and uses no analytics or cloud sync.</p>
        ${currentState.providers
          .map(
            p =>
              `<div class="provider-retention"><strong>${escapeHtml(p.name)}</strong><p>${escapeHtml(p.retention)}</p><button class="text-button" data-action="policy" data-provider="${escapeHtml(p.id)}">How ${escapeHtml(p.name)} handles ${escapeHtml(p.privateName)} chats <span class="chat-sr">(opens in browser)</span><span aria-hidden="true">↗</span></button></div>`,
          )
          .join('')}
      </details>
      <details><summary>Saved chats</summary>
        <p>Just Chat saves chats as unencrypted files on this computer. Anyone with access to the files can read them. Your backups may include copies.</p>
        <p><code>${escapeHtml(currentState.archivePath)}</code></p>
        <button class="text-button" data-action="folder">${icon('folder')}Open saved chats folder</button>
      </details>
      <details><summary>Continue a saved chat</summary>
        <p>Open a saved chat in History and choose <strong>Continue in new chat</strong>. The new chat starts empty. You can include saved messages with your first question and review the text before you send.</p>
        <p>Only message text carries over. Attachments, generated files and work done by tools stay behind. A long chat may be too large to send in one message.</p>
      </details>
    </div>
  </section></div>`;
}

function archivePage(canContinue: boolean): string {
  if (!selectedRecord)
    return '<p class="history-empty">Choose Search History to find a saved chat.</p>';
  const { title, messages, updatedAt } = selectedRecord;
  const p = providerOf(selectedRecord.provider);
  const saved = new Date(updatedAt).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  return `<section class="transcript"><header class="transcript-heading">
    <div class="transcript-provider"><img class="provider-icon" src="../../assets/providers/${escapeHtml(p.id)}.png" alt="" width="18" height="18">${escapeHtml(p.name)}</div>
    <h2>${escapeHtml(title)}</h2>
    <p>Saved locally · ${saved} · ${String(messages.length)} ${messages.length === 1 ? 'message' : 'messages'}</p>
    <div class="panel-controls" role="group" aria-label="Saved chat actions">
      <button class="shell-tool" data-action="rename" aria-haspopup="dialog">${icon('edit')}Rename</button>
      <button class="shell-tool" data-action="export">${icon('download')}Export Markdown</button>
      <button class="shell-tool" data-action="delete" aria-haspopup="dialog">${icon('trash')}Delete saved chat</button>
    </div>
    </header>
    ${canContinue ? `<p class="transcript-note">${icon('lock')}<span><strong>Continue in new chat</strong> opens an empty ${escapeHtml(p.privateName)} chat. You choose which saved messages to share with ${escapeHtml(p.name)}.</span></p>` : ''}
    ${messages
      .map(
        message =>
          `<article class="transcript-turn"><h3 class="${message.role === 'assistant' ? 'chat-sr' : ''}">${message.role === 'user' ? 'You' : 'Reply'}</h3><div class="transcript-text" dir="auto">${escapeHtml(message.content)}</div></article>`,
      )
      .join('')}
  </section>`;
}

const chatUI = createChat(invoke, (active, provider, replying, problem, opening) => {
  if (state?.screen !== 'provider' || state.current !== active) return;
  const confirmed = active.verified && !replying && !problem && !opening;
  const waitingFor = provider.privateName === 'Temporary' ? 'Temporary chat' : provider.privateName;
  const label =
    problem?.badge ??
    (replying
      ? 'Reply pending'
      : confirmed
        ? `${provider.privateName} detected`
        : opening
          ? 'Opening chat'
          : `Waiting for ${waitingFor}`);
  if (statusLabel.textContent !== label) {
    statusLabel.textContent = label;
    statusIcon.innerHTML = icon(confirmed ? 'shield' : replying ? 'clock' : 'lock');
    sessionHeading.textContent = confirmed ? `${provider.privateName} chat` : 'Chat details';
  }
  sessionStatus.classList.toggle('verified', confirmed);
  sessionStatus.classList.toggle('replying', replying);
  providerInstruction.toggleAttribute('hidden', active.verified || replying || opening);
  setAttribute(
    sessionStatus,
    'title',
    `${problem?.message ?? (active.verified ? active.evidence : 'Private mode not confirmed')} · Chat details and actions`,
  );
  setHidden(
    '[data-action="paste-link"]',
    provider.id !== CLAUDE_ID ||
      active.verified ||
      opening ||
      replying ||
      Boolean(active.overlay) ||
      Boolean(problem && active.providerIssue !== 'sign-in'),
    toolbarActions,
  );
});
const workspace = requireHTMLElement('#workspace');
const landscape = setupLandscape(workspace, text => {
  toast(text, true);
});
const chatWorkspace = requireHTMLElement('#chat-workspace');
chatWorkspace.innerHTML = chatPage();
const chatRoot = requireHTMLElement('.unified-chat', chatWorkspace);
const chatScroll = requireHTMLElement('.chat-scroll', chatWorkspace);
const liveRegion = requireHTMLElement('#live-region', chatWorkspace);
// The provider lives in the same layout box throughout a scroll gesture.
const guestHost = document.createElement('div');
guestHost.className = 'provider-surface';
chatScroll.append(guestHost);

let guest: WebviewElement | null = null;
let lastBounds = '';
let placement: { signature: string; frames: { key: string; version: number }[] } | null = null;
let authRegion: HTMLElement | null = null;
let measuredSession = '';
let switching = false;
let switchingPanel = false;
let preferredKey = '';
let widgetFocus: { key: string; owner: Element; waitingForLayout: boolean } | null = null;
let newestKey = '';
let parkedVersion = -1;
let preferredAt = 0;
const unavailable = new Set<string>();
const restorePreviews = new Set<string>();
const observed = new Set<Element>();

const widgetLayouts = new Map<string, WidgetPacket>();

window.justChat.onWidgetLayout(packet => {
  if (packet.sessionId !== state?.current?.sessionId) return;
  if (typeof packet.layout !== 'string') {
    const saved = widgetLayouts.get(packet.key);
    if (saved?.version !== packet.version || !saved.layout?.liveFrameHeight) return;
    if ('released' in packet.layout) {
      widgetLayouts.delete(packet.key);
      restorePreviews.add(packet.key);
    } else {
      // Keep the packet identity so a resize skips reconciling the reply.
      saved.layout.liveFrameHeight = packet.layout.liveFrameHeight;
    }
    measureProvider();
    return;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(packet.layout);
  } catch {
    widgetLayouts.set(packet.key, { layout: null, originalOnly: true, version: packet.version });
    measureProvider();
    return;
  }
  const parsed = parseWidgetPayload(raw);
  if (!parsed || 'originalOnly' in parsed) {
    widgetLayouts.set(packet.key, { layout: null, originalOnly: true, version: packet.version });
  } else {
    widgetLayouts.set(packet.key, {
      layout: parsed,
      originalOnly: false,
      version: packet.version,
    });
  }
  measureProvider();
});

function findWidgetHost(slot: HTMLElement): WidgetHostElement | null {
  const existing = slot.querySelector('.widget-content');
  return existing instanceof HTMLDivElement ? existing : null;
}

function updateWidget(slot: HTMLElement, view: CurrentSessionState): boolean {
  const key = slot.dataset['key'];
  if (!key) return false;
  const packet = widgetLayouts.get(key);
  let host = findWidgetHost(slot);
  // The provider may replace an older reply with a new turn ID. Its
  // reserved space survives, but the new document still needs verification.
  if (!packet && host?.layoutPacket?.layout?.liveFrameHeight && view.verified) {
    restorePreviews.add(key);
  }
  // A full-screen map can hide the private-mode indicator in Original.
  // Keep the hidden reply inert so its height survives the return to Unified.
  if (host) {
    host.inert = Boolean(view.overlay) || (view.panel === 'original' && !view.verified);
    if (host.inert) return true;
  }
  // Reject a new layout from the provider's parked viewport. An already
  // mounted preview still gets height updates as it reflows at a new width.
  if (
    view.verified &&
    (!packet ||
      (!packet.layout && !packet.originalOnly && host) ||
      (packet.layout &&
        host?.layoutPacket !== packet &&
        Math.abs(packet.layout.width - slot.clientWidth) > 2))
  ) {
    return Boolean(host);
  }
  if (packet?.layout && view.verified) {
    if (!host) {
      const created: WidgetHostElement = document.createElement('div');
      created.className = 'widget-content';
      slot.append(created);
      host = created;
    }
    const activeHost = host;
    activeHost.toggleAttribute('data-opening-file', view.openingFile === key);
    if (packet.layout.liveFrameHeight) {
      const height = `${String(packet.layout.liveFrameHeight)}px`;
      if (activeHost.style.getPropertyValue('--live-frame-height') !== height)
        activeHost.style.setProperty('--live-frame-height', height);
    }
    if (activeHost.layoutPacket !== packet) {
      try {
        paintWidget(activeHost, packet.layout, async (control, value, element) => {
          if (state?.current?.sessionId !== view.sessionId) return;
          const file = element.classList.contains('answer-file');
          const unavailableControl = (): void => {
            if (file && state?.current?.sessionId === view.sessionId) toast(previewError, true);
          };
          // A remounted result gets fresh control handles; wait for its own layout.
          let live: CurrentSessionState | null = state.current;
          let resolvedControl = control;
          if (
            live.panel !== 'inline' ||
            live.resultKey !== key ||
            live.panelVersion !== packet.version
          ) {
            const label = element.textContent;
            const deadline = Date.now() + 3500;
            const mountedState = await window.justChat
              .invoke('panel', {
                id: live.id,
                mode: 'inline',
                key,
              })
              .catch(() => null);
            live = mountedState?.current ?? null;
            if (live?.sessionId !== view.sessionId || live.resultKey !== key) {
              unavailableControl();
              return;
            }
            while (
              activeHost.layoutPacket?.version !== live.panelVersion &&
              activeHost.isConnected &&
              Date.now() < deadline
            ) {
              await new Promise(resolve => setTimeout(resolve, 24));
            }
            if (
              activeHost.layoutPacket?.version !== live.panelVersion ||
              element.textContent !== label
            ) {
              unavailableControl();
              return;
            }
            const nextControl = activeHost.controlHandles?.get(element);
            if (nextControl === undefined) {
              unavailableControl();
              return;
            }
            resolvedControl = nextControl;
          }
          await window.justChat
            .invoke(
              'widget-control',
              value !== undefined
                ? {
                    sessionId: view.sessionId,
                    version: live.panelVersion,
                    key,
                    control: resolvedControl,
                    value,
                  }
                : {
                    sessionId: view.sessionId,
                    version: live.panelVersion,
                    key,
                    control: resolvedControl,
                  },
            )
            .catch(unavailableControl);
        });
        activeHost.layoutPacket = packet;
      } catch {
        packet.layout = null;
        packet.originalOnly = true;
        activeHost.remove();
        return false;
      }
    }
    return true;
  }
  host?.remove();
  return false;
}

const visibility = new IntersectionObserver(measureProvider, {
  root: chatScroll,
  threshold: [0, 0.5, 1],
});

function parkGuest(): void {
  placement = null;
  guestHost.removeAttribute('data-mounted');
  guestHost.removeAttribute('data-layout-source');
  guestHost.removeAttribute('data-live-frame');
  guest?.removeAttribute('data-mounted');
  if (guest) guest.inert = true;
}

window.justChat.onMountProvider(({ src, partition }) => {
  guest?.remove();
  const created = document.createElement('webview');
  created.className = 'provider-guest';
  created.inert = true;
  created.setAttribute('partition', partition);
  created.setAttribute('allowpopups', '');
  created.setAttribute('src', src);
  created.addEventListener('did-start-navigation', event => {
    const currentPanel = state?.current?.panel;
    if (event.isMainFrame && currentPanel !== 'original' && currentPanel !== 'recovery') {
      parkGuest();
    }
  });
  guest = created;
  guestHost.append(created);
});

window.justChat.onUnmountProvider(() => {
  parkGuest();
  guest?.remove();
  guest = null;
});

window.justChat.onParkProvider(({ sessionId, version }) => {
  if (sessionId !== measuredSession) return;
  parkedVersion = version;
  for (const [key, packet] of widgetLayouts) {
    if (packet.layout?.liveFrameHeight) {
      restorePreviews.add(key);
      widgetLayouts.delete(key);
    }
  }
  parkGuest();
});

function placeLivePreviews(
  slots: readonly HTMLElement[],
  target: HTMLElement,
  view: CurrentSessionState,
): boolean {
  const liveFrames = slots.flatMap(slot => {
    const key = slot.dataset['key'];
    const packet = key && widgetLayouts.get(key);
    if (
      !key ||
      !packet ||
      !packet.layout?.liveFrameHeight ||
      (key === view.resultKey && packet.version !== view.panelVersion)
    )
      return [];
    const host = findWidgetHost(slot);
    if (host?.layoutPacket !== packet) return [];
    const marker = host.shadowRoot?.querySelector('[data-live-frame]');
    if (!marker) return [];
    const box = marker.getBoundingClientRect(),
      bounds = slot.getBoundingClientRect();
    if (!box.height || !box.width || box.top < bounds.top - 1 || box.bottom > bounds.bottom + 1)
      return [];
    return [{ key, box, version: packet.version }];
  });
  const firstFrame = liveFrames[0];
  guestHost.toggleAttribute('data-live-frame', Boolean(firstFrame));
  if (!firstFrame) {
    guestHost.style.removeProperty('clip-path');
    placement = null;
    return false;
  }
  // Clip the provider guest to the exact strips occupied by its previews.
  // Gaps remain part of the chat, including links, text and the composer.
  // All coordinates are relative to the first preview, so scrolling never
  // requires moving the documents or sending new offsets.
  const origin = firstFrame.box.top;
  const offsets = liveFrames.map(({ key, box }) => ({ key, top: Math.round(box.top - origin) }));
  const height = Math.round((liveFrames.at(-1)?.box.bottom ?? firstFrame.box.bottom) - origin);
  guestHost.style.setProperty(
    '--frame-offset',
    `${String(origin - target.getBoundingClientRect().top)}px`,
  );
  guestHost.style.setProperty('--frame-height', `${String(height)}px`);
  if (liveFrames.length > 1) {
    const strips = liveFrames.map(({ box }) => {
      const top = Math.round(box.top - origin);
      return `M0 ${String(top)}h${String(target.clientWidth)}v${String(Math.round(box.height))}H0Z`;
    });
    guestHost.style.clipPath = `path("${strips.join(' ')}")`;
  } else guestHost.style.removeProperty('clip-path');
  const signature = JSON.stringify([view.panelVersion, offsets]);
  if (signature !== placement?.signature) {
    window.justChat.setWidgetOffsets(view.sessionId, view.panelVersion, offsets);
  }
  placement = { signature, frames: liveFrames };
  return true;
}

// Keyboard focus belongs to the running frame. Selecting its reply again
// would close the current answer before the provider can move focus.
async function focusRunningWidget(): Promise<void> {
  const request = widgetFocus;
  if (!request) return;
  const { key, owner } = request;
  const view = state?.screen === 'provider' ? state.current : null;
  const frame = placement?.frames.find(item => item.key === key);
  if (!view?.verified || view.sessionId !== measuredSession || view.panel !== 'inline' || !frame) {
    widgetFocus = null;
    return;
  }
  request.waitingForLayout = false;
  const { sessionId } = view;
  const { version } = frame;
  // The slot can outlive a provider update. Leave focus on the reply until
  // the provider confirms the same guide is still available.
  const ready = await window.justChat.focusWidget(sessionId, version, key).catch(() => false);
  if (widgetFocus !== request) return;
  widgetFocus = null;
  if (
    !ready ||
    sessionId !== measuredSession ||
    document.activeElement !== owner ||
    owner.closest('.inline-result')?.getAttribute('data-key') !== key ||
    !placement?.frames.some(item => item.key === key && item.version === version) ||
    !guest ||
    guest.inert
  )
    return;
  guest.focus({ preventScroll: true });
}

function measureProvider(): void {
  const currentAuth = state?.auth ?? null;
  const covered =
    signInDialog.open ||
    historyOpen ||
    (!chatOptions.hidden && state?.current?.panel !== 'original');
  const previewId =
    state?.screen === 'provider' ? (state.current?.filePreviewId ?? undefined) : undefined;
  const nativeView = currentAuth?.id ?? previewId;
  const nativeRegion = currentAuth ? authRegion : previewId ? liveRegion : null;
  if (nativeView && nativeRegion) {
    const { x, y, width, height } = nativeRegion.getBoundingClientRect();
    const bounds = { x, y, width, height: covered ? 0 : height };
    const signature = JSON.stringify([nativeView, bounds]);
    if (lastBounds !== signature) {
      lastBounds = signature;
      window.justChat.setProviderBounds(nativeView, bounds);
    }
  }
  if (state?.screen !== 'provider' && state?.current?.panel === 'inline') return;
  const view = state?.screen === 'provider' ? state.current : null;
  if (!view || !guest) {
    parkGuest();
    return;
  }
  if (measuredSession !== view.sessionId) {
    measuredSession = view.sessionId;
    placement = null;
    preferredKey = '';
    widgetFocus = null;
    newestKey = '';
    parkedVersion = -1;
    widgetLayouts.clear();
    restorePreviews.clear();
    unavailable.clear();
    guestHost.style.removeProperty('--inline-width');
  }
  const slots = [...chatScroll.querySelectorAll('.inline-result')].filter(
    (el): el is HTMLElement => el instanceof HTMLElement,
  );
  const columnWidth = slots.find(slot => slot.clientWidth)?.clientWidth;
  if (
    columnWidth &&
    guestHost.style.getPropertyValue('--inline-width') !== `${String(columnWidth)}px`
  ) {
    guestHost.style.setProperty('--inline-width', `${String(columnWidth)}px`);
  }
  for (const slot of observed) {
    if (!slot.isConnected) {
      visibility.unobserve(slot);
      boundsObserver.unobserve(slot);
      observed.delete(slot);
    }
  }
  const separate = isSeparatePanel(view.panel);
  const liveKeys = new Set(Object.values(view.liveKeys));
  if (
    widgetFocus &&
    (separate ||
      covered ||
      !liveKeys.has(widgetFocus.key) ||
      unavailable.has(widgetFocus.key) ||
      document.activeElement !== widgetFocus.owner)
  )
    widgetFocus = null;
  const focusKey = widgetFocus?.waitingForLayout ? widgetFocus.key : '';
  // An old card can reserve its height while the provider finishes a turn.
  // It must not expose a strip of the guest or shift the surviving frames.
  const liveSlots = slots.filter(slot => liveKeys.has(slot.dataset['key'] ?? ''));
  // When the provider removes a loading turn, the next verified snapshot
  // can give its replacement a new key. Keep the guest anchored to a
  // surviving preview in the meantime, without rebinding that preview.
  const retained =
    view.panel === 'inline' && !view.resultKey
      ? liveSlots.find(
          slot => widgetLayouts.get(slot.dataset['key'] ?? '')?.layout?.liveFrameHeight,
        )
      : undefined;
  let target: HTMLElement | null = separate ? liveRegion : (retained ?? null);
  let activeReady = false;
  const clip = chatScroll.getBoundingClientRect();
  let best = '';
  let score = 0;
  let resizedEarlierTurn = false;
  let grewLatest = false;
  const latest = liveSlots.at(-1)?.dataset['key'] ?? '';
  const atEnd =
    chatScroll.scrollHeight > chatScroll.clientHeight &&
    chatScroll.scrollHeight - chatScroll.clientHeight - chatScroll.scrollTop < 3;
  const followGrowth = atEnd && view.provider !== CLAUDE_ID;
  if (latest && latest !== newestKey) {
    newestKey = latest;
    preferredKey = latest;
    preferredAt = chatScroll.scrollTop;
  }
  for (const slot of slots) {
    const key = slot.dataset['key'] ?? '';
    if (!observed.has(slot)) {
      observed.add(slot);
      visibility.observe(slot);
      boundsObserver.observe(slot);
    }
    const oldHeight = followGrowth ? slot.offsetHeight : 0;
    const projected = updateWidget(slot, view);
    slot.toggleAttribute('data-projected', projected);
    const widgetHost = findWidgetHost(slot);
    slot.toggleAttribute(
      'data-partial',
      projected && widgetHost?.layoutPacket?.layout?.partial === true,
    );
    if (followGrowth && key !== latest && slot.offsetHeight !== oldHeight)
      resizedEarlierTurn = true;
    if (followGrowth && key === latest && slot.offsetHeight > oldHeight && view.generating) {
      grewLatest = true;
    }
    const active = view.panel === 'inline' && view.resultKey === key && view.verified;
    if (active) {
      target = slot;
      // The first layout can still use Original's width. Keep this guide
      // selected until the chat has applied its layout at the new width.
      const packet = widgetLayouts.get(key);
      activeReady =
        packet?.version === view.panelVersion &&
        (packet.originalOnly || widgetHost?.layoutPacket === packet);
      if (activeReady) restorePreviews.delete(key);
    }
    slot.toggleAttribute(
      'data-live',
      (active || slot === retained) && !covered && view.panelVersion >= parkedVersion,
    );
    // A projected turn can scroll and paint independently. Only rebind its
    // source for interaction, or when there is no active result after a remount.
    if (
      separate ||
      covered ||
      !liveKeys.has(key) ||
      unavailable.has(key) ||
      (projected && (view.resultKey || retained) && key !== view.resultKey && key !== focusKey)
    ) {
      continue;
    }
    const rect = slot.getBoundingClientRect();
    const pixels = Math.min(rect.bottom, clip.bottom) - Math.max(rect.top, clip.top);
    if (pixels <= 0) continue;
    const fraction = pixels / Math.max(1, Math.min(rect.height, clip.height));
    const preferred =
      key === preferredKey &&
      (key === focusKey || Math.abs(chatScroll.scrollTop - preferredAt) < 16);
    // Keep the active document mounted across partial visibility at a boundary.
    const rank =
      key === focusKey
        ? 4
        : atEnd && key === latest
          ? 3
          : preferred
            ? 2
            : fraction + (active ? 0.15 : 0);
    if (rank >= score) {
      best = key;
      score = rank;
    }
  }
  const readingEarlier = Boolean(
    preferredKey &&
    preferredKey !== latest &&
    (focusKey === preferredKey || view.resultKey === preferredKey),
  );
  if (
    !focusKey &&
    !readingEarlier &&
    !separate &&
    !covered &&
    latest &&
    !unavailable.has(latest) &&
    // A provider can replace the loading frame while the reader is still
    // looking at the preceding reply. Restore the selected source even
    // when the placeholder already sent a layout and is below the fold.
    (!widgetLayouts.has(latest) || (!view.resultKey && !retained && preferredKey === latest))
  ) {
    best = latest;
  }
  if (readingEarlier && !separate && !covered) best = preferredKey;
  if ((resizedEarlierTurn || grewLatest) && !readingEarlier) {
    chatScroll.scrollTop = chatScroll.scrollHeight - chatScroll.clientHeight;
    // A later running preview already follows its slot. Rebinding it here
    // would hide it while the earlier replacement settles at its new size.
    if (
      latest &&
      !focusKey &&
      !separate &&
      !covered &&
      !widgetLayouts.get(latest)?.layout?.liveFrameHeight
    )
      best = latest;
  }
  liveRegion.toggleAttribute('data-guest-target', separate);
  if (
    !target ||
    previewId ||
    covered ||
    view.panelVersion < parkedVersion ||
    (!view.verified && !['recovery', 'file', 'original'].includes(view.panel))
  ) {
    parkGuest();
  } else {
    const live = placeLivePreviews(separate ? [] : liveSlots, target, view);
    const localLayout = !separate && !live;
    const sourceMinimum = localLayout && view.provider === CLAUDE_ID ? chatScroll.clientHeight : 40;
    guestHost.style.setProperty(
      '--source-height',
      `${String(Math.max(sourceMinimum, view.resultHeight || target.clientHeight))}px`,
    );
    guestHost.toggleAttribute('data-layout-source', localLayout);
    guest.inert = localLayout;
    setAttribute(guest, 'data-mounted', view.panel);
    setAttribute(guestHost, 'data-mounted', view.panel);
    if (focusKey && view.resultKey === focusKey && activeReady) {
      // Deliver Enter to the newly placed frame before binding another reply.
      // A cached layout can still reserve space while its replacement loads.
      preferredAt = chatScroll.scrollTop;
      void focusRunningWidget();
    }
  }

  // Restoration advances on each confirmed layout, even if focusing that
  // guide did not change its size. Only one binding can load at a time.
  if (restorePreviews.has(view.resultKey)) {
    best = view.resultKey;
  } else if (
    restorePreviews.size &&
    !separate &&
    !covered &&
    !view.generating &&
    (!view.resultKey || activeReady)
  ) {
    for (const slot of liveSlots) {
      const key = slot.dataset['key'];
      if (key && restorePreviews.has(key) && !unavailable.has(key)) {
        best = key;
        break;
      }
    }
  }
  if (
    best &&
    view.verified &&
    view.panelVersion >= parkedVersion &&
    !switching &&
    !switchingPanel &&
    best !== view.resultKey &&
    !unavailable.has(best) &&
    liveKeys.has(best)
  ) {
    switching = true;
    const requestedKey = best;
    const requestedSession = view.sessionId;
    void window.justChat
      .invoke('panel', { id: view.id, mode: 'inline', key: requestedKey })
      .catch(() => {
        if (measuredSession === requestedSession) unavailable.add(requestedKey);
      })
      .finally(() => {
        switching = false;
        setTimeout(measureProvider, 0);
      });
  }
}

// A column can resize to match a waiting layout. Applying it changes the
// observed slot's height, so do that outside the observer's delivery cycle.
let boundsQueued = false;
const boundsObserver = new ResizeObserver(() => {
  if (boundsQueued) return;
  boundsQueued = true;
  requestAnimationFrame(() => {
    boundsQueued = false;
    measureProvider();
  });
});
boundsObserver.observe(workspace);
boundsObserver.observe(chatScroll);
// Expanding a prompt or its sources moves later previews without resizing them.
boundsObserver.observe(requireHTMLElement('.chat-thread', chatWorkspace));
chatScroll.addEventListener('scrollend', measureProvider);
// Leaving the activating control cancels Enter, even if Shift+Tab returns
// to it before the layout or the provider's confirmation arrives.
chatScroll.addEventListener('focusout', event => {
  if (event.target === widgetFocus?.owner) widgetFocus = null;
});
chatScroll.addEventListener('activate-result', event => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  const key = target.dataset['key'];
  if (!key) return;
  widgetFocus = null;
  if (widgetLayouts.get(key)?.originalOnly && state?.current?.verified) {
    void invoke('panel', { id: state.current.id, mode: 'result', key }).catch(() => undefined);
    return;
  }
  // A reserved space can outlive its frame during a provider update.
  // Leave focus on that slot until there is a visible guide to enter.
  const owner = document.activeElement;
  if (owner && target.contains(owner)) widgetFocus = { key, owner, waitingForLayout: true };
  const packet = widgetLayouts.get(key);
  if (packet?.layout?.liveFrameHeight && findWidgetHost(target)?.layoutPacket === packet) {
    void focusRunningWidget();
    return;
  }
  preferredKey = key;
  preferredAt = chatScroll.scrollTop;
  unavailable.delete(preferredKey);
  measureProvider();
});
window.addEventListener('resize', measureProvider);

function setOptions(open: boolean): void {
  chatOptions.hidden = !open;
  sessionStatus.setAttribute('aria-expanded', String(open));
  measureProvider();
}

let returnPosition: { readonly session: string; readonly top: number } | null = null;

function setHidden(selector: string, hidden: boolean, root: ParentNode = document): void {
  const el = root.querySelector(selector);
  el?.toggleAttribute('hidden', hidden);
}

function presentLandscape(): void {
  const chat = state?.screen === 'provider' ? state.current : null;
  const covered =
    historyOpen || historyPending || Boolean(state?.auth) || (chat && isSeparatePanel(chat.panel));
  const reading =
    state?.screen === 'privacy' ||
    state?.screen === 'archive' ||
    (chat && !chatRoot.classList.contains('composing'));
  landscape.present(covered ? 'covered' : reading ? 'reading' : 'open');
}

function render(next: ShellState): void {
  if (!state) document.getElementById('launch')?.remove();
  const active = next.screen === 'provider' ? next.current : null;
  const archived = next.screen === 'archive' ? selectedRecord : null;
  const canContinue = Boolean(archived && next.setup.confirmed.includes(archived.provider));
  const isSetup = next.screen === 'setup';
  const currentAuth = next.auth;
  const previousAuth = state?.auth ?? null;
  const inSetup = isSetup || Boolean(currentAuth);
  const leavingSetup = state?.screen === 'setup' && !isSetup;
  const key = currentAuth
    ? currentAuth.id
    : [
        next.screen,
        active?.id ?? archived?.id ?? '',
        next.setup.step,
        ...next.setup.confirmed,
      ].join(':');
  const changed = key !== lastScreenKey;
  if (signInDialog.open && (changed || (!currentAuth && active?.verified))) closeSignIn();
  if (state?.screen === 'provider' && next.screen !== 'provider' && state.current) {
    // A guest can disappear before its first page loads. Keep the local
    // draft available for a retry of that card only.
    if (state.current.loading && !next.current && next.screen === 'home')
      interruptedProvider = state.current.provider;
    chatUI.hide();
    // The chat already saved the thread position before showing a separate panel.
    returnPosition = isSeparatePanel(state.current.panel)
      ? null
      : { session: state.current.sessionId, top: chatScroll.scrollTop };
  }
  if (interruptedProvider && !next.setup.confirmed.includes(interruptedProvider))
    interruptedProvider = null;
  state = next;
  if (changed) {
    document.body.dataset['screen'] = next.screen;
    document.body.classList.toggle('in-setup', inSetup);
    shellBar.hidden = inSetup;
    setupTitlebar.hidden = !inSetup;
    workspace.setAttribute('aria-labelledby', inSetup ? 'setup-title' : 'toolbar-title');
    if (renameDialog.open && !archived) renameDialog.close();
    lastScreenKey = key;
    lastBounds = '';
    setOptions(false);
    shellNotice.hidden = true;
    if (authRegion) boundsObserver.unobserve(authRegion);
    workspace.hidden = Boolean(active);
    chatWorkspace.hidden = !active && !next.current;
    chatWorkspace.toggleAttribute('data-background', !active);
    chatWorkspace.inert = !active;
    if (inSetup) {
      workspace.innerHTML = renderOnboarding(
        { ...next.setup, providers: next.providers, auth: currentAuth },
        { escape: escapeHtml, icon },
      );
    } else {
      workspace.innerHTML = active
        ? ''
        : next.screen === 'archive'
          ? archivePage(canContinue)
          : next.screen === 'privacy'
            ? privacy(next)
            : home(next);
    }
    if (next.screen === 'privacy') landscape.sync();
    if (archived) {
      workspace.querySelectorAll('.transcript-turn').forEach((turn, index) => {
        const message = archived.messages[index];
        if (!message) return;
        if (message.role === 'user' && message.includedMessages !== undefined) {
          turn.before(continuationDivider(archived.messages, index, message.includedMessages));
        }
        if (message.role === 'assistant' && message.format && turn.lastElementChild) {
          turn.lastElementChild.replaceWith(answerBody(message, invoke));
        }
        if (message.role === 'assistant' && message.hasLiveResult) {
          const note = document.createElement('p');
          note.className = 'chat-link';
          note.textContent = 'Interactive result from the original session';
          turn.append(note);
        }
      });
    }
    workspace.scrollTop = 0;
    const foundAuthView = currentAuth ? document.querySelector('#setup-auth-view') : null;
    authRegion = foundAuthView instanceof HTMLElement ? foundAuthView : null;
    if (authRegion) boundsObserver.observe(authRegion);
    if (inSetup) {
      const finish =
        previousAuth && !currentAuth
          ? workspace.querySelector('[data-action="setup-finish"]:enabled')
          : null;
      const focusTarget = finish ?? document.querySelector('#setup-title') ?? workspace;
      if (focusTarget instanceof HTMLElement) focusTarget.focus({ preventScroll: true });
    } else if (previousAuth && next.screen === 'privacy') {
      focusProviders(previousAuth.provider);
    } else if (leavingSetup) {
      const focusTarget = workspace.querySelector('[data-action="new"]') ?? workspace;
      if (focusTarget instanceof HTMLElement) focusTarget.focus();
    }
  }
  if (currentAuth) updateAuthStatus(workspace, currentAuth);
  const p = active ? providerOf(active.provider) : null;
  setText(toolbarTitle, p ? p.name : next.screen === 'archive' ? 'Saved chat' : 'Just Chat');
  newChatBtn.toggleAttribute('hidden', next.screen === 'home');
  const brand = document.querySelector('.active-provider');
  if (brand instanceof HTMLImageElement) {
    brand.toggleAttribute('hidden', !p);
    if (p && brand.dataset['provider'] !== p.id) {
      brand.src = `../../assets/providers/${p.id}.png`;
      sessionFlower.setAttribute('src', `../../assets/stillwater/${p.id}.svg`);
      brand.dataset['provider'] = p.id;
    }
  }
  themeButton.toggleAttribute('hidden', next.screen !== 'home');
  setHidden('.scene-switch', next.screen !== 'home' && !active);
  setHidden('[data-action="privacy"]', next.screen === 'privacy', toolbarActions);
  setHidden('[data-action="return"]', !next.current || Boolean(active), toolbarActions);
  setHidden('[data-action="resume"]', !canContinue, toolbarActions);
  setHidden('[data-action="providers"]', !archived || canContinue, toolbarActions);
  if (!active) setHidden('[data-action="paste-link"]', true, toolbarActions);
  viewToggle.toggleAttribute('hidden', !active);
  if (active) {
    const isOriginal = active.panel === 'original';
    chatOptions.toggleAttribute('data-original', isOriginal);
    const isUnified = !isSeparatePanel(active.panel);
    setAttribute(unifiedViewBtn, 'aria-pressed', String(isUnified));
    setAttribute(originalViewBtn, 'aria-pressed', String(isOriginal));
  }
  sessionStatus.toggleAttribute('hidden', !active);
  sessionOptionsPanel.toggleAttribute('hidden', !active);
  if (active && p) {
    interruptedProvider = null;
    chatUI.update(active, p);
    // The session arrives before the guest finishes opening. Restore the
    // draft before accepting the next keystroke, and never refocus on load.
    if (openingDraft?.provider === active.provider && active.sessionId !== switchingFrom) {
      if (openingDraft.text) chatUI.restoreFirstDraft(openingDraft.text);
      openingDraft.shown();
      openingDraft = null;
      focusDraft();
    }
    if (!active.panel) lastBounds = '';
    setText(providerInstruction, p.instruction);
    setText(providerRetention, p.retention);
    setText(
      saveStatus,
      active.savedAt
        ? `Saved locally at ${new Date(active.savedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} · ${String(active.count)} ${active.count === 1 ? 'message' : 'messages'}`
        : 'Text is saved on this computer as you chat.',
    );
  }
  presentLandscape();
  const message = next.error || next.notice;
  // The same notice can arrive in both a state update and the action result.
  if (message && next.noticeId > shownNoticeId) {
    shownNoticeId = next.noticeId;
    toast(message, Boolean(next.error));
  }
  measureProvider();
  if (changed && active && returnPosition?.session === active.sessionId) {
    chatScroll.scrollTop = returnPosition.top;
    returnPosition = null;
  }
}

window.justChat.onHistoryVisibility(open => {
  historyPending = false;
  historyToggle.removeAttribute('aria-busy');
  if (open) {
    chatUI.dismissMenu();
    if (!chatOptions.hidden) setOptions(false);
  }
  historyOpen = open;
  document.body.classList.toggle('history-open', open);
  presentLandscape();
  measureProvider();
  historyToggle.setAttribute('aria-expanded', String(open));
});

window.justChat.onHistorySelect(id => {
  void (async () => {
    try {
      selectedRecord = await invoke('read', { id });
      render(await invoke('screen', { screen: 'archive' }));
      workspace.focus();
    } catch {
      // handled by invoke toast
    }
  })();
});

function focusDraft(): void {
  const el = document.querySelector('#chat-draft');
  if (el instanceof HTMLElement) el.focus();
}

function dismissOutsideOptions(target: Element): void {
  if (!chatOptions.hidden && !chatOptions.contains(target) && !sessionStatus.contains(target))
    setOptions(false);
}

document.addEventListener('focusin', event => {
  if (event.target instanceof Element && !chatOptions.hasAttribute('data-original'))
    dismissOutsideOptions(event.target);
});

document.addEventListener('click', event => {
  const rawTarget = event.target;
  if (!(rawTarget instanceof Element)) return;
  dismissOutsideOptions(rawTarget);
  const target = rawTarget.closest('[data-action]');
  const action = target instanceof HTMLElement ? target.dataset['action'] : undefined;
  if ((historyOpen || historyPending) && action !== 'history') setHistory(false);
  if (
    !(target instanceof HTMLElement) ||
    (target instanceof HTMLButtonElement && target.disabled)
  ) {
    return;
  }
  if (!action) return;
  if (action === 'history') {
    setHistory(!historyOpen && !historyPending);
    return;
  }
  if (action === 'options') {
    closeSignIn();
    const open = Boolean(chatOptions.hidden);
    setOptions(open);
    if (open) {
      const firstBtn = chatOptions.querySelector('div:not([hidden]) button');
      if (firstBtn instanceof HTMLElement) firstBtn.focus();
    }
    return;
  }
  if (busy) return;
  void (async () => {
    try {
      busy = true;
      if (target.matches('.provider-card')) target.setAttribute('aria-busy', 'true');
      switch (action) {
        case 'return':
          render(await invoke('screen', { screen: 'provider' }));
          focusDraft();
          break;
        case 'setup-connect': {
          const providerId = parseProviderId(target.dataset['provider']);
          render(await invoke('setup-connect', { provider: providerId }));
          break;
        }
        case 'provider-sign-out': {
          const providerId = parseProviderId(target.dataset['provider']);
          render(await invoke('provider-sign-out', { provider: providerId }));
          focusProviders(providerId);
          break;
        }
        case 'theme':
          await invoke('appearance', { mode: dark.matches ? 'light' : 'dark' });
          break;
        case 'change-provider': {
          const session = state?.current;
          if (!session || state?.screen !== 'provider' || !chatUI.canSwitch()) break;
          switchingFrom = session.sessionId;
          render(await invoke('screen', { screen: 'home' }));
          workspace
            .querySelector<HTMLButtonElement>(
              `.launcher-choice[data-provider="${session.provider}"]`,
            )
            ?.focus();
          break;
        }
        case 'home':
          switchingFrom = null;
          selectedRecord = null;
          render(await invoke('screen', { screen: 'home' }));
          workspace.focus();
          break;
        case 'done': {
          const destination =
            settingsReturn === 'provider' && !state?.current ? 'home' : settingsReturn;
          render(await invoke('screen', { screen: destination }));
          if (destination === 'provider') focusDraft();
          else requireHTMLElement('.shell-settings').focus();
          break;
        }
        case 'background':
        case 'privacy':
          settingsReturn =
            state?.screen === 'provider'
              ? 'provider'
              : state?.screen === 'archive'
                ? 'archive'
                : 'home';
          render(await invoke('screen', { screen: 'privacy' }));
          workspace.focus();
          break;
        case 'providers': {
          settingsReturn = 'home';
          const provider = state?.screen === 'archive' ? selectedRecord?.provider : undefined;
          selectedRecord = null;
          render(await invoke('screen', { screen: 'privacy' }));
          if (provider) render(await invoke('setup-connect', { provider }));
          else focusProviders();
          break;
        }
        case 'new': {
          selectedRecord = null;
          const providerId = parseProviderId(target.dataset['provider']);
          const session = state?.current;
          const changing =
            session?.sessionId === switchingFrom &&
            !session.count &&
            !session.sending &&
            !session.generating;
          if (changing && session.provider === providerId) {
            render(await invoke('screen', { screen: 'provider' }));
            focusDraft();
          } else {
            const carry = changing || interruptedProvider === providerId;
            const shown = Promise.withResolvers<undefined>();
            openingDraft = {
              provider: providerId,
              text: carry ? chatUI.firstDraft() : '',
              shown() {
                shown.resolve(undefined);
              },
            };
            try {
              // Release the card's click guard when its editor appears. Escape
              // and other actions can then queue while the guest finishes loading.
              const next = await Promise.race([
                invoke('new', { provider: providerId }),
                shown.promise,
              ]);
              if (next) render(next);
            } finally {
              openingDraft = null;
            }
          }
          switchingFrom = null;
          break;
        }
        case 'resume':
          if (!selectedRecord) break;
          render(await invoke('resume', { id: selectedRecord.id }));
          focusDraft();
          break;
        case 'paste-link':
        case 'setup-paste-link':
          setOptions(false);
          signInDialog.showModal();
          measureProvider();
          break;
        case 'rename':
          if (!selectedRecord) break;
          renameId = selectedRecord.id;
          renameInput.value = selectedRecord.title;
          renameError.textContent = '';
          renameDialog.showModal();
          renameInput.select();
          break;
        case 'delete': {
          if (!selectedRecord) break;
          const deletingId = selectedRecord.id;
          const next = await invoke('delete', { id: deletingId });
          if (next.deleted) {
            selectedRecord = null;
            lastScreenKey = '';
            render(await invoke('screen', { screen: 'home' }));
          } else {
            render(next);
          }
          break;
        }
        case 'export':
          if (!selectedRecord) break;
          render(await invoke('export', { id: selectedRecord.id }));
          break;
        case 'policy': {
          const providerId = parseProviderId(target.dataset['provider']);
          await invoke('policy', { provider: providerId });
          break;
        }
        case 'check':
          render(await invoke('check'));
          break;
        case 'reload':
          render(await invoke('reload'));
          break;
        case 'view-mode': {
          const activeSession = state?.screen === 'provider' ? state.current : null;
          if (!activeSession) break;
          const mode = target.dataset['mode'];
          if (mode !== 'unified' && mode !== 'original') break;
          const alreadyUnified = !isSeparatePanel(activeSession.panel);
          const alreadyOriginal = activeSession.panel === 'original';
          if ((mode === 'unified' && alreadyUnified) || (mode === 'original' && alreadyOriginal)) {
            break;
          }
          setOptions(false);
          switchingPanel = true;
          try {
            render(
              await invoke('panel', {
                id: activeSession.id,
                mode: mode === 'original' ? 'original' : '',
              }),
            );
          } finally {
            switchingPanel = false;
            measureProvider();
          }
          break;
        }
        case 'folder':
          render(await invoke('folder'));
          break;
        case 'setup-start':
          render(await invoke('setup-start'));
          break;
        case 'setup-welcome':
          render(await invoke('setup-welcome'));
          break;
        case 'setup-close':
          render(await invoke('setup-close'));
          break;
        case 'setup-retry':
          render(await invoke('setup-retry'));
          break;
        case 'setup-confirm':
          render(await invoke('setup-confirm'));
          break;
        case 'setup-finish':
          render(await invoke('setup-finish'));
          break;
        default:
          break;
      }
    } catch {
      // handled by invoke toast
    } finally {
      if (target.matches('.provider-card')) target.removeAttribute('aria-busy');
      busy = false;
    }
  })();
});

document.addEventListener('change', event => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || !target.matches('input[name="appearance"]')) return;
  const parsed = appearanceModeSchema.safeParse(target.value);
  if (!parsed.success) return;
  void invoke('appearance', { mode: parsed.data }).catch(() => {
    if (!state) return;
    const saved = document.querySelector(`input[name="appearance"][value="${state.appearance}"]`);
    if (saved instanceof HTMLInputElement) saved.checked = true;
  });
});

signInForm.addEventListener('submit', event => {
  event.preventDefault();
  if (busy || !signInDialog.open || !state) return;
  const submitBtn = signInForm.querySelector('[type="submit"]');
  if (!(submitBtn instanceof HTMLButtonElement)) return;
  const currentState = state;
  busy = true;
  submitBtn.disabled = true;
  claudeLinkError.textContent = '';
  void (async () => {
    try {
      const currentAuth = currentState.auth;
      if (currentAuth) {
        const next = await window.justChat.invoke('setup-link', {
          id: currentAuth.id,
          url: claudeLinkInput.value,
        });
        render(next);
      } else if (currentState.current) {
        await window.justChat.invoke('claude-sign-in', {
          id: currentState.current.id,
          url: claudeLinkInput.value,
        });
      }
      closeSignIn();
      measureProvider();
    } catch (error: unknown) {
      claudeLinkError.textContent = errorText(error);
      claudeLinkInput.select();
    } finally {
      submitBtn.disabled = false;
      busy = false;
    }
  })();
});

requireHTMLElement('#cancel-sign-in').addEventListener('click', () => {
  if (!busy) closeSignIn();
});
signInDialog.addEventListener('cancel', event => {
  event.preventDefault();
  if (!busy) closeSignIn();
});
signInDialog.addEventListener('close', measureProvider);
workspace.addEventListener('focusin', event => {
  if (event.target === authRegion) window.justChat.focusProvider();
});

renameForm.addEventListener('submit', event => {
  event.preventDefault();
  const id = renameId;
  if (!id) return;
  void (async () => {
    try {
      await window.justChat.invoke('rename', { id, title: renameInput.value });
      selectedRecord = await window.justChat.invoke('read', { id });
      render(await window.justChat.invoke('state'));
      const heading = document.querySelector('.transcript-heading h2');
      if (heading) heading.textContent = selectedRecord.title;
      renameDialog.close();
    } catch (error: unknown) {
      if (renameDialog.open) {
        renameError.textContent = errorText(error);
        renameInput.focus();
      } else {
        toast(errorText(error), true);
      }
    }
  })();
});

requireHTMLElement('#rename-cancel').addEventListener('click', () => {
  renameDialog.close();
});
requireHTMLElement('#dismiss-notice').addEventListener('click', () => {
  shellNotice.hidden = true;
  const focusTarget = document.querySelector('#setup-title') ?? historyToggle;
  if (focusTarget instanceof HTMLElement) focusTarget.focus();
});

function hasModalDialog(): boolean {
  if (document.querySelector('dialog:modal')) return true;
  // Enlarged diagrams live inside their inline result's shadow root.
  for (const host of chatScroll.querySelectorAll('.widget-content')) {
    if (host.shadowRoot?.querySelector('dialog:modal')) return true;
  }
  return false;
}

function shortcut(command: ShortcutCommand): void {
  if (hasModalDialog()) return;
  if (state?.screen === 'setup' || state?.auth) {
    if (command === 'toolbar') {
      const target =
        workspace.querySelector('[data-action="setup-close"]') ??
        document.querySelector('#setup-title');
      if (target instanceof HTMLElement) target.focus();
    }
    return;
  }
  if (command === 'search') setHistory(true);
  if (command === 'toolbar') historyToggle.focus();
  if (command === 'new') {
    if (state?.screen === 'home') {
      const choice = document.querySelector('.launcher-choice');
      if (choice instanceof HTMLElement) choice.focus();
    } else {
      newChatBtn.click();
    }
  }
}

document.addEventListener('keydown', event => {
  if (event.defaultPrevented || (event.key !== 'F6' && event.key !== 'Escape')) return;
  if (hasModalDialog()) return;
  if ((historyOpen || historyPending) && event.key === 'Escape') {
    event.preventDefault();
    setHistory(false);
    return;
  }
  if (event.key === 'F6' && (state?.screen === 'provider' || state?.auth)) {
    event.preventDefault();
    if (!chatOptions.hidden) setOptions(false);
    if (!state.auth && state.current && !isSeparatePanel(state.current.panel)) {
      if (document.activeElement?.id === 'chat-draft') historyToggle.focus();
      else focusDraft();
    } else if (state.auth || state.current?.filePreviewId || (guest && !guest.inert)) {
      window.justChat.focusProvider();
    }
  } else if (event.key === 'Escape' && (state?.screen === 'setup' || state?.auth)) {
    const back = workspace.querySelector('.setup-back');
    if (back instanceof HTMLElement) {
      event.preventDefault();
      back.click();
    }
  } else if (event.key === 'Escape' && state?.screen === 'privacy') {
    workspace.querySelector<HTMLButtonElement>('[data-action="done"]')?.click();
  } else if (event.key === 'Escape' && !chatOptions.hidden) {
    setOptions(false);
    sessionStatus.focus();
  } else if (
    event.key === 'Escape' &&
    !event.isComposing &&
    state?.screen === 'provider' &&
    chatUI.canSwitch()
  ) {
    event.preventDefault();
    requireHTMLElement('[data-action="change-provider"]').click();
  }
});

const mac = window.justChat.platform === 'darwin';
document.documentElement.dataset['platform'] = window.justChat.platform;
requireHTMLElement('#search-shortcut').textContent = mac ? '⌘ K' : 'Ctrl K';
historyToggle.title = `Search History (${mac ? '⌘' : 'Ctrl+'}K) · F6 to switch chat focus`;
newChatBtn.title = `New chat (${mac ? '⌘' : 'Ctrl+'}N)`;
document.querySelectorAll('[data-icon]').forEach(node => {
  if (node instanceof HTMLElement && node.dataset['icon']) {
    node.innerHTML = icon(node.dataset['icon']);
  }
});

window.justChat.onShortcut(shortcut);
// The launch screen covers the state request. Even on first run, the
// background can finish decoding after the controls become usable.
window.justChat.subscribe(render);
void invoke('state')
  .then(render)
  .catch(() => document.getElementById('launch')?.remove());
