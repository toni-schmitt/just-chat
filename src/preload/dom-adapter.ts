import { answerTags } from '../shared/answer-format.ts';
import { CONTINUATION_HEADER } from '../shared/continuation.ts';
import { CHATGPT_ID, CLAUDE_ID, GEMINI_ID, MISTRAL_ID, type ProviderId } from '../shared/ids.ts';
import { type ProviderStatePayload } from '../shared/ipc.ts';
import { listText } from '../shared/message-text.ts';
import { nativeConversationKey } from '../shared/providers.ts';
import {
  firstNonEmpty,
  languageNotice,
  matchesRenderedPrompt,
  matchesSubmittedText,
} from '../shared/strings.ts';
import {
  DELIVERY_TIMEOUT_MS,
  type ComposerControl,
  type ComposerControlKind,
  type ComposerControlOption,
  type PageIssue,
  type ProviderOverlay,
  type SnapshotAssistantMessage,
  type SnapshotMessage,
} from '../shared/models.ts';
import { codeHeader, codeText, editorCode, type CodeBlock } from './code-block.ts';
import {
  getElementInnerText,
  getElementTitle,
  getFirstSelectedOption,
  hasCheckVisibility,
  isDisabledElement,
  isElement,
  isHTMLAnchorElement,
  isHTMLIFrameElement,
  isHTMLInputElement,
  isHTMLOptionElement,
  isHTMLSelectElement,
  isHTMLTextAreaElement,
  isTextNode,
  tryClickElement,
  tryFocusElement,
  tryHidePopover,
  tryInsertTextCommand,
  tryShowPopover,
} from './dom-guards.ts';
import { readAnswer } from './provider-answer.ts';

const languageNames = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });

interface PrivateStateInfo {
  readonly verified: boolean;
  readonly evidence: string;
  readonly overlay?: ProviderOverlay;
}

export interface FileCardInfo {
  readonly title: string;
  readonly subtitle: string;
  readonly csv?: true;
}

interface AdapterEventLike {
  readonly type?: string;
  readonly key?: string;
  readonly shiftKey?: boolean;
  readonly isComposing?: boolean;
  readonly target: EventTarget | null;
}

export interface AdapterWindowLike {
  readonly location?: { readonly pathname: string; readonly origin?: string };
  readonly crypto?: { readonly randomUUID?: () => string };
  readonly getComputedStyle?: (element: Element) => CSSStyleDeclaration;
  readonly getSelection?: () => Selection | null;
  readonly HTMLTextAreaElement?: typeof HTMLTextAreaElement;
  readonly Event?: typeof Event;
  readonly DataTransfer?: typeof DataTransfer;
  readonly ClipboardEvent?: typeof ClipboardEvent;
  readonly PointerEvent?: new (type: string, init?: PointerEventInit) => Event;
  readonly MouseEvent?: typeof MouseEvent;
  readonly KeyboardEvent?: new (type: string, init?: KeyboardEventInit) => Event;
}

interface CapturedSnapshot {
  readonly routeKey: string;
  readonly messages: SnapshotMessage[];
  readonly stale: boolean;
}

export interface ProviderDomAdapter {
  privateState(): PrivateStateInfo;
  pageIssue(): PageIssue;
  enablePrivate(): boolean;
  deferAnnouncement(): void;
  dismissSidebar(force?: boolean): boolean;
  syncRouteNodes(): void;
  snapshot(withKeys?: boolean): CapturedSnapshot;
  messages(withKeys?: boolean): SnapshotMessage[];
  fill(value: string): boolean;
  send(value: string, expiresAt: number, expectedRouteKey?: string): Promise<void>;
  generating(status?: Element | null): boolean;
  generation(status: Element | null): { generating: boolean; stopKey: string };
  isStopEvent(target: EventTarget | null): boolean;
  stop(key: string, expiresAt: number, expectedRouteKey: string): void;
  interruption(): ProviderStatePayload['interruption'];
  emptyReply(): boolean;
  accountChanged(): boolean;
  usageLimit(): string;
  composerControls(): ComposerControl[];
  readControlOptions(kind: ComposerControlKind): Promise<ComposerControlOption[]>;
  selectControl(kind: ComposerControlKind, targetLabel: string): Promise<boolean>;
  showResult(key: string, inline: boolean): Element;
  closeResult(): void;
  resultOpen(): boolean;
  composer(): Element | undefined;
  fileCard(node: Element): string | undefined;
  fileCardInfo(node: Element): FileCardInfo | null;
  fileControl(node: Element, root: Element): Element;
  activityRoots(root: Element): Set<Element>;
  claudeStatus(): Element | undefined;
  claudeActivity(group?: Element): string;
  currentActivity(group?: Element | null): string;
  readonly claudeStatusSelector: string;
  observeSend(): void;
  isSendEvent(event: AdapterEventLike): boolean;
  isSaveEvent(event: AdapterEventLike): boolean;
}

// A launch URL is a hint, never proof of private mode.
export function createAdapter(
  provider: ProviderId,
  doc: Document,
  win: AdapterWindowLike,
): ProviderDomAdapter {
  const baseMessages =
    '[data-message-author-role], [data-message-role], [data-testid="user-message"], [data-testid="assistant-message"], .font-user-message, .font-claude-message, [data-testid="user-message-content"], [data-testid="assistant-message-content"], [data-message-author="assistant"], [data-message-author="user"]';
  const userSelector =
    '[data-message-author-role="user"],[data-message-role="user"],[data-message-author="user"],[data-testid^="user-message"],[data-turn="user"],[data-user-message-bubble],.bg-user-message,.font-user-message,user-query,[data-test-id="user-query"]';
  const chatgptTurns =
    '[data-user-message-bubble], [data-response-body], [data-dil-response], [data-markdown-text-style], .thread-scroll-container .bg-user-message, .thread-scroll-container [data-turn="assistant"], .thread-scroll-container .markdown, [data-turn="user"], [data-turn="assistant"]';
  const geminiMessages =
    'user-query, model-response, [data-test-id="user-query"], [data-test-id="model-response"]';
  const messageSelector =
    provider === CHATGPT_ID
      ? `${baseMessages}, ${chatgptTurns}`
      : provider === GEMINI_ID
        ? `${baseMessages}, ${geminiMessages}`
        : baseMessages;

  const text = (node: Element): string => getElementInnerText(node).trim();
  const visible = (node: Element): boolean => {
    if (node.closest('[hidden], [aria-hidden="true"]')) return false;
    if (hasCheckVisibility(node)) return node.checkVisibility({ visibilityProperty: true });
    const style = win.getComputedStyle?.(node);
    return !style || (style.display !== 'none' && style.visibility !== 'hidden');
  };
  const chatContent = `${messageSelector}, article[data-testid^="conversation-turn"], [contenteditable="true"], textarea, [data-just-chat-result]`;
  const viewerHeader = 'header[data-viewer-density][data-testid]';
  const chrome = (node: Element): boolean =>
    !node.closest(
      `${chatContent}, ${viewerHeader}, dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"]`,
    );
  const all = (selector: string): Element[] => [...doc.querySelectorAll(selector)].filter(visible);
  const firstMatching = (selectors: readonly string[]): Element | undefined => {
    for (const selector of selectors) {
      const match = all(selector).find(
        node =>
          !node.closest(
            `${messageSelector}, dialog, [role="dialog"], [aria-modal="true"], [data-just-chat-result]`,
          ),
      );
      if (match) return match;
    }
    return undefined;
  };
  // ChatGPT displays a textarea before the editor can accept a send. Keep
  // guarding native gestures there, but never fill it from Unified chat.
  const pendingEditor = 'textarea#pending-home-input';
  const composer = (): Element | undefined =>
    provider === GEMINI_ID
      ? firstMatching([
          'input-area-v2 rich-textarea .ql-editor[contenteditable="true"]',
          'input-area-v2 rich-textarea [contenteditable="true"]',
          'rich-textarea .ql-editor[contenteditable="true"]',
          'rich-textarea [contenteditable="true"][role="textbox"]',
          'rich-textarea [contenteditable="true"]',
          '.ql-editor[contenteditable="true"][role="textbox"]',
          '[contenteditable="true"][role="textbox"]',
        ])
      : all(
          provider === CHATGPT_ID
            ? `#prompt-textarea, textarea[data-testid="prompt-textarea"]:not(${pendingEditor}), form .ProseMirror[contenteditable="true"]`
            : provider === CLAUDE_ID
              ? '[contenteditable="true"][role="textbox"], .ProseMirror[contenteditable="true"], [data-testid="chat-input"][contenteditable="true"], fieldset textarea[placeholder]'
              : 'textarea[placeholder], [contenteditable="true"][role="textbox"], .ProseMirror[contenteditable="true"]',
        )[0];

  const deferredAnnouncements = new WeakSet<Element>();
  const openedGeminiMenus = new WeakSet<Element>();
  const collapsedSidebarAt = new WeakMap<Element, number>();

  function dismissSidebar(force = false): boolean {
    if (provider !== GEMINI_ID) return false;
    const closeBtn = all(
      'button[aria-label="Close sidebar"], [data-test-id="side-nav-menu-button"][aria-expanded="true"], [data-testid="side-nav-menu-button"][aria-expanded="true"]',
    ).find(
      btn => chrome(btn) && !isDisabledElement(btn) && btn.getAttribute('aria-disabled') !== 'true',
    );
    if (!closeBtn) return false;
    const now = Date.now();
    if (now - (collapsedSidebarAt.get(closeBtn) ?? 0) < 400) return false;
    let shouldClose = force;
    if (!shouldClose) {
      // Once Temporary Chat is active (via its in-thread header, or verified while
      // an overlay drawer hides bard-sidenav-content), collapse Gemini's open sidebar
      // so narrow inline layout widths cannot trap main content behind aria-hidden.
      const overlayHidden = Boolean(doc.querySelector('bard-sidenav-content[aria-hidden="true"]'));
      const activeHeader = [
        ...doc.querySelectorAll(
          '[data-test-id="chat-history-container"] > .temporary-chat-header, .temporary-chat-header',
        ),
      ].find(
        el =>
          chrome(el) &&
          /^temporary chat$/i.test(text(el)) &&
          !el.closest('[hidden]') &&
          (!hasCheckVisibility(el) || el.checkVisibility({ visibilityProperty: true })),
      );
      if (activeHeader) {
        shouldClose =
          visible(activeHeader) ||
          Boolean(activeHeader.closest('bard-sidenav-content[aria-hidden="true"]'));
      } else if (overlayHidden) {
        shouldClose =
          privateState().verified ||
          [
            ...doc.querySelectorAll('bard-sidenav-content[aria-hidden="true"] button[aria-label]'),
          ].some(
            btn =>
              chrome(btn) &&
              !btn.closest('[hidden]') &&
              /^(?:turn off|disable|exit|leave|close) temporary(?: chat| mode)?$/i.test(
                (btn.getAttribute('aria-label') ?? '').trim(),
              ),
          );
      }
    }
    if (!shouldClose) return false;
    collapsedSidebarAt.set(closeBtn, now);
    clickElement(closeBtn);
    return true;
  }
  function announcementButton(): Element | undefined {
    const pathname = win.location?.pathname.replace(/\/$/, '') ?? '';
    if (provider !== MISTRAL_ID || !['/work/temporary-chat', '/incognito'].includes(pathname)) {
      return undefined;
    }
    for (const dialog of all('dialog[open],[role="dialog"],[aria-modal="true"]')) {
      if (
        dialog.closest(messageSelector) ||
        !text(dialog).includes('New Connectors, powered by MCP')
      ) {
        continue;
      }
      const buttons = [...dialog.querySelectorAll('button')].filter(visible);
      if (buttons.some(button => text(button) === 'View Connectors')) {
        const later = buttons.find(button => text(button) === 'Later');
        if (later) return later;
      }
    }
    return undefined;
  }

  function clickElement(el: Element): void {
    tryClickElement(el);
  }

  function deferAnnouncement(): void {
    const later = announcementButton();
    if (later && !isDisabledElement(later) && !deferredAnnouncements.has(later)) {
      deferredAnnouncements.add(later);
      clickElement(later);
    }
  }

  function privateState(indicators = all): PrivateStateInfo {
    if (provider === MISTRAL_ID) {
      // Vibe renders a native exit link only while its Temporary Chat is active.
      const route = win.location?.pathname.replace(/\/$/, '') ?? '';
      const onTemporaryRoute = route === '/work/temporary-chat' || route === '/incognito';
      const exit = onTemporaryRoute
        ? indicators('a[href][aria-label]').find(link => {
            const aria = link.getAttribute('aria-label') ?? '';
            return (
              chrome(link) &&
              !link.closest('[role="menu"], [role="menuitem"]') &&
              /^exit (?:temporary chat|incognito(?: chat)?)$/i.test(aria)
            );
          })
        : undefined;
      return exit && !announcementButton()
        ? {
            verified: true,
            evidence: firstNonEmpty(exit.getAttribute('aria-label'), 'Temporary Chat'),
          }
        : { verified: false, evidence: 'Waiting for Mistral’s Temporary Chat controls' };
    }
    if (provider === GEMINI_ID) {
      const geminiTempControlLabel =
        /^(?:(?:turn on|turn off|start|enable|disable|exit|leave|close|toggle|new)\s+(?:a\s+)?)?temporary(?:\s+chat|\s+mode)?$/i;
      const isOffControl = (el: Element): boolean =>
        el.getAttribute('aria-pressed') === 'false' ||
        el.getAttribute('aria-checked') === 'false' ||
        el.getAttribute('aria-selected') === 'false' ||
        el.getAttribute('data-state') === 'off' ||
        el.getAttribute('data-active') === 'false';
      const controls = all('button, [role="switch"], [role="checkbox"], [role="button"]').filter(
        control =>
          chrome(control) &&
          !control.closest(
            'a[href], [role="menu"], [role="menuitem"], [role="listbox"], [role="option"]',
          ),
      );
      let explicitOff = false;
      let sidebarExplicitOff = false;
      for (const control of controls) {
        const aria = (control.getAttribute('aria-label') ?? '').trim();
        const title = (control.getAttribute('title') ?? '').trim();
        const txt = text(control);
        const isTempControl =
          control.matches('[data-test-id="temp-chat-button"], [data-testid="temp-chat-button"]') ||
          [aria, title, txt].some(label => Boolean(label) && geminiTempControlLabel.test(label));
        if (!isTempControl) continue;
        if (isOffControl(control)) {
          if (control.closest('bard-sidenav, side-navigation-content, nav, [role="navigation"]')) {
            sidebarExplicitOff = true;
          } else {
            explicitOff = true;
          }
          continue;
        }
        const ariaCurrent = control.getAttribute('aria-current') ?? '';
        if (
          control.getAttribute('aria-pressed') === 'true' ||
          control.getAttribute('aria-checked') === 'true' ||
          control.getAttribute('aria-selected') === 'true' ||
          ariaCurrent === 'true' ||
          ariaCurrent === 'page' ||
          control.getAttribute('data-state') === 'on' ||
          control.getAttribute('data-active') === 'true'
        ) {
          return { verified: true, evidence: 'temporary control is enabled' };
        }
        if (/^(?:turn off|disable|exit|leave|close) temporary(?: chat| mode)?$/i.test(aria)) {
          return { verified: true, evidence: 'Native temporary mode control' };
        }
      }
      if (explicitOff) return { verified: false, evidence: 'Temporary chat toggle is off' };
      // Dedicated active-only top-bar indicators remain visible during an active
      // Temporary Chat even after the sidebar "Temporary chat" launcher becomes unpressed.
      const activeTopBarLabels = all(
        'top-bar-actions *, [data-test-id="chat-history-container"] > .temporary-chat-header, .temporary-chat-header, [data-test-id="temporary-chat-label"], [data-testid="temporary-chat-label"], [data-test-id="temp-chat-indicator"], [data-test-id="temp-chat-header"], temp-chat-header, temporary-chat-indicator',
      );
      for (const label of activeTopBarLabels) {
        if (!chrome(label) || !/^temporary chat$/i.test(text(label))) continue;
        if (
          label.closest(
            'a[href], [role="menu"], [role="menuitem"], [role="listbox"], [role="option"]',
          )
        ) {
          continue;
        }
        const interactive = label.closest(
          'button, [role="button"], [role="switch"], [role="checkbox"]',
        );
        if (interactive) {
          if (!label.closest('top-bar-actions .center-section') || isOffControl(interactive)) {
            continue;
          }
        }
        return { verified: true, evidence: text(label) };
      }
      if (sidebarExplicitOff) return { verified: false, evidence: 'Temporary chat toggle is off' };
      const labels = all('header *, [role="banner"] *');
      for (const label of labels) {
        if (
          chrome(label) &&
          /^temporary chat$/i.test(text(label)) &&
          !label.closest(
            'button, a, [role="button"], [role="menu"], [role="menuitem"], [role="listbox"], [role="option"]',
          )
        ) {
          return { verified: true, evidence: text(label) };
        }
      }
      const banners = all(
        '[data-test-id="temp-chat-banner"], [data-test-id="temporary-chat-banner"], temp-chat-banner, temporary-chat-banner',
      );
      for (const banner of banners) {
        if (
          chrome(banner) &&
          /\btemporary chat/i.test(text(banner)) &&
          !banner.closest(
            'button, a, [role="button"], [role="menu"], [role="menuitem"], [role="listbox"], [role="option"]',
          )
        ) {
          return { verified: true, evidence: 'Temporary chat' };
        }
      }
      return { verified: false, evidence: 'Waiting for Gemini’s Temporary chat indicator' };
    }
    const privateWord = provider === CLAUDE_ID ? 'incognito' : 'temporary';
    const exactLabel = provider === CLAUDE_ID ? /^incognito chat$/i : /^temporary chat$/i;
    const controls = indicators('button, [role="switch"], [role="checkbox"]').filter(chrome);
    for (const control of controls) {
      const label =
        `${control.getAttribute('aria-label') ?? ''} ${control.getAttribute('title') ?? ''} ${text(control)}`.trim();
      if (!new RegExp(`\\b${privateWord}\\b`, 'i').test(label)) continue;
      if (
        control.getAttribute('aria-pressed') === 'true' ||
        control.getAttribute('aria-checked') === 'true' ||
        control.getAttribute('data-state') === 'on'
      ) {
        return { verified: true, evidence: `${privateWord} control is enabled` };
      }
      if (
        new RegExp(`^(turn off|disable|exit) ${privateWord}( chat| mode)?$`, 'i').test(
          control.getAttribute('aria-label') ?? '',
        )
      ) {
        return { verified: true, evidence: `Native ${privateWord} mode control` };
      }
    }
    // Restrict label detection to UI landmarks, outside the conversation, so a
    // user/model message containing "Incognito chat" cannot unlock sending.
    const labels = indicators(
      'header *, nav *, [role="banner"] *, h1, [data-testid="incognito-chat-label"], [data-testid="temporary-chat-label"]',
    );
    for (const label of labels) {
      if (
        chrome(label) &&
        exactLabel.test(text(label)) &&
        !label.closest('button, [role="menu"], [role="menuitem"]')
      ) {
        return { verified: true, evidence: text(label) };
      }
    }
    return unverifiedState();
  }

  // An overlay can explain a missing private mode indicator, never replace it.
  function unverifiedState(): PrivateStateInfo {
    const buttonLabel = (el: Element): string =>
      firstNonEmpty(el.getAttribute('aria-label'), getElementTitle(el), text(el)).trim();
    if (provider === CHATGPT_ID) {
      // The narrow spreadsheet viewer can show just its header and download action.
      const viewer =
        all(viewerHeader).some(header => !header.closest(chatContent)) ||
        all('button, [role="button"]').some(
          button => !button.closest(chatContent) && /^close viewer$/i.test(buttonLabel(button)),
        );
      if (viewer) return { verified: false, overlay: 'file-viewer', evidence: 'File viewer open' };
    }
    if (provider === CLAUDE_ID) {
      for (const dialog of all(
        'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]',
      )) {
        if (
          dialog.closest(chatContent) ||
          !/download\s+file/i.test(`${dialog.getAttribute('aria-label') ?? ''} ${text(dialog)}`)
        )
          continue;
        const buttons = [...dialog.querySelectorAll('button, [role="button"]')]
          .filter(visible)
          .map(buttonLabel);
        if (
          buttons.some(label => /^cancel$/i.test(label)) &&
          buttons.some(label => /^download$/i.test(label))
        ) {
          return {
            verified: false,
            overlay: 'download-confirmation',
            evidence: 'Download confirmation',
          };
        }
      }
    }
    return { verified: false, evidence: 'Waiting for a native private-mode indicator' };
  }

  function pageIssue(): PageIssue {
    if (
      all('[role="alert"], [role="status"]').some(
        node =>
          chrome(node) &&
          /^(?:you[’']re offline|no internet connection|connection lost)\b/i.test(text(node)),
      )
    )
      return 'offline';
    const controls = all('button, a, [role="button"]').filter(chrome);
    const label = (node: Element): string =>
      firstNonEmpty(node.getAttribute('aria-label'), text(node)).trim();
    if (
      all('h1, h2, [role="heading"], legend').some(
        node =>
          chrome(node) &&
          /\b(?:terms of (?:use|service)|terms and conditions|consent|before you continue)\b/i.test(
            text(node),
          ),
      ) &&
      controls.some(node =>
        /^(?:i agree|accept(?: all)?|agree(?: and continue)?|reject all|continue)$/i.test(
          label(node),
        ),
      )
    )
      return 'consent';
    if (
      controls.some(node =>
        /^(?:log in|sign in|anmelden|einloggen|se connecter|iniciar sesión)(?: or sign up)?$/i.test(
          label(node),
        ),
      ) ||
      all(
        'form input[type="password"], form input[autocomplete="username"], form input[type="email"]',
      ).some(chrome)
    )
      return 'sign-in';
    return unsupportedLanguage() ? 'language' : '';
  }

  function unsupportedLanguage(): boolean {
    const tag = doc.documentElement.getAttribute('lang')?.trim();
    if (!tag) return false;
    try {
      const language = new Intl.Locale(tag).language;
      // Mixed, nonlinguistic and unknown tags don't identify the language of the controls.
      if (!language || ['en', 'mul', 'zxx'].includes(language)) return false;
      return languageNames.of(language) !== undefined;
    } catch {
      return false;
    }
  }

  function enablePrivate(): boolean {
    deferAnnouncement();
    const state = privateState();
    if (state.verified) return true;
    if (state.overlay) return false;
    if (announcementButton()) return false;
    if (provider === GEMINI_ID) {
      const signedOut = all('button, a, [role="button"]').some(
        control =>
          chrome(control) &&
          /^(?:sign in|log in|anmelden|einloggen|se connecter|iniciar sesión)$/i.test(
            firstNonEmpty(control.getAttribute('aria-label'), text(control)).trim(),
          ),
      );
      if (signedOut) return false;
      const controls = all('button, [role="switch"], [role="menuitem"], [role="button"]').filter(
        control => chrome(control) && !control.closest('a[href]'),
      );
      const target = controls.find(control => {
        if (isDisabledElement(control) || control.getAttribute('aria-disabled') === 'true') {
          return false;
        }
        const label = firstNonEmpty(
          control.getAttribute('aria-label'),
          control.getAttribute('title'),
          text(control),
        ).trim();
        const ariaCurrent = control.getAttribute('aria-current') ?? '';
        const inactive =
          control.getAttribute('aria-pressed') !== 'true' &&
          control.getAttribute('aria-checked') !== 'true' &&
          control.getAttribute('aria-selected') !== 'true' &&
          ariaCurrent !== 'true' &&
          ariaCurrent !== 'page';
        if (!inactive) return false;
        return (
          control.matches('[data-test-id="temp-chat-button"], [data-testid="temp-chat-button"]') ||
          /^(?:start|enable|turn on|new|toggle|open) (?:a )?temporary(?: chat| mode)?$/i.test(
            label,
          ) ||
          /^temporary(?: chat)?$/i.test(label)
        );
      });
      if (target) {
        clickElement(target);
        return true;
      }
      const sidebarOpen = all(
        'button[aria-label="Close sidebar"], [aria-label="Close sidebar"]',
      ).some(chrome);
      const menu = !sidebarOpen
        ? controls.find(
            control =>
              !isDisabledElement(control) &&
              control.getAttribute('aria-disabled') !== 'true' &&
              !openedGeminiMenus.has(control) &&
              (control.matches(
                '[data-test-id="side-nav-menu-button"][aria-expanded="false"], [data-testid="side-nav-menu-button"][aria-expanded="false"], [data-test-id="side-nav-sparkle-button"], side-nav-sparkle-button button',
              ) ||
                (/^(?:main menu|expand menu|open menu|open navigation|open sidebar)$/i.test(
                  firstNonEmpty(
                    control.getAttribute('aria-label'),
                    control.getAttribute('title'),
                  ).trim(),
                ) &&
                  control.getAttribute('aria-expanded') !== 'true')),
          )
        : undefined;
      if (menu) {
        openedGeminiMenus.add(menu);
        clickElement(menu);
      }
      return false;
    }
    const word = provider === CLAUDE_ID ? 'incognito' : 'temporary';
    const controls = all('button, [role="switch"], [role="menuitem"]').filter(chrome);
    const target = controls.find(control => {
      const label = firstNonEmpty(
        control.getAttribute('aria-label'),
        control.getAttribute('title'),
        text(control),
      ).trim();
      return (
        new RegExp(`^(start|enable|turn on|new|toggle) (an? )?${word}( chat| mode)?$`, 'i').test(
          label,
        ) ||
        (new RegExp(`^${word}( chat)?$`, 'i').test(label) &&
          (control.getAttribute('aria-pressed') === 'false' ||
            control.getAttribute('aria-checked') === 'false'))
      );
    });
    if (target) clickElement(target);
    return Boolean(target);
  }

  const keys = new WeakMap<Element, string>();
  let submission:
    | {
        text: string;
        existing: WeakSet<Element>;
        last: Element | undefined;
        expiresAt: number;
      }
    | undefined;
  let sequence = 0;
  let liveNodes = new Map<string, Element>();
  const documentKey = win.crypto?.randomUUID?.() ?? String(Math.random());
  function observeSend(): void {
    const input = composer();
    if (!input) return;
    // A native send can contain formatting. Its visible text helps identify
    // repeated turns, but never authorizes a click from the unified composer.
    const text = isHTMLTextAreaElement(input)
      ? input.value
      : (readInputValue(input) ?? getElementInnerText(input)).trim();
    if (!text || generating()) return;
    const nodes = messageNodes();
    // Only the next delivery window can belong to this gesture.
    submission = {
      text,
      existing: new WeakSet(nodes),
      last: nodes.at(-1),
      expiresAt: Date.now() + DELIVERY_TIMEOUT_MS,
    };
  }

  function nodeKey(node: Element): string {
    const existing = keys.get(node);
    if (existing !== undefined) return existing;
    const created = `${documentKey}/node/${String(++sequence)}`;
    keys.set(node, created);
    return created;
  }

  function boundKey(raw: string): string {
    if (raw.length <= 240) return raw;
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ ch, 0x85ebca6b) >>> 0;
    }
    const suffix = `~${h1.toString(36)}-${h2.toString(36)}`;
    return `${raw.slice(0, 240 - suffix.length)}${suffix}`;
  }

  function turnKey(node: Element, role: 'user' | 'assistant', fallback = node): string {
    // Claude remounts rows as they scroll into view. A prompt and its reply share a turn key.
    if (provider === CLAUDE_ID) {
      const key = node.closest('[data-turn-key]')?.getAttribute('data-turn-key')?.trim();
      if (key) return boundKey(`${documentKey}/${role}/turn/${key}`);
    }
    const message =
      node.closest('[data-message-id], [data-response-id]') ??
      node.querySelector('[data-message-author-role][data-message-id]');
    const turn = node.closest('[data-turn-id],article[data-testid^="conversation-turn-"]');
    const uniqueTurnId = turn?.getAttribute('data-turn-id')?.trim() ?? '';
    const positionalTurn =
      !uniqueTurnId &&
      turn !== null &&
      /^conversation-turn-[0-9]+$/.test(turn.getAttribute('data-testid') ?? '');
    const turnIdentity = uniqueTurnId || (positionalTurn ? nodeKey(turn) : '');
    const native = firstNonEmpty(
      provider === CHATGPT_ID ? turnIdentity : null,
      message?.getAttribute('data-message-id'),
      message?.getAttribute('data-response-id'),
      turnIdentity,
    );
    return boundKey(native ? `${documentKey}/${role}/${native}` : nodeKey(fallback));
  }

  const widgetSelector =
    'iframe,canvas,video,audio,img,form,input,select,[role="tablist"],[role="switch"],[data-testid*="artifact" i],[data-test-id*="artifact" i],immersive-entry-chip';
  const fileSelector =
    '[data-testid*="file-card"],[data-testid*="artifact"],[data-test-id*="immersive"],[data-test-id*="canvas"],[data-test-id*="artifact"],immersive-entry-chip,a[href],button,[role="button"],[role="link"],[tabindex],[class*="cursor-pointer"]';
  const proseSelector =
    '.markdown,.markdown-main-panel,.prose,.standard-markdown,.progressive-markdown,[data-markdown-text-style],[data-testid="message-content"],message-content';
  const taskStatusSelector =
    '[data-testid="thinking-status"],[data-testid="reasoning-status"],[data-testid="search-status"],[data-testid="tool-activity"]';
  const claudeStatusSelector = provider === CLAUDE_ID ? '[data-cds="TurnStatus"]' : '';
  const puaGlyph = /^[\uE000-\uF8FF\u{F0000}-\u{FFFFD}]$/u;
  const replyActionPattern =
    /^(?:(?:copy (?:answer|response|message|text|markdown|to clipboard)|download code|read aloud|retry|regenerate|rewrite|try again|switch model|change model|good response|bad response|thumbs? (?:up|down)|give (?:positive|negative) feedback|(?:not )?helpful|like|dislike|report(?: issue)?|share(?:\s*&\s*export| message| link)?|(?:show )?more (?:actions|options|menu)|edit(?: message| prompt)?|branch(?: in new chat)?|continue generating)\b|(?:listen|redo(?: response)?|modify response|double-check response|export to docs|draft in gmail|show drafts|view other drafts)$)/i;
  const progressPattern =
    /^(?:(?:show|hide) (?:thinking|thoughts?)\b|thinking\b|thought for \d+|reasoned for \d+|reasoning\b|searching\b|searched \d+|analyzing\b|analyzed\b|(?:read|created|used|ran|running|creating|reading|publishing|writing|browsing|checking|viewing) (?:a |an |\d+ |the )?.*(?:file|tool|command|artifact|source|site|page|web|code))|\b\d+\s*(?:m(?:\s*\d+s)?|s)\s*[⌄⌃]?$/i;
  const diagramControlPattern = /^(?:code view|preview|expand preview|full\s?screen|zoom)/i;

  function claudeStatus(): Element | undefined {
    if (!claudeStatusSelector) return undefined;
    const allMsgs = all(messageSelector).filter(
      node => !node.parentElement?.closest(messageSelector),
    );
    for (const node of [...allMsgs].reverse()) {
      if (node.matches(userSelector)) break;
      const groups = node.querySelectorAll(`${claudeStatusSelector}[data-state="busy"]`);
      if (groups.length) return groups[groups.length - 1];
    }
    return undefined;
  }

  function claudeActivity(group: Element | undefined = claudeStatus()): string {
    if (!group) return '';
    const title = group
      .querySelector(':scope > [data-cds-row-title]')
      ?.getAttribute('data-cds-row-title')
      ?.trim();
    const spoken = group.querySelector(':scope > [role="status"]')?.textContent.trim();
    if (title) return title;
    if (spoken) return spoken;
    return '';
  }

  function cleanActivityLabel(raw: string): string {
    let label = raw.replace(/\s+/g, ' ').trim();
    if (!label) return '';
    const half = Math.floor(label.length / 2);
    if (label.length % 2 === 0 && half >= 4 && label.slice(0, half) === label.slice(half)) {
      label = label.slice(0, half);
    }
    label = label
      .replace(/\s+\d+\s*(?:m(?:\s*\d+s)?|s)\s*[⌄⌃›»]?$/i, '')
      .replace(/\s*[⌄⌃›»]$/, '')
      .trim();
    return label.slice(0, 160);
  }

  function currentActivity(group: Element | null | undefined = claudeStatus()): string {
    if (provider === CLAUDE_ID) return claudeActivity(group ?? undefined);
    const allMsgs = all(messageSelector).filter(
      node => !node.parentElement?.closest(messageSelector),
    );
    const latest = allMsgs.at(-1);
    if (!latest || latest.matches(userSelector)) return '';
    const turn =
      latest.closest(
        'article[data-testid^="conversation-turn"],[data-turn="assistant"],[data-turn-id],[data-talvt-turn-state]',
      ) ?? latest;
    const statusNodes = [
      ...turn.querySelectorAll(
        '[data-testid*="thinking" i],[data-testid*="reasoning" i],[data-testid*="thought" i],[data-testid*="tool-use" i],[data-testid*="tool-call" i],[data-testid*="tool-activity" i],[data-testid*="search-status" i],[data-testid*="web-search-status" i],[data-test-id*="thinking" i],[data-test-id*="reasoning" i],[data-test-id*="thought-header" i],[data-test-id*="tool-use" i],[data-test-id*="tool-call" i],[data-test-id*="search-status" i],model-thoughts button,model-thoughts [role="status"],button,[role="button"],summary',
      ),
    ].filter(el => visible(el) && !el.closest(`${proseSelector},pre,code,iframe`));
    for (const el of [...statusNodes].reverse()) {
      const raw = firstNonEmpty(el.getAttribute('aria-label'), text(el))
        .replace(/\s+/g, ' ')
        .trim();
      if (
        !raw ||
        raw.length > 180 ||
        diagramControlPattern.test(raw) ||
        replyActionPattern.test(raw)
      ) {
        continue;
      }
      if (/^(?:show|hide)\s+(?:thinking|thoughts?)$/i.test(raw)) return 'Thinking';
      if (
        (provider === CHATGPT_ID && el.matches(taskStatusSelector)) ||
        /^(?:thinking\b|thought for \d+|reasoned for \d+|reasoning\b|searching\b|searched \d+|analyzing\b|analyzed\b|(?:running|creating|reading|writing|browsing|checking|using) )/i.test(
          raw,
        )
      ) {
        const cleaned = cleanActivityLabel(raw);
        if (cleaned) return cleaned;
      }
    }
    return '';
  }

  function isDiagramContainer(el: Element): boolean {
    const scope = el.closest('section,article,figure,div');
    if (!scope) return false;
    const buttons = [...scope.querySelectorAll('button,[role="button"]')];
    return buttons.some(b =>
      diagramControlPattern.test(
        firstNonEmpty(b.getAttribute('aria-label'), getElementTitle(b), text(b)).trim(),
      ),
    );
  }

  function isCodeHeaderCopy(button: Element): boolean {
    const parent = button.parentElement;
    if (!parent) return false;
    if (parent.parentElement?.querySelector('pre')) return true;
    const next = parent.nextElementSibling;
    return Boolean(next && (next.matches('pre') || next.querySelector('pre')));
  }

  function activityRoots(root: Element): Set<Element> {
    const omit = new Set<Element>(
      claudeStatusSelector ? root.querySelectorAll(claudeStatusSelector) : [],
    );
    for (const el of root.querySelectorAll(
      '[data-testid*="thinking" i],[data-testid*="reasoning" i],[data-testid*="thought" i],[data-testid*="tool-use" i],[data-testid*="tool-call" i],[data-testid*="tool-activity" i],[data-testid*="search-status" i],[data-testid*="web-search-status" i],[data-testid*="message-actions" i],[data-testid*="response-actions" i],[data-testid*="action-bar" i],[data-testid*="turn-action" i],[data-testid*="feedback" i],[data-testid="copy-turn-action-button"],[data-testid="good-response-turn-action-button"],[data-testid="bad-response-turn-action-button"],[data-testid="voice-play-turn-action-button"],model-thoughts,message-actions,response-actions,tts-control,feedback-buttons,thumb-up-button,thumb-down-button,[data-test-id*="thought" i],[data-test-id*="thinking" i],[data-test-id*="tool-use" i],[data-test-id*="tool-call" i],[data-test-id*="message-actions" i],[data-test-id*="response-actions" i],[data-test-id*="feedback" i],[data-test-id*="copy-button" i],[data-test-id*="more-menu" i],[data-test-id*="share" i]',
    )) {
      if (!el.closest('pre,code')) omit.add(el);
    }
    if (provider === GEMINI_ID) {
      for (const el of root.querySelectorAll(
        '.cdk-visually-hidden, animate-button, download-generated-image-button, generated-image copy-button, generated-image mat-menu, election-info-disclaimer, finance-info-disclaimer, sensitive-memories-banner, freemium-rag-disclaimer',
      )) {
        if (!el.closest('pre,code')) omit.add(el);
      }
    }
    for (const button of root.querySelectorAll(
      'button,[role="button"],summary,[aria-expanded],[aria-controls]',
    )) {
      if (button.closest(`${proseSelector},pre,code`)) continue;
      const aria = firstNonEmpty(
        button.getAttribute('aria-label'),
        button.getAttribute('title'),
      ).trim();
      const rawText = text(button);
      const label = [aria, rawText].filter(Boolean).join(' ').replace(/\s+/g, ' ');
      if (diagramControlPattern.test(aria) || diagramControlPattern.test(rawText)) continue;
      const progress = progressPattern.test(label);
      const bareCopy =
        /^copy$/i.test(label) && !isDiagramContainer(button) && !isCodeHeaderCopy(button);
      const replyAction = replyActionPattern.test(label) || bareCopy;
      if (!progress && !replyAction) continue;
      omit.add(button.closest('details') ?? button);
      if (progress) {
        const controlsId = button.getAttribute('aria-controls');
        const body = controlsId ? doc.getElementById(controlsId) : null;
        if (body && root.contains(body)) omit.add(body);
        const sibling = button.nextElementSibling;
        if (
          sibling &&
          (sibling.matches('[role="region"],[data-state="open"]') ||
            (/^(?:thought|reasoned) for \d+/i.test(label) &&
              sibling.textContent.trim().startsWith(label)))
        ) {
          omit.add(sibling);
        }
      }
    }
    // Omit trailing icon-only provider action bars (e.g., Claude's PUA-glyph
    // copy/feedback row) without touching authored widgets or diagram toolbars.
    for (const group of root.querySelectorAll('div,footer,nav')) {
      if (omit.has(group) || group.closest(`${proseSelector},pre,code,table,form,svg`)) continue;
      const buttons = [...group.children].filter(el => el.matches('button,[role="button"]'));
      if (buttons.length < 2 || buttons.length !== group.children.length) continue;
      const allActionChrome = buttons.every(b => {
        if (omit.has(b)) return true;
        const aria = firstNonEmpty(b.getAttribute('aria-label'), b.getAttribute('title')).trim();
        const t = text(b);
        if (diagramControlPattern.test(aria) || diagramControlPattern.test(t)) return false;
        if (
          replyActionPattern.test(aria) ||
          replyActionPattern.test(t) ||
          /^copy$/i.test(aria || t)
        ) {
          return true;
        }
        const width =
          typeof b.getBoundingClientRect === 'function' ? b.getBoundingClientRect().width : 0;
        return (!t || puaGlyph.test(t)) && !aria && width <= 44;
      });
      if (allActionChrome) omit.add(group);
    }
    // Omit standalone provider timestamps (e.g. Mistral's trailing "10:51pm").
    if (provider === MISTRAL_ID) {
      for (const el of root.querySelectorAll('time,span,div,p')) {
        if (
          omit.has(el) ||
          el.childElementCount ||
          el.closest(`${proseSelector},pre,code,table,svg`)
        ) {
          continue;
        }
        if (/^\d{1,2}:\d{2}\s*[ap]m$/i.test(text(el))) omit.add(el);
      }
    }
    return omit;
  }

  function attachmentName(node: Element): string | undefined {
    if (!node.matches('button,div[role="button"],span[role="button"],span[role="link"]')) return;
    for (const raw of [node.getAttribute('aria-label'), getElementTitle(node), text(node)]) {
      if (!raw || raw.length > 450) continue;
      const name =
        /^(?:(?:open preview of|download)\s+)?([^/\\\r\n]+?\.(?:html?|csv|svg))\s*(?:↗|HTML(?: file · Ready to open)?|Spreadsheet)?$/i.exec(
          raw.trim(),
        )?.[1];
      if (name) return name;
    }
    return;
  }

  function cardButton(node: Element): Element | null {
    if (node.localName !== 'span' || !node.firstElementChild) return null;
    const button = node.querySelector(':scope > button[aria-label]');
    return button && attachmentName(button) ? button : null;
  }

  // The text link opens a provider drawer. Its matching card has a separate
  // download control that supplies the file to the isolated preview.
  function fileControl(node: Element, root: Element): Element {
    if (provider !== CHATGPT_ID) return node;
    const button = cardButton(node) ?? node;
    const name = attachmentName(button);
    if (!name) return node;
    const source = button.matches('span[role="link"]')
      ? [...root.querySelectorAll('span > button[aria-label]')].find(
          candidate => attachmentName(candidate) === name,
        )
      : button;
    const card = source?.parentElement;
    if (card && root.contains(card) && cardButton(card) === source) {
      const download = card.querySelector(
        'button[aria-label="Download file" i]:not(:disabled,[aria-disabled="true"])',
      );
      if (download) return download;
    }
    return source ?? button;
  }

  function fileCardInfo(node: Element): FileCardInfo | null {
    if (provider === CHATGPT_ID) {
      const name = attachmentName(cardButton(node) ?? node);
      if (name) {
        return /\.csv$/i.test(name)
          ? { title: name, subtitle: 'CSV preview', csv: true }
          : { title: name, subtitle: /\.svg$/i.test(name) ? 'SVG preview' : 'HTML preview' };
      }
    }
    if (!node.matches(fileSelector)) return null;
    if (isHTMLAnchorElement(node)) {
      const href = node.href || (node.getAttribute('href') ?? '');
      if (/^https?:/i.test(href)) {
        const parsed = URL.parse(href);
        if (!parsed || parsed.origin !== win.location?.origin) return null;
      }
    }
    if (
      provider === GEMINI_ID &&
      node.matches('immersive-entry-chip') &&
      node.querySelector('button,[role="button"],a[href]')
    ) {
      return null;
    }
    const label = text(node);
    const metadata = [
      label,
      node.getAttribute('aria-label'),
      getElementTitle(node),
      node.getAttribute('download'),
    ]
      .filter((v): v is string => Boolean(v))
      .join(' ');
    const rawHref = node.getAttribute('href') ?? '';
    const sandboxFile =
      node.matches('a[href^="sandbox:"]') && /\.(?:html?|svg|csv)(?:[?#]|$)/i.test(rawHref);
    const downloadLink = node.matches('a[download]') && /\.(?:html?|svg|csv)\b/i.test(metadata);
    const geminiCanvas =
      provider === GEMINI_ID &&
      (node.matches(
        'immersive-entry-chip,[data-test-id*="immersive"],[data-test-id*="canvas"],[data-test-id*="artifact"]',
      ) ||
        Boolean(node.closest('immersive-entry-chip'))) &&
      metadata.length < 450 &&
      /\b(?:code|interactive|artifact|canvas|preview|open)\b|\.(?:html?|svg|jsx|tsx)\b/i.test(
        metadata,
      );
    const providerCard =
      ((provider === CLAUDE_ID ||
        provider === GEMINI_ID ||
        node.matches(
          '[data-testid*="file"],[data-testid*="artifact"],[data-test-id*="file"],[data-test-id*="artifact"]',
        )) &&
        metadata.length < 450 &&
        /\b(?:code|interactive|artifact|canvas)\s*[·•]?\s*(?:html|svg|react|jsx|tsx)\b|\.(?:html?|svg)\b/i.test(
          metadata,
        )) ||
      geminiCanvas;
    if (!sandboxFile && !downloadLink && !providerCard) return null;
    const lines = label
      .split('\n')
      .map(l => l.trim())
      .filter(Boolean);
    const rawTitle = firstNonEmpty(
      lines.find(
        line =>
          /[\p{L}\d]/u.test(line) &&
          !/^(?:code|interactive|artifact|canvas)\s*[·•]?\s*(?:html|svg|react|jsx|tsx|preview|interactive)?$/i.test(
            line,
          ),
      ),
      node.getAttribute('aria-label'),
      node.getAttribute('download'),
      getElementTitle(node),
    ).trim();
    const title = rawTitle
      .replace(
        /\s+(?:code|interactive|artifact|canvas)\s*[·•]\s*(?:html|svg|react|jsx|tsx|preview|interactive)$/i,
        '',
      )
      .trim()
      .slice(0, 180);
    if (!title) return null;
    if (
      (downloadLink && /\.csv\b/i.test(metadata)) ||
      (sandboxFile && /\.csv(?:[?#]|$)/i.test(rawHref))
    ) {
      return { title, subtitle: 'CSV preview', csv: true };
    }
    const subtitle = /\breact|jsx|tsx\b/i.test(metadata)
      ? 'Interactive preview'
      : /\.svg\b|\bsvg\b/i.test(metadata)
        ? 'SVG preview'
        : /\bcode\s*[·•]?\s*html\b/i.test(metadata)
          ? 'HTML preview'
          : /\bcanvas\b/i.test(metadata)
            ? 'Interactive preview'
            : sandboxFile || downloadLink
              ? 'Interactive HTML'
              : 'HTML';
    return { title, subtitle };
  }

  function fileCard(node: Element): string | undefined {
    return fileCardInfo(node)?.title;
  }

  function containsWidget(root: Element, turn: Element, omit: Set<Element>): boolean {
    const candidates = (scope: Element, selector: string): Element[] =>
      [...scope.querySelectorAll(selector)].filter(node => {
        if (!omit.size) return true;
        for (let owner: Element | null = node; owner; owner = owner.parentElement) {
          if (omit.has(owner)) return false;
          if (owner === turn) break;
        }
        return true;
      });
    const extra =
      'iframe,canvas,[data-testid*="artifact" i],[data-test-id*="artifact" i],immersive-entry-chip';
    if (
      omit.size
        ? candidates(root, widgetSelector).length || candidates(turn, extra).length
        : Boolean(root.querySelector(widgetSelector) ?? turn.querySelector(extra))
    ) {
      return true;
    }
    if (candidates(turn, fileSelector).some(el => Boolean(fileCard(el)))) return true;
    const diagrams = candidates(root, 'svg').some(
      svg =>
        typeof svg.getBoundingClientRect === 'function' && svg.getBoundingClientRect().width >= 80,
    );
    return (
      diagrams ||
      candidates(root, 'button, [role="button"]').some(button => {
        // Mistral wraps each column name in a sort button. Keep its text.
        if (provider === MISTRAL_ID && button.matches('table.rich-table thead th > button'))
          return false;
        const label = firstNonEmpty(
          button.getAttribute('aria-label'),
          getElementTitle(button),
          text(button),
        ).trim();
        return (
          Boolean(label) &&
          !/^(?:(?:copy|download code|read aloud|good response|bad response|retry|regenerate|rewrite|(?:show )?more actions|(?:show )?more options|share|edit|thumbs? (?:up|down)|give (?:positive|negative) feedback|switch model)\b|(?:listen|redo(?: response)?|modify response|double-check response|export to docs|draft in gmail|show drafts|view other drafts|more menu)$)/i.test(
            label,
          )
        );
      })
    );
  }

  function readableWithoutOmit(
    root: Element,
    omit: ReadonlySet<Element>,
    blocks: ReadonlyMap<Element, CodeBlock>,
  ): string {
    if (isHTMLIFrameElement(root)) return root.title.trim();
    const parts: string[] = [];
    let output = '';
    const flush = (): void => {
      output += parts.join('').replace(/\n{3,}/g, '\n\n');
      parts.length = 0;
    };
    const skipMedia = new Set([
      'canvas',
      'svg',
      'img',
      'input',
      'select',
      'textarea',
      'annotation',
    ]);
    type Frame =
      | { readonly kind: 'node'; readonly node: Node }
      | { readonly kind: 'sep'; readonly value: string };
    const stack: Frame[] = [];
    for (let i = root.childNodes.length - 1; i >= 0; i--) {
      const child = root.childNodes[i];
      if (child) stack.push({ kind: 'node', node: child });
    }
    while (stack.length > 0) {
      const frame = stack.pop();
      if (!frame) break;
      if (frame.kind === 'sep') {
        parts.push(frame.value);
        continue;
      }
      const { node } = frame;
      if (node.nodeType === 3) {
        if (node.textContent) parts.push(node.textContent);
        continue;
      }
      if (
        !isElement(node) ||
        omit.has(node) ||
        node.matches(
          'script, style, template, noscript, [hidden], [aria-hidden="true"], [data-testid*="copy" i], .katex-html',
        )
      ) {
        continue;
      }
      const block = blocks.get(node);
      if (block) {
        parts.push('\n');
        flush();
        output += block.text;
        parts.push('\n');
        continue;
      }
      if (node.localName === 'iframe') {
        const title = isHTMLIFrameElement(node)
          ? node.title.trim()
          : (node.getAttribute('title') ?? '').trim();
        if (title) parts.push(`${title}\n`);
        continue;
      }
      if (skipMedia.has(node.localName)) continue;
      if (node.matches('button,[role="button"]')) {
        const btnLabel = firstNonEmpty(node.getAttribute('aria-label'), node.textContent).trim();
        if (replyActionPattern.test(btnLabel) || /^copy$/i.test(btnLabel)) continue;
      }
      if (/^(p|li|tr|pre|h[1-6]|br|div)$/.test(node.localName)) {
        stack.push({ kind: 'sep', value: '\n' });
      } else if (/^(td|th)$/.test(node.localName)) {
        stack.push({ kind: 'sep', value: ' ' });
      }
      for (let i = node.childNodes.length - 1; i >= 0; i--) {
        const child = node.childNodes[i];
        if (child) stack.push({ kind: 'node', node: child });
      }
    }
    flush();
    return output.trim();
  }

  type StaleTranscript = readonly (readonly [string, string])[];
  interface StaleTranscriptEntry {
    readonly originRouteKey: string | null;
    readonly transcript: StaleTranscript;
  }
  interface NativeIdMap {
    readonly messageId: string | null;
    readonly turnId: string | null;
    readonly dataId: string | null;
  }
  interface RouteOwnerInfo {
    readonly routeKey: string;
    readonly text: string;
    readonly nativeIds: NativeIdMap;
    readonly disjointAssistant: boolean;
  }
  interface QuarantinedNodeInfo {
    readonly originRouteKey: string | null;
    readonly nativeIds: NativeIdMap;
    readonly text: string;
    readonly contentOnly: boolean;
  }
  const MAX_STALE_TRANSCRIPTS = 8;
  const MAX_STALE_NATIVE_IDS = 512;
  const elementRouteOwners = new WeakMap<Element, RouteOwnerInfo>();
  const quarantinedStaleNodes = new WeakMap<Element, QuarantinedNodeInfo>();
  let observedRouteKey = nativeConversationKey(win.location?.pathname ?? '', provider);
  const visitedPersistentRoutes = new Set<string>();
  const routeOwnedState = new Map<
    string,
    {
      readonly nativeIds: Set<string>;
      readonly establishedAssistantIds: Set<string>;
      readonly firstUserText: string | null;
      readonly hasEstablishedExchange: boolean;
    }
  >();
  let ownedRouteNativeIds = new Set<string>();
  let establishedAssistantNativeIds = new Set<string>();
  let firstAcceptedUserTextOnRoute: string | null = null;
  let hasEstablishedExchangeOnRoute = false;
  let promotedFromNewTo: string | null = null;
  let lastObservedTranscript: StaleTranscript | null = null;
  let allowedFirstPromptOnRoute: { readonly routeKey: string; readonly text: string } | null = null;
  const staleRouteTranscripts: StaleTranscriptEntry[] = [];
  const staleNativeIds = new Map<string, string | null>();

  function isPersistentRouteKey(key: string): boolean {
    return key !== 'new' && key !== 'temporary' && !key.startsWith('other:');
  }

  function readNativeIds(node: Element): NativeIdMap {
    const read = (attr: string): string | null => (node.getAttribute(attr) ?? '').trim() || null;
    return {
      messageId: read('data-message-id'),
      turnId: read('data-turn-id'),
      dataId: read('data-id'),
    };
  }

  function nativeIdKeys(ids: NativeIdMap): string[] {
    const keys: string[] = [];
    if (ids.messageId) keys.push(`data-message-id:${ids.messageId}`);
    if (ids.turnId) keys.push(`data-turn-id:${ids.turnId}`);
    if (ids.dataId) keys.push(`data-id:${ids.dataId}`);
    return keys;
  }

  function hasAnyKey(keys: readonly string[], set: ReadonlySet<string>): boolean {
    return keys.some(k => set.has(k));
  }

  function recordStaleNativeIds(ids: ReadonlySet<string>, originRouteKey: string | null): void {
    for (const idKey of ids) {
      staleNativeIds.delete(idKey);
      staleNativeIds.set(idKey, originRouteKey);
    }
    while (staleNativeIds.size > MAX_STALE_NATIVE_IDS) {
      const oldest = staleNativeIds.keys().next().value;
      if (oldest === undefined) break;
      staleNativeIds.delete(oldest);
    }
  }

  function groupedAssistantTurnFor(node: Element): Element | null {
    if (provider !== CHATGPT_ID) return null;
    const turn = node.closest('[data-turn-id]');
    if (!turn) return null;
    if (
      turn.querySelector(
        '[data-user-message-bubble],[data-message-author-role="user"],[data-message-role="user"]',
      )
    ) {
      return null;
    }
    return turn;
  }

  function nodeAndTurnNativeIdKeys(node: Element): string[] {
    const keys = nativeIdKeys(readNativeIds(node));
    const turn = groupedAssistantTurnFor(node);
    if (turn && turn !== node) {
      for (const key of nativeIdKeys(readNativeIds(turn))) {
        if (!keys.includes(key)) keys.push(key);
      }
    }
    return keys;
  }

  function staleNativeIdOrigin(
    node: Element,
    routeKey: string,
  ): { readonly stale: boolean; readonly originRouteKey: string | null } {
    for (const idKey of nodeAndTurnNativeIdKeys(node)) {
      if (!staleNativeIds.has(idKey)) continue;
      const origin = staleNativeIds.get(idKey) ?? null;
      if (origin === null || origin !== routeKey) {
        return { stale: true, originRouteKey: origin };
      }
    }
    return { stale: false, originRouteKey: null };
  }

  function isReplacedNativeId(prev: NativeIdMap, cur: NativeIdMap): boolean {
    if (prev.messageId && cur.messageId) return prev.messageId !== cur.messageId;
    if (prev.turnId && cur.turnId) return prev.turnId !== cur.turnId;
    if (prev.dataId && cur.dataId) return prev.dataId !== cur.dataId;
    return false;
  }

  function isAssistantOverlappingStale(content: string, routeKey: string): boolean {
    return staleRouteTranscripts.some(
      e =>
        (e.originRouteKey === null || e.originRouteKey !== routeKey) &&
        e.transcript.some(
          ([sRole, sContent]) =>
            sRole === 'assistant' &&
            sContent.length > 0 &&
            (content === sContent || content.startsWith(sContent) || sContent.startsWith(content)),
        ),
    );
  }

  function quarantineNodes(
    nodes: readonly Element[],
    originRouteKey: string | null,
    contentOnly: boolean,
  ): void {
    for (const node of nodes) {
      const existing = quarantinedStaleNodes.get(node);
      if (!existing || (existing.contentOnly && !contentOnly)) {
        quarantinedStaleNodes.set(node, {
          originRouteKey,
          nativeIds: readNativeIds(node),
          text: text(node),
          contentOnly,
        });
      }
    }
  }

  function matchesAnyStaleTurnText(curText: string, routeKey: string): boolean {
    if (!curText) return false;
    for (const entry of staleRouteTranscripts) {
      if (entry.originRouteKey !== null && entry.originRouteKey === routeKey) continue;
      for (const [sRole, sContent] of entry.transcript) {
        if (!sContent) continue;
        if (curText === sContent) return true;
        if (sRole === 'assistant') {
          const overlapLen = Math.min(curText.length, sContent.length);
          if (
            (curText.startsWith(sContent) || sContent.startsWith(curText)) &&
            (curText.startsWith(sContent) || overlapLen >= 16)
          ) {
            return true;
          }
        }
      }
    }
    return false;
  }

  function isQuarantinedNodeStillStale(node: Element, routeKey: string): boolean {
    const q = quarantinedStaleNodes.get(node);
    if (!q) return false;
    // Returning to the node's own persistent conversation route releases its quarantine.
    if (q.originRouteKey !== null && q.originRouteKey === routeKey) {
      quarantinedStaleNodes.delete(node);
      return false;
    }
    const curIds = readNativeIds(node);
    const curText = text(node);
    // Require affirmative evidence (comparable provider message ID replaced + new text) before
    // releasing an ownership-quarantined container; ID-less or generic-id nodes stay quarantined.
    if (isReplacedNativeId(q.nativeIds, curIds) && curText !== q.text) {
      quarantinedStaleNodes.delete(node);
      return false;
    }
    // Re-evaluate content-only quarantines as a fresh node streams: once a streaming prefix grows
    // past and diverges from every outgoing stale turn, release it; wholesale rewrites of a
    // quarantined node (e.g. loading -> finished preview) stay quarantined without a new native ID.
    if (
      q.contentOnly &&
      curText !== q.text &&
      curText.startsWith(q.text) &&
      !matchesAnyStaleTurnText(curText, routeKey)
    ) {
      quarantinedStaleNodes.delete(node);
      return false;
    }
    return true;
  }

  function pushStaleTranscript(originRouteKey: string | null, transcript: StaleTranscript): void {
    if (!transcript.length) return;
    staleRouteTranscripts.push({ originRouteKey, transcript });
    if (staleRouteTranscripts.length > MAX_STALE_TRANSCRIPTS) {
      staleRouteTranscripts.splice(0, staleRouteTranscripts.length - MAX_STALE_TRANSCRIPTS);
    }
  }

  interface StaleTurnMatch {
    readonly matched: boolean;
    readonly originRouteKey: string | null;
    readonly staleIndices: readonly number[];
    readonly hasStaleAssistant: boolean;
    readonly establishedNativeAssistantIndices: ReadonlySet<number>;
  }

  const EMPTY_NUMBER_SET: ReadonlySet<number> = new Set<number>();

  function matchingStaleTurns(
    incoming: readonly { role: string; content: string }[],
    routeKey: string,
    firstUserOwnedByRoute: boolean,
    firstUserMatchesSend: boolean,
    ownedIndices: ReadonlySet<number>,
    establishedOwnedAssistantIndices: ReadonlySet<number>,
    providerNativeIdIndices: ReadonlySet<number>,
  ): StaleTurnMatch {
    if (!incoming.length || !staleRouteTranscripts.length) {
      return {
        matched: false,
        originRouteKey: null,
        staleIndices: [],
        hasStaleAssistant: false,
        establishedNativeAssistantIndices: EMPTY_NUMBER_SET,
      };
    }
    const allOwnedByRoute = incoming.every((msg, idx) =>
      msg.role === 'user' ? ownedIndices.has(idx) : establishedOwnedAssistantIndices.has(idx),
    );
    if (allOwnedByRoute) {
      return {
        matched: false,
        originRouteKey: null,
        staleIndices: [],
        hasStaleAssistant: false,
        establishedNativeAssistantIndices: EMPTY_NUMBER_SET,
      };
    }
    const firstTurnOwnedByRoute = firstUserOwnedByRoute || establishedOwnedAssistantIndices.has(0);
    const allIndices = incoming.map((_, i) => i);
    const anyAssistant = incoming.some(m => m.role === 'assistant');
    const establishedNativeAssistantIndices = new Set<number>();
    for (const entry of staleRouteTranscripts) {
      // Returning to the same persistent conversation route restores that conversation.
      if (entry.originRouteKey !== null && entry.originRouteKey === routeKey) continue;
      const stale = entry.transcript;
      // 1. Exact ordered subsequence of an outgoing transcript (full or partial remount).
      if (!firstTurnOwnedByRoute && incoming.length <= stale.length) {
        let cursor = 0;
        for (const [role, content] of stale) {
          const next = incoming[cursor];
          if (next?.role === role && next.content === content) {
            cursor++;
            if (cursor === incoming.length) {
              return {
                matched: true,
                originRouteKey: entry.originRouteKey,
                staleIndices: allIndices,
                hasStaleAssistant: anyAssistant,
                establishedNativeAssistantIndices: EMPTY_NUMBER_SET,
              };
            }
          }
        }
      }
      // 2. Virtualized or full suffix ending in an unanswered outgoing prompt plus its first
      // streamed assistant reply (e.g. [..., promptA] remounted as [promptA, firstReplyA]).
      if (
        !firstTurnOwnedByRoute &&
        !establishedOwnedAssistantIndices.has(incoming.length - 1) &&
        incoming.length >= 2 &&
        incoming.length - 1 <= stale.length &&
        stale.at(-1)?.[0] === 'user' &&
        incoming.at(-1)?.role === 'assistant'
      ) {
        const prefixLen = incoming.length - 1;
        const startOffset = stale.length - prefixLen;
        let suffixMatches = true;
        for (let i = 0; i < prefixLen; i++) {
          const msg = incoming[i];
          const prev = stale[startOffset + i];
          if (!msg || prev?.[0] !== msg.role || prev[1] !== msg.content) {
            suffixMatches = false;
            break;
          }
        }
        if (suffixMatches) {
          return {
            matched: true,
            originRouteKey: entry.originRouteKey,
            staleIndices: allIndices,
            hasStaleAssistant: true,
            establishedNativeAssistantIndices: EMPTY_NUMBER_SET,
          };
        }
      }
      // 3. Aligned slice ending in a streaming/edited assistant tail (including a lone
      // assistant tail remount aligned against any assistant turn of the outgoing transcript).
      if (
        !firstTurnOwnedByRoute &&
        !establishedOwnedAssistantIndices.has(incoming.length - 1) &&
        incoming.length <= stale.length
      ) {
        const tailIndex = incoming.length - 1;
        const tail = incoming[tailIndex];
        if (tail?.role === 'assistant') {
          for (let start = 0; start <= stale.length - incoming.length; start++) {
            const staleTail = stale[start + tailIndex];
            if (staleTail?.[0] !== 'assistant' || staleTail[1].length === 0) continue;
            const exact = tail.content === staleTail[1];
            const extendsStale = tail.content.startsWith(staleTail[1]);
            const prefixOfStale =
              staleTail[1].startsWith(tail.content) &&
              ((tailIndex > 0 && !firstUserMatchesSend) || tail.content.length >= 16);
            if (!exact && !extendsStale && !prefixOfStale) continue;
            let prefixMatches = true;
            for (let i = 0; i < tailIndex; i++) {
              const msg = incoming[i];
              const prev = stale[start + i];
              if (!msg || prev?.[0] !== msg.role || prev[1] !== msg.content) {
                prefixMatches = false;
                break;
              }
            }
            if (prefixMatches) {
              return {
                matched: true,
                originRouteKey: entry.originRouteKey,
                staleIndices: allIndices,
                hasStaleAssistant: true,
                establishedNativeAssistantIndices: EMPTY_NUMBER_SET,
              };
            }
          }
        }
      }
      // 4. Mixed viewport containing freshly remounted outgoing turn(s) alongside genuinely
      // new incoming turn(s) (e.g. [remountedReplyA, promptB], [promptB, remountedReplyA]).
      if (incoming.length >= 2) {
        let lastUserIndex = -1;
        for (let i = incoming.length - 1; i >= 0; i--) {
          if (incoming[i]?.role === 'user') {
            lastUserIndex = i;
            break;
          }
        }
        const lastUserMsg = lastUserIndex >= 0 ? incoming[lastUserIndex] : undefined;
        const lastUserMatchesStalePrompt = Boolean(
          lastUserMsg &&
          staleRouteTranscripts.some(
            e =>
              (e.originRouteKey === null || e.originRouteKey !== routeKey) &&
              e.transcript.some(([r, c]) => r === 'user' && c === lastUserMsg.content),
          ),
        );
        const lastUserIsFollowUp =
          hasEstablishedExchangeOnRoute &&
          lastUserIndex >= 0 &&
          (lastUserIndex >= 2 ||
            (lastUserIndex === 0 &&
              firstAcceptedUserTextOnRoute !== null &&
              lastUserMsg?.content !== firstAcceptedUserTextOnRoute &&
              !lastUserMatchesStalePrompt));
        const lastUserMatchesPendingSend = Boolean(
          lastUserMsg && lastUserIndex === 0 && firstUserMatchesSend && !lastUserMatchesStalePrompt,
        );
        const staleIndices: number[] = [];
        let hasStaleAssistant = false;
        for (const [i, msg] of incoming.entries()) {
          if (msg.role === 'assistant') {
            if (establishedOwnedAssistantIndices.has(i)) continue;
            if (i < lastUserIndex && ownedIndices.has(i)) continue;
            // A fresh provider-ID'd reply immediately following a prompt already acknowledged
            // (or explicitly sent) on this route with distinct non-stale text belongs to this chat
            // even when its text happens to repeat an earlier native chat's answer.
            if (
              lastUserIndex >= 0 &&
              i === lastUserIndex + 1 &&
              (ownedIndices.has(lastUserIndex) || lastUserMatchesPendingSend) &&
              !lastUserMatchesStalePrompt &&
              providerNativeIdIndices.has(i)
            ) {
              establishedNativeAssistantIndices.add(i);
              continue;
            }
            const isFollowUpReply = lastUserIsFollowUp && i === lastUserIndex + 1;
            const matchesStaleAssistant = stale.some(([sRole, sContent]) => {
              if (sRole !== 'assistant' || sContent.length === 0) return false;
              const exact = msg.content === sContent;
              const extendsStale = msg.content.startsWith(sContent);
              const prefixOfStale = sContent.startsWith(msg.content);
              if (isFollowUpReply) {
                if (exact) return true;
                if (sContent.length < 16) return false;
                return extendsStale || (prefixOfStale && msg.content.length >= 16);
              }
              if (exact || extendsStale) return true;
              if (!prefixOfStale) return false;
              return i === 0 || i < lastUserIndex || msg.content.length >= 16;
            });
            if (matchesStaleAssistant) {
              staleIndices.push(i);
              hasStaleAssistant = true;
            }
          } else if (
            (!firstUserOwnedByRoute && i === 0) ||
            (i > 0 && i < lastUserIndex && !ownedIndices.has(i))
          ) {
            const matchesStaleUser = stale.some(
              ([sRole, sContent]) => sRole === 'user' && msg.content === sContent,
            );
            if (matchesStaleUser) staleIndices.push(i);
          }
        }
        if (staleIndices.length > 0) {
          return {
            matched: true,
            originRouteKey: entry.originRouteKey,
            staleIndices,
            hasStaleAssistant,
            establishedNativeAssistantIndices: EMPTY_NUMBER_SET,
          };
        }
      }
    }
    return {
      matched: false,
      originRouteKey: null,
      staleIndices: [],
      hasStaleAssistant: false,
      establishedNativeAssistantIndices,
    };
  }

  function updateRouteKey(): string {
    const nextRoute = nativeConversationKey(win.location?.pathname ?? '', provider);
    if (nextRoute !== observedRouteKey) {
      if (isPersistentRouteKey(observedRouteKey)) {
        visitedPersistentRoutes.add(observedRouteKey);
      }
      if (
        observedRouteKey === 'new' &&
        nextRoute !== 'new' &&
        !visitedPersistentRoutes.has(nextRoute)
      ) {
        promotedFromNewTo = nextRoute;
        if (allowedFirstPromptOnRoute?.routeKey === 'new') {
          allowedFirstPromptOnRoute = {
            routeKey: nextRoute,
            text: allowedFirstPromptOnRoute.text,
          };
        }
      } else {
        if (ownedRouteNativeIds.size > 0) {
          recordStaleNativeIds(
            ownedRouteNativeIds,
            isPersistentRouteKey(observedRouteKey) ? observedRouteKey : null,
          );
        }
        if (isPersistentRouteKey(observedRouteKey) && ownedRouteNativeIds.size > 0) {
          routeOwnedState.delete(observedRouteKey);
          routeOwnedState.set(observedRouteKey, {
            nativeIds: new Set(ownedRouteNativeIds),
            establishedAssistantIds: new Set(establishedAssistantNativeIds),
            firstUserText: firstAcceptedUserTextOnRoute,
            hasEstablishedExchange: hasEstablishedExchangeOnRoute,
          });
          if (routeOwnedState.size > 16) {
            const oldest = routeOwnedState.keys().next().value;
            if (oldest !== undefined) routeOwnedState.delete(oldest);
          }
        }
        promotedFromNewTo = null;
        allowedFirstPromptOnRoute = null;
        submission = undefined;
        const restored = isPersistentRouteKey(nextRoute)
          ? routeOwnedState.get(nextRoute)
          : undefined;
        ownedRouteNativeIds = restored ? new Set(restored.nativeIds) : new Set<string>();
        establishedAssistantNativeIds = restored
          ? new Set(restored.establishedAssistantIds)
          : new Set<string>();
        firstAcceptedUserTextOnRoute = restored ? restored.firstUserText : null;
        hasEstablishedExchangeOnRoute = restored ? restored.hasEstablishedExchange : false;
        if (lastObservedTranscript !== null) {
          pushStaleTranscript(
            isPersistentRouteKey(observedRouteKey) ? observedRouteKey : null,
            lastObservedTranscript,
          );
        }
        lastObservedTranscript = null;
      }
      observedRouteKey = nextRoute;
    }
    if (isPersistentRouteKey(observedRouteKey)) {
      visitedPersistentRoutes.add(observedRouteKey);
    }
    return observedRouteKey;
  }

  function messageNodes(): Element[] {
    return all(messageSelector).filter(
      node =>
        !node.parentElement?.closest(messageSelector) && !node.closest('[data-just-chat-file]'),
    );
  }

  function isNodeStale(node: Element, routeKey: string): boolean {
    const owner = elementRouteOwners.get(node);
    if (!owner) return false;
    if (owner.routeKey === routeKey) return false;
    const curIds = readNativeIds(node);
    const curText = text(node);
    if (owner.routeKey === 'new' && promotedFromNewTo === routeKey) {
      elementRouteOwners.set(node, {
        routeKey,
        text: curText,
        nativeIds: curIds,
        disjointAssistant: owner.disjointAssistant,
      });
      return false;
    }
    // Require affirmative evidence of container reuse (a shared provider message ID attribute
    // kind replaced with a different value and changed text). A node owned by an outgoing route
    // without a shared provider ID (including generic HTML id gaining data-message-id) stays stale.
    if (isReplacedNativeId(owner.nativeIds, curIds) && curText !== owner.text) {
      elementRouteOwners.delete(node);
      return false;
    }
    return true;
  }

  function syncRouteNodes(): void {
    const routeKey = updateRouteKey();
    for (const node of messageNodes()) {
      if (isQuarantinedNodeStillStale(node, routeKey)) continue;
      const owner = elementRouteOwners.get(node);
      const curText = text(node);
      const curIds = readNativeIds(node);
      if (!owner) {
        if (!staleRouteTranscripts.length) {
          elementRouteOwners.set(node, {
            routeKey,
            text: curText,
            nativeIds: curIds,
            disjointAssistant: false,
          });
        }
      } else if (owner.routeKey === routeKey) {
        elementRouteOwners.set(node, {
          routeKey,
          text: curText,
          nativeIds: curIds,
          disjointAssistant: owner.disjointAssistant,
        });
      } else if (owner.routeKey === 'new' && promotedFromNewTo === routeKey) {
        elementRouteOwners.set(node, {
          routeKey,
          text: curText,
          nativeIds: curIds,
          disjointAssistant: owner.disjointAssistant,
        });
      }
    }
  }

  function claudeUserBlock(block: Element, context: Element | null): string {
    let value = text(block);
    if (block.matches('blockquote > ol, blockquote > ul')) {
      // innerText loses the list's start number and the nesting of the items.
      const hidden = new Set([...block.querySelectorAll('*')].filter(child => !visible(child)));
      const list = readAnswer({ childNodes: [block] }, answerTags, hidden, new Map())?.[0];
      if (list && typeof list !== 'string') value = listText(list);
    }
    if (!value || !context?.contains(block)) return value;
    // The continuation adds the outer quote. Keep the saved inner quotes.
    let prefix = '';
    for (
      let parent = block.parentElement;
      parent && parent !== context;
      parent = parent.parentElement
    ) {
      if (parent.localName === 'blockquote') prefix += '> ';
    }
    return prefix ? prefix + value.replaceAll('\n', '\n' + prefix) : value;
  }

  function promptText(node: Element): string {
    const rendered = text(node);
    // A provider can display a multiline code prompt as one line while
    // the literal text is still intact. Losing those newlines prevents
    // delivery confirmation even when the interactive reply is visible.
    const leaf = node.firstChild;
    if (
      rendered.includes('`') &&
      isTextNode(leaf) &&
      !leaf.nextSibling &&
      leaf.data.includes('\n') &&
      leaf.data.trim().replace(/[ \t\r\n\f]+/g, ' ') === rendered &&
      visible(node)
    )
      return leaf.data.trim();
    return rendered;
  }

  function geminiQueryLine(line: Element): string {
    const rendered = promptText(line);
    // A plain query span keeps the submitted indentation even when Chromium
    // displays just one space. Never substitute hidden text or other markup.
    const span = line.firstChild;
    if (
      !rendered.startsWith('>') ||
      line.localName !== 'p' ||
      !isElement(span) ||
      span.localName !== 'span' ||
      span.nextSibling ||
      !visible(span)
    )
      return rendered;
    const leaf = span.firstChild;
    if (!isTextNode(leaf) || leaf.nextSibling || !leaf.data.startsWith('> ')) return rendered;
    return leaf.data.replace(/[ \t]+/g, ' ').trimEnd() === rendered ? leaf.data : rendered;
  }

  function snapshot(withKeys = false): CapturedSnapshot {
    const routeKey = updateRouteKey();
    const nodes = messageNodes();
    // Only quarantine nodes actually identified as belonging to an outgoing route so a mixed
    // viewport does not permanently poison genuinely new incoming turns.
    const staleNodes = nodes.filter(
      node =>
        isQuarantinedNodeStillStale(node, routeKey) ||
        isNodeStale(node, routeKey) ||
        staleNativeIdOrigin(node, routeKey).stale,
    );
    if (staleNodes.length > 0) {
      for (const staleNode of staleNodes) {
        // Only establish or upgrade ownership-based quarantine when elementRouteOwners or a
        // recorded outgoing native ID proves the node belongs to another route; preserve
        // content-only quarantine across repeated reads.
        if (isNodeStale(staleNode, routeKey)) {
          const owner = elementRouteOwners.get(staleNode);
          const origin = owner && isPersistentRouteKey(owner.routeKey) ? owner.routeKey : null;
          quarantineNodes([staleNode], origin, false);
        } else {
          const nativeStale = staleNativeIdOrigin(staleNode, routeKey);
          if (nativeStale.stale) {
            quarantineNodes([staleNode], nativeStale.originRouteKey, false);
          }
        }
      }
      return { routeKey, messages: [], stale: true };
    }
    const nextNodes = new Map<string, Element>();
    const groups = new Set<string>();
    // ChatGPT can leave both the stream and its task titles beside the final
    // response. The enclosing turn identifies which blocks the body replaces.
    const responseBodies = new Map<Element, Element>();
    if (provider === CHATGPT_ID) {
      for (const node of nodes) {
        if (!node.hasAttribute('data-response-body')) continue;
        const turn = node.closest('[data-talvt-turn-state]');
        if (turn && (text(node) || node.querySelector(widgetSelector)))
          responseBodies.set(turn, node);
      }
    }
    const result: SnapshotMessage[] = [];
    const resultNodes: Element[] = [];
    for (const node of nodes) {
      const author = firstNonEmpty(
        node.getAttribute('data-message-author-role'),
        node.getAttribute('data-message-role'),
        node.getAttribute('data-message-author'),
        node.getAttribute('data-turn'),
      );
      if (author && author !== 'user' && author !== 'assistant') continue;
      const role: 'user' | 'assistant' =
        author === 'user' ||
        node.matches(
          '[data-testid="user-message"], [data-testid="user-message-content"], [data-user-message-bubble], .bg-user-message, .font-user-message, user-query, [data-test-id="user-query"]',
        )
          ? 'user'
          : 'assistant';
      if (role === 'user') {
        let content = '';
        if (provider === GEMINI_ID) {
          const queryLines = [...node.querySelectorAll('.query-text-line')]
            .filter(visible)
            .map(geminiQueryLine)
            .filter(Boolean);
          if (queryLines.length) {
            content = queryLines.join('\n');
          } else {
            const container =
              node.querySelector('.query-text, [data-test-id="user-query-content"]') ?? node;
            const clone = container.cloneNode(true);
            if (isElement(clone)) {
              for (const control of clone.querySelectorAll(
                '.cdk-visually-hidden, button, [role="button"]',
              )) {
                control.remove();
              }
              content = text(clone);
            }
          }
        } else {
          const contentNode =
            node.querySelector(
              '[data-testid="message-content"], .whitespace-pre-wrap, .rich-text-editor[contenteditable="false"], .query-text, [data-test-id="user-query-content"]',
            ) ?? node;
          content = promptText(contentNode);
          if (
            provider === CLAUDE_ID &&
            contentNode !== node &&
            contentNode.matches('.whitespace-pre-wrap')
          ) {
            const next = contentNode.nextElementSibling;
            const context =
              content === CONTINUATION_HEADER && next?.localName === 'blockquote' ? next : null;
            const blocks = '.whitespace-pre-wrap, pre, blockquote > ol, blockquote > ul';
            content = [...node.querySelectorAll(blocks)]
              .filter(block => {
                const parent = block.parentElement?.closest(blocks);
                return visible(block) && (!parent || parent === node || !node.contains(parent));
              })
              .map(block => claudeUserBlock(block, context))
              .join('\n\n');
          }
        }
        if (!content) continue;
        result.push(withKeys ? { role, content, turnKey: turnKey(node, role) } : { role, content });
        resultNodes.push(node);
        continue;
      }
      const turn = node.closest(
        'article[data-testid^="conversation-turn"], [data-turn="assistant"], [data-turn-id], [data-talvt-turn-state]',
      );
      if (provider === CHATGPT_ID && node.closest(taskStatusSelector)) continue;
      const body = turn && responseBodies.get(turn);
      const isBody = node.hasAttribute('data-response-body');
      if (
        body &&
        body !== node &&
        (isBody
          ? node.isEqualNode(body)
          : node.matches('[data-markdown-text-style],[data-dil-response],.markdown')) &&
        !containsWidget(node, node, activityRoots(node))
      )
        continue;
      // Some layouts group the prompt and response in one turn. Keep the
      // answer itself unless its provider mounted a separate widget beside it.
      const extraWidget =
        turn?.querySelector(
          'iframe,canvas,[data-testid*="artifact" i],[data-test-id*="artifact" i],immersive-entry-chip',
        ) ?? null;
      const assistantTurn =
        turn !== null &&
        !turn.querySelector(
          '[data-user-message-bubble],[data-message-author-role="user"],[data-message-role="user"],user-query,[data-test-id="user-query"]',
        );
      const grouped =
        provider === CHATGPT_ID &&
        assistantTurn &&
        turn.matches(
          '[data-turn="assistant"],[data-turn-id],article[data-testid^="conversation-turn"]',
        );
      // In ChatGPT's shared prompt/answer wrapper the first streamed block is
      // replaced by the final response body. Anchor its anonymous key to the
      // wrapper, but read only the answer so the prompt stays out of the reply.
      const responseTurn =
        provider === CHATGPT_ID &&
        turn?.hasAttribute('data-talvt-turn-state') &&
        (!body || isBody) &&
        node.matches('[data-markdown-text-style],[data-response-body]')
          ? turn
          : null;
      const fallback = responseTurn && !groups.has(nodeKey(responseTurn)) ? responseTurn : node;
      const key = grouped ? turnKey(turn, role) : turnKey(node, role, fallback);
      if (grouped && groups.has(key)) continue;
      if (grouped) groups.add(key);
      const liveRoot =
        grouped || (assistantTurn && extraWidget !== null && !node.contains(extraWidget))
          ? turn
          : node;
      const parts = [...liveRoot.querySelectorAll(proseSelector)];
      // Some replies place a named visual between two Markdown blocks.
      // Keep its provider-supplied title in the transcript and exported text.
      const omit = activityRoots(liveRoot);
      // ChatGPT can show Run before the first line of code arrives.
      if (provider === CHATGPT_ID) {
        for (const toolbar of liveRoot.querySelectorAll('[data-code-block-controls]'))
          omit.add(toolbar);
      } else if (provider === MISTRAL_ID) {
        for (const toolbar of liveRoot.querySelectorAll('[data-rich-table-ui-only]'))
          omit.add(toolbar);
      }
      const blocks = new Map<Element, CodeBlock>();
      for (const el of liveRoot.querySelectorAll('pre,[data-code-block]')) {
        if (el.localName === 'pre') {
          const { header, language } = codeHeader(el, liveRoot);
          if (header) {
            omit.add(header);
            blocks.set(el, { language, text: codeText(el.querySelector('code') ?? el) });
          }
        } else {
          const code = editorCode(el);
          if (code) blocks.set(el, code);
        }
      }
      const hasLiveResult = containsWidget(
        node,
        liveRoot,
        blocks.size ? new Set([...omit, ...blocks.keys()]) : omit,
      );
      const makeAncestorChecker = (
        set: ReadonlySet<Element>,
        stopAt: Element,
        includeSelf: boolean,
      ): ((el: Element) => boolean) => {
        const memo = new Map<Element, boolean>();
        const checkSelfOrAncestor = (el: Element): boolean => {
          const path: Element[] = [];
          let matched = false;
          for (let cur: Element | null = el; cur; cur = cur.parentElement) {
            const cached = memo.get(cur);
            if (cached !== undefined) {
              matched = cached;
              break;
            }
            if (set.has(cur)) {
              matched = true;
              path.push(cur);
              break;
            }
            path.push(cur);
            if (cur === stopAt) break;
          }
          for (const entry of path) memo.set(entry, matched);
          return matched;
        };
        if (includeSelf) return checkSelfOrAncestor;
        return (el: Element): boolean => {
          if (el === stopAt || !el.parentElement) return false;
          return checkSelfOrAncestor(el.parentElement);
        };
      };
      const rawCandidates = parts.length
        ? [
            ...liveRoot.querySelectorAll(`${proseSelector},iframe[title],pre,[data-code-block]`),
          ].filter(el => (!el.matches('pre,[data-code-block]') || blocks.has(el)) && visible(el))
        : [liveRoot];
      const inOmit = omit.size ? makeAncestorChecker(omit, liveRoot, true) : null;
      const candidates = inOmit ? rawCandidates.filter(el => !inOmit(el)) : rawCandidates;
      const candidateSet = new Set(candidates);
      const hasCandidateAncestor = makeAncestorChecker(candidateSet, liveRoot, false);
      const roots = candidates.filter(part => !hasCandidateAncestor(part));
      const rootsWithOmit = new Set<Element>();
      if (omit.size) {
        const rootSet = new Set(roots);
        const rootAncestorMemo = new Map<Element, Element | null>();
        for (const hidden of omit) {
          const path: Element[] = [];
          let foundRoot: Element | null = null;
          for (let cur: Element | null = hidden; cur; cur = cur.parentElement) {
            const cached = rootAncestorMemo.get(cur);
            if (cached !== undefined) {
              foundRoot = cached;
              break;
            }
            if (rootSet.has(cur)) {
              foundRoot = cur;
              path.push(cur);
              break;
            }
            path.push(cur);
            if (cur === liveRoot) break;
          }
          for (const entry of path) rootAncestorMemo.set(entry, foundRoot);
          if (foundRoot) rootsWithOmit.add(foundRoot);
        }
      }
      const readable = (root: Element): string =>
        isHTMLIFrameElement(root) ? root.title.trim() : text(root);
      const formatBudget = { remaining: 11000 };
      const formats = roots.map(root =>
        readAnswer(
          isHTMLIFrameElement(root) || root.matches('pre,[data-code-block]')
            ? { childNodes: [root] }
            : root,
          answerTags,
          omit,
          blocks,
          formatBudget,
        ),
      );
      const readableRoot = (root: Element): string =>
        blocks.get(root)?.text ??
        (rootsWithOmit.has(root) || root.querySelector('[data-code-block]')
          ? readableWithoutOmit(root, omit, blocks)
          : readable(root));
      const content =
        roots.map(readableRoot).filter(Boolean).join('\n\n') ||
        (hasLiveResult ? 'Interactive result' : '');
      if (!content) continue;
      if (responseTurn) groups.add(nodeKey(responseTurn));
      const message: SnapshotAssistantMessage = { role: 'assistant', content };
      if (formats.some(Boolean)) {
        message.format = formats.flatMap((part, i) => {
          if (part) return part;
          const rootEl = roots[i];
          if (!rootEl) return [];
          const plain = readableRoot(rootEl);
          return plain ? [plain] : [];
        });
      }
      if (hasLiveResult) message.hasLiveResult = true;
      if (withKeys) {
        message.turnKey = key;
        message.liveKey = key;
        if (grouped || (responseTurn && node.hasAttribute('data-response-body'))) {
          message.completeTurn = true;
        }
        nextNodes.set(key, liveRoot);
      }
      result.push(message);
      resultNodes.push(node);
    }
    if (result.length === 0) {
      lastObservedTranscript = null;
    } else {
      const firstResult = result[0];
      const firstNode = resultNodes[0];
      const firstNativeKeys = firstNode ? nativeIdKeys(readNativeIds(firstNode)) : [];
      // Require an actual route-bound DOM node or route-owned native message ID before treating
      // index 0 as owned by this route (never raw text alone).
      const firstUserOwnedByRoute =
        firstResult?.role === 'user' &&
        firstNode !== undefined &&
        (elementRouteOwners.get(firstNode)?.routeKey === routeKey ||
          hasAnyKey(firstNativeKeys, ownedRouteNativeIds));
      const ownedIndices = new Set<number>();
      const establishedOwnedAssistantIndices = new Set<number>();
      const providerNativeIdIndices = new Set<number>();
      for (const [idx, node] of resultNodes.entries()) {
        const owner = elementRouteOwners.get(node);
        const nodeNativeKeys = nodeAndTurnNativeIdKeys(node);
        if (nodeNativeKeys.length > 0) providerNativeIdIndices.add(idx);
        const isOwned =
          owner?.routeKey === routeKey || hasAnyKey(nodeNativeKeys, ownedRouteNativeIds);
        if (isOwned) ownedIndices.add(idx);
        if (
          result[idx]?.role === 'assistant' &&
          ((owner?.routeKey === routeKey && owner.disjointAssistant) ||
            hasAnyKey(nodeNativeKeys, establishedAssistantNativeIds))
        ) {
          establishedOwnedAssistantIndices.add(idx);
        }
      }
      const sentDraft =
        allowedFirstPromptOnRoute?.routeKey === routeKey
          ? allowedFirstPromptOnRoute.text
          : undefined;
      const firstUserMatchesSend = Boolean(
        sentDraft &&
        firstResult?.role === 'user' &&
        matchesSubmittedText(firstResult.content, sentDraft),
      );
      const staleMatch = matchingStaleTurns(
        result,
        routeKey,
        firstUserOwnedByRoute,
        firstUserMatchesSend,
        ownedIndices,
        establishedOwnedAssistantIndices,
        providerNativeIdIndices,
      );
      const canLiftForSend =
        firstUserMatchesSend &&
        !staleMatch.hasStaleAssistant &&
        staleMatch.staleIndices.every(i => i === 0);
      if (staleMatch.matched && !canLiftForSend) {
        const matchedNodes = staleMatch.staleIndices
          .map(i => resultNodes[i])
          .filter((el): el is Element => el !== undefined);
        quarantineNodes(
          matchedNodes.length ? matchedNodes : nodes,
          staleMatch.originRouteKey,
          true,
        );
        return { routeKey, messages: [], stale: true };
      }
      if (firstResult?.role === 'user') {
        firstAcceptedUserTextOnRoute ??= firstResult.content;
        allowedFirstPromptOnRoute = null;
      }
      const isEstablishedAcceptedAssistant = (idx: number): boolean => {
        const msg = result[idx];
        return (
          msg?.role === 'assistant' &&
          (!isAssistantOverlappingStale(msg.content, routeKey) ||
            staleMatch.establishedNativeAssistantIndices.has(idx))
        );
      };
      const hasDisjointAcceptedAssistant = result.some((_, idx) =>
        isEstablishedAcceptedAssistant(idx),
      );
      if (result.some(m => m.role === 'user') && hasDisjointAcceptedAssistant) {
        hasEstablishedExchangeOnRoute = true;
      }
      for (const [idx, node] of resultNodes.entries()) {
        const idKeys = nodeAndTurnNativeIdKeys(node);
        const isEstablishedAssistant = isEstablishedAcceptedAssistant(idx);
        for (const idKey of idKeys) {
          ownedRouteNativeIds.add(idKey);
          if (isEstablishedAssistant) establishedAssistantNativeIds.add(idKey);
        }
      }
      lastObservedTranscript = result.map(m => [m.role, m.content] as const);
    }
    const disjointNodes = new Set<Element>();
    for (const [idx, node] of resultNodes.entries()) {
      const msg = result[idx];
      const existing = elementRouteOwners.get(node);
      const idKeys = nodeAndTurnNativeIdKeys(node);
      if (
        (existing?.routeKey === routeKey && existing.disjointAssistant) ||
        (msg?.role === 'assistant' &&
          (!isAssistantOverlappingStale(msg.content, routeKey) ||
            hasAnyKey(idKeys, establishedAssistantNativeIds)))
      ) {
        disjointNodes.add(node);
      }
    }
    for (const node of nodes) {
      elementRouteOwners.set(node, {
        routeKey,
        text: text(node),
        nativeIds: readNativeIds(node),
        disjointAssistant: disjointNodes.has(node),
      });
    }
    if (submission && Date.now() >= submission.expiresAt) submission = undefined;
    if (withKeys && submission) {
      const index = result.findLastIndex(m => m.role === 'user');
      const message = result[index];
      const node = resultNodes[index];
      const { existing, last } = submission;
      if (node && message && !existing.has(node)) {
        // Clearing the draft doesn't prove the provider accepted it. Look for
        // a prompt after the old last row or a reply that just started.
        const preceding = resultNodes.slice(0, index);
        const appended = last && preceding.includes(last);
        const matches =
          message.turnKey === keys.get(node) &&
          matchesRenderedPrompt(message.content, submission.text);
        // A first send in an empty chat can't be a repeat. Otherwise keep waiting
        // while a matching prompt is last and no earlier rows have been redrawn.
        // Changing its key after those rows return can add the same exchange twice.
        if (matches && (appended || generating())) {
          message.turnKey = `${documentKey}/sent/${String(++sequence)}`;
          keys.set(node, message.turnKey);
          submission = undefined;
        } else if (
          !matches ||
          !last ||
          index !== result.length - 1 ||
          preceding.some(row => !existing.has(row))
        ) {
          submission = undefined;
        }
      }
    }
    if (withKeys) liveNodes = nextNodes;
    return { routeKey, messages: result, stale: false };
  }

  function messages(withKeys = false): SnapshotMessage[] {
    return snapshot(withKeys).messages;
  }

  let opened: {
    readonly key: string;
    readonly node: Element;
    readonly popover: string | null;
  } | null = null;
  function isPopoverOpen(node: Element): boolean {
    try {
      return node.matches(':popover-open');
    } catch {
      return false;
    }
  }
  function closeResult(): void {
    if (!opened) return;
    const { node, popover } = opened;
    opened = null;
    if (isPopoverOpen(node)) {
      tryHidePopover(node);
    }
    if (popover === null) node.removeAttribute('popover');
    else node.setAttribute('popover', popover);
    node.removeAttribute('data-just-chat-result');
  }

  function showResult(key: string, inline: boolean): Element {
    closeResult();
    const node = liveNodes.get(key);
    if (!privateState().verified || !node?.isConnected) {
      throw new Error('This live answer is no longer available.');
    }
    dismissSidebar(true);
    opened = { key, node, popover: node.getAttribute('popover') };
    node.setAttribute('data-just-chat-result', inline ? 'inline' : 'original');
    node.setAttribute('popover', 'manual');
    try {
      tryShowPopover(node);
    } catch (error: unknown) {
      closeResult();
      throw error;
    }
    return node;
  }

  function resultOpen(): boolean {
    if (!opened?.node.isConnected || !isPopoverOpen(opened.node)) return false;
    // ChatGPT can keep the streaming markdown mounted inside a finished
    // response that adds file cards beside it. Rebind to that wider reply.
    const root = liveNodes.get(opened.key);
    return !(provider === CHATGPT_ID && root && root !== opened.node && root.contains(opened.node));
  }

  function accountChanged(): boolean {
    return (
      provider === CHATGPT_ID &&
      all('[role="alert"]').some(
        node =>
          !node.closest(
            '.markdown, .prose, [data-just-chat-result], [data-message-author-role="user"]',
          ) &&
          /^your account changed[.!]?\s*send your message again[.!]?(?:\s+retry)?$/i.test(
            text(node),
          ),
      )
    );
  }

  const puaStrip = /[\uE000-\uF8FF\u{F0000}-\u{FFFFD}]/gu;
  const cleanUI = (raw: string): string => raw.replace(puaStrip, '').replace(/\s+/g, ' ').trim();
  const limitPattern =
    /\b(?:(?:hit|reached|exceeded)\s+(?:your|the|our|a)\s+(?:[\w\s'.-]{0,35}\s+)?(?:message|chat|usage|daily|hourly|weekly|monthly|session|rate|plan|free|model)?\s*(?:limit|cap|quota)s?|(?:message|usage|rate|session|weekly|daily|hourly)\s+(?:limit|cap|quota)\s+(?:reached|exceeded|hit)|limit for [\w\s.-]{1,30} messages|too many (?:requests|messages)|out of (?:free )?(?:messages|credits|quota)|usage limit|rate limit exceeded)\b/i;
  const limitExclude =
    /\b(?:incognito sessions|temporary chats? (?:won['’]t|will not|don['’]t|do not|stay)|aren['’]t used to train|privacy policy|cookie|manage cookies)\b/i;

  function cleanLimitText(raw: string): string {
    let clean = cleanUI(raw)
      .replace(
        /\s*(?:view your usage details|view usage|check usage|upgrade(?: plan| now| to [\w+ .-]+)?|get (?:google ai (?:pro|ultra)|plus|pro|max|more)|learn more|dismiss|close|got it|retry)\.?\s*$/gi,
        '',
      )
      .replace(
        /\s*(?:view your usage details|view usage|upgrade(?: plan| now| to [\w+ .-]+)?|get (?:google ai (?:pro|ultra)|plus|pro|max|more)|learn more)\.?\s*$/gi,
        '',
      )
      .trim();
    if (!clean) return '';
    if (!/[.!?]$/.test(clean)) clean += '.';
    return clean.slice(0, 180);
  }

  function usageLimit(): string {
    const scope = doc.querySelectorAll(
      '[role="alert"], [role="status"], [data-testid*="limit" i], [data-testid*="usage" i], [data-testid*="rate" i], [data-testid*="quota" i], [data-testid*="cap" i], [data-testid*="banner" i], [data-testid*="warning" i], [data-test-id*="limit" i], [data-test-id*="usage" i], [data-test-id*="rate" i], [data-test-id*="quota" i], [data-test-id*="banner" i], [data-test-id*="warning" i], simple-snack-bar, p, span, div',
    );
    const matches: string[] = [];
    for (const node of scope) {
      if (node.childElementCount > 5) continue;
      const raw = node.textContent;
      if (
        raw.length < 16 ||
        raw.length > 340 ||
        !limitPattern.test(raw) ||
        limitExclude.test(raw)
      ) {
        continue;
      }
      if (
        node.closest(
          `${messageSelector}, pre, code, table, svg, nav, [contenteditable="true"], textarea, chat-history, .conversation-container, [data-test-id="chat-history-container"]`,
        ) ||
        node.querySelector(`${messageSelector}, [contenteditable="true"], textarea`)
      ) {
        continue;
      }
      if (!visible(node)) continue;
      const cleaned = cleanLimitText(text(node));
      if (cleaned && limitPattern.test(cleaned)) matches.push(cleaned);
    }
    if (!matches.length) return '';
    const hasReset = (s: string): boolean =>
      /\b(?:resets?|try again|available again|until|in \d+)\b/i.test(s);
    matches.sort((a, b) => Number(hasReset(b)) - Number(hasReset(a)) || a.length - b.length);
    return matches[0] ?? '';
  }

  const unsafeMenuAction =
    /(?:^help$|\b(?:upgrade|subscribe|subscription|billing|pricing|get (?:google ai (?:pro|ultra)|plus|pro|max|team|business)|try gemini advanced|go pro|learn more|manage|settings|account|log out|sign out|delete|remove|save(?: chat| conversation)?|keep(?: this)? chat|turn off|disable|exit|view usage|usage details|get help|help center|help & support|support|feedback|report|share|reset|more models|legacy models|compare plans)\b)/i;
  const controlIgnore =
    /\b(?:incognito|temporary|new chat|send|stop|attach|upload|voice|dictate|microphone|record|history|sidebar|menu|profile|account|settings|sign in|log in|sign out|log out|share|copy|feedback|upgrade|subscribe)\b/i;
  const modelNamePattern =
    provider === CLAUDE_ID
      ? /^(?:claude\s+)?(?:opus|sonnet|haiku|fable)\b/i
      : provider === CHATGPT_ID
        ? /^(?:chatgpt|latest|gpt-\d+|o[134](?:\b|-)|instant|thinking|pro)\b/i
        : provider === MISTRAL_ID
          ? /^(?:mistral|magistral|devstral|codestral|ministral|pixtral|le chat|vibe|fast|think)\b/i
          : /^(?:gemini\b|\d+(?:\.\d+)?\s*(?:flash|pro|ultra)\b|flash\b|pro\b|ultra\b|auto\b|fast\b|thinking\b|everyday help\b|deeper analysis\b|code\b)/i;
  const effortNamePattern =
    /^(?:low|medium|high|extra|max|minimal|none|off|standard|extended|light|heavy|fast|balanced|thorough|think|thinking|extended thinking|deep think|reasoning|auto|instant)\b/i;
  const controlIconIgnore = 'mat-icon, svg, [aria-hidden="true"], [hidden], .cdk-visually-hidden';

  function extractControlText(node: Element): string {
    const chunks: string[] = [];
    const walk = (n: Node): void => {
      if (isTextNode(n)) {
        chunks.push(n.data);
        return;
      }
      if (!isElement(n) || n.matches(controlIconIgnore)) return;
      const isBlock = /^(?:div|p|li|br)$/.test(n.localName);
      if (isBlock && chunks.length && !(chunks.at(-1) ?? '').endsWith('\n')) chunks.push('\n');
      const before = chunks.length;
      for (const child of n.childNodes) walk(child);
      if (chunks.length > before) {
        if (isBlock) chunks.push('\n');
        else if (!/\s$/.test(chunks.at(-1) ?? '')) chunks.push(' ');
      }
    };
    walk(node);
    return chunks.join('').replace(puaStrip, '');
  }

  function selectOptions(selectEl: HTMLSelectElement): HTMLOptionElement[] {
    const fromCollection = 'options' in selectEl ? [...selectEl.options] : [];
    if (fromCollection.length) return fromCollection;
    return [...selectEl.querySelectorAll('option')].filter(isHTMLOptionElement);
  }

  function controlLabel(el: Element): string {
    if (isHTMLSelectElement(el)) {
      const opts = selectOptions(el);
      const chosen =
        getFirstSelectedOption(el) ??
        opts.find(o => o.selected) ??
        opts.find(o => o.value === el.value) ??
        opts[0];
      return cleanUI(chosen?.textContent ?? el.value);
    }
    const direct = cleanUI(extractControlText(el));
    if (direct && direct.length <= 48) return direct;
    const aria = cleanUI(firstNonEmpty(el.getAttribute('aria-label'), getElementTitle(el)));
    return aria
      .replace(
        /^(?:select|switch|change|choose|toggle|open)\s+(?:model|mode picker|thinking effort|effort|reasoning)\s*:?\s*/i,
        '',
      )
      .slice(0, 48);
  }

  function isToggleControl(el: Element): boolean {
    if (isHTMLSelectElement(el)) return false;
    if (el.matches('[role="switch"], input[type="checkbox"]')) return true;
    const hasPopup = el.hasAttribute('aria-haspopup') || el.getAttribute('role') === 'combobox';
    return !hasPopup && (el.hasAttribute('aria-pressed') || el.hasAttribute('aria-checked'));
  }

  function isControlActive(el: Element): boolean {
    return (
      el.getAttribute('aria-pressed') === 'true' ||
      el.getAttribute('aria-checked') === 'true' ||
      el.getAttribute('data-state') === 'on' ||
      el.getAttribute('data-state') === 'checked' ||
      (isHTMLInputElement(el) && el.checked)
    );
  }

  function controlTriggers(): Element[] {
    return all('button, select, [role="button"], [role="combobox"], [role="switch"]').filter(
      el =>
        chrome(el) &&
        !el.closest(
          '[role="menu"], [role="listbox"], .mat-mdc-menu-panel, .mat-menu-panel, .mat-mdc-select-panel',
        ),
    );
  }

  function findModelTrigger(triggers: Element[]): Element | null {
    const directSelectors =
      provider === CLAUDE_ID
        ? '[data-testid="model-selector-dropdown"], [data-cds="ModelSelector"], [data-testid*="model-selector" i], [data-testid*="model-picker" i]'
        : provider === CHATGPT_ID
          ? '[data-testid="model-switcher-dropdown-button"], [data-testid*="model-switcher" i], [data-testid*="model-selector" i]'
          : provider === GEMINI_ID
            ? '[data-test-id="bard-mode-menu-button"], [data-test-id*="mode-menu" i], [data-test-id*="model-selector" i], [data-test-id*="model-picker" i], [data-testid*="model-selector" i], [data-testid*="model-picker" i], [data-testid*="model-switcher" i], bard-mode-switcher button, bard-mode-switcher [role="button"]'
            : '[data-testid*="model-selector" i], [data-testid*="model-picker" i], [data-testid*="model-switcher" i]';
    const direct = triggers.find(el => el.matches(directSelectors));
    if (direct) return direct;
    const byAria = triggers.find(el => {
      const aria = cleanUI(firstNonEmpty(el.getAttribute('aria-label'), getElementTitle(el)));
      return (
        /\b(?:model selector|switch model|select model|change model|choose (?:your )?model|model picker|mode picker|current model)\b/i.test(
          aria,
        ) ||
        (el.matches('select, [role="combobox"], [aria-haspopup]') && /\bmodel\b/i.test(aria))
      );
    });
    if (byAria) return byAria;
    return (
      triggers.find(el => {
        if (isToggleControl(el)) return false;
        const lbl = controlLabel(el);
        if (!lbl || lbl.length > 44 || controlIgnore.test(lbl)) return false;
        const popupish =
          el.localName === 'select' ||
          el.hasAttribute('aria-haspopup') ||
          el.hasAttribute('aria-expanded') ||
          el.getAttribute('role') === 'combobox' ||
          Boolean(el.closest('form, fieldset, header, input-area-v2, bard-mode-switcher'));
        return (
          popupish &&
          (modelNamePattern.test(lbl) ||
            (provider === CHATGPT_ID &&
              el.hasAttribute('aria-haspopup') &&
              /^(?:\d+(?:\.\d+)?\s+)?(?:low|medium|high|max|pro)$/i.test(lbl)))
        );
      }) ?? null
    );
  }

  function findEffortTrigger(triggers: Element[], modelEl: Element | null): Element | null {
    const pool = triggers.filter(el => el !== modelEl);
    const liveProgress = /^(?:thought|reasoned) for \d+|\b\d+\s*(?:m(?:\s*\d+s)?|s)\b/i;
    const direct = pool.find(el => {
      const tid = firstNonEmpty(el.getAttribute('data-testid'), el.getAttribute('data-test-id'));
      const aria = cleanUI(firstNonEmpty(el.getAttribute('aria-label'), getElementTitle(el)));
      const lbl = controlLabel(el);
      if (liveProgress.test(lbl) || liveProgress.test(aria)) return false;
      return (
        /(?:effort|thinking-effort|reasoning-effort|extended-thinking|think-toggle|thinking-toggle|reasoning-toggle|thinking-mode|deep-think)/i.test(
          tid,
        ) ||
        /\b(?:thinking effort|reasoning effort|effort level|extended thinking|deep think|think mode|toggle thinking|toggle reasoning)\b/i.test(
          aria,
        )
      );
    });
    if (direct) return direct;
    return (
      pool.find(el => {
        const lbl = controlLabel(el);
        const aria = cleanUI(firstNonEmpty(el.getAttribute('aria-label'), getElementTitle(el)));
        if (
          !lbl ||
          lbl.length > 32 ||
          liveProgress.test(lbl) ||
          liveProgress.test(aria) ||
          controlIgnore.test(aria)
        ) {
          return false;
        }
        if (!effortNamePattern.test(lbl)) return false;
        if (isToggleControl(el)) {
          return /^(?:think|thinking|extended thinking|deep think|reasoning)\b/i.test(
            `${lbl} ${aria}`,
          );
        }
        return (
          el.localName === 'select' ||
          el.hasAttribute('aria-haspopup') ||
          el.hasAttribute('aria-expanded') ||
          el.getAttribute('role') === 'combobox' ||
          Boolean(el.closest('form, fieldset, input-area-v2, toolbox-drawer'))
        );
      }) ?? null
    );
  }

  function findControlTrigger(kind: ComposerControlKind): Element | null {
    const triggers = controlTriggers();
    const modelEl = findModelTrigger(triggers);
    return kind === 'model' ? modelEl : findEffortTrigger(triggers, modelEl);
  }

  function controlDisabled(el: Element): boolean {
    return (
      isDisabledElement(el) ||
      el.matches('[aria-disabled="true"], [data-disabled]:not([data-disabled="false"])')
    );
  }

  function describeControl(kind: ComposerControlKind, el: Element | null): ComposerControl | null {
    if (!el) return null;
    const label = controlLabel(el);
    if (!label) return null;
    const disabled = controlDisabled(el);
    if (isToggleControl(el)) {
      return { kind, label, controlType: 'toggle', disabled, active: isControlActive(el) };
    }
    return { kind, label, controlType: 'menu', disabled };
  }

  function composerControls(): ComposerControl[] {
    const triggers = controlTriggers();
    const modelEl = findModelTrigger(triggers);
    const effortEl = findEffortTrigger(triggers, modelEl);
    return [describeControl('model', modelEl), describeControl('effort', effortEl)].filter(
      (item): item is ComposerControl => item !== null,
    );
  }

  const popupSelector =
    '[role="menu"], [role="listbox"], [data-radix-popper-content-wrapper], [data-floating-ui-portal], .mat-mdc-menu-panel, .mat-menu-panel, .mat-mdc-select-panel, gem-menu';
  function queryPopups(): Element[] {
    const found = [...doc.querySelectorAll(popupSelector)];
    try {
      for (const el of doc.querySelectorAll('[popover]:popover-open')) {
        if (!found.includes(el)) found.push(el);
      }
    } catch {
      // linkedom does not support :popover-open
    }
    return found;
  }

  const menuItemSelector =
    '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="radio"], .mat-mdc-menu-item, [mat-menu-item], mat-option, gem-menu-item, button';

  function pointerOpenTrigger(el: Element): void {
    try {
      tryFocusElement(el, { preventScroll: true });
      if (typeof win.PointerEvent === 'function') {
        el.dispatchEvent(
          new win.PointerEvent('pointerdown', {
            bubbles: true,
            cancelable: true,
            button: 0,
            pointerType: 'mouse',
          }),
        );
      }
      if (typeof win.MouseEvent === 'function') {
        el.dispatchEvent(
          new win.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }),
        );
      }
      if (typeof win.PointerEvent === 'function') {
        el.dispatchEvent(
          new win.PointerEvent('pointerup', {
            bubbles: true,
            cancelable: true,
            button: 0,
            pointerType: 'mouse',
          }),
        );
      }
      if (typeof win.MouseEvent === 'function') {
        el.dispatchEvent(
          new win.MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }),
        );
      }
    } catch {
      // ignore synthetic dispatch failures
    }
    clickElement(el);
  }

  function menuVisible(el: Element): boolean {
    return (
      visible(el) &&
      !el.closest('[inert], [data-state="closed"][role="menu"], gem-menu[data-visible="false"]')
    );
  }

  function findOpenPopups(trigger: Element, before: Set<Element>): Element[] {
    for (const attr of ['aria-controls', 'aria-owns']) {
      const id = trigger.getAttribute(attr);
      const controlled = id ? doc.getElementById(id) : null;
      if (controlled && menuVisible(controlled) && !controlled.contains(trigger))
        return [controlled];
    }
    const popups = queryPopups().filter(
      el =>
        menuVisible(el) && !before.has(el) && !el.contains(trigger) && !el.closest(messageSelector),
    );
    if (popups.length) return popups;
    const stray = [
      ...doc.querySelectorAll(
        '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], .mat-mdc-menu-item, [mat-menu-item], mat-option, gem-menu-item',
      ),
    ].filter(el => menuVisible(el) && !el.contains(trigger) && chrome(el));
    for (const item of stray) {
      const box =
        item.closest(
          '[role="menu"], [role="listbox"], [role="dialog"], .mat-mdc-menu-panel, .mat-menu-panel, .mat-mdc-select-panel, gem-menu',
        ) ?? item.parentElement;
      if (box && !before.has(box) && !box.contains(trigger) && !popups.includes(box)) {
        popups.push(box);
      }
    }
    return popups;
  }

  function isAllowedOption(label: string, kind: ComposerControlKind, el: Element): boolean {
    if (!label || unsafeMenuAction.test(label) || isSaveEvent({ target: el })) return false;
    if (
      el.closest('a[href]') ||
      el.matches(
        '[aria-haspopup]:not([aria-haspopup="false"]), [data-model-picker-view-toggle], [data-reasoning-slider]',
      ) ||
      el.querySelector('[role="slider"]') ||
      /^(?:select model|power|thinking level|effort)\b/i.test(label) ||
      /^(?:select model|power|reset)\b/i.test(el.getAttribute('aria-label') ?? '')
    )
      return false;
    const hasOptionRole = el.matches(
      '[role="menuitemradio"], [role="option"], [role="radio"], option',
    );
    if (kind === 'effort') {
      return effortNamePattern.test(label) || (hasOptionRole && !controlIgnore.test(label));
    }
    return modelNamePattern.test(label) || (hasOptionRole && !controlIgnore.test(label));
  }

  interface MenuItemEntry extends ComposerControlOption {
    readonly el: Element;
  }

  function extractMenuItems(
    popups: Element[],
    currentLabel: string,
    kind: ComposerControlKind,
  ): MenuItemEntry[] {
    const seen = new Set<string>();
    const items: MenuItemEntry[] = [];
    const curNorm = cleanUI(currentLabel).toLowerCase();
    for (const el of menuRows(popups)) {
      const raw = extractControlText(el);
      let lines = raw
        .split('\n')
        .map(l => l.replace(/\s+/g, ' ').trim())
        .filter(Boolean);
      if (lines.length <= 1) {
        let container: Element = el;
        const textChildren = (parent: Element): Element[] =>
          [...parent.children].filter(
            c => !c.matches(controlIconIgnore) && cleanUI(extractControlText(c)),
          );
        let kids = textChildren(container);
        let depth = 0;
        while (kids.length === 1 && kids[0] && kids[0].childElementCount >= 1 && ++depth < 6) {
          container = kids[0];
          kids = textChildren(container);
        }
        if (kids.length >= 2) {
          const parts = kids.map(c => cleanUI(extractControlText(c))).filter(Boolean);
          if (parts.length >= 2) lines = parts;
        }
      }
      const label = firstNonEmpty(
        lines[0],
        cleanUI(firstNonEmpty(el.getAttribute('aria-label'), getElementTitle(el))),
      ).slice(0, 64);
      if (!isAllowedOption(label, kind, el)) continue;
      const norm = label.toLowerCase();
      if (seen.has(norm)) continue;
      seen.add(norm);
      const secondLine = lines[1] ?? '';
      const description = (secondLine.length <= 90 ? secondLine : '').slice(0, 90);
      const selected =
        el.getAttribute('aria-checked') === 'true' ||
        el.getAttribute('aria-selected') === 'true' ||
        el.getAttribute('aria-current') === 'true' ||
        el.getAttribute('data-state') === 'checked' ||
        el.getAttribute('data-model-selected') === 'true' ||
        el.getAttribute('data-state') === 'on' ||
        el.classList.contains('is-selected') ||
        el.classList.contains('mdc-list-item--selected') ||
        Boolean(
          el.querySelector(
            '[aria-label="Selected" i], [data-testid*="check" i], [data-icon="check"], mat-icon[fonticon="check"], mat-icon[data-mat-icon-name="check"], mat-icon[data-mat-icon-name="check_circle"]',
          ),
        ) ||
        Boolean(
          curNorm &&
          (norm === curNorm ||
            (provider === CLAUDE_ID &&
              (kind === 'model' ? curNorm.startsWith(norm + ' ') : curNorm.endsWith(' ' + norm)))),
        );
      const disabled = controlDisabled(el);
      items.push({ el, label, description, selected, disabled });
      if (items.length >= 24) return items;
    }
    return items;
  }

  const menuTick = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 40));
  let dismissedMenu: WeakRef<Element>[] = [];
  let dismissalDeadline = 0;

  async function waitForMenuDismissal(): Promise<void> {
    // Mistral can ignore a new open while the previous menu is animating out.
    // Wait only on a popup we closed, and bound the wait for menus kept mounted.
    if (Date.now() >= dismissalDeadline) return;
    const closing = (): boolean =>
      dismissedMenu.some(ref => {
        const popup = ref.deref();
        return popup?.isConnected && !popup.hasAttribute('hidden');
      });
    while (Date.now() < dismissalDeadline && closing()) await menuTick();
  }

  function menuRows(popups: Element[]): Element[] {
    return popups.flatMap(popup =>
      [...popup.querySelectorAll(menuItemSelector)].filter(
        el =>
          menuVisible(el) &&
          !el.closest(`a[href], [role="switch"], ${messageSelector}`) &&
          !el.parentElement?.closest(menuItemSelector),
      ),
    );
  }

  async function openControlMenu(trigger: Element): Promise<Element[]> {
    const before = new Set(queryPopups().filter(menuVisible));
    if (trigger.getAttribute('aria-expanded') !== 'true') clickElement(trigger);
    for (let attempt = 0; attempt < 15; attempt++) {
      await menuTick();
      const popups = findOpenPopups(trigger, before);
      if (menuRows(popups).length) return popups;
      if (attempt === 2 && trigger.getAttribute('aria-expanded') !== 'true') {
        pointerOpenTrigger(trigger);
      }
    }
    return [];
  }

  function menuKey(el: Element, key: string): void {
    if (win.KeyboardEvent) {
      el.dispatchEvent(new win.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }
  }

  async function closeControlMenu(trigger: Element, popups: Element[]): Promise<void> {
    const open = (): boolean =>
      trigger.isConnected && trigger.getAttribute('aria-expanded') === 'true';
    if (provider === MISTRAL_ID && popups.length) {
      dismissedMenu = popups.map(popup => new WeakRef(popup));
      dismissalDeadline = Date.now() + 1200;
    }
    for (const popup of [...popups].reverse()) {
      if (popup.isConnected && menuVisible(popup)) menuKey(popup, 'Escape');
    }
    await menuTick();
    if (open()) {
      clickElement(trigger);
      await menuTick();
      if (open()) pointerOpenTrigger(trigger);
    }
    for (let i = 0; i < 6 && popups.some(p => p.isConnected && menuVisible(p)); i++) {
      await menuTick();
    }
  }

  function submenuRow(popups: Element[], kind: ComposerControlKind): Element | undefined {
    return menuRows(popups).find(el => {
      if (controlDisabled(el) || isSaveEvent({ target: el })) return false;
      const label = cleanUI(extractControlText(el));
      if (/\breset\b/i.test(label + ' ' + (el.getAttribute('aria-label') ?? ''))) return false;
      if (kind === 'model') {
        if (provider === CLAUDE_ID) return /^more models$/i.test(label);
        return (
          provider === CHATGPT_ID &&
          el.matches('[data-model-picker-view-toggle="true"], [aria-label="Select model" i]')
        );
      }
      return (
        (provider === CLAUDE_ID && /^effort(?:\s|$)/i.test(label)) ||
        (provider === GEMINI_ID && /^thinking level(?:\s|$)/i.test(label))
      );
    });
  }

  // A submenu can replace its parent's rows, open in a portal or reveal a hidden child.
  async function submenuItems(
    popups: Element[],
    row: Element,
    label: string,
    kind: ComposerControlKind,
  ): Promise<MenuItemEntry[]> {
    const before = new Set(queryPopups().filter(menuVisible));
    const previous = new Set(menuRows(popups));
    tryFocusElement(row, { preventScroll: true });
    if (provider === CHATGPT_ID) clickElement(row);
    else {
      if (win.PointerEvent)
        row.dispatchEvent(
          new win.PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }),
        );
      menuKey(row, 'ArrowRight');
    }
    for (let attempt = 0; attempt < 14; attempt++) {
      await menuTick();
      const panels = findOpenPopups(row, before);
      const current = [...panels, ...popups.filter(p => p.isConnected && menuVisible(p))];
      const choices = extractMenuItems(current, label, kind).filter(item => !previous.has(item.el));
      if (choices.length) {
        popups.push(...panels.filter(p => !popups.includes(p)));
        return choices;
      }
      if (
        attempt === 1 &&
        provider !== CHATGPT_ID &&
        row.isConnected &&
        menuVisible(row) &&
        row.getAttribute('aria-expanded') !== 'true'
      ) {
        pointerOpenTrigger(row);
      }
    }
    return [];
  }

  // The Power slider exposes one name at a time. Never move it to discover other names.
  function powerSlider(popups: Element[]) {
    if (provider !== CHATGPT_ID) return;
    const row = menuRows(popups).find(el =>
      el.matches('[data-reasoning-slider="true"], [aria-label="Power" i]'),
    );
    if (!row) return;
    const status = row.parentElement?.querySelector('[role="status"]');
    const match = status && /^(.+?),\s*(\d+) of (\d+)\.?$/i.exec(cleanUI(text(status)));
    if (!match) return;
    const index = Number(match[2]);
    const count = Number(match[3]);
    if (index < 1 || index > count || count > 12) return;
    const disabled = controlDisabled(row) || Boolean(row.querySelector('[data-locked="true"]'));
    const items = Array.from({ length: count }, (_, i) => ({
      label: 'Level ' + String(i + 1) + ' of ' + String(count),
      description: i + 1 === index ? (match[1] ?? '') : '',
      selected: i + 1 === index,
      disabled,
    }));
    return { row, index, items };
  }

  function canUseMenu(trigger: Element): boolean {
    if (!trigger.isConnected || controlDisabled(trigger) || generating()) return false;
    const state = privateState();
    if (state.overlay) return false;
    if (state.verified) return true;
    // A modal Radix menu hides the rest of the page from assistive technology.
    // Recheck the rendered privacy marker under that same mask for menu actions only.
    const mask = trigger.closest('[aria-hidden="true"][data-aria-hidden="true"]');
    if (!mask || !doc.querySelector('[data-radix-menu-content][data-state="open"]')) return false;
    return privateState(selector =>
      [...mask.querySelectorAll(selector)].filter(
        el =>
          el.closest('[hidden], [aria-hidden="true"]') === mask &&
          hasCheckVisibility(el) &&
          el.checkVisibility({ visibilityProperty: true }),
      ),
    ).verified;
  }

  async function choosePower(
    trigger: Element,
    popups: Element[],
    wanted: string,
  ): Promise<boolean> {
    let slider = powerSlider(popups);
    if (!slider) return false;
    const target =
      slider.items.findIndex(item => !item.disabled && item.label.toLowerCase() === wanted) + 1;
    if (!target || target === slider.index) return false;
    while (slider.index !== target) {
      if (!canUseMenu(trigger)) return false;
      const step = target > slider.index ? 1 : -1;
      const expected: number = slider.index + step;
      tryFocusElement(slider.row, { preventScroll: true });
      menuKey(slider.row, step > 0 ? 'ArrowRight' : 'ArrowLeft');
      for (let i = 0; i < 8; i++) {
        await menuTick();
        slider = powerSlider(popups);
        if (!slider || slider.index === expected) break;
      }
      if (slider?.index !== expected) return false;
    }
    return true;
  }

  async function withControlMenu<T>(
    trigger: Element,
    visit: (popups: Element[]) => Promise<T>,
  ): Promise<T> {
    let popups = await openControlMenu(trigger);
    if (!popups.length) {
      await closeControlMenu(trigger, popups);
      // Some providers remove the popup before the trigger accepts another click.
      while (Date.now() < dismissalDeadline) await menuTick();
      if (canUseMenu(trigger)) popups = await openControlMenu(trigger);
    }
    try {
      return await visit(popups);
    } finally {
      await closeControlMenu(trigger, popups);
    }
  }

  async function menuItems(
    trigger: Element,
    popups: Element[],
    kind: ComposerControlKind,
    nested: boolean,
    wanted?: string,
  ): Promise<MenuItemEntry[]> {
    const label = controlLabel(trigger);
    const items = nested ? [] : extractMenuItems(popups, label, kind);
    if (wanted && items.some(item => item.label.toLowerCase() === wanted)) return items;
    const row = submenuRow(popups, kind);
    if (row && canUseMenu(trigger)) {
      const extra = await submenuItems(popups, row, label, kind);
      items.push(...extra.filter(item => !items.some(existing => existing.label === item.label)));
    }
    return items;
  }

  async function readControlOptions(kind: ComposerControlKind): Promise<ComposerControlOption[]> {
    if (provider === MISTRAL_ID) await waitForMenuDismissal();
    if (!privateState().verified) throw new Error('Private mode is not verified.');
    if (generating()) throw new Error('Wait for the current reply to finish.');
    const direct = findControlTrigger(kind);
    const trigger = direct ?? findControlTrigger('model');
    if (!trigger || controlDisabled(trigger) || isToggleControl(trigger)) return [];
    if (isHTMLSelectElement(trigger)) {
      if (!direct) return [];
      return selectOptions(trigger)
        .map(opt => ({
          opt,
          label: cleanUI(opt.textContent || opt.label || opt.value).slice(0, 64),
          description: '',
          selected: opt.selected,
          disabled: opt.disabled,
        }))
        .filter(({ label, opt }) => isAllowedOption(label, kind, opt))
        .map(({ label, description, selected, disabled }) => ({
          label,
          description,
          selected,
          disabled,
        }))
        .slice(0, 24);
    }
    const { choices, effort, nested } = await withControlMenu(trigger, async popups => {
      const power = powerSlider(popups);
      if (kind === 'effort' && power) return { choices: power.items, effort: [], nested: false };
      const nested = kind === 'model' && Boolean(submenuRow(popups, 'effort'));
      const items = await menuItems(trigger, popups, kind, !direct);
      const choices = items.map(({ label, description, selected, disabled }) => ({
        label,
        description,
        selected,
        disabled,
      }));
      return { choices, effort: power?.items ?? [], nested };
    });
    if ((!nested && !effort.length) || findControlTrigger('effort')) return choices;
    const levels = nested ? await readControlOptions('effort') : effort;
    return [...choices, ...levels.map(item => ({ ...item, kind: 'effort' as const }))];
  }

  async function selectControl(kind: ComposerControlKind, targetLabel: string): Promise<boolean> {
    if (provider === MISTRAL_ID) await waitForMenuDismissal();
    if (!privateState().verified) throw new Error('Private mode is not verified.');
    if (generating()) throw new Error('Wait for the current reply to finish.');
    const direct = findControlTrigger(kind);
    const trigger = direct ?? findControlTrigger('model');
    const wanted = cleanUI(targetLabel).toLowerCase();
    const unavailable = new Error(
      `“${targetLabel}” isn’t available. Try again or choose it in Original view.`,
    );
    const unchanged = new Error(
      `Couldn’t switch to “${targetLabel}”. Try again or check Original view.`,
    );
    if (!trigger || controlDisabled(trigger) || !wanted || unsafeMenuAction.test(wanted))
      throw unavailable;
    if (isToggleControl(trigger)) {
      if (!direct || controlLabel(trigger).toLowerCase() !== wanted) throw unavailable;
      const active = isControlActive(trigger);
      clickElement(trigger);
      for (let i = 0; i < 12; i++) {
        await menuTick();
        const next = findControlTrigger(kind);
        if (next && isControlActive(next) !== active) return true;
      }
      throw unchanged;
    }
    if (isHTMLSelectElement(trigger)) {
      const opts = selectOptions(trigger);
      const opt = opts.find(o => {
        const lbl = cleanUI(o.textContent || o.label || o.value);
        return lbl.toLowerCase() === wanted && isAllowedOption(lbl, kind, o);
      });
      if (!direct || !opt || opt.disabled) throw unavailable;
      if (opt.selected) return false;
      for (const o of opts) o.selected = o === opt;
      try {
        trigger.value = opt.value;
      } catch {
        // linkedom select value assignment may fail on detached option
      }
      const EventCtor = win.Event ?? Event;
      trigger.dispatchEvent(new EventCtor('input', { bubbles: true }));
      trigger.dispatchEvent(new EventCtor('change', { bubbles: true }));
      if (controlLabel(trigger).toLowerCase() !== wanted) throw unchanged;
      return true;
    }
    const previous = controlLabel(trigger);
    const result = await withControlMenu(trigger, async popups => {
      if (!canUseMenu(trigger)) throw unavailable;
      if (kind === 'effort' && powerSlider(popups)) {
        if (!(await choosePower(trigger, popups, wanted))) throw unchanged;
        return 'confirmed';
      }
      const items = await menuItems(trigger, popups, kind, !direct, wanted);
      const match = items.find(item => item.label.toLowerCase() === wanted);
      if (
        !match ||
        match.disabled ||
        !match.el.isConnected ||
        !menuVisible(match.el) ||
        !isAllowedOption(match.label, kind, match.el) ||
        !canUseMenu(trigger)
      )
        throw unavailable;
      if (match.selected) return 'selected';
      pointerOpenTrigger(match.el);
      return 'clicked';
    });
    if (result !== 'clicked') return result === 'confirmed';
    for (let i = 0; i < 12; i++) {
      const next = findControlTrigger(direct ? kind : 'model');
      const current = next && controlLabel(next);
      if (current && previous !== current) {
        const actual = current.toLowerCase();
        if (actual === wanted || actual.startsWith(wanted + ' ') || actual.endsWith(' ' + wanted))
          return true;
        break;
      }
      await menuTick();
    }
    // Some triggers abbreviate the model or omit the lowest thinking level.
    const options = await readControlOptions(kind);
    if (
      options.some(
        item =>
          (item.kind ?? kind) === kind && item.selected && item.label.toLowerCase() === wanted,
      )
    )
      return true;
    throw unchanged;
  }

  function generationControls(): Element[] {
    return all('button,[role="button"]').filter(node => {
      if (
        !chrome(node) ||
        node.closest(
          'a, nav, [role="link"], [role="navigation"], [role="menu"], [role="menubar"]',
        ) ||
        isDisabledElement(node) ||
        node.getAttribute('aria-disabled') === 'true'
      )
        return false;
      const label = firstNonEmpty(
        node.getAttribute('aria-label'),
        getElementTitle(node),
        text(node),
      ).trim();
      if (/^stop (generating|response|streaming|generation)$/i.test(label)) return true;
      if (label && !/^stop$/i.test(label)) return false;
      if (node.matches('[data-testid="stop-button"], [data-test-id="stop-button"]')) return true;
      // ChatGPT also uses a bare “Stop” in the prompt form. Elsewhere it could stop playback.
      if (provider !== CHATGPT_ID || !label || node.closest('[role="toolbar"]')) return false;
      const input = composer();
      return Boolean(input && node.closest('form')?.contains(input));
    });
  }

  function stopButton(controls = generationControls()): Element | undefined {
    // A toolbar can indicate generation without being a safe target for a click.
    const candidates = controls.filter(
      button =>
        !button.closest('[role="toolbar"]') &&
        !isSendEvent({ target: button }) &&
        !isSaveEvent({ target: button }),
    );
    return candidates.length === 1 ? candidates[0] : undefined;
  }

  function isStopEvent(target: EventTarget | null): boolean {
    // Original view already has a target. Only Unified view must choose a single button.
    return isElement(target) && generationControls().some(button => button.contains(target));
  }

  function stop(key: string, expiresAt: number, expectedRouteKey: string): void {
    const button = stopButton();
    if (
      !button ||
      nodeKey(button) !== key ||
      Date.now() >= expiresAt ||
      nativeConversationKey(win.location?.pathname ?? '', provider) !== expectedRouteKey ||
      !privateState().verified ||
      !tryClickElement(button)
    ) {
      throw new Error('This reply can’t be stopped.');
    }
  }

  // Notices can start with an icon or split a sentence across inline elements.
  // Bound both the walk and the text so wrappers never read an entire transcript.
  function noticeText(root: Element): string {
    const first = root.firstChild;
    if (!first) return '';
    if (isTextNode(first) && !first.nextSibling) {
      return first.data.length <= 200 ? cleanUI(first.data) : '';
    }
    let remaining = 16;
    let raw = '';
    function read(node: Element): boolean {
      for (const child of node.childNodes) {
        if (--remaining < 0) return false;
        if (isTextNode(child)) {
          if (raw.length + child.data.length > 200) return false;
          raw += child.data;
        } else if (
          isElement(child) &&
          // A sibling Retry action is separate from the notice. Gemini's own
          // Try again button is still read when it is the root of this scan.
          !child.matches(
            'svg, mat-icon, [hidden], [aria-hidden="true"], button, [role="button"]',
          ) &&
          !read(child)
        ) {
          return false;
        }
      }
      return true;
    }
    return read(root) ? cleanUI(raw) : '';
  }

  function interruption(): ProviderStatePayload['interruption'] {
    const notices =
      '[role="alert"], [role="status"], [aria-live], [data-testid*="error" i], [data-test-id*="error" i], simple-snack-bar';
    const retry = provider === GEMINI_ID ? ',button,[role="button"]' : '';
    // Inside turns only explicit alerts, statuses and retry controls can be notices.
    const turn = `:is(${messageSelector})`;
    const outsideTurns = `:is(p,span,div):not(${turn}, ${turn} *)`;
    let pageNotice = false;
    for (const node of doc.querySelectorAll(`${notices}${retry}, ${outsideTurns}`)) {
      if (node.childElementCount > 4) continue;
      const label = noticeText(node);
      if (!label) continue;
      const replyNotice =
        /^(?:checking for a response[.…]*|connection interrupted[.\s]+waiting for the complete answer[.…]*)$/i.test(
          label,
        );
      const tryAgain =
        provider === GEMINI_ID &&
        /^try again$/i.test(label) &&
        node.matches('button,[role="button"]');
      if (!replyNotice && !tryAgain && !/^you appear to be offline\b/i.test(label)) continue;
      if (
        !visible(node) ||
        node.closest(
          `${proseSelector}, pre, code, textarea, [contenteditable="true"], [data-just-chat-result], message-actions, nav, ${userSelector}`,
        ) ||
        node.querySelector(
          `${messageSelector}, ${proseSelector}, textarea, [contenteditable="true"]`,
        )
      )
        continue;
      if (node.closest(messageSelector)) {
        if ((tryAgain || node.closest(notices)) && messageNodes().at(-1)?.contains(node))
          return 'reply';
      } else if (replyNotice) return 'reply';
      else pageNotice = true;
    }
    return pageNotice ? 'page' : undefined;
  }

  function emptyReply(): boolean {
    if (provider !== MISTRAL_ID) return false;
    const latest = messageNodes().at(-1);
    if (!latest || latest.matches(userSelector) || latest.querySelector(proseSelector))
      return false;
    return [...latest.querySelectorAll('button,[role="button"]')].some(
      button =>
        visible(button) &&
        !button.closest('pre,code') &&
        /^(?:try again|retry|regenerate)$/i.test(
          firstNonEmpty(button.getAttribute('aria-label'), text(button)).trim(),
        ),
    );
  }

  function generating(status: Element | null | undefined = claudeStatus()): boolean {
    return generation(status ?? null).generating;
  }

  function generation(status: Element | null): { generating: boolean; stopKey: string } {
    const buttons = generationControls();
    const button = stopButton(buttons);
    const busy =
      Boolean(status) ||
      all('[data-is-streaming="true"]').some(node =>
        Boolean(node.closest(messageSelector) ?? node.querySelector(messageSelector)),
      ) ||
      (provider === GEMINI_ID &&
        (all(
          'pending-response, thinking-dots-animation, model-response[aria-busy="true"], model-response .response-container[aria-busy="true"], model-response [data-test-id="loading-spinner"], model-response .avatar_spinner_animation, model-response mat-spinner, model-response mat-progress-spinner, pending-response mat-progress-spinner',
        ).length > 0 ||
          // A visual can continue generating after the answer text and
          // Stop button have finished. Ignore placeholders in older turns.
          all('model-response mini-app .opt-in-luminous-spinner').some(spinner =>
            messageNodes().at(-1)?.contains(spinner),
          ))) ||
      buttons.length > 0;
    return { generating: busy, stopKey: button ? nodeKey(button) : '' };
  }

  function decoratedChatGPTLink(input: Element, rendered: string): string | null {
    // ChatGPT can put a layout break after each "](" in a single paragraph.
    // Accept only the breaks accounted for by the visible URL decorations.
    if (
      provider !== CHATGPT_ID ||
      !rendered.includes('](\nhttp') ||
      !input.matches('div[contenteditable="true"][role]') ||
      input.childNodes.length !== 1 ||
      !input.firstElementChild?.matches('p') ||
      input.querySelector('br, a') ||
      /[\r\n]/.test(input.textContent)
    ) {
      return null;
    }
    const spans = [...input.querySelectorAll('span')];
    const controls = spans.filter(span => span.contentEditable === 'false');
    if (
      controls.some(control => control.textContent) ||
      !controls.some(control => control.querySelector('svg')) ||
      spans.some(
        span =>
          span.textContent &&
          (!visible(span) ||
            !hasCheckVisibility(span) ||
            !span.checkVisibility({ opacityProperty: true })),
      )
    )
      return null;

    const matchesLink = (prefix: string, url: string): boolean =>
      /\[[^[\]]+\]\($/.test(prefix) && /^https?:\/\/[^\s)]+$/.test(url);
    // ChatGPT can wrap the surrounding text in spans or leave it as
    // text nodes on either side of the decorated URL.
    const paragraph = input.firstElementChild;
    if (isTextNode(paragraph.firstChild)) {
      let before = paragraph.firstChild;
      const expected = [before.data];
      if (controls.length !== 2 * paragraph.children.length) return null;
      for (const wrapper of paragraph.children) {
        const after = wrapper.nextSibling;
        const [link, control, icon, spacer, extra] = wrapper.querySelectorAll('span');
        if (
          wrapper.previousSibling !== before ||
          !isTextNode(after) ||
          !after.data.startsWith(')') ||
          !wrapper.matches('span') ||
          extra ||
          link?.parentElement !== wrapper ||
          wrapper.textContent !== link.textContent ||
          control?.parentElement !== link ||
          control.contentEditable !== 'false' ||
          icon?.parentElement !== control ||
          icon.contentEditable !== 'false' ||
          !icon.querySelector('svg') ||
          spacer?.parentElement !== control ||
          !matchesLink(before.data, link.textContent)
        )
          return null;
        expected.push('\n', link.textContent, after.data);
        before = after;
      }
      return before === paragraph.lastChild && rendered === expected.join('')
        ? input.textContent
        : null;
    }
    const [before, outer, middle, url] = spans;
    if (
      controls.length === 2 &&
      rendered.replace('\n', '') === input.textContent &&
      before &&
      outer &&
      middle &&
      url &&
      middle.parentElement === outer &&
      url.parentElement === middle &&
      outer.textContent === url.textContent &&
      middle.textContent === url.textContent &&
      matchesLink(before.textContent, url.textContent) &&
      rendered.startsWith(before.textContent + '\n' + url.textContent + ')')
    ) {
      return input.textContent;
    }
    return null;
  }

  function editorBlock(node: Node, selector: string): node is Element {
    if (!isElement(node) || !node.matches(selector)) return false;
    if (node.matches('[hidden], [inert], [aria-hidden="true" i], [contenteditable]')) return false;
    const style = win.getComputedStyle?.(node);
    return (
      style?.display !== 'none' &&
      style?.visibility !== 'hidden' &&
      style?.visibility !== 'collapse' &&
      style?.contentVisibility !== 'hidden' &&
      style?.opacity !== '0'
    );
  }

  function claudeParagraphText(paragraph: Element): string | null {
    const first = paragraph.firstChild;
    if (!first) return null;
    const rest = first.nextSibling;
    if (!rest) {
      if (isTextNode(first)) return first.data;
      return editorBlock(first, 'br') ? '' : null;
    }

    // Claude wraps the leading > of a quoted line in its own inline marker.
    if (
      !isElement(first) ||
      !first.matches('span[data-quote-mark]') ||
      first.attributes.length !== 1 ||
      first.childNodes.length !== 1 ||
      !isTextNode(first.firstChild) ||
      first.firstChild.data !== '>' ||
      !isTextNode(rest) ||
      rest.nextSibling
    )
      return null;
    const style = win.getComputedStyle?.(first);
    if (
      style?.display !== 'inline' ||
      style.visibility !== 'visible' ||
      style.contentVisibility !== 'visible' ||
      style.opacity !== '1'
    )
      return null;
    return first.firstChild.data + rest.data;
  }

  // Claude can leave whole groups of paragraphs out of innerText when they
  // scroll out of view. Each paragraph must still account for exactly one line.
  function claudeEditorText(input: Element): string | null {
    if (
      !input.matches(
        'div.tiptap.ProseMirror[data-composer-editor][data-text-editor][contenteditable="true"]',
      )
    )
      return null;
    const lines: string[] = [];
    for (const group of input.childNodes) {
      if (!editorBlock(group, 'div[data-stretch]') || !group.hasChildNodes()) return null;
      for (const paragraph of group.childNodes) {
        if (!editorBlock(paragraph, 'p[data-line]')) return null;
        const line = claudeParagraphText(paragraph);
        if (line === null || /[\r\n]/.test(line)) return null;
        lines.push(line);
      }
    }
    return lines.join('\n');
  }

  function hasClaudeGroups(input: Element): boolean {
    if (provider !== CLAUDE_ID) return false;
    if (input.querySelector('[data-stretch]')) return true;
    // A mix of plain blocks and paragraphs must never fall back to innerText.
    return (
      Boolean(input.querySelector('p')) &&
      ![...input.childNodes].every(node => isElement(node) && node.localName === 'p')
    );
  }

  function readInputValue(input: Element): string | null {
    if (isHTMLTextAreaElement(input)) return input.value;
    if (hasClaudeGroups(input)) return claudeEditorText(input);
    const rendered = getElementInnerText(input);
    return decoratedChatGPTLink(input, rendered) ?? rendered;
  }

  function editorMatches(input: Element, value: string): boolean {
    if (isHTMLTextAreaElement(input)) return input.value === value;
    if (hasClaudeGroups(input)) return claudeEditorText(input) === value;
    if (provider === CHATGPT_ID) {
      const decorated = decoratedChatGPTLink(input, getElementInnerText(input));
      if (decorated !== null) return decorated === value;
    }
    // A paragraph margin can look like an extra blank line in innerText.
    // Count the blocks first so a dropped blank paragraph cannot pass the check.
    const blocks = [...input.childNodes];
    const rendered =
      blocks.length && blocks.every(node => isElement(node) && node.localName === 'p')
        ? [...input.children]
            .map(block => {
              if (!block.firstElementChild) return block.textContent;
              if (block.childNodes.length === 1 && block.firstElementChild.localName === 'br')
                return '';
              return getElementInnerText(block);
            })
            .join('\n')
        : getElementInnerText(input);
    // Chromium uses nonbreaking spaces to preserve runs in contenteditable.
    return rendered === value || rendered.replace(/\u00a0/g, ' ') === value.replace(/\u00a0/g, ' ');
  }

  const editorRefusal =
    'The editor couldn’t take the full message. Try fewer lines or send it in parts.';
  const unreadableDraft =
    'Just Chat can’t read Claude’s draft. Open Original view, copy what you need, then clear the message box and try again.';

  async function send(value: string, expiresAt: number, expectedRouteKey?: string): Promise<void> {
    const startRoute = firstNonEmpty(
      expectedRouteKey,
      nativeConversationKey(win.location?.pathname ?? '', provider),
    );
    const routeStillMatches = (): boolean =>
      nativeConversationKey(win.location?.pathname ?? '', provider) === startRoute;
    if (!routeStillMatches()) {
      throw new Error('The conversation changed before your message was sent.');
    }
    if (snapshot(false).stale) {
      throw new Error('The new conversation is still loading. Try sending again.');
    }
    if (generating()) throw new Error('Wait for the current reply to finish.');
    if (!privateState().verified) throw new Error('Private mode is not verified.');
    if (unsupportedLanguage()) throw new Error(languageNotice);
    const initialLimit = usageLimit();
    if (initialLimit) throw new Error(initialLimit);
    const original = composer();
    if (!original) throw new Error('Just Chat couldn’t find the message box.');
    const previous = readInputValue(original);
    if (previous === null) throw new Error(unreadableDraft);
    const editorState = (): string => {
      if (isHTMLTextAreaElement(original)) return original.value;
      // Claude can hide changes above the rendered tail. Compare the markup
      // only to detect later edits, never to reconstruct the message.
      return provider === CLAUDE_ID ? original.innerHTML : text(original);
    };
    let inserted = '';
    const checkDeadline = (): void => {
      if (Date.now() >= expiresAt)
        throw new Error('The editor took too long. Try fewer lines or send your message in parts.');
    };
    checkDeadline();
    let button: Element;
    try {
      fill(value);
      inserted = editorState();
      button = await readyToSend(value, routeStillMatches, checkDeadline, input => {
        if (input !== original || editorState() !== inserted || hasClaudeGroups(input))
          return false;
        fill(value, true);
        inserted = editorState();
        return true;
      });
      if (unsupportedLanguage()) throw new Error(languageNotice);
    } catch (error: unknown) {
      // Undo only the text we inserted, never a later edit in Original view.
      if (routeStillMatches() && privateState().verified && original === composer()) {
        const current = editorState();
        if (current && current === inserted) fill(previous);
        else if (readInputValue(original) === null)
          throw new Error(unreadableDraft, { cause: error });
      }
      throw error;
    }
    allowedFirstPromptOnRoute = { routeKey: startRoute, text: value };
    clickElement(button);
  }

  async function readyToSend(
    value: string,
    routeStillMatches: () => boolean,
    checkDeadline: () => void,
    tryPaste: (input: Element) => boolean,
  ): Promise<Element> {
    checkDeadline();
    if (!routeStillMatches()) {
      throw new Error('The conversation changed before your message was sent.');
    }
    const initial = snapshot(false);
    if (initial.stale) {
      throw new Error('The new conversation is still loading. Try sending again.');
    }
    // Allow controlled editors to commit the input and replace their voice/send controls.
    await new Promise(resolve => setTimeout(resolve, 50));
    const enabled = (control: Element) =>
      !isDisabledElement(control) && control.getAttribute('aria-disabled') !== 'true';
    const startingChatGPT = provider === CHATGPT_ID && initial.messages.length === 0;
    const chatNotReady = 'The private chat isn’t ready. Try sending again.';
    const usualChecks = 20;
    const maxChecks = startingChatGPT ? 80 : usualChecks;
    let button: Element | undefined;
    let input: Element | undefined;
    let startupEditor: Element | undefined;
    for (let attempt = 0; attempt < maxChecks; attempt++) {
      checkDeadline();
      if (!routeStillMatches()) {
        throw new Error('The conversation changed before your message was sent.');
      }
      const current = snapshot(false);
      if (current.stale || (startupEditor && current.messages.length)) {
        throw new Error('The new conversation is still loading. Try sending again.');
      }
      const limit = usageLimit();
      if (limit) throw new Error(limit);
      input = composer();
      if (startupEditor && input !== startupEditor) throw new Error(chatNotReady);
      // Some rich editors interpret typed Markdown as formatting. Give the
      // editor one chance to accept plain text without using the clipboard.
      if (
        attempt === 0 &&
        input &&
        !isHTMLTextAreaElement(input) &&
        (provider === CLAUDE_ID || provider === CHATGPT_ID) &&
        !editorMatches(input, value) &&
        !generating() &&
        tryPaste(input)
      ) {
        await new Promise(resolve => setTimeout(resolve, 50));
        continue;
      }
      const form = input?.closest('form, input-area-v2, input-container, .input-area-container');
      const controls = all('button').filter(node => chrome(node) && isSendEvent({ target: node }));
      const local = controls.filter(node => form?.contains(node));
      button = local.find(enabled);
      if (!button && !startupEditor && !(startingChatGPT && local.length)) {
        const candidates = controls.filter(enabled);
        if (candidates.length === 1) button = candidates[0];
      }
      if (button && input && editorMatches(input, value)) break;
      // On a fresh ChatGPT page the editor can accept text a few seconds
      // before its own Send button turns on. Never reinsert the draft.
      if (attempt + 1 >= usualChecks) {
        if (
          !startingChatGPT ||
          button ||
          !local.length ||
          current.messages.length ||
          !input ||
          !editorMatches(input, value) ||
          !privateState().verified ||
          generating()
        )
          break;
        startupEditor = input;
      }
      if (attempt + 1 < maxChecks) await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (!routeStillMatches()) {
      throw new Error('The conversation changed before your message was sent.');
    }
    if (snapshot(false).stale) {
      throw new Error('The new conversation is still loading. Try sending again.');
    }
    const finalLimit = usageLimit();
    if (finalLimit) throw new Error(finalLimit);
    if (!privateState().verified || generating() || !input || input !== composer()) {
      throw new Error(chatNotReady);
    }
    if (!editorMatches(input, value)) throw new Error(editorRefusal);
    if (!button)
      throw new Error('Send is unavailable. Try a shorter message or check Original view.');
    checkDeadline();
    return button;
  }

  function fill(value: string, paste = false): boolean {
    if (!privateState().verified) throw new Error('Private mode is not verified.');
    const input = composer();
    if (!input) throw new Error('Just Chat couldn’t find the message box.');
    tryFocusElement(input, { preventScroll: true });
    if (isHTMLTextAreaElement(input)) {
      const proto = win.HTMLTextAreaElement?.prototype;
      if (proto && Reflect.set(proto, 'value', value, input)) {
        // Native prototype setter applied directly to bypass React's instance value tracker.
      } else {
        input.value = value;
      }
      const EventCtor = win.Event ?? Event;
      input.dispatchEvent(new EventCtor('input', { bubbles: true }));
    } else {
      const selection = win.getSelection?.();
      const range = doc.createRange();
      range.selectNodeContents(input);
      selection?.removeAllRanges();
      selection?.addRange(range);
      if (paste) {
        if (!win.DataTransfer || !win.ClipboardEvent) return false;
        // The editor needs the new selection before its paste handler runs.
        const EventCtor = win.Event ?? Event;
        doc.dispatchEvent(new EventCtor('selectionchange'));
        const clipboardData = new win.DataTransfer();
        clipboardData.setData('text/plain', value);
        return !input.dispatchEvent(
          new win.ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
        );
      }
      if (!tryInsertTextCommand(doc, value)) {
        throw new Error(editorRefusal);
      }
    }
    return true;
  }

  function isSendEvent(event: AdapterEventLike): boolean {
    const target = event.target;
    if (!isElement(target)) return false;
    const input = event.type === 'keydown' || event.type === 'submit' ? composer() : undefined;
    if (event.type === 'keydown') {
      return (
        event.key === 'Enter' &&
        !event.shiftKey &&
        !event.isComposing &&
        (Boolean(input && (target === input || input.contains(target))) ||
          (provider === CHATGPT_ID && target.matches(pendingEditor)))
      );
    }
    if (event.type === 'submit')
      return (
        Boolean(input && target.contains(input)) ||
        (provider === CHATGPT_ID && target.querySelector(pendingEditor) !== null)
      );
    const button = target.closest('button');
    if (!button) return false;
    const testId = firstNonEmpty(
      button.getAttribute('data-testid'),
      button.getAttribute('data-test-id'),
    );
    const label = firstNonEmpty(
      button.getAttribute('aria-label'),
      testId,
      getElementTitle(button),
      text(button),
    ).trim();
    if (/^stop\b/i.test(label) || button.classList.contains('stop')) return false;
    return (
      /^(send( message| prompt|-button)?|submit( message| prompt)?|send message to .+)$/i.test(
        label,
      ) ||
      testId === 'send-button' ||
      (provider === GEMINI_ID && button.classList.contains('send-button'))
    );
  }

  function isSaveEvent(event: AdapterEventLike): boolean {
    const target = event.target;
    const button = isElement(target)
      ? target.closest(
          'button, [role="menuitem"], [role="switch"], [role="checkbox"], [role="button"]',
        )
      : null;
    if (!button || button.closest('a[href]')) return false;
    const label = firstNonEmpty(
      button.getAttribute('aria-label'),
      getElementTitle(button),
      text(button),
    ).trim();
    if (
      /^(?:save(?: chat| conversation)?(?: to history)?|keep(?: this)? chat|convert to real chat|(?:turn off|disable|exit|leave|close) (?:temporary|incognito)(?: chat| mode)?|(?:save to|turn on|enable) gemini apps activity)$/i.test(
        label,
      )
    ) {
      return true;
    }
    const ariaCurrent = button.getAttribute('aria-current') ?? '';
    return (
      (button.matches('[data-test-id="temp-chat-button"], [data-testid="temp-chat-button"]') ||
        /^(?:(?:toggle|start|enable)\s+)?(?:temporary|incognito)(?:\s+chat|\s+mode)?$/i.test(
          label,
        )) &&
      (button.getAttribute('aria-pressed') === 'true' ||
        button.getAttribute('aria-checked') === 'true' ||
        button.getAttribute('aria-selected') === 'true' ||
        ariaCurrent === 'true' ||
        ariaCurrent === 'page' ||
        button.getAttribute('data-state') === 'on' ||
        button.getAttribute('data-active') === 'true')
    );
  }

  return {
    privateState,
    pageIssue,
    enablePrivate,
    deferAnnouncement,
    dismissSidebar,
    syncRouteNodes,
    snapshot,
    messages,
    fill,
    send,
    generating,
    generation,
    isStopEvent,
    stop,
    interruption,
    emptyReply,
    accountChanged,
    usageLimit,
    composerControls,
    readControlOptions,
    selectControl,
    showResult,
    closeResult,
    resultOpen,
    composer,
    fileCard,
    fileCardInfo,
    fileControl,
    activityRoots,
    claudeStatus,
    claudeActivity,
    currentActivity,
    claudeStatusSelector,
    observeSend,
    isSendEvent,
    isSaveEvent,
  };
}
