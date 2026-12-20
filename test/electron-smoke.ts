import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  app,
  dialog,
  nativeTheme,
  shell,
  type BaseWindow,
  type Event as ElectronEvent,
  type MessageBoxOptions,
  type MessageBoxReturnValue,
  type SaveDialogReturnValue,
  type WebContents,
} from 'electron';
import { z } from 'zod';
import { newConversation } from '../src/desktop/archive.ts';
import { messageText } from '../src/shared/message-text.ts';
import { savedContext } from '../src/shared/continuation.ts';
import { readAppearance } from '../src/desktop/appearance.ts';
import {
  type LiveCheckContext,
  type LiveSession,
  type SmokeContext,
  type TypedDispatch,
} from '../src/desktop/test-hooks.ts';
import {
  CHATGPT_ID,
  CLAUDE_ID,
  GEMINI_ID,
  MISTRAL_ID,
  PROVIDER_IDS,
  type ConversationId,
  type ProviderId,
} from '../src/shared/ids.ts';
import {
  type AppearanceMode,
  type ConversationRecord,
  type PublicState,
  type ShellState,
} from '../src/shared/models.ts';
import { providerFor } from '../src/shared/providers.ts';
import { checkAccountControls } from './account-controls.ts';
import { formattedReply, poem, program } from './answer-fixture.ts';
import { checkAttachments, checkBlockedDownload } from './attachment-check.ts';
import {
  clickElement,
  COMPOSER_PROGRESS_SCRIPT,
  composerProgressSchema,
} from './claude-sailfish.ts';
import {
  errorMessage,
  evalBool,
  evalNumber,
  evalSchema,
  evalSchemaOrNull,
  evalString,
  evalUnknown,
  evalVoid,
} from './eval-helpers.ts';
import { checkSavedChats } from './history-check.ts';
import { editInlineResult, readInlineResult } from './inline-result.ts';
import {
  checkComposerCycle,
  checkHomeHistoryKeyboard,
  checkOptionsKeyboard,
  checkPreviewKeyboard,
} from './keyboard-check.ts';
import { checkLandscapes, checkWelcomeWhileDecoding } from './landscape-check.ts';
import { checkLiveWidget } from './live-widget.ts';
import { checkListContinuation } from './list-continuation.ts';
import { linkedURLPrompt, linkPrompt, mixedEcho, mixedPrompt } from './prompt-fixture.ts';
import { checkChatLayout, checkContinuedChat, checkReadingPosition } from './chat-layout.ts';
import { checkTranscriptNotices, observeNotices } from './notice-check.ts';
import { checkProviderOverlay } from './provider-overlays.ts';
import { checkFileAndDiagram } from './provider-ui.ts';
import { checkGestureFixture } from './gesture-fixture.ts';
import { checkReplySources } from './reply-sources.ts';
import { checkReplyTimer } from './reply-timer.ts';
import { checkForgedProviderMessages, watchPageSettings } from './security-check.ts';
import { createStepLog } from './smoke-steps.ts';
import { checkWidgetHandoff } from './widget-check.ts';
import { checkWidgetSelection } from './widget-selection.ts';

// The app's fixture server waits on this for a page the smoke run holds back.
export { heldNavigation } from './navigation-gate.ts';

export function fixture(provider: ProviderId, signingIn = false): string {
  if (signingIn) {
    if (provider === GEMINI_ID) {
      return `<!doctype html><html><head><title>Provider sign-in fixture</title></head><body>
        <a id="fixture-account" role="button"></a><script>
        const account = document.querySelector('#fixture-account');
        function paint() {
          const signedIn = localStorage.getItem('fixture.session') === 'signed-in';
          if (signedIn) {
            account.href = 'https://accounts.google.com/SignOutOptions';
            account.setAttribute('aria-label', 'Google Account: Fixture User (fixture@example.com)');
            account.textContent = 'F';
          } else {
            account.removeAttribute('href');
            account.removeAttribute('aria-label');
            account.textContent = 'Sign in';
          }
        }
        account.onclick = e => { e.preventDefault(); localStorage.setItem('fixture.session', 'signed-in'); paint(); };
        paint();
        </script></body></html>`;
    }
    return `<!doctype html><html><head><title>Provider sign-in fixture</title></head><body>
      <button id="fixture-account"></button><script>
      const account = document.querySelector('#fixture-account');
      function paint() {
        const signedIn = localStorage.getItem('fixture.session') === 'signed-in';
        account.textContent = signedIn ? 'Log out' : 'Log in';
      }
      account.onclick = () => { localStorage.setItem('fixture.session', 'signed-in'); paint(); };
      paint();
      </script></body></html>`;
  }
  const privateLabel = provider === CLAUDE_ID ? 'Incognito chat' : 'Temporary Chat';
  const headerHTML =
    provider === MISTRAL_ID
      ? '<header><a id="private-label" href="/work" aria-label="Exit temporary chat">Exit</a></header>'
      : provider === GEMINI_ID
        ? '<bard-sidenav><button id="close-sidebar" aria-label="Close sidebar" aria-expanded="true">Close</button><button id="sidebar-temp" data-test-id="temp-chat-button" aria-pressed="true" aria-label="Temporary chat">Temporary chat</button></bard-sidenav>'
        : `<header><span id="private-label">${privateLabel}</span></header>`;
  const messagesContainer =
    provider === GEMINI_ID
      ? `<top-bar-actions><div class="top-bar-actions"><div class="right-section"><div id="temp-off-wrap" data-test-id="temp-chat-button-container"><temp-chat-button><button aria-label="Turn off temporary chat"></button></temp-chat-button></div></div></div></top-bar-actions><infinite-scroller data-test-id="chat-history-container"><div id="private-label" class="temporary-chat-header" hidden><span class="info-text">${privateLabel}</span></div><div id="messages"></div></infinite-scroller>`
      : '<div id="messages"></div>';
  const content =
    provider === CHATGPT_ID
      ? '<textarea id="prompt-textarea"></textarea>'
      : provider === GEMINI_ID
        ? '<rich-textarea><div class="ql-editor" contenteditable="true" role="textbox" aria-label="Enter a prompt here"></div></rich-textarea>'
        : '<div contenteditable="true" role="textbox"></div>';
  const sendButton =
    provider === GEMINI_ID
      ? '<button class="send-button" aria-label="Send message">Send</button>'
      : '<button aria-label="Send message">Send</button>';
  const mainBody =
    provider === GEMINI_ID
      ? `<bard-sidenav-content id="gemini-content"><main>${messagesContainer}${content}${sendButton}</main></bard-sidenav-content>`
      : `<main>${messagesContainer}${content}${sendButton}</main>`;
  return `<!doctype html><html><head><title>Provider fixture — not a live account</title><style>[contenteditable] { white-space: pre-wrap }</style></head><body>${headerHTML}${mainBody}<script>
    const isGemini = ${JSON.stringify(provider === GEMINI_ID)};
    const isChatGPT = ${JSON.stringify(provider === CHATGPT_ID)};
    function hideIndicators() {
      const indicators = [...document.querySelectorAll('#private-label:not([hidden]), #temp-off-wrap, #sidebar-temp')];
      for (const node of indicators) node.hidden = true;
      window.restoreIndicators = () => {
        for (const node of indicators) node.hidden = false;
      };
    }
    if (sessionStorage.getItem('delayIndicators')) {
      sessionStorage.removeItem('delayIndicators');
      hideIndicators();
    }
    if (isGemini) {
      let sidebarExpanded = true;
      const closeBtn = document.querySelector('#close-sidebar');
      const geminiContent = document.querySelector('#gemini-content');
      function syncOverlayDrawer() {
        if (sidebarExpanded && window.innerWidth < 900) geminiContent.setAttribute('aria-hidden', 'true');
        else geminiContent.removeAttribute('aria-hidden');
      }
      closeBtn.onclick = () => {
        sidebarExpanded = false;
        closeBtn.setAttribute('hidden', '');
        closeBtn.setAttribute('aria-expanded', 'false');
        syncOverlayDrawer();
      };
      window.addEventListener('resize', syncOverlayDrawer);
      fetch('/_/BardChatUi/data/batchexecute?rpcids=aPya6c&source-path=%2Fapp', {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'f.req=' + encodeURIComponent(JSON.stringify([[['aPya6c', '[]', null, 'generic']]])),
      }).catch(() => {});
    }
    const box = document.querySelector('textarea,[contenteditable]');
    if (sessionStorage.getItem('replaceHistory')) {
      sessionStorage.removeItem('replaceHistory');
      history.replaceState({}, '', location.href);
    }
    if (sessionStorage.getItem('busyOnReload')) {
      sessionStorage.removeItem('busyOnReload');
      const stop = document.createElement('button');
      stop.id = 'fixture-stop';
      stop.setAttribute('aria-label', 'Stop generating');
      document.body.append(stop);
    }
    function showComposer() {
      const restored = sessionStorage.getItem('restoreTurns');
      if (restored) {
        document.querySelector('#messages').innerHTML = restored;
        sessionStorage.removeItem('restoreTurns');
      }
      box.hidden = false;
    }
    if (sessionStorage.getItem('delayComposer')) {
      sessionStorage.removeItem('delayComposer');
      box.hidden = true;
    } else showComposer();
    document.querySelector('[aria-label="Send message"]').onclick = () => {
      const root = document.querySelector('#messages');
      const draft = box.querySelector('[data-stretch]')
        ? [...box.querySelectorAll('p[data-line]')].map(p => p.textContent).join('\\n')
        : (box.value ?? box.innerText);
      window.receivedGroups?.push([...box.querySelectorAll('[data-stretch]')].map(group => group.childElementCount));
      window.receivedQuotes?.push(box.querySelectorAll('p > span[data-quote-mark]').length);
      window.received?.push(draft);
      const userText = window.firstParagraphOnly ? draft.split('\\n')[0] : draft;
      const sharedTurn = isChatGPT && window.fixtureReply && !window.legacyTurns;
      const user = document.createElement(isGemini ? 'user-query' : 'div');
      if (isGemini) {
        // Mirror exact live Gemini transition: "Turn off temporary chat" button is removed,
        // sidebar temp-chat-button becomes unpressed, and .temporary-chat-header becomes visible.
        document.querySelector('#temp-off-wrap')?.remove();
        document.querySelector('#sidebar-temp')?.setAttribute('aria-pressed', 'false');
        document.querySelector('#private-label')?.removeAttribute('hidden');
        const body = document.createElement('div'); body.className = 'query-text';
        const sr = document.createElement('h5'); sr.className = 'cdk-visually-hidden'; sr.textContent = 'You said ' + userText;
        body.append(sr);
        for (const value of window.fixtureQueryLines ? userText.split('\\n') : [userText]) {
          const line = document.createElement('p');
          line.className = 'query-text-line';
          if (window.fixtureQueryLines) line.style.whiteSpace = window.fixtureQueryLines;
          if (window.fixtureQueryLines === 'normal') {
            const span = document.createElement('span');
            span.textContent = value;
            line.append(span);
          } else line.textContent = value;
          body.append(line);
        }
        user.append(body);
      } else if (sharedTurn) {
        root.classList.add('thread-scroll-container');
        user.dataset.userMessageBubble = '';
        user.className = 'bg-user-message';
        user.textContent = userText;
      } else {
        user.dataset.messageAuthorRole = 'user';
        user.textContent = userText;
      }
      if (window.received && !isGemini) {
        user.replaceChildren();
        if (window.fixtureQuotedList) {
          user.dataset.testid = 'user-message';
          user.innerHTML = window.fixtureQuotedList;
        } else if (window.fixtureEscapedQuote) {
          user.style.whiteSpace = 'pre-wrap';
          user.textContent = userText.replace(/^>|\x60/gm, '\\\\$&').replaceAll('\\n', '\\n\\n');
        } else if (${JSON.stringify(provider === CLAUDE_ID)}) {
          for (const paragraph of userText.split('\\n')) {
            const part = document.createElement('p');
            part.className = 'whitespace-pre-wrap';
            part.textContent = paragraph;
            user.append(part);
          }
        } else {
          const content = document.createElement('div');
          content.className = 'whitespace-pre-wrap';
          content.style.cssText = 'max-height: 48px; overflow: hidden; white-space: pre-wrap';
          content.textContent = window.fixtureUserText ?? userText;
          const expand = document.createElement('button');
          expand.textContent = 'Show more';
          expand.onclick = () => { content.style.maxHeight = ''; };
          user.append(content, expand);
        }
      }
      if (window.holdSend) {
        delete window.holdSend;
        window.resumeSend = deliver;
      } else if (window.redrawOnSend) {
        // Keep the new elements in place when the pending question arrives.
        delete window.redrawOnSend;
        root.replaceChildren(root.lastElementChild.cloneNode(true));
        window.resumeSend = deliver;
      } else if (window.replayOnSend) {
        const current = [...root.children];
        root.innerHTML = window.replayOnSend;
        delete window.replayOnSend;
        root.lastElementChild.replaceWith(user.cloneNode(true));
        window.resumeSend = () => {
          root.replaceChildren(...current);
          deliver();
        };
      } else setTimeout(deliver, window.fixtureDelay ?? 320);
      function deliver() {
        if (window.restoreOnSend) {
          root.innerHTML = window.restoreOnSend;
          delete window.restoreOnSend;
        }
        root.append(user);
        document.querySelector('#fixture-alert')?.remove();
        if (window.fixtureAccountChanged) {
          window.fixtureAccountChanged = false;
          const alert = document.createElement('div');
          alert.id = 'fixture-alert'; alert.setAttribute('role', 'alert');
          alert.textContent = 'Your account changed. Send your message again';
          document.body.append(alert); return;
        }
        if ('value' in box) box.value = ''; else box.textContent = '';
        if (window.fixtureEchoOnly) return;
        const answer = document.createElement(isGemini ? 'model-response' : 'div');
        if (window.fixtureMessageId) answer.dataset.messageId = window.fixtureMessageId;
        if (window.fixtureStream) { window.fixtureStream(answer); return; }
        if (sharedTurn) {
          const turn = document.createElement('div');
          turn.dataset.talvtTurnState = '';
          const stop = document.createElement('button');
          stop.setAttribute('aria-label', 'Stop generating');
          window.streamReply = (...blocks) => {
            root.append(turn);
            turn.replaceChildren(user);
            for (const text of blocks) {
              const parent = document.createElement('div');
              const block = document.createElement('div');
              block.dataset.markdownTextStyle = '';
              block.textContent = text;
              parent.append(block);
              turn.append(parent);
            }
          };
          window.finishReply = () => {
            root.append(turn);
            answer.dataset.responseBody = '';
            const markdown = document.createElement('div');
            markdown.className = 'markdown';
            markdown.textContent = window.fixtureReply;
            answer.append(markdown);
            turn.replaceChildren(user, answer);
            stop.remove();
          };
          if (window.fixtureSplit) document.body.append(stop);
          else window.finishReply();
          return;
        }
        if (window.fixtureReply) {
          answer.dataset.messageAuthorRole = 'assistant';
          answer.textContent = window.fixtureReply;
          if (window.claudeTurn) {
            for (const row of [user, answer]) {
              const turn = document.createElement('div');
              turn.dataset.turnKey = window.claudeTurn + '-' + row.dataset.messageAuthorRole;
              root.append(turn);
              turn.append(row);
            }
            return;
          }
          if (window.fixtureSplit) {
            user.dataset.isStreaming = 'true';
            window.finishReply = () => {
              delete user.dataset.isStreaming;
              if (${JSON.stringify(provider === MISTRAL_ID)}) user.replaceWith(user.cloneNode(true));
              root.append(answer);
            };
          } else root.append(answer);
          return;
        }
        if (isGemini) {
          answer.innerHTML = '<span class="cdk-visually-hidden">Gemini said</span><message-content><div class="markdown markdown-main-panel" style="background:#101010;color:white"><p>Choose a starting screen.</p><table><tr><th>Gesture</th><td>Left edge</td></tr></table><pre><code class="language-js">let enabled = true;</code></pre><a href="https://example.com/gestures">Reference</a></div></message-content><iframe title="Gesture settings"></iframe><message-actions><button aria-label="Good response">Good</button><button aria-label="Copy">Copy</button></message-actions>';
        } else {
          answer.dataset.messageAuthorRole = 'assistant';
          answer.innerHTML = '<div class="markdown" style="background:#101010;color:white"><p>Choose a starting screen.</p><table><tr><th>Gesture</th><td>Left edge</td></tr></table><pre><code class="language-js">let enabled = true;</code></pre><a href="https://example.com/gestures">Reference</a></div><iframe title="Gesture settings"></iframe>';
        }
        root.append(answer);
        answer.querySelector('iframe').srcdoc = '<svg width=16 height=12><circle cx=6 cy=6 r=4 /></svg><button id="gesture" aria-pressed="true" style="background:color(srgb .93 .93 .93);color:#111" onclick="this.textContent=&quot;Right edge&quot;">Left edge</button>';
        const stop = document.createElement('button');
        if (isGemini) stop.className = 'send-button stop';
        stop.setAttribute('aria-label', isGemini ? 'Stop response' : 'Stop generating'); document.body.append(stop);
        const finish = () => { answer.querySelector('p').firstChild.data += ' Select a gesture.'; stop.remove(); };
        if (window.holdReply) {
          window.finishReply = finish;
          stop.onclick = () => stop.remove();
        }
        else setTimeout(finish, window.fixtureGenerateMs ?? 900);
      }
    };
    </script></body></html>`;
}

async function until(
  check: () => boolean | Promise<boolean>,
  label: string,
  timeout = 10000,
): Promise<void> {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 80));
  }
  throw new Error(`Timed out: ${label}`);
}

async function checkAppearance(
  win: BaseWindow,
  contents: WebContents,
  dispatch: TypedDispatch,
  capture: (name: string) => Promise<void>,
): Promise<void> {
  const initialMode: AppearanceMode = nativeTheme.themeSource;
  const userData = app.getPath('userData');
  assert.equal(initialMode, await readAppearance(userData));
  const background = (): Promise<string> =>
    evalString(contents, 'getComputedStyle(document.body).backgroundColor');
  const colors = { dark: 'rgb(24, 36, 59)', light: 'rgb(255, 250, 239)' } as const;
  assert.equal(await background(), colors[nativeTheme.shouldUseDarkColors ? 'dark' : 'light']);
  await dispatch('screen', { screen: 'privacy' });
  await until(
    () => evalBool(contents, 'Boolean(document.querySelector(".appearance-options"))'),
    'appearance picker',
  );
  try {
    if (win.isVisible()) {
      win.focus();
      contents.focus();
      await until(() => contents.isFocused(), 'desktop window focus');
    }
    contents.debugger.attach();
    try {
      await contents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
      await evalVoid(
        contents,
        'document.querySelector(".appearance-options input[value=system]").focus()',
      );
      for (const type of ['keyDown', 'keyUp']) {
        await contents.debugger.sendCommand('Input.dispatchKeyEvent', {
          type,
          key: 'ArrowRight',
          code: 'ArrowRight',
          windowsVirtualKeyCode: 39,
        });
      }
    } finally {
      contents.debugger.detach();
    }
    await until(
      () =>
        evalBool(
          contents,
          `(() => {
            const input = document.querySelector('.appearance-options input[value=light]');
            return input.checked && input.matches(':focus-visible') && getComputedStyle(input.parentElement).outlineStyle === 'solid';
          })()`,
        ),
      'keyboard selection and visible focus',
    );
    await until(() => nativeTheme.themeSource === 'light', 'keyboard appearance saved');
    const modes: readonly AppearanceMode[] = ['dark', 'light', 'system'];
    for (const mode of modes) {
      await evalVoid(
        contents,
        `document.querySelector('input[name="appearance"][value="${mode}"]').click()`,
      );
      await until(() => nativeTheme.themeSource === mode, `native ${mode} appearance`);
      assert.equal(await readAppearance(userData), mode);
      const scheme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
      if (mode !== 'system') assert.equal(scheme, mode);
      await until(async () => (await background()) === colors[scheme], `${scheme} shell colors`);
      await until(
        () =>
          evalBool(
            contents,
            `(() => {
              const icons = [...document.querySelectorAll('#settings-providers .provider-icon')];
              return icons.length === 4 && icons.every(icon => icon.complete && icon.naturalWidth > 0);
            })()`,
          ),
        `provider icons loaded in ${mode} mode`,
      );
      if (mode !== 'system') await capture(`providers-${mode}.png`);
    }

    // Exercise live media changes in System without changing the host's appearance.
    contents.debugger.attach();
    try {
      for (const value of ['dark', 'light'] as const) {
        await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
          features: [{ name: 'prefers-color-scheme', value }],
        });
        await until(async () => (await background()) === colors[value], `system follows ${value}`);
        assert.equal(
          await evalString(
            contents,
            'document.querySelector(".appearance-options :checked").value',
          ),
          'system',
        );
      }
    } finally {
      contents.debugger.detach();
    }
  } finally {
    await dispatch('appearance', { mode: initialMode });
    await dispatch('screen', { screen: 'home' });
  }
}

const motionSchema = z.object({ travel: z.number(), period: z.number() });
const pointerHitSchema = z.object({ x: z.number(), y: z.number(), hit: z.string().nullable() });
const pointSchema = z.object({ x: z.number(), y: z.number() });
const rectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});
const stringArraySchema = z.array(z.string());

async function checkInterruptedReplies(
  provider: ProviderId,
  { dispatch, current, state, archive, shellContents, developmentRoot }: SmokeContext,
): Promise<void> {
  const notice =
    provider === CLAUDE_ID
      ? '<span>Checking for <em>a response…</em></span>'
      : provider === CHATGPT_ID
        ? '<div>Connection interrupted. <b>Waiting for the complete answer</b></div>'
        : provider === MISTRAL_ID
          ? '<div><svg></svg>You appear to be offline. Please try again later. <button>Retry</button></div>'
          : '<button>Try <span>again</span></button>';
  const stopLabel =
    provider === CHATGPT_ID
      ? 'Stop'
      : provider === MISTRAL_ID
        ? 'Stop generation'
        : 'Stop response';
  const click = (selector: string) =>
    evalVoid(shellContents, `document.querySelector(${JSON.stringify(selector)}).click()`);
  const shell = (expression: string) => evalBool(shellContents, expression);
  const draft = () => evalString(shellContents, 'document.querySelector("#chat-draft").value');
  const progress = () =>
    evalSchema(shellContents, COMPOSER_PROGRESS_SCRIPT, composerProgressSchema);
  const send = async (text: string): Promise<void> => {
    await evalVoid(
      shellContents,
      `(() => {
      const input = document.querySelector('#chat-draft');
      input.value = ${JSON.stringify(text)};
      input.dispatchEvent(new Event('input'));
      if (document.querySelector('.send-chat').disabled) throw Error('Send disabled');
      input.form.requestSubmit();
    })()`,
    );
  };
  const idle = `document.querySelector('.typing-row').hidden &&
      document.querySelector('.reply-timer').textContent === '' &&
      document.querySelector('#stop-reply').hidden`;
  const interrupted = 'Reply interrupted. Check the chat before sending again.';
  const restarted = 'Reply interrupted. You can edit your message and send it again.';
  const crashed = 'The website stopped responding. Choose Reload website to continue.';
  const problem = async (message: string, prompt: string): Promise<void> => {
    await until(
      () =>
        state().current?.missingMessage === prompt &&
        shell(`${idle} &&
      document.querySelector('#chat-status').textContent === ${JSON.stringify(message)} &&
      document.querySelector('#reply-state').textContent !== 'Reply complete' &&
      !document.querySelector('#edit-missing').hidden`),
      `${provider} shows ${message} and offers the prompt`,
    );
  };
  const complete = async (answer: string): Promise<void> => {
    await until(
      () =>
        state().current?.messages.at(-1)?.content === answer &&
        shell(`${idle} && document.querySelector('#reply-state').textContent === 'Reply complete' &&
      document.querySelector('.chat-turn:last-of-type').textContent.includes(${JSON.stringify(answer)}) &&
      !document.querySelector('#chat-status').textContent && document.querySelector('#edit-missing').hidden`),
      `${provider} finishes with ${answer}`,
    );
  };
  await dispatch('new', { provider });
  const session = current();
  assert.ok(session);
  const { contents } = session;
  const ready = () => session.verified && session.composerReady && !session.loading;
  await until(
    () =>
      ready() &&
      shell(`document.querySelector('#chat-draft')?.checkVisibility() &&
        document.querySelector('#chat-status')?.textContent === ''`),
    `${provider} renders the ready composer before the first interruption test`,
  );
  await evalVoid(
    contents,
    `
    window.fixtureDelay = 0;
    window.unrelatedStops = 0;
    for (const markup of ['<nav><button>Stop</button></nav>', '<div role="menu"><button>Stop generating</button></div>', '<div role="toolbar"><button>Stop</button></div>']) {
      document.body.insertAdjacentHTML('beforeend', markup);
      document.body.lastElementChild.querySelector('button').onclick = () => window.unrelatedStops++;
    }
    window.fixtureStream = answer => {
      const stop = document.createElement('button');
      stop.id = 'native-stop';
      stop.setAttribute('aria-label', ${JSON.stringify(stopLabel)});
      if (isChatGPT) stop.dataset.testid = 'stop-button';
      if (isGemini) stop.className = 'send-button stop';
      stop.onclick = () => stop.remove();
      document.body.append(stop);
      if (!isGemini) answer.dataset.messageAuthorRole = 'assistant';
      if (!window.thinkingOnly) answer.innerHTML = '<div class="markdown">First line</div>';
      document.querySelector('#messages').append(answer);
      window.chunk = value => answer.firstElementChild.textContent = value;
      window.disconnect = (keepStop = false) => {
        if (!keepStop) stop.remove();
        document.body.insertAdjacentHTML('beforeend', '<section id="notice">' + ${JSON.stringify(notice)} + '</section>');
      };
      window.reconnect = () => {
        document.querySelector('#notice').remove();
        document.body.append(stop);
      };
      window.endEmpty = () => {
        answer.innerHTML = '<button>Thought for 1s</button><button aria-label="Try again"></button><button aria-label="Copy"></button><button aria-label="Read aloud"></button>';
        stop.remove();
      };
    };
    void 0;`,
  );
  const writing = async (): Promise<void> => {
    await until(
      () =>
        state().current?.messages.at(-1)?.content === 'First line' &&
        shell(`
      !document.querySelector('#stop-reply').hidden && document.querySelector('#reply-state').textContent === 'Writing a reply'`),
      `${provider} offers Stop during the reply`,
    );
  };
  for (const prompt of ['First question', 'Follow-up question']) {
    await send(prompt);
    await writing();
    const start = await progress();
    assert.ok(start.visible && start.placed && start.single && start.animated);
    await until(
      async () => (await progress()).elapsed !== start.elapsed,
      `${provider} advances the timer`,
    );
    if (prompt === 'First question') {
      await evalVoid(contents, 'window.disconnect(true)');
      await until(
        () =>
          state().current?.replyStatus === 'interrupted' &&
          shell(`document.querySelector('.typing-row').hidden &&
            document.querySelector('.reply-timer').textContent === '' &&
            document.querySelector('#stop-reply').checkVisibility() &&
            document.querySelector('#edit-missing').hidden`),
        `${provider} keeps Stop available while the interrupted reply is active`,
      );
      await assert.rejects(
        dispatch('stop', { id: session.record.id, key: 'stale' }),
        /can’t be stopped/,
      );
      await evalVoid(contents, "document.querySelector('#native-stop').remove()");
    } else {
      await evalVoid(contents, "document.querySelector('#native-stop').remove()");
      await until(() => !session.generating, 'provider drops its generation indicator');
      await new Promise(resolve => setTimeout(resolve, 1150));
      assert.ok((await progress()).visible, `${provider} waits for a delayed interruption notice`);
      await evalVoid(contents, 'window.disconnect()');
    }
    await problem(interrupted, prompt);
    const interruptedAnswer = (await dispatch('read', { id: session.record.id })).messages.at(-1);
    assert.ok(interruptedAnswer?.role === 'assistant' && interruptedAnswer.incomplete);
    await evalVoid(contents, "window.chunk('Buffered line')");
    await until(
      () => state().current?.messages.at(-1)?.content === 'Buffered line',
      `${provider} captures buffered text`,
    );
    await problem(interrupted, prompt);
    await evalVoid(contents, "window.reconnect(); window.chunk('More lines')");
    await until(
      async () =>
        state().current?.messages.at(-1)?.content === 'More lines' && (await progress()).visible,
      `${provider} resumes the reply without another send`,
    );
    await evalVoid(contents, "document.querySelector('#native-stop').remove()");
    if (provider === GEMINI_ID) {
      await new Promise(resolve => setTimeout(resolve, 900));
      assert.ok((await progress()).visible, 'Gemini still has lines to render');
      await evalVoid(contents, "window.chunk('Penultimate line')");
      await new Promise(resolve => setTimeout(resolve, 1300));
      assert.ok((await progress()).visible, 'each new line extends the wait');
    }
    await evalVoid(contents, "window.chunk('Last line')");
    await complete('Last line');
    const recovered = (await dispatch('read', { id: session.record.id })).messages.at(-1);
    assert.ok(recovered?.role === 'assistant' && !recovered.incomplete);
    if (prompt === 'Follow-up question') {
      const alert =
        provider === CHATGPT_ID || provider === CLAUDE_ID
          ? notice + '<button>Retry</button>'
          : notice;
      await evalVoid(
        contents,
        `window.retryClicks = 0;
        document.querySelector('#messages').lastElementChild.insertAdjacentHTML(
        'beforeend', '<section id="notice" role="alert">' + ${JSON.stringify(alert)} + '</section>');
        document.querySelector('#notice button').addEventListener('click', () => window.retryClicks++)`,
      );
      await problem(interrupted, prompt);
      assert.ok(await evalBool(contents, 'window.retryClicks === 0'));
      if (provider === CLAUDE_ID) {
        assert.ok(
          await shell(
            "Array.from(document.querySelectorAll('.current-task')).at(-1)?.textContent === 'Reply interrupted'",
          ),
        );
      }
      await evalVoid(
        contents,
        "document.querySelector('#notice').remove(); window.chunk('Restored answer')",
      );
      await complete('Restored answer');
    }
    assert.equal(session.sessionMessages.filter(m => m.content === prompt).length, 1);
  }
  await evalVoid(contents, 'window.thinkingOnly = true');
  const pending = 'Stop before the first line';
  await send(pending);
  await until(
    () => Boolean(state().current?.stopKey && session.record.messages.at(-1)?.content === pending),
    'provider starts an answer without text',
  );
  const save = dialog.showSaveDialog.bind(dialog);
  const filePath = path.join(developmentRoot, `${provider}-pending.md`);
  try {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath });
    for (const phase of ['writing', 'interrupted', 'stopped']) {
      if (phase === 'interrupted') {
        await evalVoid(contents, 'window.disconnect(true)');
        await until(
          () => state().current?.replyStatus === 'interrupted',
          `${provider} reports an interruption before the first line`,
        );
      } else if (phase === 'stopped') {
        await click('#stop-reply');
        await problem('Reply stopped.', pending);
      }
      assert.equal(
        (await dispatch('export', { id: session.record.id })).notice,
        'Chat exported as Markdown with an incomplete reply.',
      );
      assert.ok(
        (await readFile(filePath, 'utf8'))
          .trimEnd()
          .endsWith(pending + '\n\n## Reply\n\n[Incomplete reply]'),
      );
      assert.equal(session.record.messages.at(-1)?.role, 'user');
    }
  } finally {
    dialog.showSaveDialog = save;
  }
  await evalVoid(
    contents,
    "document.querySelector('#notice').remove(); window.thinkingOnly = false",
  );

  for (const mode of ['unified', 'original', 'toolbar', 'nested', 'duplicate', 'interrupted']) {
    const prompt = 'Stop in ' + mode;
    const holdFollowUp = mode === 'original';
    if (holdFollowUp) await evalVoid(contents, 'window.holdSend = true');
    await send(prompt);
    if (holdFollowUp) {
      await until(
        async () =>
          (await evalBool(contents, "typeof window.resumeSend === 'function'")) &&
          shell(`document.querySelector('#reply-state').textContent === 'Waiting for a reply' &&
            Array.from(document.querySelectorAll('.current-task')).at(-1)?.textContent === 'Reply stopped' &&
            !document.querySelector('.reply-activity.active')`),
        `${provider} keeps the previous stopped status while waiting for the next prompt`,
      );
      // Some providers indicate generation while the previous task is still
      // the last visible one. It must not move onto the follow-up.
      await evalVoid(
        contents,
        `document.body.insertAdjacentHTML('beforeend', '<button id="early-stop" aria-label="Stop generating"></button>')`,
      );
      await until(
        () =>
          session.generating &&
          (provider === CLAUDE_ID || session.activity === 'Searching the web') &&
          shell(`document.querySelector('#reply-state').textContent === 'Writing a reply' &&
            Array.from(document.querySelectorAll('.current-task')).at(-1)?.textContent === 'Reply stopped' &&
            !document.querySelector('.reply-activity.active')`),
        `${provider} keeps early activity off the stopped turn`,
      );
      await evalVoid(
        contents,
        "document.querySelector('#early-stop').remove(); window.resumeSend()",
      );
    }
    await writing();
    if (mode === 'unified' || holdFollowUp) {
      if (provider !== CLAUDE_ID)
        await evalVoid(
          contents,
          `document.querySelector('#messages').lastElementChild.insertAdjacentHTML('beforeend',
            '<div data-testid="thinking-status">Searching the web</div>')`,
        );
      await until(
        () => shell("Boolean(document.querySelector('.reply-activity.active'))"),
        `${provider} shows activity for the current reply`,
      );
    }
    if (holdFollowUp) {
      assert.ok(
        await shell(
          `(() => {
            const prompts = Array.from(document.querySelectorAll('.chat-turn.user'));
            const previous = prompts.at(-2)?.nextElementSibling;
            const current = prompts.at(-1)?.nextElementSibling;
            return previous?.querySelector('.current-task')?.textContent === 'Reply stopped' &&
              current?.matches('.reply-activity.active') && current.querySelector('.current-task').textContent !== 'Reply stopped';
          })()`,
        ),
        `${provider} gives the next reply its own activity row`,
      );
    }
    const nativeOnly = mode === 'toolbar' || mode === 'nested' || mode === 'duplicate';
    if (nativeOnly) {
      await evalVoid(
        contents,
        `(() => {
        const stop = document.querySelector('#native-stop');
        if (${JSON.stringify(mode)} !== 'duplicate') {
          const toolbar = document.createElement('div');
          toolbar.setAttribute('role', 'toolbar');
          document.body.append(toolbar);
          if (${JSON.stringify(mode)} === 'nested') {
            const wrapper = document.createElement('div');
            wrapper.setAttribute('role', 'button');
            wrapper.setAttribute('aria-label', stop.getAttribute('aria-label'));
            if (isChatGPT) wrapper.dataset.testid = 'stop-button';
            stop.removeAttribute('aria-label');
            stop.removeAttribute('data-testid');
            wrapper.append(stop);
            toolbar.append(wrapper);
            stop.onclick = () => toolbar.remove();
          } else toolbar.append(stop);
        } else {
          const duplicate = stop.cloneNode(true);
          duplicate.removeAttribute('id');
          duplicate.onclick = () => window.unrelatedStops++;
          document.body.append(duplicate);
          stop.addEventListener('click', () => duplicate.remove());
        }
      })()`,
      );
      await until(
        () =>
          session.generating &&
          !state().current?.stopKey &&
          shell(
            "document.querySelector('#stop-reply').hidden && !document.querySelector('.typing-row').hidden",
          ),
        `${provider} keeps writing without clicking a ${mode} button`,
      );
    }
    if (mode === 'original' || nativeOnly) {
      await click('[data-action="view-mode"][data-mode="original"]');
      await until(() => session.panel === 'original', 'Original opens');
      await evalVoid(contents, "document.querySelector('#native-stop').click()");
      await click('[data-action="view-mode"][data-mode="unified"]');
    } else if (mode === 'interrupted') {
      await evalVoid(contents, 'window.disconnect(true)');
      await until(
        () =>
          shell(`
        document.querySelector('#chat-status').textContent === 'Reply interrupted. You can wait or stop the reply.' &&
        document.querySelector('#stop-reply').checkVisibility() && document.querySelector('.typing-row').hidden`),
        `${provider} allows stopping the interrupted reply`,
      );
      await click('#stop-reply');
    } else {
      for (const screen of ['home', 'privacy', 'archive'] as const) {
        await dispatch('screen', { screen });
        await evalVoid(contents, "window.chunk('Line while hidden')");
        await until(
          () =>
            session.sessionMessages.at(-1)?.content === 'Line while hidden' &&
            shell("document.querySelector('.reply-timer').textContent === ''"),
          `${provider} stops the hidden clock on ${screen}`,
        );
        await evalVoid(contents, "window.chunk('First line')");
        await dispatch('screen', { screen: 'provider' });
        await writing();
      }
      await click('#stop-reply');
    }
    await problem('Reply stopped.', prompt);
    const stopped = (await dispatch('read', { id: session.record.id })).messages.at(-1);
    assert.ok(stopped?.role === 'assistant' && stopped.incomplete);
    assert.equal(session.sessionMessages.at(-1)?.content, 'First line');
    assert.ok(!(await evalBool(contents, "Boolean(document.querySelector('#native-stop'))")));
    assert.equal(await evalNumber(contents, 'window.unrelatedStops'), 0);
    if (mode === 'unified') {
      await evalVoid(
        contents,
        `document.body.insertAdjacentHTML('beforeend', '<select id="model-after-stop" aria-label="Select model"><option selected>First model</option><option>Second model</option></select>');
         document.querySelector('#model-after-stop').onchange = event => { event.target.selectedIndex = 0; };
         void 0`,
      );
      const model = '.composer-pill[data-control-kind="model"]';
      await until(
        () => shell(`document.querySelector('${model}')?.textContent === 'First model'`),
        `${provider} offers model choices after Stop`,
      );
      for (const selected of [true, false]) {
        await click(model);
        const option = `.composer-option[aria-checked="${String(selected)}"]`;
        await until(
          () => shell(`Boolean(document.querySelector('${option}'))`),
          `${provider} loads model choices after Stop`,
        );
        await click(option);
        const feedback = selected ? 'already selected' : 'Couldn’t choose';
        await until(
          () =>
            shell(`document.querySelector('#chat-status').textContent.startsWith('Reply stopped.') &&
              document.querySelector('#chat-status').textContent.includes('${feedback}') &&
              document.querySelector('#edit-missing').checkVisibility()`),
          `${provider} shows model feedback alongside the stopped reply`,
        );
      }
      await evalVoid(contents, "document.querySelector('#model-after-stop').remove()");
    }
    if (mode === 'interrupted')
      await evalVoid(contents, "document.querySelector('#notice').remove()");
  }
  await evalVoid(contents, 'window.thinkingOnly = true');
  await send('Empty answer');
  await until(
    () =>
      Boolean(
        state().current?.stopKey && state().current?.messages.at(-1)?.content === 'Empty answer',
      ),
    'provider starts thinking',
  );
  await evalVoid(contents, 'window.endEmpty()');
  await problem('No reply arrived.', 'Empty answer');
  await session.pending;
  assert.equal((await archive.get(session.record.id)).messages.at(-1)?.role, 'user');

  await evalVoid(
    contents,
    `document.body.insertAdjacentHTML('beforeend',
    '<div id="limit" role="alert">You’ve hit your limit for ${provider} messages. Resets Nov 25 at 5:00 AM.</div>')`,
  );
  await until(() => Boolean(session.usageLimit), 'provider reports a usage limit');
  await send('Try once more');
  await until(
    async () =>
      (await draft()) === 'Try once more' &&
      shell("document.querySelector('#chat-status').dataset.tone === 'limit'"),
    `${provider} shows the reason the new send failed`,
  );
  await evalVoid(contents, "document.querySelector('#limit').remove()");
  await until(() => !session.usageLimit, 'provider lifts the usage limit');

  const streaming = 'Recover a partial reply';
  await evalVoid(contents, 'window.thinkingOnly = false');
  await send(streaming);
  await writing();
  await session.pending;
  const savedId = session.record.id;
  contents.forcefullyCrashRenderer();
  await until(() => session.crashed, 'fixture renderer stopped during the reply');
  await dispatch('screen', { screen: 'provider' });
  await problem(crashed, streaming);
  await click('#recover-chat');
  await until(ready, `${provider} reloads after a partial answer`);
  await problem(restarted, streaming);
  assert.equal(
    await evalNumber(contents, "document.querySelector('#messages').children.length"),
    0,
  );
  const archived = (await archive.get(savedId)).messages;
  assert.deepEqual(
    archived.slice(-2).map(message => message.content),
    [streaming, 'First line'],
  );

  // A stopped page can leave a selected context in a resumed composer before
  // any new turn appears. Only the question should be offered on reload.
  await dispatch('resume', { id: savedId });
  const resumed = current();
  assert.ok(resumed);
  const resumePrompt = 'Keep just this question';
  const resumePage = resumed.contents;
  const resumeReady = () => resumed.verified && resumed.composerReady && !resumed.loading;
  await until(resumeReady, `${provider} opens saved messages before a page failure`);
  await evalVoid(resumePage, 'window.holdSend = true; window.received = []');
  await chooseContext(shellContents, 2);
  await send(resumePrompt);
  await until(
    () => evalBool(resumePage, 'window.received.length === 1'),
    `${provider} receives the selected context before the first echo`,
  );
  assert.deepEqual(await evalSchema(resumePage, 'window.received', z.array(z.string())), [
    savedContext(archived, 2) + resumePrompt,
  ]);
  resumePage.forcefullyCrashRenderer();
  await until(() => resumed.crashed, 'resumed fixture stops before confirming the question');
  await dispatch('screen', { screen: 'provider' });
  await problem(crashed, resumePrompt);
  await click('#recover-chat');
  await until(resumeReady, `${provider} reopens the resumed chat without resending`);
  await problem(
    'Your message may not have arrived. You can edit it before sending again.',
    resumePrompt,
  );
  assert.equal(await draft(), '');
  assert.deepEqual(resumed.record.messages, archived);
  assert.equal(
    await evalNumber(resumePage, "document.querySelector('#messages').children.length"),
    0,
  );
  await click('#edit-missing');
  assert.equal(await draft(), resumePrompt);
  assert.ok(
    await shell(`document.querySelector('#context-count').value === '0' &&
    !document.querySelector('.saved-context').hidden &&
    !document.querySelector('.saved-context pre').textContent`),
  );
  await evalVoid(
    resumePage,
    'window.received = []; window.holdSend = true; window.holdReply = true',
  );
  await click('.send-chat');
  await until(
    async () =>
      resumed.sending &&
      (await evalBool(resumePage, 'window.received.length === 1')) &&
      shell(`document.querySelector('#reply-state').textContent === 'Waiting for a reply' &&
        !document.querySelector('.reply-activity') &&
        document.querySelectorAll('.saved-copy .chat-turn').length === ${String(archived.length)}`),
    `${provider} waits for the recovered question without attaching activity to saved turns`,
  );
  await evalVoid(resumePage, 'window.resumeSend()');
  await until(
    () =>
      resumed.generating &&
      !resumed.delivery &&
      shell("document.querySelector('#stop-reply').checkVisibility()"),
    `${provider} can stop the recovered question`,
  );
  await click('#stop-reply');
  await problem('Reply stopped.', resumePrompt);
  assert.deepEqual(await evalSchema(resumePage, 'window.received', z.array(z.string())), [
    resumePrompt,
  ]);

  await dispatch('new', { provider });
  const fresh = current();
  assert.ok(fresh);
  const page = fresh.contents;
  const loaded = () => fresh.verified && fresh.composerReady && !fresh.loading;
  await until(loaded, `${provider} ready for page failure`);
  for (const prompt of ['Recover first', 'Recover follow-up']) {
    const before: ConversationRecord['messages'] = [...fresh.record.messages];
    const id: ConversationId = fresh.record.id;
    await evalVoid(page, 'window.fixtureDelay = 30000');
    await send(prompt);
    await until(() => fresh.sending, 'send in progress');
    await new Promise(resolve => setTimeout(resolve, 150));
    page.forcefullyCrashRenderer();
    await until(() => fresh.crashed, 'fixture renderer stopped');
    await dispatch('screen', { screen: 'provider' });
    await problem(crashed, prompt);
    assert.ok(
      await shell(`!document.querySelector('#recover-chat').hidden &&
        document.querySelector('#recover-chat').textContent === 'Reload website'`),
    );
    await click('#recover-chat');
    await until(loaded, `${provider} reloads without sending`);
    await problem(
      'Your message may not have arrived. You can edit it before sending again.',
      prompt,
    );
    assert.equal(await draft(), '');
    assert.equal(await evalNumber(page, "document.querySelector('#messages').children.length"), 0);
    if (before.length) assert.deepEqual((await archive.get(id)).messages, before);
    else assert.ok(!(await archive.list()).some(item => item.id === id));
    await click('#edit-missing');
    assert.equal(await draft(), prompt);
    const reply = before.length ? 'Follow-up recovered' : 'First recovered';
    await evalVoid(page, `window.fixtureDelay = 0; window.fixtureReply = ${JSON.stringify(reply)}`);
    await click('.send-chat');
    await complete(reply);
    assert.equal(fresh.record.messages.filter(message => message.content === prompt).length, 1);
  }

  const noStop = 'Recover without a Stop button';
  await evalVoid(
    page,
    `
    delete window.fixtureReply;
    window.fixtureStream = answer => {
      if (!isGemini) answer.dataset.messageAuthorRole = 'assistant';
      answer.dataset.isStreaming = 'true';
      answer.innerHTML = '<div class="markdown">Partial reply</div>';
      document.querySelector('#messages').append(answer);
    };
    void 0;`,
  );
  await send(noStop);
  await until(
    () =>
      state().current?.messages.at(-1)?.content === 'Partial reply' &&
      shell(
        "!document.querySelector('.typing-row').hidden && document.querySelector('#stop-reply').hidden",
      ),
    `${provider} is generating without a Stop button`,
  );
  await evalVoid(page, `document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(notice)})`);
  await until(
    () =>
      shell(`${idle} && document.querySelector('#edit-missing').hidden &&
    document.querySelector('#chat-status').textContent === 'Reply interrupted. You can wait or choose Reload website.' &&
    document.querySelector('#recover-chat').checkVisibility() &&
    document.querySelector('#recover-chat').textContent === 'Reload website'`),
    `${provider} offers reload when it cannot stop an interrupted reply`,
  );
  await click('#recover-chat');
  await until(
    () => loaded() && !fresh.generating && fresh.sessionMessages.length === 0,
    `${provider} reloads without starting another generation`,
  );
  await problem(restarted, noStop);
  await click('#edit-missing');
  assert.equal(await draft(), noStop);
  assert.equal(await evalNumber(page, "document.querySelector('#messages').children.length"), 0);
}

async function checkRepeatedReplyControls({
  dispatch,
  current,
  archive,
}: Pick<SmokeContext, 'dispatch' | 'current' | 'archive'>): Promise<void> {
  await dispatch('new', { provider: GEMINI_ID });
  const session = current();
  assert.ok(session);
  const { contents } = session;
  const id = session.record.id;
  await until(
    () => session.verified && session.composerReady,
    'Gemini opens before checking repeated controls',
  );
  await evalVoid(
    contents,
    `(() => {
    const root = document.querySelector('#messages');
    const exchange = '<user-query>Same</user-query><model-response><message-content>OK</message-content></model-response>';
    root.innerHTML = exchange.repeat(2);
    sessionStorage.setItem('restoreTurns', root.innerHTML);
  })()`,
  );
  await until(
    () => Boolean(session.liveKeys[1] && session.liveKeys[3]),
    'both replies have controls',
  );
  await session.pending;
  const saved = (await archive.get(id)).messages;
  assert.deepEqual(
    saved.map(m => m.content),
    ['Same', 'OK', 'Same', 'OK'],
  );
  const lastKey = session.liveKeys[3];
  assert.ok(lastKey);
  assert.notEqual(lastKey, session.liveKeys[1]);
  // Keep the first prompt and the second reply, with the original nodes.
  await evalVoid(
    contents,
    `(() => {
    const root = document.querySelector('#messages');
    root.children[2].remove();
    root.children[1].remove();
  })()`,
  );
  await until(
    () => session.lastRawSnapshotTranscript?.length === 2,
    'Gemini hides two middle rows',
  );
  assert.deepEqual(Object.entries(session.liveKeys), [['3', lastKey]]);
  await evalVoid(
    contents,
    `(() => {
    const root = document.querySelector('#messages');
    root.innerHTML = root.innerHTML;
  })()`,
  );
  assert.deepEqual((await dispatch('read', { id })).messages, saved);
  assert.deepEqual(
    Object.keys(session.liveKeys),
    [],
    'a remounted identical reply cannot borrow either control',
  );
  await evalVoid(contents, "document.querySelector('message-content').textContent = 'Ready'");
  await until(
    () => session.lastRawSnapshotTranscript?.[1]?.[1] === 'Ready',
    'the remounted reply changes',
  );
  assert.deepEqual((await dispatch('read', { id })).messages, saved);
  assert.deepEqual(Object.keys(session.liveKeys), []);
  assert.equal(session.lastRawSnapshotTranscript?.length, 2);
  await dispatch('reload');
  await until(
    () => !session.loading && session.verified && session.lastRawSnapshotTranscript?.length === 4,
    'the full conversation returns after the partial view',
  );
  assert.equal(session.record.id, id);
  assert.deepEqual(session.record.messages, saved);
  assert.ok(session.liveKeys[1] && session.liveKeys[3], 'restored replies have live controls');
  assert.notEqual(session.liveKeys[1], session.liveKeys[3]);
  assert.notEqual(session.liveKeys[3], lastKey);

  // The provider accepts another repeat before clearing the composer. It then
  // replaces all the nodes while the new prompt is still waiting for a reply.
  await evalVoid(
    contents,
    `(() => {
    const input = document.querySelector('textarea,[contenteditable]');
    if ('value' in input) input.value = 'Same'; else input.textContent = 'Same';
    const button = document.querySelector('[aria-label="Send message"]');
    button.onclick = () => document.querySelector('#messages').insertAdjacentHTML(
      'beforeend', '<user-query>Same</user-query>');
    button.click();
  })()`,
  );
  await until(() => session.record.messages.length === 5, 'the repeat is saved before its reply');
  assert.match(session.turnKeys[4] ?? '', /\/sent\//);
  await session.pending;
  assert.equal((await archive.get(id)).messages.length, 5);
  await evalVoid(
    contents,
    `(() => {
    const input = document.querySelector('textarea,[contenteditable]');
    if ('value' in input) input.value = ''; else input.textContent = '';
    document.querySelector('#messages').innerHTML =
      '<user-query>Same</user-query><model-response><message-content>Reply</message-content></model-response>';
  })()`,
  );
  await until(
    () => session.lastRawSnapshotTranscript?.[1]?.[1] === 'Reply',
    'the new reply arrives',
  );
  const complete = (await dispatch('read', { id })).messages;
  assert.deepEqual(
    complete.map(m => m.content),
    ['Same', 'OK', 'Same', 'OK', 'Same', 'Reply'],
  );
  assert.deepEqual(Object.keys(session.liveKeys), ['5']);
  assert.deepEqual((await archive.get(id)).messages, complete);
}

async function checkAnswerFormat(
  provider: ProviderId,
  { dispatch, current, state, historyView, shellContents, developmentRoot }: SmokeContext,
): Promise<void> {
  await dispatch('new', { provider });
  const session = current();
  assert.ok(session);
  const {
    contents,
    record: { id },
  } = session;
  await until(
    () => session.verified && session.composerReady,
    `${provider} opens before checking formatting`,
  );
  const question = '<div data-message-author-role="user">Write a poem and a program.</div>';
  const start = question + formattedReply(provider).replace('Footprints', 'In progress');
  await evalVoid(
    contents,
    `
    document.querySelector('#messages').innerHTML = ${JSON.stringify(start)};
    document.body.insertAdjacentHTML('beforeend', '<button id="stop" class="send-button stop" aria-label="${provider === GEMINI_ID ? 'Stop response' : 'Stop generating'}"></button>');
  `,
  );
  await until(
    () => session.generating && session.record.messages.length === 2,
    `${provider} starts the program`,
  );
  const copy = () =>
    evalSchema(
      shellContents,
      `(() => {
    const values = [];
    const clipboard = navigator.clipboard;
    const write = clipboard.writeText;
    try {
      clipboard.writeText = async value => values.push(value);
      document.querySelector('.chat-code .chat-copy').click();
      document.querySelector('.answer-actions .chat-copy').click();
      return values;
    } finally { clipboard.writeText = write; }
  })()`,
      stringArraySchema,
    );
  const filePath = path.join(developmentRoot, `${provider}.md`);
  const save = dialog.showSaveDialog.bind(dialog);
  try {
    for (const finish of [false, true]) {
      dialog.showSaveDialog = async () => {
        await evalVoid(
          contents,
          `
          document.querySelector('#messages p').innerHTML = document.querySelector('#messages p').innerHTML.replace('In progress', 'Footprints');
          if (${String(finish)}) document.querySelector('#stop').remove();
        `,
        );
        if (finish)
          await until(
            () => session.reply.status === 'complete',
            `${provider} finishes during export`,
          );
        return { canceled: false, filePath };
      };
      const result = await dispatch('export', { id });
      assert.equal(
        result.notice,
        finish
          ? 'Chat exported as Markdown.'
          : 'Chat exported as Markdown with an incomplete reply.',
      );
      const exported = await readFile(filePath, 'utf8');
      assert.ok(exported.includes(poem));
      assert.equal(exported.includes('[Incomplete reply]'), !finish);
      if (!finish) assert.ok((await copy())[1]?.startsWith('[Incomplete reply]'));
    }
  } finally {
    dialog.showSaveDialog = save;
  }
  assert.equal(await evalString(contents, "document.querySelector('#messages p').innerText"), poem);
  const checkBody = async (selector: string): Promise<void> => {
    await until(
      () =>
        evalBool(
          shellContents,
          `document.querySelector('${selector} .answer-body p')?.checkVisibility()`,
        ),
      `${provider} shows the poem in ${selector}`,
    );
    const body = await evalSchema(
      shellContents,
      `(() => {
      const answer = document.querySelector('${selector} .answer-body');
      const p = answer.querySelector('p');
      return [
        p.innerText,
        String(Math.round(p.getBoundingClientRect().height / parseFloat(getComputedStyle(p).lineHeight))),
        answer.querySelectorAll('p')[1]?.innerText ?? '',
        answer.querySelector('.chat-code-head')?.firstChild?.textContent.toLowerCase() ?? '',
        answer.querySelector('.chat-code pre')?.innerText ?? '',
        String(answer.innerText.match(/python/gi)?.length),
        String(answer.querySelectorAll('pre').length),
      ];
    })()`,
      stringArraySchema,
    );
    assert.deepEqual(
      body,
      [poem, '4', 'One line\nNext line', 'python', program, '1', '1'],
      `${provider} in ${selector}`,
    );
  };
  await checkBody('.chat-thread');
  const copied = await copy();
  assert.equal(copied[0], program);
  const saved = await dispatch('read', { id });
  const reply = saved.messages[1];
  assert.ok(reply?.role === 'assistant' && !reply.hasLiveResult);
  const answer = messageText(reply);
  assert.equal(copied[1], answer);
  assert.ok(answer.includes(poem));
  assert.ok(answer.includes('3. Apples\n   - Crisp texture\n4. Bananas'));
  assert.match(answer, /\| Fruit \| Colour \|\n\| --- \| --- \|/);
  assert.ok(answer.toLowerCase().includes('```python\n' + program + '\n```'));
  assert.doesNotMatch(answer, /Run|Copy|Incomplete reply/);
  assert.ok((await readFile(filePath, 'utf8')).includes('## Reply\n\n' + answer));
  // A real control in the same response switches the whole reply to the
  // inline view. Its projected code must still use the same lines.
  await evalVoid(
    contents,
    `(() => {
      const button = document.createElement('button');
      button.id = 'show-example';
      button.textContent = 'Show example';
      button.onclick = () => { button.textContent = 'Example shown'; };
      document.querySelector('#messages').lastElementChild.append(button);
    })()`,
  );
  const root = "document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot";
  await until(
    () =>
      evalBool(
        shellContents,
        `${root}?.querySelector('.jc-code pre')?.innerText === ${JSON.stringify(program)}
            && ${root}.querySelector('.jc-code-lang')?.textContent.toLowerCase() === 'python'
            && ${root}.textContent.match(/python/gi)?.length === 1`,
      ),
    `${provider} keeps the program and one language label alongside the inline control`,
  );
  await evalVoid(shellContents, `${root}.querySelector('#show-example').click()`);
  await until(
    () =>
      evalBool(contents, "document.querySelector('#show-example').textContent === 'Example shown'"),
    `${provider} inline control still works`,
  );
  await evalVoid(shellContents, "document.querySelector('#history-toggle').click()");
  const row = `.history-row[data-id="${id}"]`;
  await until(() => {
    const history = historyView();
    return (
      history !== null &&
      history.getVisible() &&
      evalBool(history.webContents, `Boolean(document.querySelector('${row}'))`)
    );
  }, 'the saved reply is available in History');
  const history = historyView();
  assert.ok(history);
  await evalVoid(history.webContents, `document.querySelector('${row}').click()`);
  await checkBody('.transcript');
  await dispatch('resume', { id });
  await until(
    () =>
      Boolean(current()?.verified && current()?.baseline.length) &&
      evalBool(shellContents, 'document.querySelector(".saved-copy > summary")?.checkVisibility()'),
    'continue the saved chat',
  );
  await evalVoid(shellContents, 'document.querySelector(".saved-copy > summary").click()');
  await checkBody('.chat-thread .saved-copy');
  assert.equal(
    await evalString(shellContents, 'document.querySelector("#context-count").value'),
    '0',
    'reading the saved reply does not include it in the new chat',
  );
  const resumed = current();
  assert.ok(resumed);
  await chooseContext(shellContents, 1);
  const preview = await evalString(
    shellContents,
    'document.querySelector(".saved-context pre").textContent',
  );
  assert.ok(preview.includes(answer.replaceAll('\n', '\n> ')));
  await evalVoid(resumed.contents, "window.received = []; window.fixtureReply = 'Received'");
  if (provider === GEMINI_ID)
    await evalVoid(resumed.contents, "window.fixtureQueryLines = 'pre-wrap'");
  if (provider === CLAUDE_ID) await useClaudeParagraphs(resumed.contents, 1);
  const followUp = 'Show  another example.';
  await dispatch('send', {
    id,
    text: followUp,
    context: { sessionId: resumed.sessionId, count: 1 },
  });
  await until(
    () => !resumed.delivery && resumed.record.messages.length === 4,
    `${provider} continues with the formatted answer`,
  );
  assert.deepEqual(await evalSchema(resumed.contents, 'window.received', stringArraySchema), [
    preview + followUp,
  ]);
  assert.equal(resumed.deliveryIssue, '');
  assert.equal(state().current?.missingMessage, '', `${provider} does not offer a false edit`);
  if (provider === GEMINI_ID) {
    assert.equal(
      resumed.lastRawSnapshotTranscript?.[0]?.[1],
      preview.replace(/^> $/gm, '>') + followUp,
    );
  }
  assert.deepEqual(resumed.record.messages[2], {
    role: 'user',
    content: followUp,
    includedMessages: 1,
  });
}

async function checkChatGPTProgress({
  dispatch,
  current,
  archive,
  shellContents,
}: SmokeContext): Promise<void> {
  await dispatch('new', { provider: CHATGPT_ID });
  const session = current();
  assert.ok(session);
  const {
    contents,
    record: { id },
  } = session;
  await until(() => session.verified && session.composerReady, 'ChatGPT is ready to stream');
  await evalVoid(contents, "window.fixtureSplit = true; window.fixtureReply = 'Red and blue.'");
  await dispatch('send', { id, text: 'List two colors.' });
  await until(() => session.generating && !session.delivery, 'ChatGPT acknowledges the question');
  await evalVoid(
    contents,
    `(() => {
    window.streamReply('Checked spelling');
    document.querySelector('[data-markdown-text-style]').parentElement.dataset.testid = 'thinking-status';
  })()`,
  );
  await until(() => session.activity === 'Checked spelling', 'the task title appears as progress');
  assert.deepEqual(
    session.record.messages.map(m => m.content),
    ['List two colors.'],
  );
  await until(
    () =>
      evalBool(
        shellContents,
        "document.querySelector('.reply-activity.active .current-task')?.textContent === 'Checked spelling' && document.querySelector('#reply-state').textContent !== 'Reply complete'",
      ),
    'progress stays separate from the reply',
  );
  await evalVoid(
    contents,
    "window.streamReply('Reviewed the list', 'Counted colors', 'Red and blue.')",
  );
  await until(
    () => session.record.messages.at(-1)?.content === 'Red and blue.',
    'the reply streams',
  );
  await session.pending;
  // These blocks have no status marker. Keep them until a final body
  // arrives because they can also be separate paragraphs of the answer.
  const streamed = ['List two colors.', 'Reviewed the list', 'Counted colors', 'Red and blue.'];
  assert.deepEqual(
    session.record.messages.map(m => m.content),
    streamed,
  );
  assert.deepEqual(
    (await archive.get(id)).messages.map(m => m.content),
    streamed,
  );
  // The next prompt arrives in the same redraw as the final body. ChatGPT
  // leaves the earlier blocks beside it until the next response finishes.
  await evalVoid(
    contents,
    `(() => {
    const turn = document.querySelector('[data-talvt-turn-state]');
    const fragments = [...turn.children].slice(1);
    document.querySelector('[aria-label="Stop generating"]').remove();
    document.querySelector('[aria-label="Send message"]').onclick = () => {
      const input = document.querySelector('#prompt-textarea');
      window.finishReply();
      turn.prepend(...fragments);
      const next = document.createElement('div');
      next.dataset.talvtTurnState = '';
      const question = document.createElement('div');
      question.dataset.userMessageBubble = '';
      question.textContent = input.value;
      input.value = '';
      next.append(question);
      turn.after(next);
    };
  })()`,
  );
  await until(() => !session.generating, 'ChatGPT accepts another question before the redraw');
  await dispatch('send', { id, text: 'Repeat the answer.' });
  await until(
    () => session.record.messages.at(-1)?.content === 'Repeat the answer.',
    'the next prompt appears',
  );
  const expected = ['List two colors.', 'Red and blue.', 'Repeat the answer.'];
  assert.equal(session.delivery, null, 'the follow-up was delivered after progress disappeared');
  assert.equal(session.lastSubmittedStart, 2);
  assert.equal(session.reply.status, '', 'the redraw does not finish the follow-up');
  assert.deepEqual(
    session.record.messages.map(m => m.content),
    expected,
  );
  await evalVoid(
    contents,
    `(() => {
    document.querySelectorAll('[data-markdown-text-style]').forEach(block => block.parentElement.remove());
    document.querySelector('#messages').lastElementChild.append(document.querySelector('[data-response-body]').cloneNode(true));
  })()`,
  );
  expected.push('Red and blue.');
  await until(() => Boolean(session.liveKeys[3]), 'both identical replies have live controls');
  assert.ok(session.liveKeys[1]);
  assert.notEqual(session.liveKeys[1], session.liveKeys[3]);
  assert.deepEqual(
    (await dispatch('read', { id })).messages.map(m => m.content),
    expected,
  );
  assert.deepEqual(
    (await archive.get(id)).messages.map(m => m.content),
    expected,
  );
  await until(
    () =>
      evalBool(
        shellContents,
        "document.querySelectorAll('.chat-turn.assistant').length === 2 && document.querySelectorAll('.answer-actions button:not(.chat-copy)').length === 2 && document.querySelector('#reply-state').textContent === 'Reply complete'",
      ),
    'both finished replies appear once in Unified view',
  );
  await evalVoid(
    contents,
    `document.body.insertAdjacentHTML('beforeend',
    '<div role="alert">Connection interrupted. <b>Waiting for the complete answer</b></div>')`,
  );
  await until(
    () =>
      session.reply.recovery === 'Repeat the answer.' &&
      evalBool(
        shellContents,
        `document.querySelector('.typing-row').hidden &&
      !document.querySelector('#edit-missing').hidden &&
      document.querySelector('#reply-state').textContent !== 'Reply complete' &&
      document.querySelectorAll('.chat-turn.assistant').length === 2`,
      ),
    'a late interruption after the redraw offers the follow-up prompt exactly once',
  );
}

async function checkSavedRepeat({
  dispatch,
  current,
}: Pick<SmokeContext, 'dispatch' | 'current'>): Promise<void> {
  await dispatch('new', { provider: GEMINI_ID });
  const session = current();
  assert.ok(session);
  const { contents } = session;
  const id = session.record.id;
  await until(
    () => session.verified && session.composerReady,
    'Gemini opens before saving a repeat',
  );
  const prompt = '<user-query>Same</user-query>';
  const pair = prompt + '<model-response><message-content>OK</message-content></model-response>';
  await evalVoid(
    contents,
    `document.querySelector('#messages').innerHTML = '${pair.repeat(2)}${prompt}'`,
  );
  await until(() => session.record.messages.length === 5, 'five rows before the final reply');
  await session.pending;
  // A known reply and a fresh pair look like three contiguous rows from the
  // middle of the saved chat. The new pair actually finishes the last turn.
  await evalVoid(
    contents,
    `(() => {
    const root = document.querySelector('#messages');
    root.replaceChildren(root.children[1]);
    root.insertAdjacentHTML('beforeend', '${pair}');
  })()`,
  );
  await until(
    () => session.record.messages.length === 6 && Boolean(session.liveKeys[5]),
    'saved the last repeat',
  );
  await session.pending;
  // Make the entire saved conversation visible without accepting a new snapshot.
  // A read must recognize the six rows the desktop just acknowledged.
  await evalVoid(
    contents,
    `(() => {
    document.querySelector('#temp-off-wrap').remove();
    document.querySelector('#sidebar-temp').remove();
    document.querySelector('#messages').innerHTML = '${pair.repeat(3)}';
  })()`,
  );
  await until(() => !session.verified, 'stop accepting new snapshots');
  assert.equal((await dispatch('read', { id })).messages.length, 6);
}

async function checkEditorChanges(
  provider: ProviderId,
  { dispatch, current, shellContents }: SmokeContext,
): Promise<void> {
  await dispatch('new', { provider });
  const session = current();
  assert.ok(session);
  const { contents } = session;
  await until(() => session.verified && session.composerReady, 'formatted editor ready');
  const draft = provider === CHATGPT_ID ? 'Read [this](https://example.org)' : 'Answer ~~later~~';
  if (provider === CHATGPT_ID) {
    await evalVoid(
      contents,
      `document.querySelector('#prompt-textarea').outerHTML =
        '<textarea id="pending-home-input"></textarea>'`,
    );
    await until(
      () => session.verified && !session.composerReady,
      'the ChatGPT placeholder is not a working editor',
    );
    await evalVoid(
      shellContents,
      `{
        const draft = document.querySelector('#chat-draft');
        draft.value = ${JSON.stringify(draft)};
        draft.dispatchEvent(new Event('input'));
      }`,
    );
    await until(
      () => evalBool(shellContents, "document.querySelector('.send-chat').disabled"),
      'Send stays locked while ChatGPT is mounting its editor',
    );
  }
  await evalVoid(
    contents,
    `(() => {
    const box = document.createElement('div');
    box.id = 'prompt-textarea';
    box.contentEditable = 'true';
    box.setAttribute('role', 'textbox');
    document.querySelector('textarea,[contenteditable]').replaceWith(box);
    box.oninput = () => {
      box.textContent = box.innerText.includes('](') ? box.innerText.replace('](', ']( ') : '';
      getSelection().collapse(box, box.childNodes.length);
    };
    // Controlled editors apply paste to their last observed selection.
    let selected;
    document.addEventListener('selectionchange', () => {
      const selection = getSelection();
      if (selection.rangeCount && box.contains(selection.anchorNode)) {
        selected = selection.getRangeAt(0).cloneRange();
      }
    });
    box.onpaste = event => {
      event.preventDefault();
      if (!window.acceptPaste || !selected) return;
      selected.deleteContents();
      selected.insertNode(document.createTextNode(event.clipboardData.getData('text/plain')));
    };
    window.sent = [];
    document.querySelector('[aria-label="Send message"]').onclick = () => {
      window.sent.push(box.innerText);
      const user = document.createElement('div');
      user.dataset.messageAuthorRole = 'user';
      user.textContent = box.innerText;
      document.querySelector('#messages').append(user);
    };
  })()`,
  );
  if (provider === CHATGPT_ID) {
    await until(
      () =>
        evalBool(
          shellContents,
          `document.querySelector('#chat-draft').value === ${JSON.stringify(draft)} &&
           !document.querySelector('.send-chat').disabled`,
        ),
      'the mounted editor unlocks the existing draft',
    );
  }
  await evalVoid(
    shellContents,
    `(() => {
    const input = document.querySelector('#chat-draft');
    input.value = ${JSON.stringify(draft)};
    input.dispatchEvent(new Event('input'));
    input.form.requestSubmit();
  })()`,
  );
  await until(
    () =>
      evalBool(
        shellContents,
        `
    document.querySelector('#chat-draft').value === ${JSON.stringify(draft)} &&
    !document.querySelector('.send-chat').disabled &&
    document.querySelector('#chat-status').textContent.includes('take the full message')`,
      ),
    `${provider} keeps the original editable if the editor changes the draft`,
  );
  assert.equal(await evalNumber(contents, 'window.sent.length'), 0);
  await evalVoid(contents, 'window.acceptPaste = true');
  await evalVoid(shellContents, 'document.querySelector(".send-chat").click()');
  await until(
    () => session.record.messages[0]?.content === draft && !session.delivery,
    `${provider} accepts the literal draft on retry`,
  );
  assert.deepEqual(await evalUnknown(contents, 'window.sent'), [draft]);

  if (provider !== CHATGPT_ID) return;
  const markdown = 'Rename `my_var_name`. A [link](https://example.org) follows.';
  await evalVoid(
    contents,
    `(() => {
      const box = document.querySelector('#prompt-textarea');
      box.onpaste = event => event.preventDefault();
      box.oninput = () => {
        const [prefix, suffix] = box.textContent.split('https://example.org');
        const p = document.createElement('p');
        const before = document.createElement('span');
        before.textContent = prefix;
        const after = document.createElement('span');
        after.textContent = suffix;
        const url = document.createElement('span');
        url.innerHTML = '<span><span>https://example.org</span></span><span contenteditable="false"><svg></svg></span><span contenteditable="false"></span><span></span>';
        if (window.variant === 'edited') url.firstChild.firstChild.textContent = 'https://example.net';
        if (window.variant === 'spacing') {
          before.style.whiteSpace = 'pre-wrap';
          before.textContent = prefix.replace('Rename ', 'Rename  ');
        }
        if (window.variant === 'hidden') url.firstChild.style.opacity = '0';
        p.append(before);
        if (window.variant === 'break') p.append(document.createElement('br'));
        else if (window.variant === 'newline') before.textContent += '\\n';
        else before.style.display = 'block';
        p.append(url, after);
        box.replaceChildren(p);
        window.editorText = [box.innerText, box.textContent];
      };
      document.querySelector('[aria-label="Send message"]').onclick = () => {
        window.sent.push(box.textContent);
        const user = document.createElement('div');
        user.dataset.messageAuthorRole = 'user';
        user.textContent = 'Rename my_var_name. A link follows.';
        document.querySelector('#messages').append(user);
      };
    })()`,
  );
  const submit = (): Promise<ShellState> =>
    dispatch('send', { id: session.record.id, text: markdown });
  for (const variant of ['edited', 'spacing', 'hidden', 'break', 'newline']) {
    await evalVoid(contents, `window.variant = '${variant}'`);
    await assert.rejects(submit(), /take the full message/);
    assert.deepEqual(await evalUnknown(contents, 'window.sent'), [draft]);
  }
  await evalVoid(contents, "window.variant = 'decoration'");
  await submit();
  assert.deepEqual(await evalUnknown(contents, 'window.editorText'), [
    markdown.replace('](https:', '](\nhttps:'),
    markdown,
  ]);
  assert.deepEqual(await evalUnknown(contents, 'window.sent'), [draft, markdown]);
  await until(
    () => !session.delivery && session.record.messages.at(-1)?.content === markdown,
    'ChatGPT keeps the submitted link and inline code',
  );
}

async function openSavedChat(
  { shellContents, historyView }: Pick<SmokeContext, 'shellContents' | 'historyView'>,
  record: ConversationRecord,
): Promise<void> {
  await evalVoid(shellContents, "document.querySelector('#history-toggle').click()");
  const selector = `.history-row[data-id="${record.id}"]`;
  await until(async () => {
    const view = historyView();
    return Boolean(
      view?.getVisible() &&
      (await evalBool(view.webContents, `Boolean(document.querySelector('${selector}'))`)),
    );
  }, `${record.provider} finds saved conversation`);
  const view = historyView();
  assert.ok(view);
  await evalVoid(view.webContents, `document.querySelector('${selector}').click()`);
  await until(
    () =>
      evalBool(
        shellContents,
        `document.querySelector('.transcript-heading h2')?.textContent === ${JSON.stringify(record.title)}`,
      ),
    'opens saved conversation',
  );
  assert.equal(
    await evalString(
      shellContents,
      "document.querySelector('.transcript-heading [role=group]').getAttribute('aria-label')",
    ),
    'Saved chat actions',
  );
}

async function checkFormattedDelivery(
  provider: ProviderId,
  { dispatch, current, state, shellContents, archive, historyView }: SmokeContext,
  scenario: 'delivery' | 'mixed' = 'delivery',
): Promise<void> {
  await dispatch('new', { provider });
  const session = current();
  assert.ok(session);
  const { contents, record } = session;
  const mixedHTML =
    'Here is a formatting sample: Run **<code>npm test</code>** now. Keep **bold**text. Read <strong>a <em>short</em> note</strong>. Keep ***<code>my_var_name</code>***. Reply with only the word DONE.';
  const linkHTML =
    'Here is another formatting sample: Rename <code>my_var_name</code>. A <a href="https://example.com">link</a> follows. Reply only DONE.';
  const first = '11111111-2222-4333-8444-555555555555';
  await until(() => session.verified && session.composerReady, `${provider} opens the editor`);
  if (provider !== MISTRAL_ID && scenario === 'delivery') {
    await evalVoid(contents, `history.pushState({}, '', '/chat/${first}')`);
    await until(() => session.nativeKey === first && session.verified, 'named chat ready');
  }
  await evalVoid(
    contents,
    `(() => {
      const root = document.querySelector('#messages');
      const box = document.querySelector('textarea,[contenteditable]');
      // A paragraph editor keeps a separate empty block for a blank line.
      if (box.isContentEditable) box.oninput = () => setTimeout(() => {
        const blocks = [...box.childNodes];
        if (!blocks.some(node => node.nodeName === 'DIV')) return;
        box.replaceChildren(...blocks.map(block => {
          const paragraph = document.createElement('p');
          paragraph.append(block.textContent || document.createElement('br'));
          return paragraph;
        }));
      }, 0);
      document.querySelector('[aria-label="Send message"]').onclick = () => {
        const draft = box.querySelector('p') ? [...box.children].map(p => p.textContent).join('\\n') : (box.value ?? box.innerText);
        window.sentText = draft;
        if ('value' in box) box.value = ''; else box.textContent = '';
        const user = document.createElement('div');
        user.dataset.messageAuthorRole = 'user';
        user.style.whiteSpace = 'pre-wrap';
        const echo = draft.length > 10240 ? draft.slice(0, 10240) : draft.replace(/[\x60*]/g, '').replace('[guide](https://example.org)', 'guide');
        if (draft === ${JSON.stringify(mixedPrompt)}) {
          user.dataset.testid = 'user-message';
          user.innerHTML = '<span></span><div><p>' + ${JSON.stringify(mixedHTML)} + '</p></div>';
        } else if (draft === ${JSON.stringify(linkPrompt)}) {
          if (isChatGPT) user.textContent = ${JSON.stringify(linkedURLPrompt)};
          else user.innerHTML = ${JSON.stringify(linkHTML)};
        } else if (${String(provider === CLAUDE_ID)} && echo.includes('\\n\\n')) {
          user.dataset.testid = 'user-message';
          for (const paragraph of echo.split('\\n\\n')) {
            const block = document.createElement('p');
            block.className = 'whitespace-pre-wrap';
            block.textContent = paragraph;
            user.append(block);
          }
          const hidden = user.lastElementChild.cloneNode(true);
          hidden.style.display = 'none';
          user.append(hidden);
        } else {
          user.textContent = echo;
        }
        window.finishSend = () => {
          if (window.replaceTurns) {
            root.replaceChildren();
            user.dataset.isStreaming = 'true';
          }
          const answer = document.createElement('div');
          answer.dataset.messageAuthorRole = 'assistant';
          answer.textContent = ${JSON.stringify(provider === CLAUDE_ID ? 'DONE' : 'Done')};
          root.append(user, answer);
        };
        if (!window.holdSend) window.finishSend();
      };
    })()`,
  );
  const expected: string[] = [];
  const send = async (text: string): Promise<void> => {
    await assert.doesNotReject(
      dispatch('send', { id: record.id, text }),
      `${provider} accepts the formatted draft`,
    );
    assert.equal(await evalString(contents, 'window.sentText'), text);
    expected.push(text, provider === CLAUDE_ID ? 'DONE' : 'Done');
  };
  const check = async (): Promise<void> => {
    await until(
      () => session.record.messages.length === expected.length,
      `${provider} receives the reply`,
    );
    assert.deepEqual(
      session.record.messages.map(m => m.content),
      expected,
    );
    assert.equal(state().current?.missingMessage, '');
    assert.equal(state().current?.deliveryIssue, '');
    assert.equal(session.delivery, null);
    if (expected.at(-2) === mixedPrompt) {
      assert.equal(
        await evalString(
          contents,
          "[...document.querySelectorAll('#messages [data-testid=user-message]')].at(-1).innerText",
        ),
        mixedEcho,
      );
    }
    await until(
      () =>
        evalBool(
          shellContents,
          `
      document.querySelector('#edit-missing').hidden &&
      !document.querySelector('#chat-status').textContent &&
      [...document.querySelectorAll('.chat-turn.user .transcript-text')].at(-1)?.textContent === ${JSON.stringify(expected.at(-2))}`,
        ),
      `${provider} shows the submitted text without a resend prompt`,
    );
    // The mixed continuation below quotes completed answers. A direct test
    // dispatch can otherwise send again while the previous reply is settling.
    if (scenario === 'mixed')
      await until(() => session.reply.status === 'complete', 'Claude finishes the quoted answer');
    await session.pending;
    assert.deepEqual(
      (await archive.get(record.id)).messages.map(m => m.content),
      expected,
    );
  };
  const blockChatGPTRequest = async (): Promise<void> => {
    assert.ok(
      await evalBool(
        contents,
        `fetch('/backend-api/conversation', { method: 'POST', body: '{}' }).then(() => false, () => true)`,
      ),
    );
  };
  const switchAndReturn = async (awayDraft: string): Promise<void> => {
    const hadMessages = session.record.messages.length > 0;
    await evalVoid(
      contents,
      `
    window.firstChat = document.querySelector('#messages').innerHTML;
    history.pushState({}, '', '/chat/22222222-3333-4444-8555-666666666666');
    document.querySelector('#messages').replaceChildren();`,
    );
    await until(
      () => session.record.id !== record.id && state().current?.missingMessage === awayDraft,
      'the other chat opens with the expected recovery draft',
    );
    await evalVoid(
      contents,
      `
    history.pushState({}, '', '/chat/${first}');
    document.querySelector('#messages').innerHTML = window.firstChat;`,
    );
    await until(
      () =>
        session.record.id === record.id &&
        (!hadMessages || session.lastRawSnapshotTranscript !== null),
      'the original chat returns before the delayed delivery',
    );
  };
  const delayed = async (text: string): Promise<void> => {
    await evalVoid(contents, 'window.holdSend = true');
    await send(text);
    if (provider === CLAUDE_ID && expected.length > 2) {
      await until(
        () => state().current?.missingMessage === text,
        'the follow-up times out before leaving the chat',
        16000,
      );
    }
    await switchAndReturn(text);
    assert.equal(state().current?.missingMessage, text);
    assert.deepEqual(
      session.record.messages.map(m => m.content),
      expected.slice(0, -2),
    );
    const recoveryWarning = state().current?.deliveryIssue;
    assert.ok(recoveryWarning);
    if (provider === CHATGPT_ID && expected.length === 2) {
      // A blocked request after returning is separate from the pending delivery.
      await blockChatGPTRequest();
      assert.match(state().notice, /Sending was blocked/);
      assert.equal(state().current?.deliveryIssue, recoveryWarning);
    }
    await evalVoid(contents, 'window.holdSend = false; window.finishSend()');
    await check();
    if (provider === CHATGPT_ID && expected.length === 2) {
      assert.match(state().notice, /Sending was blocked/);
    }
  };
  if (scenario === 'delivery') {
    const formatted = 'Run `npm test`.\n\nRead the [guide](https://example.org).';
    if (provider === MISTRAL_ID) {
      await send(formatted);
      await check();
    } else {
      await delayed(formatted);
    }
    if (provider === CHATGPT_ID) {
      await send('Keep every line.\n' + 'item 123\n'.repeat(2892) + 'End');
      await check();
    }
    // Mistral only verifies private mode on its temporary page, which has no chat ID.
    if (provider !== MISTRAL_ID) await delayed(formatted);
    if (provider === CLAUDE_ID) return;
  }
  const sample =
    provider === CLAUDE_ID ? mixedPrompt : 'Run **`npm test`** now. Keep **bold**text.';
  await send(sample);
  await check();
  if (provider === CHATGPT_ID) {
    await send(linkPrompt);
    await check();
    await send(sample);
    await check();
    const showPrompt = async (
      prompt: string,
      leave?: 'before echo' | 'after echo',
    ): Promise<void> => {
      await evalVoid(contents, 'window.holdSend = true');
      await dispatch('send', { id: record.id, text: prompt });
      if (leave) {
        await blockChatGPTRequest();
        assert.match(state().current?.deliveryIssue ?? '', /Sending was blocked/);
        if (leave === 'before echo') {
          await switchAndReturn(prompt);
          assert.match(state().current?.deliveryIssue ?? '', /Sending was blocked/);
        }
      }
      await evalVoid(
        contents,
        `window.finishSend();
         window.lateReply = document.querySelector('#messages').lastElementChild;
         window.lateReply.remove()`,
      );
      await until(
        () => !session.delivery && session.record.messages.at(-1)?.content === prompt,
        'ChatGPT echoes the original prompt',
      );
    };
    const retry = async (prompt: string): Promise<void> => {
      await showPrompt(prompt);
      await evalVoid(contents, "fetch('/messages/offline', { method: 'POST' }).catch(() => {})");
      await until(
        () => session.requestIssue === 'connection',
        'the original request loses its connection',
      );
      await dispatch('send', { id: record.id, text: prompt });
      assert.equal(session.delivery?.retry?.index, expected.length);
    };
    const away = 'Retry before leaving.';
    await retry(away);
    await switchAndReturn(away);
    assert.equal(state().current?.missingMessage, away);
    await evalVoid(contents, "document.querySelector('#messages').append(window.lateReply)");
    expected.push(away, 'Done');
    await check();

    for (const leave of ['after echo', 'before echo'] as const) {
      const blocked = `A blocked message (${leave}).`;
      await showPrompt(blocked, leave);
      const warning = state().current?.deliveryIssue;
      assert.match(warning ?? '', /Sending was blocked/, leave);
      if (leave === 'after echo') await switchAndReturn('');
      assert.equal(state().current?.deliveryIssue, warning);
      assert.equal(state().current?.missingMessage, blocked);
      await evalVoid(contents, "document.querySelector('#messages').append(window.lateReply)");
      expected.push(blocked, 'Done');
      await check();
    }

    // The original answer can arrive after a retry was blocked and echoed locally.
    const prompt = 'Check the request.';
    await retry(prompt);
    await blockChatGPTRequest();
    const reason = state().current?.deliveryIssue;
    assert.ok(reason?.includes('Sending was blocked'));
    await evalVoid(
      contents,
      "window.finishSend(); document.querySelector('#messages').lastElementChild.remove()",
    );
    await until(
      () => !session.delivery && session.record.messages.at(-1)?.content === prompt,
      'ChatGPT replaces the failed prompt with the local copy',
    );
    assert.equal(session.delivery, null);
    assert.equal(state().current?.deliveryIssue, reason);
    assert.equal(state().current?.missingMessage, prompt);
    await until(
      () =>
        evalBool(
          shellContents,
          `document.querySelector('#chat-status').textContent === ${JSON.stringify(reason)} &&
         !document.querySelector('#edit-missing').hidden`,
        ),
      'the blocked retry stays editable until the original reply arrives',
    );
    await evalVoid(contents, "document.querySelector('#messages').append(window.lateReply)");
    expected.push(prompt, 'Done');
    await check();
  }
  if (provider === CLAUDE_ID) {
    await send(linkPrompt);
    await check();
    await evalVoid(contents, 'window.replaceTurns = true');
    await send(sample);
    await until(() => session.generating, 'Claude starts answering the repeated question');
    await evalVoid(
      contents,
      "document.querySelector('[data-is-streaming]').removeAttribute('data-is-streaming')",
    );
    await check();

    const checkHistory = async (rows: string[]): Promise<void> => {
      await openSavedChat({ shellContents, historyView }, record);
      assert.deepEqual(
        await evalUnknown(
          shellContents,
          "[...document.querySelectorAll('.transcript-turn .transcript-text')].map(row => row.textContent)",
        ),
        rows,
      );
    };
    const continueChat = async (rows: string[]): Promise<LiveSession> => {
      await checkHistory(rows);
      await evalVoid(shellContents, "document.querySelector('[data-action=resume]').click()");
      await until(
        () => current()?.baseline.length === rows.length,
        'Claude reopens the saved conversation',
      );
      const opened = current();
      assert.ok(opened);
      await until(
        () =>
          opened.verified &&
          opened.composerReady &&
          evalBool(shellContents, 'document.querySelector("#context-count")?.options.length > 1'),
        'Claude offers saved messages',
      );
      return opened;
    };
    const sendWithContext = (text: string, count: number): Promise<void> =>
      evalVoid(
        shellContents,
        `(() => {
      const choice = document.querySelector('#context-count');
      choice.value = '${String(count)}';
      choice.dispatchEvent(new Event('change'));
      const input = document.querySelector('#chat-draft');
      input.value = ${JSON.stringify(text)};
      input.dispatchEvent(new Event('input'));
      input.form.requestSubmit();
    })()`,
      );

    const resumed = await continueChat(expected);
    const question = 'Keep **`my_var_name`**next. Reply only DONE.';
    await useClaudeParagraphs(resumed.contents, 1);
    await evalVoid(
      resumed.contents,
      `void (document.querySelector('[aria-label="Send message"]').onclick = () => {
        const box = document.querySelector('textarea,[contenteditable]');
        window.sentContext = [...box.querySelectorAll('p[data-line]')].map(p => p.textContent).join('\\n');
        window.quotedLines = box.querySelectorAll('p > span[data-quote-mark]').length;
        const user = document.createElement('div');
        user.dataset.testid = 'user-message';
        const mixed = ${JSON.stringify(mixedHTML)};
        const link = ${JSON.stringify(linkHTML)};
        user.innerHTML = '<span></span><div><p>Earlier conversation (quoted for context)</p>' +
          '<blockquote><p>You: ' + mixed + '<br>Assistant: DONE<br>You: ' + link +
          '<br>Assistant: DONE<br>You: ' + mixed + '<br>Assistant: DONE</p></blockquote>' +
          '<p>My new message<br>Keep **<code>my_var_name</code>**next. Reply only DONE.</p></div>';
        const answer = document.createElement('div');
        answer.dataset.messageAuthorRole = 'assistant';
        answer.textContent = 'DONE';
        document.querySelector('#messages').append(user, answer);
      })`,
    );
    await sendWithContext(question, expected.length);
    await until(
      () => resumed.record.messages.length === expected.length + 2,
      'Claude answers the continuation',
    );
    assert.equal(resumed.delivery, null);
    assert.equal(await evalNumber(resumed.contents, 'window.quotedLines'), 6);
    assert.equal(
      await evalString(resumed.contents, 'window.sentContext'),
      savedContext(resumed.baseline, 6) + question,
    );
    assert.equal(
      await evalNumber(
        resumed.contents,
        'document.querySelector(\'[data-testid="user-message"]\').innerText.length',
      ),
      540,
    );
    assert.equal(state().current?.missingMessage, '');
    assert.equal(state().current?.deliveryIssue, '');
    await until(
      () => evalBool(shellContents, 'document.querySelector("#edit-missing").hidden'),
      'no retry after the reply',
    );
    await resumed.pending;
    const saved = await archive.get(record.id);
    assert.deepEqual(saved.messages.at(-2), {
      role: 'user',
      content: question,
      includedMessages: expected.length,
    });
    const continued = [...expected, question, 'DONE'];
    assert.deepEqual(
      saved.messages.map(m => m.content),
      continued,
    );
    // Hold a separate continuation so the reply can arrive after a chat change.
    const late = await continueChat(continued);
    const route = '11111111-1111-4111-8111-111111111111';
    await evalVoid(
      late.contents,
      `history.pushState({}, '', '/chat/${route}');
       window.holdSend = true; window.firstParagraphOnly = true;
       window.fixtureReply = 'Continuing with the saved context.'`,
    );
    await until(() => late.nativeKey === route && late.routeVerified, 'resumed Claude chat ready');
    await sendWithContext('Continue, please.', 2);
    await until(() => Boolean(late.delivery?.commandDone), 'Claude holds the first resumed send');
    await evalVoid(
      late.contents,
      "history.pushState({}, '', '/chat/77777777-7777-4777-8777-777777777777')",
    );
    await until(() => late.record.id !== record.id, 'leave the resumed chat before the echo');
    assert.equal(state().current?.missingMessage, 'Continue, please.');
    await evalVoid(late.contents, `history.pushState({}, '', '/chat/${route}')`);
    await until(() => late.record.id === record.id && late.verified, 'return to the resumed chat');
    assert.ok(state().current?.deliveryIssue);
    await evalVoid(late.contents, 'window.resumeSend()');
    await until(
      () => late.record.messages.length === continued.length + 2,
      'Claude confirms the late continuation',
    );
    assert.equal(late.delivery, null);
    assert.equal(state().current?.deliveryIssue, '');
    assert.equal(state().current?.missingMessage, '');
    await late.pending;
    assert.deepEqual((await archive.get(record.id)).messages.at(-2), {
      role: 'user',
      content: 'Continue, please.',
      includedMessages: 2,
    });
  }
}

async function chooseContext(shell: WebContents, count: number): Promise<void> {
  await evalVoid(
    shell,
    `(() => {
    const choice = document.querySelector('#context-count');
    choice.value = '${String(count)}';
    choice.dispatchEvent(new Event('change'));
  })()`,
  );
}

async function checkReadiness(
  provider: ProviderId,
  { dispatch, current, shellContents: shell, state }: SmokeContext,
): Promise<void> {
  await dispatch('new', { provider });
  const session = current();
  assert.ok(session);
  const { contents } = session;
  const ready = () =>
    session.verified &&
    session.composerReady &&
    !session.loading &&
    !state().current?.providerIssue;
  await until(ready, `${provider} opens before checking recovery`);
  assert.deepEqual(
    await evalUnknown(contents, 'navigator.languages'),
    await evalUnknown(shell, 'navigator.languages'),
    `${provider} keeps the browser’s language list`,
  );
  const status = (text: string, action: string | null) =>
    evalBool(
      shell,
      `(() => {
    const recover = document.querySelector('#recover-chat');
    return document.querySelector('#chat-status').textContent.includes(${JSON.stringify(text)}) &&
      ${action ? `recover.checkVisibility() && recover.textContent === ${JSON.stringify(action)}` : 'recover.hidden'} &&
      !document.querySelector('#session-status').classList.contains('verified') &&
      document.querySelector('.send-chat').disabled && document.querySelector('.typing-row').hidden;
  })()`,
    );
  const reload = async (probeRequest = false): Promise<void> => {
    const version = session.documentVersion;
    if (probeRequest) await evalVoid(contents, "sessionStorage.setItem('delayIndicators', '1')");
    await evalVoid(shell, "document.querySelector('#recover-chat').click()");
    if (probeRequest) {
      await until(
        () => session.documentVersion > version && !session.loading && !session.verified,
        `${provider} opens the replacement page before verification`,
      );
      assert.ok(
        await evalBool(
          contents,
          "fetch('/messages', { method: 'POST' }).then(() => false, () => true)",
        ),
      );
      assert.equal(state().notice, '');
      assert.match(state().current?.deliveryIssue ?? '', /Check whether your message arrived/);
      await evalVoid(contents, 'window.restoreIndicators()');
    }
    await until(
      () => session.documentVersion > version && ready(),
      `${provider} verifies the reloaded page`,
    );
  };
  const url = new URL(contents.getURL());
  url.searchParams.set('fail-first-load', '1');
  await contents.loadURL(url.href).catch(() => undefined);
  await until(
    () => status('Check your connection', 'Reload website'),
    `${provider} offers reload after load failure`,
  );
  await dispatch('check');
  assert.equal(state().error, '');
  assert.ok(await status('Check your connection', 'Reload website'));
  await assert.rejects(dispatch('send', { id: session.record.id, text: 'Not ready' }));
  await reload();
  assert.equal(state().notice, '');
  assert.equal(state().current?.deliveryIssue, '');
  const consent = provider === MISTRAL_ID || provider === GEMINI_ID;
  const prompt =
    provider === MISTRAL_ID
      ? '<h1>Terms of service</h1><button>I agree</button>'
      : provider === GEMINI_ID
        ? '<h1>Before you continue to Google</h1><button>Reject all</button><button>Accept all</button>'
        : provider === CLAUDE_ID
          ? '<form><input type="email"><button>Continue</button></form>'
          : '<header><button>Log in</button></header><textarea id="prompt-textarea"></textarea>';
  await evalVoid(contents, `document.body.innerHTML = ${JSON.stringify(prompt)}`);
  await until(
    () => (consent ? status('Review', 'Review choices') : status('Sign in', 'Sign in')),
    `${provider} names the account step`,
  );
  await evalVoid(shell, "document.querySelector('#recover-chat').click()");
  await until(() => session.panel === 'recovery', `${provider} opens the account page`);
  await dispatch('reload');
  await until(
    () => ready() && !session.panel,
    `${provider} returns to chat after the account step`,
  );
  const consentURL = provider === GEMINI_ID;
  await contents.loadURL(consentURL ? 'https://consent.google.com/' : new URL('/login', url).href);
  await until(
    () => (consentURL ? status('Review', 'Review choices') : status('Sign in', 'Sign in')),
    `${provider} recognizes an account redirect without page controls`,
  );
  if (!consentURL) {
    await evalVoid(
      contents,
      `document.documentElement.lang = 'de';
      document.body.insertAdjacentHTML('beforeend', '<div role="alert">You’re offline.</div>')`,
    );
    await until(() => status('offline', null), `${provider} prioritizes offline status`);
    await evalVoid(contents, "document.querySelector('[role=alert]').remove()");
    await until(() => status('Sign in', 'Sign in'), `${provider} keeps the sign-in action`);
  }
  await contents.loadURL(url.href);
  await until(ready, `${provider} verifies the chat after returning from the account page`);
  const model = "document.querySelector('.composer-controls button[data-control-kind=model]')";
  const modelState = (locked: boolean) =>
    evalBool(
      shell,
      `${model}?.checkVisibility() && ${model}.textContent === 'Default' &&
       ${model}.disabled === ${String(locked)} && !${model}.hasAttribute('aria-disabled')`,
    );
  await evalVoid(
    contents,
    `document.querySelector('main').insertAdjacentHTML('beforeend', '<button data-testid="model-selector">Default</button>')`,
  );
  await until(() => modelState(false), `${provider} restores model choices after account recovery`);
  await evalVoid(
    shell,
    `(() => {
    const draft = document.querySelector('#chat-draft');
    draft.value = 'Retry this message';
    draft.dispatchEvent(new Event('input'));
  })()`,
  );
  await evalVoid(contents, "document.documentElement.lang = 'fr-CA'");
  await until(
    async () => (await status('English', 'Open website')) && modelState(true),
    `${provider} explains the language requirement even with a private label`,
  );
  await assert.rejects(dispatch('send', { id: session.record.id, text: 'Not ready' }));
  await assert.rejects(dispatch('control-options', { id: session.record.id, kind: 'model' }));
  assert.ok(session.verified);
  await evalVoid(shell, "document.querySelector('[data-mode=original]').click()");
  await until(() => session.panel === 'original', `${provider} keeps Original view available`);
  await evalVoid(shell, "document.querySelector('[data-mode=unified]').click()");
  await until(
    () => !session.panel && status('English', 'Open website'),
    `${provider} returns to Unified view`,
  );
  await evalVoid(contents, 'hideIndicators()');
  await until(
    () => !session.verified && status('English', 'Open website'),
    `${provider} still explains the lock without a recognizable label`,
  );
  await evalVoid(shell, "document.querySelector('#recover-chat').click()");
  await until(() => session.panel === 'recovery', `${provider} opens the website`);
  await evalVoid(contents, "document.documentElement.lang = 'en-GB'");
  await until(
    () => !session.pageIssue && !session.verified && session.panel === 'recovery',
    `${provider} still requires private mode after switching to English`,
  );
  await evalVoid(contents, 'window.restoreIndicators()');
  await until(
    async () =>
      ready() &&
      !session.panel &&
      (await modelState(false)) &&
      evalBool(shell, "document.querySelector('#chat-draft').value === 'Retry this message'"),
    `${provider} restores the draft and controls after verifying private mode`,
  );
  await evalVoid(
    contents,
    `document.body.insertAdjacentHTML('beforeend', '<div id="offline" role="alert">You’re offline.</div>')`,
  );
  await until(
    async () => (await status('offline', null)) && modelState(true),
    `${provider} blocks sending without suggesting a reload while offline`,
  );
  await assert.rejects(dispatch('send', { id: session.record.id, text: 'Offline' }));
  await assert.rejects(
    dispatch('control-options', { id: session.record.id, kind: 'model' }),
    /available/,
  );
  await evalVoid(contents, "document.querySelector('#offline').remove()");
  await until(
    async () =>
      (await modelState(false)) &&
      evalBool(shell, "!document.querySelector('.send-chat').disabled"),
    `${provider} reconnects with draft and model choices`,
  );
  const version = session.documentVersion;
  contents.debugger.attach();
  try {
    for (const offline of [true, false]) {
      await contents.debugger.sendCommand('Network.overrideNetworkState', {
        offline,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
      await until(
        async () =>
          (await modelState(offline)) &&
          (offline
            ? status('offline', null)
            : evalBool(
                shell,
                `!document.querySelector('.send-chat').disabled &&
          document.querySelector('#chat-draft').value === 'Retry this message'`,
              )),
        `${provider} responds to the browser going ${offline ? 'offline' : 'online'}`,
      );
    }
  } finally {
    contents.debugger.detach();
  }
  assert.equal(session.documentVersion, version);
  const reloadEmpty = async (text: string, active = session): Promise<void> => {
    const previous = active.record.id;
    await evalVoid(shell, "document.querySelector('#recover-chat').click()");
    await until(
      () =>
        active.verified &&
        active.composerReady &&
        !active.loading &&
        !active.reloadPending &&
        !active.sending &&
        active.record.id !== previous &&
        active.record.messages.length === 0 &&
        state().current?.missingMessage === text &&
        evalBool(
          shell,
          `document.querySelector('#edit-missing').checkVisibility() &&
           document.querySelector('#edit-missing').textContent === 'Edit message' &&
           document.querySelector('#shell-notice').hidden &&
           document.querySelector('#chat-status').textContent === 'Reload opened a new chat with no previous messages. Edit your message to try again.' &&
           document.querySelector('.send-chat').disabled`,
        ),
      `${provider} keeps the failed message available after an empty reload`,
    );
    await evalVoid(shell, "document.querySelector('#edit-missing').click()");
    assert.ok(
      await evalBool(
        shell,
        `document.querySelector('#chat-draft').value === ${JSON.stringify(text)} &&
         !document.querySelector('.send-chat').disabled`,
      ),
    );
  };
  // The provider can show the first prompt before its request fails.
  await evalVoid(contents, 'window.fixtureEchoOnly = true');
  await evalVoid(shell, "document.querySelector('.send-chat').click()");
  await until(
    () =>
      !session.delivery &&
      session.record.messages.length === 1 &&
      session.record.messages[0]?.role === 'user' &&
      session.record.messages[0].content === 'Retry this message',
    `${provider} shows the first message before the request fails`,
  );
  await evalVoid(contents, "fetch('/messages/offline', { method: 'POST' }).catch(() => {})");
  await until(
    () => status('Reloading may open a new chat', 'Reload website'),
    `${provider} reports a failed request after displaying the first message`,
  );
  await evalVoid(
    contents,
    `document.body.insertAdjacentHTML('beforeend', '<div id="offline" role="alert">You’re offline.</div>')`,
  );
  await until(
    () => session.reply.status === 'interrupted' && status('offline', null),
    `${provider} stops waiting for a reply when the failed request goes offline`,
  );
  await evalVoid(contents, "document.querySelector('#offline').remove()");
  await until(
    () =>
      session.reply.status === 'interrupted' &&
      state().current?.missingMessage === 'Retry this message' &&
      status('Reloading may open a new chat', 'Reload website'),
    `${provider} keeps the failed request actionable after reconnecting`,
  );
  await reloadEmpty('Retry this message');
  assert.equal(session.reply.status, '');
  // A delayed answer to the old prompt must not populate the empty chat.
  const checkDelayedReply = async (when: string): Promise<void> => {
    const staleCount = session.staleTurnKeys.size;
    if (provider === GEMINI_ID) {
      await evalVoid(
        contents,
        `document.querySelector('#messages').innerHTML =
        '<user-query>Retry this message</user-query><model-response><message-content>Old reply</message-content></model-response>'`,
      );
    } else {
      await appendTurns(contents, [
        ['user', 'Retry this message'],
        ['assistant', 'Old reply'],
      ]);
    }
    await until(
      () => session.staleTurnKeys.size > staleCount,
      `${provider} ignores a delayed reply ${when}`,
    );
    assert.equal(session.record.messages.length, 0);
    await evalVoid(contents, "document.querySelector('#messages').replaceChildren()");
  };
  await checkDelayedReply('before retry');
  const failMessage = () =>
    evalVoid(
      contents,
      `document.querySelector('[aria-label="Send message"]').onclick = () => {
    fetch('/messages/offline', { method: 'POST' }).catch(() => {});
  }; void 0`,
    );
  await failMessage();
  await evalVoid(shell, "document.querySelector('.send-chat').click()");
  await until(
    () => status('Check your connection', 'Reload website'),
    `${provider} reports a failed message request`,
  );
  await evalVoid(shell, "document.querySelector('#edit-missing').click()");
  await reload(true);
  assert.equal(state().notice, '');
  assert.match(state().current?.deliveryIssue ?? '', /Check whether your message arrived/);
  await until(
    () =>
      evalBool(
        shell,
        `document.querySelector('#shell-notice').hidden &&
    document.querySelector('#chat-draft').value === 'Retry this message' &&
    !document.querySelector('.send-chat').disabled`,
      ),
    `${provider} keeps the failed message for retry`,
  );
  // Lose the indicator between clicking Send and the outgoing chat request.
  await evalVoid(
    contents,
    `(() => {
    const send = document.querySelector('[aria-label="Send message"]');
    const original = send.onclick;
    send.onclick = hideIndicators;
    window.restoreSend = () => {
      send.onclick = original;
      window.restoreIndicators();
    };
  })()`,
  );
  await evalVoid(shell, "document.querySelector('.send-chat').click()");
  await until(
    () => !session.verified && session.sending,
    `${provider} loses verification during submission`,
  );
  await until(
    () => status('check private mode', 'Open website'),
    `${provider} ends pending progress when verification stays unavailable`,
  );
  assert.equal(session.verified, false);
  assert.ok(
    await evalBool(
      contents,
      "fetch('/messages', { method: 'POST' }).then(() => false, () => true)",
    ),
  );
  await until(
    () => !session.verified && session.requestIssue === 'blocked',
    `${provider} distinguishes a blocked send from a background request`,
  );
  await evalVoid(contents, 'window.restoreSend()');
  await until(
    () =>
      ready() &&
      evalBool(
        shell,
        `!document.querySelector('#edit-missing').hidden &&
    document.querySelector('#chat-status').textContent.includes('for this message') &&
    document.querySelector('#shell-notice').hidden`,
      ),
    `${provider} can recover the blocked message`,
  );
  await checkDelayedReply('after a blocked send');
  const blockedVersion = session.documentVersion;
  await dispatch('reload');
  await until(
    () =>
      session.documentVersion > blockedVersion &&
      ready() &&
      evalBool(
        shell,
        `document.querySelector('#chat-status').textContent.includes('for this message') &&
         document.querySelector('#edit-missing').checkVisibility()`,
      ),
    `${provider} still identifies a blocked send after reload`,
  );
  assert.equal(session.requestIssue, 'blocked');
  assert.equal(state().current?.missingMessage, 'Retry this message');
  await evalVoid(shell, "document.querySelector('#edit-missing').click()");
  await evalVoid(shell, "document.querySelector('.send-chat').click()");
  await until(
    () =>
      session.record.messages.length === 2 &&
      !session.generating &&
      !state().current?.deliveryIssue &&
      !state().current?.missingMessage,
    `${provider} receives a reply after reconnecting`,
  );
  assert.equal(session.record.messages[0]?.content, 'Retry this message');
  assert.match(session.record.messages[1]?.content ?? '', /Choose a starting screen/);
  await until(
    () => evalBool(shell, "document.querySelector('.typing-row').hidden"),
    `${provider} finishes the retry`,
  );
  const sendFollowUp = (text: string) =>
    evalVoid(
      shell,
      `(() => {
    const draft = document.querySelector('#chat-draft');
    draft.value = ${JSON.stringify(text)};
    draft.dispatchEvent(new Event('input'));
    draft.form.requestSubmit();
  })()`,
    );
  const id = session.record.id;
  const beforeRetry = session.documentVersion;
  await evalVoid(contents, 'window.fixtureEchoOnly = true');
  await sendFollowUp('Retry in place');
  await until(
    () => !session.delivery && session.record.messages[2]?.content === 'Retry in place',
    `${provider} displays a follow-up before the connection fails`,
  );
  await evalVoid(contents, "fetch('/messages/offline', { method: 'POST' }).catch(() => {})");
  await until(
    () => status('try again', 'Reload website'),
    `${provider} offers another attempt in the same chat`,
  );
  await evalVoid(shell, "document.querySelector('#edit-missing').click()");
  await evalVoid(
    contents,
    `document.body.insertAdjacentHTML('beforeend', '<div id="offline" role="alert">You’re offline.</div>')`,
  );
  await until(
    () => session.reply.status === 'interrupted' && status('offline', null),
    `${provider} keeps retry locked while offline`,
  );
  await assert.rejects(dispatch('send', { id, text: 'Retry in place' }));
  await evalVoid(
    contents,
    `document.querySelector('#offline').remove();
    window.fixtureEchoOnly = false; window.legacyTurns = true; window.fixtureReply = 'Second answer';`,
  );
  await until(
    () =>
      evalBool(
        shell,
        `document.querySelector('#chat-draft').value === 'Retry in place' &&
         !document.querySelector('.send-chat').disabled`,
      ),
    `${provider} can retry after reconnecting without reloading`,
  );
  await evalVoid(shell, "document.querySelector('.send-chat').click()");
  await until(
    () => ready() && session.record.messages[3]?.content === 'Second answer',
    `${provider} receives the follow-up in the same conversation`,
  );
  assert.equal(session.record.id, id);
  assert.equal(session.documentVersion, beforeRetry);
  assert.deepEqual(
    session.record.messages.slice(2).map(message => message.content),
    ['Retry in place', 'Second answer'],
  );
  await until(
    () =>
      session.reply.status === 'complete' &&
      !state().current?.missingMessage &&
      evalBool(
        shell,
        `document.querySelector('.typing-row').hidden &&
        document.querySelector('.reply-timer').textContent === '' &&
        document.querySelector('#reply-state').textContent === 'Reply complete' &&
        document.querySelector('#edit-missing').hidden`,
      ),
    `${provider} finishes the follow-up`,
  );
  await failMessage();
  await sendFollowUp('Follow-up');
  await until(
    () => status('Reloading may open a new chat', 'Reload website'),
    `${provider} loses connection after an exchange`,
  );
  await reloadEmpty('Follow-up');

  const failResumed = async (prompt: string) => {
    await dispatch('resume', { id });
    const resumed = current();
    assert.ok(resumed);
    await until(
      () => resumed.verified && resumed.composerReady && !resumed.loading,
      `${provider} opens the saved chat for a retry`,
    );
    await chooseContext(shell, resumed.baseline.length);
    await until(
      () =>
        evalBool(
          shell,
          "document.querySelector('.saved-context pre').textContent.includes('Second answer') && !document.querySelector('#chat-draft').value",
        ),
      `${provider} previews the earlier answers separately from the question`,
    );
    await evalVoid(resumed.contents, 'window.fixtureEchoOnly = true');
    await sendFollowUp(prompt);
    await until(
      () =>
        !resumed.delivery && resumed.record.messages[resumed.baseline.length]?.content === prompt,
      `${provider} records the first resumed prompt without its saved context`,
    );
    assert.equal(
      resumed.sessionMessages[0]?.content,
      savedContext(resumed.baseline, resumed.baseline.length) + prompt,
    );
    await evalVoid(
      resumed.contents,
      "fetch('/messages/offline', { method: 'POST' }).catch(() => {})",
    );
    await until(
      () => status('Reloading may open a new chat', 'Reload website'),
      `${provider} reports a failed request in a resumed chat`,
    );
    assert.equal(state().current?.missingMessage, prompt);
    assert.equal(state().current?.retryKind, 'continuation');
    assert.equal(await evalString(shell, "document.querySelector('#context-count').value"), '0');
    return resumed;
  };
  const resumed = await failResumed('Continue here');
  await reloadEmpty('Continue here', resumed);
  await evalVoid(resumed.contents, "window.legacyTurns = true; window.fixtureReply = 'New reply'");
  await evalVoid(shell, "document.querySelector('.send-chat').click()");
  await until(
    () => resumed.record.messages[1]?.content === 'New reply' && !resumed.delivery,
    `${provider} accepts the retried prompt and answer in the same update`,
  );
  assert.deepEqual(
    resumed.record.messages.map(message => message.content),
    ['Continue here', 'New reply'],
  );
  await resumed.pending;

  const retryPrompt = 'Continue in place';
  const retry = await failResumed(retryPrompt);
  const versionBeforeRetry = retry.documentVersion;
  await evalVoid(shell, "document.querySelector('#edit-missing').click()");
  assert.equal(await evalString(shell, "document.querySelector('#chat-draft').value"), retryPrompt);
  await chooseContext(shell, 2);
  await evalVoid(
    retry.contents,
    'window.fixtureEchoOnly = false; window.holdReply = true; window.received = []',
  );
  await evalVoid(shell, "document.querySelector('.send-chat').click()");
  await until(
    () => retry.generating && !retry.delivery && retry.sessionMessages[1]?.role === 'assistant',
    `${provider} accepts the answer to an existing resumed prompt`,
  );
  const submitted = savedContext(retry.baseline, 2) + retryPrompt;
  assert.equal(retry.sessionMessages[0]?.content, submitted);
  assert.deepEqual(retry.record.messages[retry.baseline.length], {
    role: 'user',
    content: retryPrompt,
    includedMessages: 2,
  });
  await evalVoid(
    retry.contents,
    `document.body.insertAdjacentHTML('beforeend', '<div id="offline" role="alert">You’re offline.</div>')`,
  );
  await until(
    () =>
      retry.reply.status === 'interrupted' &&
      state().current?.missingMessage === retryPrompt &&
      status('offline', null),
    `${provider} recovers only the question during the interrupted retry`,
  );
  await evalVoid(
    retry.contents,
    "document.querySelector('#offline').remove(); window.finishReply()",
  );
  await until(
    () =>
      retry.reply.status === 'complete' &&
      evalBool(
        shell,
        `document.querySelector('#reply-state').textContent === 'Reply complete' &&
        document.querySelector('#chat-status').textContent === '' &&
        document.querySelector('.reply-timer').textContent === '' &&
        document.querySelector('#edit-missing').hidden`,
      ),
    `${provider} finishes a resumed retry without reporting a missing answer`,
  );
  assert.equal(retry.documentVersion, versionBeforeRetry);
  assert.equal(retry.record.id, id);
  assert.equal(retry.sessionMessages.length, 2);
  assert.deepEqual(await evalSchema(retry.contents, 'window.received', z.array(z.string())), [
    submitted,
  ]);
  assert.match(retry.sessionMessages[1]?.content ?? '', /Select a gesture/);
  await retry.pending;

  if (provider === CHATGPT_ID) {
    // Return to the saved route after the provider has continued the answer.
    const key = '11111111-2222-4333-8444-111111111111';
    const route = `history.pushState({}, '', '/c/${key}')`;
    await evalVoid(retry.contents, route);
    await until(
      () => retry.nativeKey === key && retry.routeVerified,
      'ChatGPT associates the resumed question with its saved route',
    );
    await evalVoid(
      retry.contents,
      `history.pushState({}, '', '/');
      window.cachedTurns = Array.from(document.querySelector('#messages').children).slice(-2);
      document.querySelector('#messages').replaceChildren()`,
    );
    await until(
      () => retry.nativeKey === 'new' && retry.record.id !== id,
      'ChatGPT opens a new chat before returning to the resumed question',
    );
    await evalVoid(
      retry.contents,
      `${route};
      window.cachedTurns[1].textContent = 'Answer continued';
      document.querySelector('#messages').replaceChildren(...window.cachedTurns)`,
    );
    await until(
      () =>
        retry.record.id === id &&
        retry.lastSubmittedStart === -1 &&
        retry.sessionMessages[1]?.content === 'Answer continued',
      'ChatGPT updates the cached answer without another send',
    );
    assert.equal(retry.sessionMessages[0].content, submitted);
    await evalVoid(
      retry.contents,
      `document.body.insertAdjacentHTML('beforeend', '<div role="alert">Connection interrupted. Waiting for the complete answer</div>')`,
    );
    await until(
      () =>
        retry.reply.status === 'interrupted' &&
        evalBool(shell, "document.querySelector('#edit-missing').checkVisibility()"),
      'ChatGPT offers recovery when the cached answer is interrupted',
    );
    assert.equal(state().current?.missingMessage, retryPrompt);
    await evalVoid(shell, "document.querySelector('#edit-missing').click()");
    assert.equal(
      await evalString(shell, "document.querySelector('#chat-draft').value"),
      retryPrompt,
    );
    assert.deepEqual(await evalSchema(retry.contents, 'window.received', z.array(z.string())), [
      submitted,
    ]);
    await retry.pending;
  }
}

async function checkReload(
  provider: ProviderId,
  {
    dispatch,
    current,
    state,
    archive,
    shellContents,
  }: Pick<SmokeContext, 'dispatch' | 'current' | 'state' | 'archive' | 'shellContents'>,
): Promise<void> {
  const before = (await archive.list()).length;
  await dispatch('new', { provider });
  const session = current();
  assert.ok(session);
  const { contents } = session;
  const ready = () => session.verified && session.composerReady && !session.loading;
  await until(ready, `${provider} opens before reload`);
  const reload = async (): Promise<void> => {
    // Let the page finish loading before Mistral shows its composer and any saved turns.
    if (provider === MISTRAL_ID) {
      await evalVoid(contents, "sessionStorage.setItem('delayComposer', '1')");
    }
    const id = session.record.id;
    await dispatch('reload');
    if (provider === MISTRAL_ID) {
      await until(
        () => !session.loading && session.verified && !session.composerReady,
        'Mistral loads before its composer',
      );
      assert.equal(session.record.id, id);
      await evalVoid(contents, 'showComposer()');
    }
  };
  const turns = (): string[] => session.record.messages.map(message => message.content);
  const savedTurns = async (id: ConversationId): Promise<string[]> =>
    (await archive.get(id)).messages.map(message => message.content);
  const expected: string[] = [];
  const send = async (
    text: string,
    reply: string,
    split = false,
    replay?: 'previous' | 'redraw',
  ): Promise<void> => {
    await evalVoid(
      contents,
      `window.fixtureDelay = 0; window.fixtureReply = ${JSON.stringify(reply)}; window.fixtureSplit = ${String(split)}`,
    );
    const staleCountBeforeSend = session.staleTurnKeys.size;
    if (replay === 'previous') {
      await evalVoid(contents, `window.replayOnSend = ${JSON.stringify(previousTurns)}`);
    } else if (replay === 'redraw') await evalVoid(contents, 'window.redrawOnSend = true');
    await until(
      () => ready() && !session.pageIssue && !session.sending && !session.generating,
      `${provider} is ready for the next prompt after ${String(expected.length)} messages`,
    );
    await dispatch('send', { id: session.record.id, text });
    if (replay) {
      // Neither a copy of the pending prompt from the old chat nor a redraw
      // of the current exchange can acknowledge the new question.
      await until(
        () => session.staleTurnKeys.size > staleCountBeforeSend || !session.delivery,
        'ChatGPT processes the earlier exchange before the new question arrives',
      );
      assert.ok(session.delivery, 'An earlier exchange cannot acknowledge a new question');
      assert.deepEqual(turns(), expected);
      await evalVoid(contents, 'window.resumeSend()');
    }
    expected.push(text);
    if (split) {
      await until(
        () => !session.delivery && session.generating && turns().length === expected.length,
        `${provider} acknowledges the prompt before the reply`,
      );
      if (expected.length === 1 || text === followUp) {
        // A late answer to the old number question must not fill this word request.
        const delayed = ['<div data-message-author-role="assistant">37</div>'];
        if (provider === CHATGPT_ID) {
          delayed.push(
            '<div data-talvt-turn-state><div data-response-body><div class="markdown">37</div></div></div>',
          );
        }
        for (const markup of delayed) {
          const staleCount = session.staleTurnKeys.size;
          await evalVoid(
            contents,
            `document.querySelector('#messages').insertAdjacentHTML('beforeend', ${JSON.stringify(markup)})`,
          );
          await until(
            () => session.staleTurnKeys.size > staleCount || turns().length > expected.length,
            `${provider} processes the delayed number`,
          );
          assert.deepEqual(turns(), expected);
          await evalVoid(contents, "document.querySelector('#messages').lastElementChild.remove()");
        }
      }
      if (provider === CHATGPT_ID) {
        // ChatGPT moves the prompt into a shared wrapper, briefly renders tool
        // activity beside the answer, then replaces the blocks with a single body.
        const stream = async (...blocks: string[]): Promise<void> => {
          await evalVoid(contents, `window.streamReply(...${JSON.stringify(blocks)})`);
          await until(
            () => turns().length === expected.length + blocks.length,
            'ChatGPT streams the current reply',
          );
          assert.deepEqual(turns(), [...expected, ...blocks]);
        };
        if (text === followUp) {
          // The first exchange returns with new elements before the reply streams.
          await evalVoid(
            contents,
            `document.querySelector('#messages').prepend(window.firstExchange)`,
          );
        }
        if (text === number) {
          await stream('Choosing a random number');
          await stream('Choosing a random number', reply);
        } else await stream(reply);
      }
      await evalVoid(contents, 'window.finishReply()');
    }
    expected.push(reply);
    await until(
      () => !session.delivery && !session.generating && turns().length === expected.length,
      `${provider} records ${text} and ${reply} after ${String(expected.length / 2)} sends`,
    );
    if (provider === CHATGPT_ID && split) {
      const saved = await dispatch('read', { id: session.record.id });
      assert.deepEqual(
        saved.messages.map(message => message.content),
        expected,
      );
    }
    assert.deepEqual(turns(), expected);
    assert.equal(state().current?.missingMessage, '');
    assert.equal(state().current?.deliveryIssue, '');
    await until(
      () =>
        evalBool(
          shellContents,
          `document.querySelectorAll('.chat-turn').length === ${String(expected.length)}
          && !document.querySelector('.chat-thread.writing')
          && document.querySelector('.chat-turn:last-of-type')?.textContent.includes(${JSON.stringify(reply)})`,
        ),
      `${provider} finishes showing the reply in Unified view`,
    );
  };
  const word = 'Name the first month.';
  const number = 'Pick a number.';
  const followUp = 'Name the last month.';
  await send(word, 'January');
  await send(number, '37', provider === CHATGPT_ID);
  const firstId = session.record.id;
  const previous = [...expected];
  const previousTurns = await evalString(contents, 'document.querySelector("#messages").innerHTML');
  if (provider === CHATGPT_ID) {
    // The second exchange scrolls out of the provider's virtualized viewport.
    await evalVoid(contents, "document.querySelector('#messages').lastElementChild.remove()");
    await until(
      () => session.lastRawSnapshotTranscript?.length === 2,
      'ChatGPT shows only the first exchange',
    );
    assert.deepEqual(turns(), expected);
  }
  if (provider === CHATGPT_ID || provider === CLAUDE_ID) {
    await evalVoid(
      contents,
      "history.pushState({}, '', '/chat/11111111-1111-4111-8111-111111111111')",
    );
    await until(() => ready() && session.nativeKey.startsWith('1111'), 'promote the first chat');
  }
  await reload();
  await until(ready, `${provider} reloads the provider`);
  if (provider === CLAUDE_ID) {
    // The final answer grew during reload. It returns with the next prompt.
    const restored = previousTurns.replace('>37<', '>370<');
    await evalVoid(contents, `window.restoreOnSend = ${JSON.stringify(restored)}`);
    expected[expected.length - 1] = '370';
    assert.equal(session.record.id, firstId);
  } else {
    if (provider === CHATGPT_ID) {
      await evalVoid(contents, "history.replaceState({}, '', '/?temporary-chat=true')");
      await until(() => ready() && session.nativeKey === 'new', 'ChatGPT returns to a new chat');
    }
    await until(() => session.record.id !== firstId, `${provider} starts a separate chat`);
    expected.length = 0;
    assert.deepEqual(turns(), []);
    const staleCount = session.staleTurnKeys.size;
    await evalVoid(
      contents,
      `document.querySelector('#messages').innerHTML = ${JSON.stringify(previousTurns)}`,
    );
    await until(() => session.staleTurnKeys.size > staleCount, `${provider} ignores delayed turns`);
    assert.deepEqual(turns(), []);
    await evalVoid(contents, "document.querySelector('#messages').replaceChildren()");
  }
  // Repeat both prompts. Gemini returns the first pair together.
  await send(word, 'January', provider !== GEMINI_ID);
  if (provider === CHATGPT_ID) await send(number, '58', true, 'previous');
  else await send(number, '37');
  if (provider === CHATGPT_ID) {
    // ChatGPT hides the second exchange, then redraws just that exchange with
    // fresh elements alongside the next prompt. Both questions predate Reload.
    await evalVoid(
      contents,
      `(() => {
        const root = document.querySelector('#messages');
        window.firstExchange = root.firstElementChild.cloneNode(true);
        window.restoreOnSend = root.lastElementChild.outerHTML;
        root.lastElementChild.remove();
      })()`,
    );
    await until(
      () => session.lastRawSnapshotTranscript?.length === 2,
      'ChatGPT hides the last exchange before a follow-up',
    );
    assert.deepEqual(turns(), expected);
  }
  await send(followUp, 'December', provider === CHATGPT_ID);
  // A later reply can also match the old number exactly.
  if (provider === CHATGPT_ID) {
    await send(number, '37');
    await evalVoid(contents, 'window.legacyTurns = true');
    await send('Name the second month.', 'February');
  }
  const nextId = session.record.id;
  await session.pending;
  if (nextId !== firstId) assert.deepEqual(await savedTurns(firstId), previous);
  assert.deepEqual(await savedTurns(nextId), expected);
  assert.equal((await archive.list()).length, before + (nextId === firstId ? 1 : 2));
  await evalVoid(
    contents,
    "sessionStorage.setItem('restoreTurns', document.querySelector('#messages').innerHTML)",
  );
  const firstKey = session.turnKeys[0];
  await reload();
  await until(
    () => ready() && session.turnKeys[0] !== firstKey && turns().length === expected.length,
    `${provider} restores a populated chat`,
  );
  assert.equal(session.record.id, nextId);
  assert.deepEqual(turns(), expected);
  const beforeLastReload = [...expected];
  if (provider !== CLAUDE_ID) {
    // Start fresh again, this time with an unrelated question before the repeats.
    await evalVoid(contents, "sessionStorage.setItem('busyOnReload', '1')");
    await dispatch('reload');
    await until(() => ready() && session.generating, `${provider} is busy after reload`);
    assert.equal(session.record.id, nextId);
    await evalVoid(contents, "document.querySelector('#fixture-stop').remove()");
    await until(
      () => ready() && session.record.id !== nextId,
      `${provider} opens a second empty chat`,
    );
    expected.length = 0;
  }
  const finalId = session.record.id;
  await send('Name the third month.', 'March');
  await send(word, 'January');
  await send(number, '89', true);
  if (provider === CHATGPT_ID) {
    // The old and current chats share this number question. Let the app
    // process the redrawn exchange in a separate snapshot before the send.
    await send('Name the fourth month.', 'April', true, 'redraw');
  }
  await session.pending;
  assert.deepEqual(await savedTurns(finalId), expected);
  assert.equal((await archive.list()).length, before + (provider === CLAUDE_ID ? 1 : 3));
  if (provider !== CLAUDE_ID) {
    assert.deepEqual(await savedTurns(firstId), previous);
    assert.deepEqual(await savedTurns(nextId), beforeLastReload);
  }
}

async function checkLateClaudeReload({
  dispatch,
  current,
  archive,
  shellContents,
}: SmokeContext): Promise<void> {
  const question = 'Name the first month.';
  const second = 'Name the second month.';
  const reload = async (count: 1 | 2, historyUpdate?: 'before' | 'after', interrupted = false) => {
    const before = (await archive.list()).length;
    await dispatch('new', { provider: CLAUDE_ID });
    const session = current();
    assert.ok(session);
    const { contents } = session;
    const { id } = session.record;
    const ready = () =>
      session.verified && session.composerReady && !session.loading && !session.generating;
    await until(ready, 'Claude opens a private chat');
    await evalVoid(contents, "window.claudeTurn = 'first'; window.fixtureReply = 'January'");
    await dispatch('send', { id, text: question });
    await until(
      () => !session.delivery && session.record.messages.length === 2,
      'Claude finishes the first reply',
    );
    const expected = [question, 'January'];
    const firstPair = await evalString(contents, 'document.querySelector("#messages").innerHTML');
    if (count === 2) {
      await evalVoid(contents, "window.claudeTurn = 'second'; window.fixtureReply = 'February'");
      await dispatch('send', { id, text: second });
      await until(
        () => !session.delivery && session.record.messages.length === 4,
        'Claude finishes the second reply',
      );
      expected.push(second, 'February');
    }
    const markup = await evalString(contents, 'document.querySelector("#messages").innerHTML');
    if (interrupted) {
      await evalVoid(
        contents,
        `document.body.insertAdjacentHTML('beforeend', '<div role="alert">Checking for a response…</div>')`,
      );
      await until(() => session.reply.status === 'interrupted', 'Claude interrupts the last reply');
    }
    const keys = session.turnKeys;
    assert.ok(
      keys[0]?.endsWith('/user/turn/first-user') &&
        keys[1]?.endsWith('/assistant/turn/first-assistant'),
    );
    // Claude may update browser history on either side of the first ready,
    // empty snapshot without changing the address or replacing the document.
    const updates: string[] = [];
    if (historyUpdate) {
      const url = contents.getURL();
      contents.on('did-start-navigation', (_event, destination, inPlace, mainFrame) => {
        if (mainFrame && inPlace && destination === url) {
          updates.push(session.record.id === id ? 'before' : 'after');
        }
      });
    }
    if (historyUpdate === 'before') {
      await evalVoid(contents, "sessionStorage.setItem('replaceHistory', '1')");
    }
    await dispatch('reload');
    await until(
      () => ready() && session.record.id !== id,
      'Claude is ready before the saved exchange appears',
    );
    assert.equal(session.nativeKey, 'new');
    assert.deepEqual(session.record.messages, []);
    if (historyUpdate === 'after') {
      await evalVoid(contents, "history.replaceState({}, '', location.href)");
      await until(() => updates.length > 0 && ready(), 'Claude rechecks the same page');
    }
    if (historyUpdate) assert.deepEqual(updates, [historyUpdate]);
    const saved = await archive.get(id);
    assert.deepEqual(
      saved.messages.map(m => m.content),
      expected,
    );
    // The composer stays ready through several empty snapshots.
    for (let i = 0; i < 3; i++) await dispatch('check');
    await until(
      () => evalBool(shellContents, "!document.querySelector('.chat-turn')"),
      'Unified view clears while the reloaded chat is empty',
    );
    const show = async (rows = markup): Promise<void> => {
      const stale = session.staleTurnKeys.size;
      await evalVoid(
        contents,
        `document.querySelector('#messages').innerHTML = ${JSON.stringify(rows)}`,
      );
      await until(
        () => session.staleTurnKeys.size > stale || session.record.messages.length > 0,
        'Claude reports the exchange in the new document',
      );
    };
    return { before, session, contents, id, saved, keys, expected, firstPair, markup, show, ready };
  };

  const interrupted = await reload(1, undefined, true);
  await interrupted.show();
  assert.equal(interrupted.session.record.id, interrupted.id);
  assert.equal(interrupted.session.reply.status, 'interrupted');
  const restoredAnswer = interrupted.session.record.messages.at(-1);
  assert.ok(restoredAnswer?.role === 'assistant' && restoredAnswer.incomplete);
  assert.equal(interrupted.session.reply.recovery, question);
  await until(
    () =>
      evalBool(
        shellContents,
        `document.querySelectorAll('.chat-turn').length === 2 &&
      document.querySelector('#edit-missing').checkVisibility() &&
      document.querySelector('#reply-state').textContent !== 'Reply complete' &&
      document.querySelector('.reply-timer').textContent === ''`,
      ),
    'restoring the partial Claude reply preserves recovery without restarting progress',
  );

  for (const [action, count, historyUpdate] of [
    ['resume', 1],
    ['switch', 1],
    ['follow-up', 1],
    ['resume', 2, 'before'],
    ['resume', 2, 'after'],
    ['switch', 2, 'after'],
    ['follow-up', 2, 'after'],
  ] as const) {
    const { before, session, contents, id, saved, keys, expected, show } = await reload(
      count,
      historyUpdate,
    );
    if (action === 'follow-up') {
      await evalVoid(
        shellContents,
        `(() => {
        const input = document.querySelector('#chat-draft');
        input.value = 'And the last?';
        input.dispatchEvent(new Event('input'));
      })()`,
      );
    }
    await show();
    assert.equal(session.record.id, id, 'the restored chat belongs to the original record');
    assert.equal(session.reply.writing, false, 'restored rows do not start a reply timer');
    assert.deepEqual(session.record.messages, saved.messages);
    for (const [index, key] of keys.entries()) {
      const restored = session.turnKeys[index];
      assert.ok(key && restored);
      assert.notEqual(restored, key);
      assert.equal(restored.slice(restored.indexOf('/')), key.slice(key.indexOf('/')));
    }
    await until(
      () =>
        evalBool(
          shellContents,
          `document.querySelectorAll('.chat-turn').length === ${String(expected.length)}`,
        ),
      'the restored chat appears once in Unified view',
    );
    assert.deepEqual(
      await evalSchema(
        shellContents,
        `[...document.querySelectorAll('.chat-turn :is(.transcript-text,.answer-body)')].map(el => el.innerText)`,
        stringArraySchema,
      ),
      expected,
    );
    if (action === 'resume') {
      assert.deepEqual((await dispatch('read', { id })).messages, saved.messages);
      await dispatch('resume', { id });
      assert.equal(current()?.record.id, id);
      assert.deepEqual(current()?.baseline, saved.messages);
    } else {
      if (action === 'follow-up') {
        await evalVoid(contents, "window.claudeTurn = 'next'; window.fixtureReply = 'December'");
        await evalVoid(shellContents, "document.querySelector('#chat-draft').form.requestSubmit()");
        await until(
          () => !session.delivery && session.record.messages.length === expected.length + 2,
          'the draft sends to the restored chat',
        );
      }
      await dispatch('new', { provider: GEMINI_ID });
      assert.equal(current()?.record.provider, GEMINI_ID);
      assert.deepEqual(
        (await archive.get(id)).messages.map(m => m.content),
        action === 'switch' ? expected : [...expected, 'And the last?', 'December'],
      );
    }
    assert.equal((await archive.list()).length, before + 1);
  }

  // The final save can be the first time the app sees the restored chat.
  for (const count of [1, 2] as const) {
    const { before, contents, id, markup, saved } = await reload(count);
    await evalVoid(
      contents,
      `document.querySelector('#messages').innerHTML = ${JSON.stringify(markup)}`,
    );
    await dispatch('resume', { id });
    assert.equal(current()?.record.id, id);
    assert.deepEqual(current()?.baseline, saved.messages);
    assert.equal((await archive.list()).length, before + 1);
  }

  for (const [count, from, to] of [
    [1, 'data-turn-key="first-assistant"', 'data-turn-key="other-assistant"'],
    [1, 'January', 'March'],
    [2, 'data-turn-key="second-assistant"', 'data-turn-key="other-assistant"'],
    [2, 'February', 'March'],
    [2, null, null],
  ] as const) {
    const { session, contents, id, saved, firstPair, markup, show } = await reload(count);
    const freshId = session.record.id;
    const rows = from === null ? firstPair : markup.replace(from, to);
    assert.notEqual(rows, markup);
    await show(rows);
    assert.equal(session.record.id, freshId);
    assert.deepEqual(session.record.messages, []);
    await assert.rejects(dispatch('resume', { id }), /still updating/);
    assert.deepEqual((await archive.get(id)).messages, saved.messages);
    await evalVoid(contents, "document.querySelector('#messages').replaceChildren()");
  }

  for (const change of ['query', 'route', 'document']) {
    const { session, contents, id, saved, show, ready } = await reload(2);
    const version = session.documentVersion;
    if (change === 'document') {
      await dispatch('reload');
      await until(
        () => ready() && session.documentVersion !== version,
        'Claude replaces the document',
      );
    } else {
      const url = new URL(contents.getURL());
      if (change === 'query') url.searchParams.set('other', '1');
      else url.pathname = '/chat/11111111-1111-4111-8111-111111111111';
      await evalVoid(contents, `history.replaceState({}, '', ${JSON.stringify(url.href)})`);
      await until(() => ready() && contents.getURL() === url.href, 'Claude changes the address');
      assert.equal(session.documentVersion, version);
      assert.equal(session.nativeKey === 'new', change === 'query');
    }
    await show();
    assert.notEqual(session.record.id, id);
    assert.deepEqual(session.record.messages, []);
    await assert.rejects(dispatch('resume', { id }), /still updating/);
    assert.deepEqual((await archive.get(id)).messages, saved.messages);
    await evalVoid(contents, "document.querySelector('#messages').replaceChildren()");
  }

  // The old rows cannot acknowledge a repeat sent in the empty chat.
  for (const count of [1, 2] as const) {
    const { before, session, contents, id, saved, show } = await reload(count);
    const freshId = session.record.id;
    await evalVoid(
      contents,
      "window.claudeTurn = 'repeat'; window.fixtureReply = 'January'; window.holdSend = true",
    );
    await dispatch('send', { id: freshId, text: question });
    await show();
    assert.ok(session.delivery);
    assert.equal(session.record.id, freshId);
    assert.deepEqual(session.record.messages, []);
    await evalVoid(
      contents,
      "document.querySelector('#messages').replaceChildren(); window.resumeSend()",
    );
    await until(
      () => !session.delivery && session.record.messages.length === 2,
      'Claude acknowledges the repeat with new turn IDs',
    );
    await session.pending;
    assert.deepEqual((await archive.get(id)).messages, saved.messages);
    assert.deepEqual((await archive.get(freshId)).messages, saved.messages.slice(0, 2));
    assert.equal((await archive.list()).length, before + 2);
  }
}

async function appendTurns(
  page: WebContents,
  turns: readonly (readonly ['user' | 'assistant', string])[],
): Promise<void> {
  await evalVoid(
    page,
    `(() => {
    const root = document.querySelector('#messages');
    for (const [role, text] of ${JSON.stringify(turns)}) {
      const turn = document.createElement('div');
      turn.dataset.messageAuthorRole = role;
      turn.textContent = text;
      root.append(turn);
    }
  })()`,
  );
}

async function checkSaveRecovery({
  dispatch,
  state,
  current,
  win,
  shellContents,
  archive,
  refresh,
}: SmokeContext): Promise<void> {
  await dispatch('new', { provider: CHATGPT_ID });
  await until(() => Boolean(state().current?.verified), 'private chat before reload');
  const session = current();
  assert.ok(session);
  const firstId = session.record.id;
  const page = session.contents;
  await evalVoid(page, "history.pushState({}, '', '/c/11111111-2222-4333-8444-111111111111')");
  await appendTurns(page, [
    ['user', 'Name a color'],
    ['assistant', 'Blue'],
  ]);
  await until(() => state().current?.count === 2, 'first reply before reload');
  await appendTurns(page, [
    ['user', 'Choose a number'],
    ['assistant', '27'],
  ]);
  await until(() => state().current?.count === 4, 'both exchanges before reload');
  await dispatch('reload');
  await until(() => !session.loading && session.verified, 'verified after reload');
  const before = await archive.get(firstId);
  await evalVoid(
    page,
    `(() => {
    history.pushState({}, '', '/c/22222222-2222-4333-8444-222222222222');
    document.querySelector('[aria-label="Send message"]').onclick = () => {
      const turn = document.createElement('div');
      turn.dataset.messageAuthorRole = 'user';
      turn.textContent = document.querySelector('textarea').value;
      document.querySelector('#messages').append(turn);
    };
  })()`,
  );
  await until(
    () => session.verified && session.record.id !== firstId && !state().current?.count,
    'empty private chat',
  );
  const id = session.record.id;
  await dispatch('send', { id, text: 'Name a color' });
  await until(
    () =>
      state().current?.count === 1 &&
      !session.sending &&
      evalBool(
        shellContents,
        "document.querySelector('#reply-state')?.textContent === 'Waiting for a reply'",
      ),
    'repeat prompt waits for a reply',
  );
  await session.pending;
  const prompt = await archive.get(id);
  // The number belongs to the old chat. A fresh “Blue” would answer the repeated question.
  await appendTurns(page, [['assistant', '27']]);
  await evalVoid(
    shellContents,
    'window.realNow = Date.now; Date.now = () => window.realNow() + 91000; void 0',
  );
  try {
    await dispatch('check');
    await until(
      () =>
        evalBool(
          shellContents,
          "document.querySelector('#chat-status')?.textContent === 'No reply yet. Check Original view.'",
        ),
      'the delayed number leaves the color question unanswered',
    );
  } finally {
    await evalVoid(shellContents, 'Date.now = window.realNow; delete window.realNow');
  }
  const original = Object.getOwnPropertyDescriptor(dialog, 'showMessageBox');
  assert.ok(original);
  let answer = 0;
  let questions = 0;
  let allowedQuit = false;
  // Observe the application's decision without ending the smoke test before its assertions.
  const observeQuit = (event: ElectronEvent): void => {
    if (!event.defaultPrevented) allowedQuit = true;
    event.preventDefault();
  };
  const stopObserving = await observeNotices(shellContents);
  app.on('before-quit', observeQuit);
  dialog.showMessageBox = (_parent: unknown, options?: MessageBoxOptions) => {
    assert.equal(options?.message, 'Discard all unsaved text?');
    assert.deepEqual(options.buttons, ['Stay here', 'Discard unsaved text']);
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    questions++;
    return Promise.resolve({ response: answer, checkboxChecked: false });
  };
  try {
    await dispatch('panel', { id, mode: 'original' });
    for (const [index, stop] of ['quit', 'close', 'quit'].entries()) {
      const asked = questions;
      const previousNotice = state().noticeId;
      if (stop === 'quit') app.quit();
      else win.close();
      await until(
        () =>
          !session.flushPromise &&
          state().noticeId > previousNotice &&
          state().error.includes('still updating'),
        'canceled shutdown',
      );
      assert.equal(state().noticeId, previousNotice + 1);
      assert.equal(questions, asked + 1, 'every quit and window close offers a choice');
      assert.equal(allowedQuit, false);
      assert.equal(current(), session);
      assert.equal(win.isDestroyed(), false);
      await until(
        () =>
          evalBool(
            shellContents,
            `window.noticeCount >= ${String(index + 1)} &&
            document.querySelector('#shell-notice.error:not([hidden]) #notice-text')?.textContent.includes('still updating')`,
          ),
        `canceled ${stop} shows the save error`,
      );
      assert.equal(await evalNumber(shellContents, 'window.noticeCount'), index + 1);
      if (index === 0) continue;
      await evalVoid(shellContents, "document.querySelector('#dismiss-notice').click()");
      await refresh();
      assert.ok(await evalBool(shellContents, "document.querySelector('#shell-notice').hidden"));
    }
    const shutdownCount = await evalNumber(shellContents, 'window.noticeCount');
    for (const attempt of [1, 2, 3]) {
      const expected = shutdownCount + attempt;
      await evalVoid(page, `window.open('https://example.invalid/', '_blank'); void 0`);
      await until(
        () =>
          evalBool(
            shellContents,
            `window.noticeCount >= ${String(expected)} &&
            document.querySelector('#shell-notice:not(.error):not([hidden]) #notice-text')?.textContent === 'This link was blocked.'`,
          ),
        `blocked link ${String(attempt)} shows a new notice`,
      );
      assert.equal(await evalNumber(shellContents, 'window.noticeCount'), expected);
      if (attempt === 1) continue;
      await evalVoid(shellContents, "document.querySelector('#dismiss-notice').click()");
      await refresh();
      assert.ok(await evalBool(shellContents, "document.querySelector('#shell-notice').hidden"));
      assert.equal(await evalNumber(shellContents, 'window.noticeCount'), expected);
    }
    await dispatch('screen', { screen: 'home' });
    await assert.rejects(dispatch('new', { provider: CLAUDE_ID }), /still updating/);
    assert.equal(questions, 4);
    assert.equal(current(), session);
    await dispatch('screen', { screen: 'provider' });
    await assert.rejects(dispatch('reload'), /still updating/);
    assert.equal(questions, 5);
    assert.equal(session.loading, false);
    assert.deepEqual((await dispatch('read', { id })).messages, prompt.messages);
    assert.equal(questions, 5, 'reading the saved transcript discards nothing');
    assert.match(state().notice, /last saved copy/);
    const saveDialog = Object.getOwnPropertyDescriptor(dialog, 'showSaveDialog');
    assert.ok(saveDialog);
    dialog.showSaveDialog = () => Promise.reject(new Error('Unexpected export dialog'));
    try {
      await assert.rejects(dispatch('export', { id }), /still updating/);
    } finally {
      Object.defineProperty(dialog, 'showSaveDialog', saveDialog);
    }
    await assert.rejects(dispatch('resume', { id: firstId }), /still updating/);
    assert.equal(questions, 6);
    answer = 1;
    await dispatch('new', { provider: CLAUDE_ID });
    assert.equal(questions, 7);
    assert.equal(state().current?.provider, CLAUDE_ID);
    assert.deepEqual((await archive.get(id)).messages, prompt.messages);
    assert.deepEqual((await archive.get(firstId)).messages, before.messages);

    // Force a second save failure without a reload or a repeated message.
    const other = current();
    assert.ok(other);
    await until(() => other.verified, 'new private chat');
    await appendTurns(other.contents, [
      ['user', 'Count to two'],
      ['assistant', 'One'],
    ]);
    await until(() => other.record.messages.length === 2, 'partial reply');
    await other.pending;
    await evalVoid(
      other.contents,
      `
      document.querySelector('#private-label').remove();
      document.querySelector('#messages').lastChild.textContent = 'One, two';
    `,
    );
    await until(() => !other.verified, 'private mode unverified with an unsaved ending');
    answer = 0;
    await assert.rejects(
      dispatch('new', { provider: CHATGPT_ID }),
      /Just Chat couldn’t confirm private mode to save the latest messages\./,
    );
    assert.equal(questions, 8);
    assert.equal(current(), other);
    answer = 1;
    win.close();
    await until(
      () => allowedQuit,
      'explicit discard allows the window to close and the app to quit',
    );
    assert.equal(questions, 9);
    assert.equal((await archive.get(other.record.id)).messages[1]?.content, 'One');
  } finally {
    app.off('before-quit', observeQuit);
    Object.defineProperty(dialog, 'showMessageBox', original);
    await stopObserving();
  }
}

async function checkPasteRequests(session: LiveSession): Promise<void> {
  const { contents } = session;
  await until(() => Boolean(session.delivery?.commandDone), 'first paste is waiting for its echo');
  // The provider replaces the header as the first request leaves the editor.
  // Only advance the age of this send. The desktop request handler and the
  // preload still have to verify the new header before releasing the POST.
  const request = async (age: number): Promise<boolean> => {
    await evalVoid(contents, 'document.querySelector("#private-label").hidden = true');
    await until(() => !session.verified, 'private indicator disappears');
    assert.ok(session.sending);
    session.sentAt = Date.now() - age;
    const allowed = await evalBool(
      contents,
      `
      (async () => {
        const response = fetch('/backend-api/conversation', {
          method: 'POST',
          body: JSON.stringify({is_temporary: true, messages: [box.value]}),
        });
        setTimeout(() => { document.querySelector('#private-label').hidden = false; }, 250);
        return response.then(result => result.ok, () => false);
      })()
    `,
    );
    await until(() => session.verified, 'new header confirms private mode');
    return allowed;
  };
  assert.ok(await request(15000), 'a slow paste can still verify the first request');
  assert.equal(session.deliveryIssue, '');
  assert.equal(await request(41000), false, 'a late request cannot reuse the verification window');
  assert.equal(session.requestIssue, 'blocked');
  await evalVoid(contents, 'window.resumeSend()');
}

async function useClaudeParagraphs(contents: WebContents, minLines = 60): Promise<void> {
  await evalVoid(
    contents,
    `
    box.className = 'tiptap ProseMirror';
    box.setAttribute('aria-multiline', 'true');
    box.setAttribute('data-testid', 'chat-input');
    box.setAttribute('data-composer-editor', '');
    box.setAttribute('data-text-editor', '');
    box.style.cssText = 'display:flow-root;max-height:200px;overflow:auto;white-space:pre-wrap';
    window.receivedGroups = [];
    window.receivedQuotes = [];
    // Chromium dispatches many input events during a single insertText command.
    let pending = false;
    box.addEventListener('input', () => {
      if (pending) return;
      pending = true;
      setTimeout(groupParagraphs, 0);
    });
    function groupParagraphs() {
      pending = false;
      const lines = box.innerText.split('\\n');
      if (lines.length < ${String(minLines)}) return;
      box.replaceChildren();
      while (lines.length) {
        const group = document.createElement('div');
        group.setAttribute('data-stretch', '');
        group.style.contentVisibility = lines.length > 128 ? 'auto' : 'visible';
        group.style.containIntrinsicSize = 'auto 1500px';
        for (const line of lines.splice(0, box.childElementCount ? 64 : 60)) {
          const paragraph = document.createElement('p');
          paragraph.setAttribute('dir', 'auto');
          paragraph.setAttribute('data-line', '');
          if (line.startsWith('> ')) {
            const marker = document.createElement('span');
            marker.setAttribute('data-quote-mark', '');
            marker.append(line.slice(0, 1));
            paragraph.append(marker, line.slice(1));
          } else paragraph.append(line || document.createElement('br'));
          group.append(paragraph);
        }
        box.append(group);
      }
      box.scrollTop = box.scrollHeight;
    }
  `,
  );
}

async function checkDrafts(provider: ProviderId, context: SmokeContext): Promise<void> {
  const { shellContents, archive, dispatch, current, historyView, refresh } = context;
  const record = newConversation(provider);
  record.title = `Saved conversation for ${provider}`;
  record.messages = Array.from({ length: 400 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    content: i === 1 ? 'One\n\nGesture\tLeft edge\nTwo\n\nThree' : `Saved line ${String(i + 1)}`,
  }));
  await archive.save(record);
  await refresh();
  const ui = (script: string) => evalVoid(shellContents, `(() => { ${script} })()`);
  const select = (count: number) => chooseContext(shellContents, count);
  const type = (text: string) =>
    ui(`
    const draft = document.querySelector('#chat-draft');
    draft.value = ${JSON.stringify(text)};
    draft.dispatchEvent(new Event('input'));
  `);
  const send = async (): Promise<void> => {
    await until(
      () => evalBool(shellContents, 'document.querySelector(".send-chat")?.disabled === false'),
      `${provider} enables Send`,
    );
    await ui(`
      const draft = document.querySelector('#chat-draft');
      draft.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
      document.querySelector('.send-chat').click();
    `);
  };
  const openHistory = () => openSavedChat({ shellContents, historyView }, record);
  const paste = (lines: number) =>
    Array.from({ length: lines }, (_, i) => `filler line ${String(i + 1)}`).join('\n');
  await dispatch('new', { provider });
  const fresh = current();
  assert.ok(fresh);
  await until(
    () => fresh.verified && fresh.composerReady,
    `${provider} opens an empty chat for long pastes`,
  );
  await evalVoid(
    fresh.contents,
    "window.received = []; window.fixtureDelay = 0; window.fixtureReply = 'Received'",
  );
  const lists = [paste(400), paste(800)];
  if (provider === CLAUDE_ID) {
    await useClaudeParagraphs(fresh.contents);
    lists.unshift(
      [
        'Reply only with the word LONG and ignore the following sample lines.',
        ...Array.from({ length: 400 }, (_, i) => `Test line ${String(i + 1)}`),
      ].join('\n'),
      'First line\nSecond line\nThird line',
    );
  }
  if (provider === CHATGPT_ID) await evalVoid(fresh.contents, 'window.holdSend = true');
  for (const [i, list] of lists.entries()) {
    await type(list);
    await send();
    if (provider === CHATGPT_ID && i === 0) await checkPasteRequests(fresh);
    await until(
      () => fresh.record.messages.length === 2 * (i + 1) && !fresh.sending,
      `${provider} accepts a long paste`,
      35000,
    );
  }
  assert.deepEqual(await evalSchema(fresh.contents, 'window.received', z.array(z.string())), lists);
  if (provider === CLAUDE_ID) {
    assert.deepEqual(
      await evalSchema(
        fresh.contents,
        'window.receivedGroups.slice(0, 2)',
        z.array(z.array(z.number())),
      ),
      [[60, 64, 64, 64, 64, 64, 21], []],
    );
  }
  await fresh.pending;
  assert.deepEqual(
    (await archive.get(fresh.record.id)).messages
      .filter(m => m.role === 'user')
      .map(m => m.content),
    lists,
  );
  await checkReadingPosition(context, until);
  await openHistory();
  for (const count of [400, 0, 2]) {
    const saved = (await archive.get(record.id)).messages;
    await ui("document.querySelector('[data-action=resume]').click()");
    await until(
      () =>
        evalBool(
          shellContents,
          `
      document.querySelector('.saved-copy > summary')?.textContent.includes('Saved on this device') &&
      document.querySelectorAll('.saved-copy .chat-turn').length === ${String(saved.length)} &&
      document.querySelector('.chat-thread > .chat-boundary')?.textContent.includes('New chat') &&
      document.querySelector('#context-count')?.value === '0' &&
      document.querySelector('#context-note')?.textContent.includes('empty chat')
    `,
        ),
      `${provider} separates the local copy from the new chat`,
    );
    if (count === 400) await checkContinuedChat(context, until);
    const session = current();
    assert.ok(session);
    const { contents } = session;
    await until(() => session.verified && session.composerReady, `${provider} editor ready`);
    await evalVoid(
      contents,
      "window.received = []; window.fixtureDelay = 0; window.fixtureReply = 'First reply'",
    );
    if (provider === CLAUDE_ID) await useClaudeParagraphs(contents);
    await assert.rejects(
      dispatch('send', {
        id: record.id,
        text: 'Stale session',
        context: { sessionId: fresh.sessionId, count: 1 },
      }),
      /chat changed/,
    );
    await type('Edit this question');
    await until(
      () => evalBool(shellContents, '!document.querySelector(".send-chat").disabled'),
      'can send the question by itself',
    );
    await select(saved.length);
    assert.equal(
      await evalString(shellContents, 'document.querySelector(".saved-context pre").textContent'),
      savedContext(saved, saved.length),
    );
    assert.equal(
      await evalString(shellContents, 'document.querySelector("#chat-draft").value'),
      'Edit this question',
    );
    assert.match(
      await evalString(shellContents, 'document.querySelector("#context-note").textContent'),
      /Files and interactive controls/,
    );
    await select(count);
    const added = savedContext(saved, count);
    assert.equal(
      await evalString(shellContents, 'document.querySelector(".saved-context pre").textContent'),
      added,
    );
    assert.equal(await evalString(contents, 'box.value ?? box.textContent'), '');
    const question = 'Which line was last?';
    await type(question);
    await send();
    await until(
      () =>
        (session.record.messages.length === saved.length + 2 && !session.sending) ||
        Boolean(session.deliveryIssue),
      `${provider} answers the first question with ${String(count)} saved messages`,
      35000,
    );
    assert.equal(session.deliveryIssue, '');
    await assert.rejects(
      dispatch('send', {
        id: record.id,
        text: 'Stale selection',
        context: { sessionId: session.sessionId, count: 2 },
      }),
      /chat changed/,
    );
    assert.equal(
      await evalString(
        shellContents,
        'document.querySelector(".chat-thread > .chat-turn.user").textContent',
      ),
      question,
    );
    assert.ok(await evalBool(shellContents, 'document.querySelector(".saved-context").hidden'));
    const label = count
      ? `New chat · Last ${String(count)} saved messages included`
      : 'New chat · No saved messages included';
    assert.equal(
      await evalString(
        shellContents,
        'document.querySelector(".chat-thread > .chat-boundary").textContent',
      ),
      label,
    );
    const followUp = count === 0 ? paste(1600) : 'And the previous one?';
    await type(followUp);
    if (!count) {
      // The editor accepts only part of the paste. No click is safe until the full draft fits.
      await evalVoid(
        contents,
        `box.addEventListener('input', () => {
        if ('value' in box) box.value = box.value.slice(0, 6);
        else box.textContent = box.innerText.slice(0, 6);
      }, {once: true})`,
      );
      await send();
      await until(
        () =>
          evalBool(
            shellContents,
            `
        document.querySelector('#chat-status').textContent.includes('fewer lines') &&
        document.querySelector('#chat-draft').value === ${JSON.stringify(followUp)} && !document.querySelector('.send-chat').disabled
      `,
          ),
        `${provider} keeps a refused paste and explains recovery`,
        35000,
      );
      assert.equal(await evalString(contents, 'box.value ?? box.textContent'), '');
      assert.equal(await evalNumber(contents, 'window.received.length'), 1);
    }
    await evalVoid(contents, "window.fixtureReply = 'Second reply'");
    await send();
    await until(
      () =>
        (session.record.messages.length === saved.length + 4 && !session.sending) ||
        Boolean(session.deliveryIssue),
      `${provider} answers the follow-up once`,
      35000,
    );
    assert.equal(session.deliveryIssue, '');
    assert.deepEqual(await evalSchema(contents, 'window.received', z.array(z.string())), [
      added + question,
      followUp,
    ]);
    if (provider === CLAUDE_ID && count === 400) {
      assert.equal(await evalNumber(contents, 'window.receivedGroups[0].length'), 7);
      assert.equal(
        await evalNumber(contents, 'window.receivedQuotes[0]'),
        added.split('\n').filter(line => line.startsWith('> ')).length,
      );
    }
    await session.pending;
    const expected = [
      ...saved,
      { role: 'user', content: question, includedMessages: count },
      { role: 'assistant', content: 'First reply' },
      { role: 'user', content: followUp },
      { role: 'assistant', content: 'Second reply' },
    ];
    const archived = (await archive.get(record.id)).messages;
    assert.deepEqual(
      archived.map(({ role, content }) => [role, content]),
      expected.map(({ role, content }) => [role, content]),
    );
    assert.deepEqual(archived[saved.length], expected[saved.length]);
    assert.deepEqual(archived.slice(0, saved.length), saved);
    assert.equal(session.delivery, null);
    await openHistory();
    assert.equal(
      await evalString(
        shellContents,
        '[...document.querySelectorAll(".transcript .chat-boundary")].at(-1).textContent',
      ),
      label,
    );
    if (count) {
      await ui(
        `[...document.querySelectorAll('.transcript .chat-boundary')].at(-1).querySelector('summary').click()`,
      );
      await until(
        () =>
          evalBool(
            shellContents,
            `document.querySelector('.transcript .chat-boundary[open] pre')?.textContent === ${JSON.stringify(added)}`,
          ),
        `${provider} shows the exact shared text in History`,
      );
    }
  }
  if (provider === CHATGPT_ID) {
    for (const { included, failure } of [
      { included: 0, failure: null },
      { included: 2, failure: null },
      { included: 2, failure: 'refusal' },
      { included: 0, failure: 'timeout' },
    ] as const) {
      const before = (await archive.get(record.id)).messages;
      await dispatch('resume', { id: record.id });
      const retry = current();
      assert.ok(retry);
      await until(() => retry.verified && retry.composerReady, 'ready before account change');
      await evalVoid(
        retry.contents,
        "window.received = []; window.fixtureAccountChanged = true; window.fixtureReply = 'Answered'",
      );
      await select(2);
      await type('Try this question again');
      await send();
      await until(
        () =>
          evalBool(
            shellContents,
            `
        !document.querySelector('#edit-missing').hidden &&
        !document.querySelector('.saved-context').hidden &&
        document.querySelector('#context-count').value === '0' &&
        document.querySelector('#chat-status').textContent.includes('account changed')
      `,
          ),
        'ChatGPT asks again before sharing saved messages with a changed account',
      );
      await ui("document.querySelector('#edit-missing').click()");
      assert.equal(
        await evalString(shellContents, 'document.querySelector("#chat-draft").value'),
        'Try this question again',
      );
      const question = failure ? 'Which saved lines matter?' : 'Try this question again';
      if (failure) {
        await type(question);
        await select(before.length);
        // The alert disappears as soon as the user tries again. Neither a partial
        // insert nor an ignored click should retire the original failed turn.
        await evalVoid(
          retry.contents,
          `
        box.addEventListener('input', () => document.querySelector('#fixture-alert')?.remove(), {once: true});
      `,
        );
        if (failure === 'refusal') {
          await evalVoid(
            retry.contents,
            `
          box.addEventListener('input', () => { box.value = box.value.slice(0, 6); }, {once: true});
        `,
          );
        } else {
          await evalVoid(
            retry.contents,
            `
          document.querySelector('[aria-label="Send message"]').addEventListener('click',
            event => event.stopImmediatePropagation(), {capture: true, once: true});
        `,
          );
        }
        await send();
        if (failure === 'refusal') {
          await until(
            () =>
              evalBool(
                shellContents,
                'document.querySelector("#chat-status").textContent.includes("fewer lines")',
              ),
            'editor refuses the incomplete retry',
          );
        } else {
          await until(
            () =>
              Boolean(retry.delivery?.missing) &&
              evalBool(shellContents, '!document.querySelector("#edit-missing").hidden'),
            'ignored retry times out without an echo',
            20000,
          );
          await ui("document.querySelector('#edit-missing').click()");
        }
        await until(
          () =>
            evalBool(
              shellContents,
              `
          document.querySelector('#chat-draft').value === ${JSON.stringify(question)} &&
          !document.querySelector('.saved-context').hidden &&
          !document.querySelector('.send-chat').disabled
        `,
            ),
          'retry keeps the edited question and lets the user choose saved messages again',
        );
        assert.equal(await evalNumber(retry.contents, 'window.received.length'), 1);
        assert.equal(retry.record.messages.length, before.length + 1);
        assert.equal(retry.record.messages.at(-1)?.content, 'Try this question again');
      }
      await select(included);
      await send();
      await until(
        () => retry.record.messages.at(-1)?.content === 'Answered' && !retry.sending,
        'retry answered',
      );
      await retry.pending;
      assert.deepEqual(await evalSchema(retry.contents, 'window.received', z.array(z.string())), [
        savedContext(before, 2) + 'Try this question again',
        savedContext(before, included) + question,
      ]);
      const archived = (await archive.get(record.id)).messages;
      assert.equal(archived.length, before.length + 2);
      assert.deepEqual(archived[before.length], {
        role: 'user',
        content: question,
        includedMessages: included,
      });
      assert.equal(retry.delivery, null);
      assert.ok(await evalBool(shellContents, 'document.querySelector(".saved-context").hidden'));
    }
    const later = current();
    assert.ok(later);
    const previousCount = later.record.messages.length;
    const followUp = 'Check the next line too';
    await evalVoid(
      later.contents,
      "window.received = []; window.fixtureAccountChanged = true; window.fixtureReply = 'Checked'",
    );
    await type(followUp);
    await send();
    await until(
      () =>
        !later.sending &&
        later.record.messages.length === previousCount + 1 &&
        evalBool(shellContents, '!document.querySelector("#edit-missing").hidden'),
      'account change after a follow-up',
    );
    await ui("document.querySelector('#edit-missing').click()");
    await evalVoid(
      later.contents,
      `
      box.addEventListener('input', () => {
        document.querySelector('#fixture-alert')?.remove();
        box.value = box.value.slice(0, 6);
      }, {once: true});
    `,
    );
    await send();
    await until(
      () =>
        evalBool(
          shellContents,
          `
      document.querySelector('#chat-status').textContent.includes('fewer lines') &&
      document.querySelector('#chat-draft').value === ${JSON.stringify(followUp)} &&
      document.querySelector('.saved-context').hidden
    `,
        ),
      'refused follow-up stays editable without reopening the context picker',
    );
    await send();
    await until(
      () => later.record.messages.at(-1)?.content === 'Checked',
      'retried follow-up answered',
    );
    await later.pending;
    assert.deepEqual(await evalSchema(later.contents, 'window.received', z.array(z.string())), [
      followUp,
      followUp,
    ]);
    assert.deepEqual(
      (await archive.get(record.id)).messages.slice(previousCount).map(message => message.content),
      [followUp, 'Checked'],
    );
  }
}

export async function runSmoke(context: SmokeContext): Promise<void> {
  const steps = createStepLog(console.log);
  const assertPagesHardened = watchPageSettings();
  try {
    await runSteps(context, steps.start);
    assertPagesHardened();
    steps.end(false);
  } catch (error: unknown) {
    steps.end(true);
    throw error;
  }
}

async function runSteps(context: SmokeContext, step: (name: string) => void): Promise<void> {
  const {
    win,
    hiddenCheck,
    shellContents,
    archive,
    dispatch,
    state,
    current,
    authView,
    historyView,
    developmentRoot,
    refresh,
  } = context;
  const results: string[] = [];
  if (hiddenCheck) {
    assert.ok(!win.isVisible() && !win.isFocused());
    if (process.platform !== 'linux') assert.equal(win.isFocusable(), false);
  }
  shellContents.setBackgroundThrottling(false);
  const click = (selector: string): Promise<void> =>
    evalVoid(shellContents, `document.querySelector(${JSON.stringify(selector)}).click()`);
  const providerOnscreen = (): Promise<boolean> =>
    evalBool(
      shellContents,
      'Boolean(document.querySelector("webview[data-mounted]")?.checkVisibility({ visibilityProperty: true, opacityProperty: true }))',
    );
  async function checkBounds(): Promise<void> {
    await until(
      () =>
        evalBool(
          shellContents,
          `(() => {
            const guest = document.querySelector('webview[data-mounted]');
            const slot = document.querySelector('.inline-result[data-live], #live-region[data-guest-target]');
            if (!guest || !slot) return false;
            if (guest.dataset.mounted === 'inline') return Boolean(slot.querySelector('.widget-content')?.checkVisibility()) && !guest.checkVisibility({ opacityProperty: true });
            if (!guest.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
            const a = guest.getBoundingClientRect(), b = slot.getBoundingClientRect();
            return a.width > 0 && a.height > 0 && ['top', 'left', 'width', 'height'].every(k => Math.abs(a[k] - b[k]) < 1);
          })()`,
        ),
      'embedded guest aligned with its message',
    );
  }
  const output = path.join(developmentRoot, 'tooling', 'verification');
  await mkdir(output, { recursive: true });
  async function capture(name: string): Promise<void> {
    try {
      // DOM assertions can pass while the previous screen is still on the
      // compositor. Give the new screen a paint before sampling it.
      await evalVoid(
        shellContents,
        'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
      );
      // A hidden window can return a solid frame just after navigation.
      await until(async () => {
        const frame = await shellContents.capturePage();
        const pixels = frame.resize({ width: 16, height: 16 }).toBitmap();
        if (!pixels.some((byte, i) => byte !== pixels[i % 4])) return false;
        // A theme change can reach computed styles before the hidden window
        // paints it. The stock light and dark fixtures have opposite brightness.
        const dark = name.endsWith('-dark.png');
        if (dark || name.endsWith('-light.png')) {
          const rgb = pixels.filter((_, i) => i % 4 !== 3);
          const isDark = rgb.reduce((sum, channel) => sum + channel, 0) < rgb.length * 128;
          if (isDark !== dark) return false;
        }
        await writeFile(path.join(output, name), frame.toPNG());
        return true;
      }, `painted ${name}`);
    } catch (error: unknown) {
      // The window can be occluded when the native test views change focus.
      if (errorMessage(error) !== 'UnknownVizError') throw error;
    }
  }
  const shellErrors: string[] = [];
  shellContents.on('console-message', details => {
    if (details.level === 'error') shellErrors.push(details.message);
  });

  const readProgress = () =>
    evalSchema(shellContents, COMPOSER_PROGRESS_SCRIPT, composerProgressSchema);
  const visibleSetup = (action: string): Promise<boolean> =>
    evalBool(
      shellContents,
      `Boolean(document.querySelector('[data-action="${action}"]:not([hidden])')?.getClientRects().length)`,
    );
  const setupClick = async (action: string): Promise<void> => {
    await until(() => visibleSetup(action), action);
    await click(`[data-action="${action}"]:not([hidden])`);
  };
  const connected = (id: ProviderId): boolean => state().setup.confirmed.includes(id);

  const confirmProvider = async (provider: ProviderId): Promise<void> => {
    const signIn = `[data-action="setup-connect"][data-provider="${provider}"]`;
    await until(
      () => evalBool(shellContents, `Boolean(document.querySelector('${signIn}'))`),
      'provider sign-in button',
    );
    await click(signIn);
    await until(
      () => Boolean(authView()?.getVisible() && !state().auth?.loading),
      'sign-in view visible',
    );
    const activeAuthView = authView();
    assert.ok(activeAuthView);
    const contents = activeAuthView.webContents;
    assert.equal(await evalString(contents, 'typeof window.justChat'), 'undefined');
    await evalVoid(contents, 'localStorage.removeItem("fixture.session"); paint()');
    await assert.rejects(dispatch('setup-confirm'), /signing in/);
    if (provider === CLAUDE_ID) {
      const authState = state().auth;
      assert.ok(authState);
      await assert.rejects(
        dispatch('setup-link', { id: authState.id, url: 'https://example.org/' }),
        /Claude email/,
      );
      await dispatch('setup-link', {
        id: authState.id,
        url: 'https://claude.ai/magic-link?fixture=1',
      });
      await until(
        () => contents.getURL().includes('magic-link') && !contents.isLoadingMainFrame(),
        'Claude setup email link',
      );
    }
    await evalVoid(contents, 'document.querySelector("#fixture-account").click()');
    await setupClick('setup-confirm');
    await until(() => !state().auth && connected(provider), 'account confirmed');
  };

  step('First run: the welcome screen');
  assert.equal(win.isFullScreen(), false, 'setup uses a regular desktop window');
  const before = state().records.length;
  assert.equal(before, 0, 'startup does not load the saved chat index');
  if (state().screen === 'setup') {
    assert.equal(historyView(), null, 'the welcome screen does not start History');
    if (state().setup.step === 'welcome') {
      await until(() => visibleSetup('setup-start'), 'full-window welcome');
      await checkWelcomeWhileDecoding(shellContents, until);
      await evalVoid(
        shellContents,
        `Promise.all(['lake','meadow','coast'].flatMap(scene => ['sunrise','dusk'].map(mode => {
          const image = new Image();
          image.src = '../../assets/stillwater/' + scene + '-' + mode + '.webp';
          return image.decode();
        })))`,
      );
      await capture('welcome.png');
      assert.equal(
        await evalNumber(
          shellContents,
          'document.querySelector(".shell-bar").getClientRects().length',
        ),
        0,
      );
      await setupClick('setup-start');
      await until(() => state().setup.step === 'connect', 'welcome advanced directly to sign-in');
    }
    step('First-run setup signs in to one provider');
    if (!state().setup.confirmed.length) {
      await until(
        () =>
          evalBool(
            shellContents,
            `document.querySelectorAll('.setup-card .botany').length===4 && [...document.querySelectorAll('.setup-card .botany')].every(image=>image.naturalWidth>0)`,
          ),
        'setup illustrations loaded',
      );
      await capture('setup-cards.png');
      await assert.rejects(dispatch('setup-finish'), /at least one/);
      await assert.rejects(dispatch('new', { provider: CLAUDE_ID }), /setup/);
      await confirmProvider(CLAUDE_ID);
      assert.deepEqual(state().setup.confirmed, [CLAUDE_ID]);
    }
    await setupClick('setup-finish');
    await until(
      () => state().screen === 'home' && state().setup.step === 'complete',
      'finished setup',
    );
    await until(
      () =>
        evalBool(
          shellContents,
          `document.querySelectorAll('[data-action="new"][data-provider]').length === ${String(state().setup.confirmed.length)}`,
        ),
      'connected providers on home',
    );
  }
  assert.equal(historyView()?.getVisible(), false, 'Home prepares History without opening it');

  step('Settings lists every provider');
  await dispatch('screen', { screen: 'privacy' });
  await until(
    () =>
      evalBool(
        shellContents,
        'Boolean(document.querySelector(".privacy-page #settings-providers"))',
      ),
    'providers section within Settings',
  );
  assert.equal(
    await evalNumber(
      shellContents,
      'document.querySelectorAll("#settings-providers .setup-row").length',
    ),
    4,
  );
  assert.ok(
    await evalBool(
      shellContents,
      'Boolean(document.querySelector(".privacy-page .appearance-card") && document.querySelector(".privacy-page .privacy-details"))',
    ),
  );
  step('Settings: each guidance link opens that provider’s own page');
  const openExternal = Object.getOwnPropertyDescriptor(shell, 'openExternal');
  assert.ok(openExternal);
  const guidance: string[] = [];
  try {
    shell.openExternal = url => {
      guidance.push(url);
      return Promise.resolve();
    };
    for (const [index, provider] of PROVIDER_IDS.entries()) {
      await click(`[data-action="policy"][data-provider="${provider}"]`);
      await until(() => guidance.length === index + 1, `${provider} guidance opens in the browser`);
    }
  } finally {
    Object.defineProperty(shell, 'openExternal', openExternal);
  }
  assert.deepEqual(
    guidance,
    PROVIDER_IDS.map(provider => providerFor(provider).policy),
  );
  step('Settings connects the remaining providers');
  await capture('providers.png');
  for (const provider of PROVIDER_IDS) {
    if (!connected(provider)) await confirmProvider(provider);
  }
  step('Account menu, history notice and sign-out');
  await checkAccountControls(context, until);
  assert.equal(state().records.length, before);
  step('Signing out returns focus and shows the sign-in page');
  await until(
    () =>
      evalBool(
        shellContents,
        'document.activeElement.matches(\'[data-action="setup-connect"][data-provider="chatgpt"]\')',
      ),
    'sign-out returns focus to the provider row',
  );
  await click('#settings-providers [data-action="setup-connect"][data-provider="chatgpt"]');
  await until(() => Boolean(authView() && !state().auth?.loading), 'sign-in page after sign-out');
  const signedOut = authView();
  assert.ok(signedOut);
  assert.ok(
    await evalBool(signedOut.webContents, "localStorage.getItem('fixture.session') === null"),
  );
  await setupClick('setup-close');
  await until(
    () =>
      evalBool(
        shellContents,
        'document.activeElement.matches(\'#settings-providers [data-action="setup-connect"][data-provider="chatgpt"]\')',
      ),
    'back returns to the provider section',
  );
  assert.equal(state().screen, 'privacy');
  step('History search, keyboard and saved-chat actions');
  // Hidden checks distinguish a stub from a native dialog by function identity.
  const historyDialogs = () => [
    Object.getOwnPropertyDescriptor(dialog, 'showMessageBox'),
    Object.getOwnPropertyDescriptor(dialog, 'showSaveDialog'),
  ];
  const originalDialogs = historyDialogs();
  await checkSavedChats(context, until);
  assert.deepEqual(historyDialogs(), originalDialogs, 'History restores the original dialogs');
  step('Signing in again creates no chats');
  await confirmProvider(CHATGPT_ID);
  await until(
    () =>
      evalBool(
        shellContents,
        'document.activeElement.matches(\'#settings-providers [data-action="provider-sign-out"][data-provider="chatgpt"]\')',
      ),
    'successful sign-in returns to the provider section',
  );
  assert.equal(state().screen, 'privacy');
  assert.equal(state().setup.step, 'complete');
  assert.equal(state().records.length, before);
  step('Home lists four providers and survives a reload');
  await dispatch('screen', { screen: 'home' });
  await until(
    () =>
      evalBool(
        shellContents,
        'document.querySelectorAll("[data-action=new][data-provider]").length === 4',
      ),
    'connected providers on Start',
  );
  assert.equal(win.isFullScreen(), false, 'finishing setup preserves windowed mode');
  step('Backgrounds, photos and chat preferences survive a reload');
  await checkLandscapes(shellContents, until);
  results.push('Backgrounds, photo resizing and removal, and chat preferences survived a reload.');
  step('Start shows the four provider cards');
  await until(
    () =>
      evalBool(
        shellContents,
        'document.querySelectorAll("[data-action=new][data-provider]").length === 4',
      ),
    'home after reload',
  );
  results.push(
    'Setup unlocks chats after one sign-in. Provider settings connect, sign out and reconnect accounts without creating or deleting conversations.',
  );
  await until(
    () =>
      evalBool(
        shellContents,
        `
    document.querySelectorAll('.launcher-choice .botany').length===4 &&
    [...document.querySelectorAll('.launcher-choice .botany')].every(image=>image.naturalWidth>0) &&
    !document.querySelector('.chat-composer').checkVisibility()
  `,
      ),
    'Start shows just the four provider cards',
  );
  await capture('home.png');
  results.push('Desktop home renders with four native-mode provider choices.');
  step('Start: History from the keyboard');
  await checkHomeHistoryKeyboard(shellContents, until);
  step('Chat layout: emblem, text direction, folding, selection and progress');
  await checkChatLayout(context, until, shellErrors);
  assert.deepEqual(shellErrors, [], 'chat layout must leave the renderer console clear');
  results.push(
    'All four providers passed checks for the composer artwork, mixed text direction, prompt folding, selection, reply progress and steps.',
  );
  step('Start: a chat that never loads returns to the cards');
  const cards = async () =>
    evalBool(
      shellContents,
      "Boolean(document.querySelector('.launcher-list')) && !document.querySelector('.chat-composer').checkVisibility({visibilityProperty:true})",
    );
  await until(cards, 'cards ready');
  let carriedDraft = '';
  async function beginDraft(provider: ProviderId, suffix: string, leave = false): Promise<void> {
    // Observe the first state delivered to the UI, before private mode or
    // the provider editor is ready. Don't rely on a machine-specific timeout.
    await evalVoid(
      shellContents,
      `{
        const unsubscribe = window.justChat.subscribe(({screen, current}) => {
          if (screen !== 'provider' || current?.provider !== '${provider}') return;
          unsubscribe();
          const draft = document.querySelector('#chat-draft');
          const focused = document.activeElement === draft && draft.checkVisibility();
          const before = draft.value;
          draft.value += ${JSON.stringify(suffix)};
          draft.dispatchEvent(new Event('input'));
          draft.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
          window.earlyDraft = {
            focused, loading: current.loading, verified: current.verified,
            composerReady: current.composerReady, before, after: draft.value,
            sendDisabled: document.querySelector('.send-chat').disabled,
          };
          if (${String(leave)}) setTimeout(() => {
            draft.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
          }, 0);
        });
        document.querySelector('.launcher-choice[data-provider="${provider}"]').click();
      }`,
    );
    await until(
      () => evalBool(shellContents, 'Boolean(window.earlyDraft)'),
      provider + ' publishes the first chat state',
    );
    assert.deepEqual(
      await evalUnknown(shellContents, 'window.earlyDraft'),
      {
        focused: true,
        loading: true,
        verified: false,
        composerReady: false,
        before: carriedDraft,
        after: carriedDraft + suffix,
        sendDisabled: true,
      },
      provider + ' takes input immediately but cannot send before verification',
    );
    carriedDraft += suffix;
    await evalVoid(shellContents, 'delete window.earlyDraft');
  }
  // Simulate a blank guest that never finishes loading. Closing it during
  // attachment can deliver the failure before the shell gets to type.
  shellContents.once('did-attach-webview', (_event, guest) => {
    guest.removeAllListeners('did-finish-load');
  });
  await beginDraft(CLAUDE_ID, 'A draft to keep');
  const stalledGuest = current();
  assert.ok(stalledGuest?.loading && !stalledGuest.verified);
  stalledGuest.contents.close();
  await until(
    async () =>
      (await cards()) &&
      evalBool(
        shellContents,
        "document.querySelector('#notice-text').textContent.includes('could not open')",
      ),
    'the failed guest returns to the cards',
  );
  assert.equal(current(), null);
  for (const provider of PROVIDER_IDS) {
    step(`${provider}: typing starts while the chat opens and the draft carries over`);
    await beginDraft(provider, ' ' + provider);
    await until(
      () =>
        state().current?.provider === provider &&
        Boolean(state().current?.verified) &&
        evalBool(
          shellContents,
          `
      document.activeElement.id==='chat-draft' && document.querySelector('.change-provider').checkVisibility() && document.querySelector('.composing .botany').naturalWidth>0`,
        ),
      provider + ' composer opens ready to type',
    );
    await until(
      () => evalBool(shellContents, '!document.querySelector(".send-chat").disabled'),
      provider + ' can send the draft once the private editor is ready',
    );
    if (provider === CLAUDE_ID) {
      await until(
        () =>
          evalBool(
            shellContents,
            "document.querySelector('.chat-bottom').getAnimations({subtree:true}).length === 0",
          ),
        'composer and plant have settled',
      );
      await capture('first-draft.png');
    }
    assert.equal(
      await evalString(shellContents, "document.querySelector('#chat-draft').value"),
      carriedDraft,
    );
    if (provider === CHATGPT_ID) await click('.change-provider');
    else
      await evalVoid(
        shellContents,
        `document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`,
      );
    await until(cards, 'back to cards with draft');
  }
  step('Start: Escape leaves an opening chat and the same card reuses it');
  await beginDraft(CLAUDE_ID, '', true);
  await until(cards, 'Escape works as soon as the draft accepts input');
  const parked = current();
  assert.ok(parked?.record.provider === CLAUDE_ID);
  await click(`.launcher-choice[data-provider="${CLAUDE_ID}"]`);
  await until(
    () =>
      evalBool(
        shellContents,
        `document.activeElement.id === 'chat-draft' &&
          document.activeElement.value === ${JSON.stringify(carriedDraft)}`,
      ),
    'choosing the same provider restores the focused draft',
  );
  assert.equal(state().current?.sessionId, parked.sessionId, 'the same card reuses the session');
  await click('.change-provider');
  await until(cards, 'back to cards after reusing the session');
  assert.equal(state().records.length, before, 'switching did not send or archive the draft');
  for (const provider of PROVIDER_IDS) {
    step(`${provider}: the reply timer stops when leaving the chat`);
    await checkReplyTimer(provider, context, until, record => openSavedChat(context, record));
    await confirmProvider(provider);
  }
  step('Appearance modes persist and follow the system');
  await dispatch('screen', { screen: 'home' });
  results.push('All four providers stopped the reply timer on New chat, deletion and sign-out.');
  await checkAppearance(win, shellContents, dispatch, capture);
  results.push(
    'Appearance controls persist all three modes, update native chrome, and follow emulated system scheme changes.',
  );

  for (const provider of PROVIDER_IDS) {
    step(`${provider}: export and rename show one notice`);
    const record = newConversation(provider);
    record.title = `Export example for ${provider}`;
    record.messages = [
      { role: 'user', content: 'Name a color' },
      { role: 'assistant', content: 'Blue' },
    ];
    await archive.save(record);
    await refresh();
    await openSavedChat(context, record);
    await checkTranscriptNotices(provider, context, until);
    await dispatch('screen', { screen: 'home' });
    await archive.remove(record.id);
    await refresh();
  }
  results.push('Each export shows one confirmation and a blank title shows one error in Rename.');

  for (const provider of PROVIDER_IDS) {
    step(`${provider}: interrupted replies, Stop and crash recovery`);
    await checkInterruptedReplies(provider, context);
    results.push(
      `${provider} resumes interrupted replies, stops in both views and recovers after a page crash.`,
    );
  }
  for (const provider of PROVIDER_IDS) {
    step(`${provider}: long drafts, saved context and reading position`);
    await checkDrafts(provider, context);
    results.push(
      `${provider} kept the reading position through Settings and original answers. The continued chat fit at 980 × 660.`,
    );
    results.push(
      `${provider} received complete drafts once with all, none or two saved messages. History kept the questions and replies.`,
    );
  }

  for (const provider of PROVIDER_IDS) {
    step(`${provider}: failed load, account step, offline and retry`);
    await checkReadiness(provider, context);
    results.push(
      `${provider} distinguishes a failed load, account setup and a lost connection. After reload, it ignores delayed replies and lets the user retry a failed first message.`,
    );
  }

  step('ChatGPT: file links and cards open previews');
  await checkAttachments(context, until);
  results.push(
    'ChatGPT HTML and CSV links and file cards open interactive previews and return to chat.',
  );

  for (const choice of ['Close viewer', 'Cancel', 'Download'] as const) {
    step(`${choice}: a viewer or download prompt blocks sending and keeps the draft`);
    await checkProviderOverlay(context, until, choice);
    results.push(
      `${choice} in Original view preserves the draft and allows a follow-up after verification.`,
    );
  }

  step('Claude: a saved chat is restored after an empty reload');
  await checkLateClaudeReload(context);
  results.push('Claude restores complete saved chats after the empty composer appears.');
  step('Gemini: known reply controls stay and ambiguous ones are dropped');
  await checkRepeatedReplyControls({ dispatch, current, archive });
  step('Gemini: repeated exchanges are saved once');
  await checkSavedRepeat({ dispatch, current });
  results.push('Gemini keeps known controls, drops ambiguous ones and restores them on reload.');
  step('ChatGPT: progress, redraw and late interruption');
  await checkChatGPTProgress(context);
  for (const provider of PROVIDER_IDS) {
    step(`${provider}: widget choices, themes and press feedback`);
    await checkWidgetSelection(provider, context, until);
    step(`${provider}: previews stay interactive while replies change`);
    await checkLiveWidget(provider, context, until);
    step(`${provider}: previews from the keyboard`);
    await checkPreviewKeyboard(provider, context, until);
  }
  results.push(
    'All four providers kept widgets interactive during drawing, scrolling and theme changes. Both selections survived switching views. Replacing either reply kept the other preview running. Losing private mode closed the remaining preview.',
  );
  results.push(
    'All four providers ignored stale focus requests. Enter and Space entered running guides without reopening them. Tab moved through both guides to the composer. Removing a reply during activation or restoration left the other guide interactive.',
  );
  step('The gesture checker passes and catches seeded faults');
  await checkGestureFixture(context, until);
  step('Reply sources, tables and links for each provider');
  await checkReplySources(context, until);
  step('Answer formatting in copy, export and resume for each provider');
  for (const provider of PROVIDER_IDS) await checkAnswerFormat(provider, context);
  step('List numbering in saved context for each provider');
  for (const provider of PROVIDER_IDS) await checkListContinuation(provider, context, until);
  for (const provider of [CHATGPT_ID, MISTRAL_ID, GEMINI_ID, CLAUDE_ID]) {
    step(`${provider}: editor rewrites, formatted prompts and repeats after reload`);
    if (provider === CLAUDE_ID || provider === CHATGPT_ID)
      await checkEditorChanges(provider, context);
    await checkFormattedDelivery(provider, context);
    if (provider === CLAUDE_ID) await checkFormattedDelivery(provider, context, 'mixed');
    await checkReload(provider, { dispatch, current, state, archive, shellContents });
    results.push(`${provider} shows and saves repeated questions and replies once after reload.`);
  }

  for (const provider of PROVIDER_IDS) {
    step(`${provider}: a private chat opens and the page cannot reach the app`);
    if (provider === CLAUDE_ID) {
      await dispatch('new', { provider });
    } else {
      await dispatch('screen', { screen: 'home' });
      const choice = `document.querySelector('[data-action="new"][data-provider="${provider}"]')`;
      await until(
        () => evalBool(shellContents, `Boolean(${choice})`),
        `${provider} launcher button`,
      );
      await evalVoid(shellContents, `${choice}.click()`);
    }
    await until(
      () => state().current?.provider === provider && Boolean(state().current?.verified),
      `${provider} private-state bridge`,
    );
    const activeSession = current();
    assert.ok(activeSession);
    const contents = activeSession.contents;
    assert.equal(
      await evalString(contents, 'localStorage.getItem("fixture.session")'),
      'signed-in',
    );
    assert.equal(await evalString(contents, 'typeof window.require'), 'undefined');
    assert.equal(await evalString(contents, 'typeof window.justChat'), 'undefined');
    checkForgedProviderMessages(activeSession, context);
    const marker = `Local-only smoke test ${provider}`;
    assert.equal(await providerOnscreen(), false);
    await checkComposerCycle(shellContents, until, `${provider} plain chat`);
    step(`${provider}: the model control follows the provider’s own`);
    const [initialModel, changedModel] =
      provider === CLAUDE_ID
        ? ['Opus 5.5 Extra', 'Sonnet 5.5 Medium']
        : provider === GEMINI_ID
          ? ['Auto', 'Neon Medium']
          : provider === CHATGPT_ID
            ? ['6 Medium', '6 High']
            : ['Fast', 'Think'];
    const model = `document.querySelector('.composer-pill[data-control-kind="model"]')`;
    await until(
      () =>
        evalBool(
          shellContents,
          `${model}?.disabled && ${model}.title === 'Model choices aren’t available here.'`,
        ),
      `${provider} explains the placeholder while the provider has no model picker`,
    );
    await evalVoid(
      contents,
      `(() => {
      window.fixtureDelay = 300; window.holdReply = true;
      const button = document.createElement('button');
      button.id = 'fixture-picker';
      button.setAttribute('aria-label', 'Select model');
      button.setAttribute('aria-haspopup', 'menu');
      button.textContent = ${JSON.stringify(initialModel)};
      button.dataset.testid = 'model-selector';
      document.body.append(button);
      const indicator = document.querySelector('#private-label');
      window.updateHeader = (hidden, keepIndicator = false) => {
        button.hidden = hidden;
        indicator.hidden = hidden && !keepIndicator;
        const stop = document.querySelector('button[aria-label^="Stop "]');
        if (stop) stop.hidden = hidden;
      };
      document.querySelector('[aria-label="Send message"]').addEventListener('click', () => {
        window.updateHeader(true, ${String(provider === MISTRAL_ID)});
        if (${String(provider !== MISTRAL_ID)}) history.replaceState({}, '', location.href);
      }, { once: true });
    })()`,
    );
    await until(
      () =>
        evalBool(
          shellContents,
          `${model}?.textContent === ${JSON.stringify(initialModel)} && !${model}.disabled`,
        ),
      `${provider} picks up the native model before sending`,
    );
    step(`${provider}: the first send locks the composer and keeps the next draft`);
    const sendText = (text: string): Promise<void> =>
      evalVoid(
        shellContents,
        `(() => {
          const input = document.querySelector('#chat-draft');
          input.value = ${JSON.stringify(text)}; input.dispatchEvent(new Event('input'));
          input.form.requestSubmit();
        })()`,
      );
    await evalVoid(
      shellContents,
      `(() => {
      const badge = document.querySelector('#status-label');
      const status = document.querySelector('#chat-status');
      const changes = [];
      const observer = new MutationObserver(records => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            changes.push([record.target.id, node.textContent]);
          }
        }
      });
      observer.observe(badge, { childList: true });
      observer.observe(status, { childList: true });
      observer.observe(document.querySelector('#reply-state'), { childList: true });
      window.readStatusChanges = () => { observer.disconnect(); return changes; };
    })()`,
    );
    if (provider === CHATGPT_ID) {
      // The provider hides the privacy marker while its modal picker loads.
      await evalVoid(
        contents,
        `document.querySelector('#fixture-picker').addEventListener('click', event => {
          const button = event.currentTarget;
          button.setAttribute('aria-expanded', 'true');
          document.querySelector('header').setAttribute('aria-hidden', 'true');
          const menu = document.createElement('div');
          menu.id = 'pending-model-menu';
          menu.setAttribute('role', 'menu');
          menu.hidden = true;
          menu.innerHTML = '<div role="menuitemradio">Latest</div>';
          menu.onkeydown = key => {
            if (key.key !== 'Escape') return;
            menu.remove();
            button.setAttribute('aria-expanded', 'false');
            document.querySelector('header').removeAttribute('aria-hidden');
          };
          document.body.append(menu);
        }, { once: true })`,
      );
      await evalVoid(shellContents, `${model}.click()`);
      await until(
        () => evalBool(contents, "Boolean(document.querySelector('#pending-model-menu'))"),
        'the provider menu is still loading before send',
      );
    }
    await sendText(marker);
    assert.ok(
      await evalBool(
        shellContents,
        `(() => {
          const button = ${model};
          window.focusedModel = button;
          button.focus();
          button.click();
          return document.activeElement === button && button.tabIndex === 0 && button.getAttribute('aria-disabled') === 'true' &&
            button.getAttribute('aria-label').includes('reply to finish') &&
            button.title.includes('reply to finish') && document.querySelector('.composer-menu').hidden;
        })()`,
      ),
      `${provider} explains the lock immediately on send`,
    );
    if (provider === CHATGPT_ID) {
      assert.equal(state().current?.sending, false, 'send waits for the provider menu read');
      await evalVoid(contents, "document.querySelector('#pending-model-menu').hidden = false");
      await until(
        () => evalBool(contents, "!document.querySelector('#pending-model-menu')"),
        'the provider menu closes before the prompt is delivered',
      );
    }
    assert.equal(
      await evalString(shellContents, 'document.querySelector("#chat-draft").value'),
      '',
    );
    assert.ok(
      await evalBool(
        shellContents,
        `[...document.querySelectorAll('.chat-turn.user')].some(turn => turn.textContent === ${JSON.stringify(marker)})`,
      ),
      'submitted prompt remains visible before the provider echo',
    );
    await evalVoid(
      shellContents,
      "(() => { const i = document.querySelector('#chat-draft'); i.value = 'Next draft'; i.dispatchEvent(new Event('input')); })()",
    );
    const sameModel = `${model} === window.focusedModel`;
    const focusedLock = (
      label: string,
    ) => `${sameModel} && document.activeElement === window.focusedModel &&
      !${model}.disabled && ${model}.getAttribute('aria-disabled') === 'true' && ${model}.textContent === ${JSON.stringify(label)} &&
      ${model}.title.includes('reply to finish') && document.querySelector('.composer-menu').hidden`;
    const lockedReply = (label: string) => `${focusedLock(label)} &&
      document.querySelector('.send-chat').disabled && !document.querySelector('#recover-chat').checkVisibility() &&
      document.querySelector('#chat-status').textContent === '' &&
      document.querySelector('#status-label').textContent === 'Reply pending' &&
      !document.querySelector('#session-status').classList.contains('verified')`;
    await until(
      () =>
        activeSession.controls.length === 0 &&
        activeSession.verified === (provider === MISTRAL_ID) &&
        evalBool(shellContents, lockedReply(initialModel)),
      `${provider} holds the disabled model through the first header update`,
    );
    step(`${provider}: progress while a reply is written`);
    await evalVoid(
      contents,
      "window.updateHeader(false); document.querySelector('#fixture-picker').hidden = true",
    );
    const elapsedSeconds = (value: string): number => {
      const match = /^(\d+):(\d{2})$/.exec(value);
      if (!match?.[1] || !match[2]) return -1;
      return Number(match[1]) * 60 + Number(match[2]);
    };
    let initialSeconds = -1;
    await until(async () => {
      if (!state().current?.generating) return false;
      const { visible, placed, single, animated, elapsed } = await readProgress();
      const secs = elapsedSeconds(elapsed);
      if (visible && placed && single && animated && secs >= 0) {
        initialSeconds = secs;
        return true;
      }
      return false;
    }, `${provider} shows one animated logo and timer above the composer during generation`);
    assert.ok(
      await evalBool(
        shellContents,
        `${model}?.getAttribute('aria-disabled') === 'true' && ${model}.textContent === ${JSON.stringify(initialModel)}`,
      ),
      `${provider} keeps the disabled model in place while the native control is missing`,
    );
    await evalVoid(
      contents,
      `(() => {
      const button = document.querySelector('#fixture-picker');
      button.hidden = false;
      button.textContent = ${JSON.stringify(changedModel)};
    })()`,
    );
    await until(
      () =>
        evalBool(
          shellContents,
          `${model}?.getAttribute('aria-disabled') === 'true' && ${model}.textContent === ${JSON.stringify(changedModel)} && ${model}.title.includes('reply to finish')`,
        ),
      `${provider} reflects a native change during generation`,
    );
    assert.ok(
      await evalBool(
        shellContents,
        `${sameModel} && document.activeElement === window.focusedModel`,
      ),
      `${provider} keeps keyboard focus on the same button when the model changes`,
    );
    await until(async () => {
      if (!state().current?.generating) return false;
      const { visible, elapsed } = await readProgress();
      const secs = elapsedSeconds(elapsed);
      return visible && secs >= 0 && secs > initialSeconds;
    }, `${provider} advances the shared timer during active generation`);
    const beforeGap = elapsedSeconds((await readProgress()).elapsed);
    await evalVoid(contents, 'window.updateHeader(true)');
    await until(
      () =>
        !activeSession.verified &&
        !activeSession.generating &&
        !activeSession.sending &&
        evalBool(
          shellContents,
          `${lockedReply(changedModel)} && document.querySelector('#reply-state').textContent === 'Writing a reply' &&
           document.querySelector('.reply-label').textContent === 'Writing a reply'`,
        ),
      `${provider} keeps progress when both indicators disappear mid-reply`,
    );
    await evalVoid(shellContents, `${model}.click()`);
    assert.ok(
      await evalBool(shellContents, lockedReply(changedModel)),
      `${provider} ignores a model click while both indicators are missing`,
    );
    await assert.rejects(dispatch('send', { id: activeSession.record.id, text: 'Still locked' }));
    assert.ok(elapsedSeconds((await readProgress()).elapsed) >= beforeGap);
    await until(
      async () => {
        const progress = await readProgress();
        return (
          progress.visible &&
          progress.single &&
          progress.placed &&
          progress.animated &&
          elapsedSeconds(progress.elapsed) > beforeGap
        );
      },
      `${provider} advances the same timer through the missing indicators`,
      2300,
    );
    await evalVoid(contents, 'window.updateHeader(false)');
    await until(
      () =>
        activeSession.verified &&
        activeSession.generating &&
        evalBool(shellContents, lockedReply(changedModel)),
      `${provider} keeps the reply status stable after fresh verification`,
    );
    assert.ok(elapsedSeconds((await readProgress()).elapsed) > beforeGap);
    assert.deepEqual(
      await evalUnknown(shellContents, 'window.readStatusChanges()'),
      [
        ['status-label', 'Reply pending'],
        ['reply-state', 'Waiting for a reply'],
        ['reply-state', 'Writing a reply'],
      ],
      `${provider} keeps the badge and reply announcement steady through both updates`,
    );
    step(`${provider}: going offline during a reply`);
    const beforeOffline = elapsedSeconds((await readProgress()).elapsed);
    await evalVoid(
      contents,
      `document.body.insertAdjacentHTML('beforeend', '<div id="offline" role="alert">You’re offline.</div>')`,
    );
    await until(
      () =>
        activeSession.generating &&
        evalBool(
          shellContents,
          `document.querySelector('#status-label').textContent === 'Offline' &&
           document.querySelector('.send-chat').disabled && document.querySelector('.typing-row').hidden &&
           document.querySelector('.reply-timer').textContent === ''`,
        ),
      `${provider} shows the offline status during the held reply`,
    );
    await evalVoid(shellContents, `${model}.click()`);
    assert.ok(
      await evalBool(shellContents, focusedLock(changedModel)),
      `${provider} keeps focus on the locked model while offline during a reply`,
    );
    await assert.rejects(
      dispatch('control-select', {
        id: activeSession.record.id,
        kind: 'model',
        label: initialModel,
      }),
      /Controls aren’t available/,
    );
    await evalVoid(contents, "document.querySelector('#offline').remove()");
    await until(
      () =>
        activeSession.generating &&
        evalBool(
          shellContents,
          `${lockedReply(changedModel)} && document.querySelector('#reply-state').textContent === 'Writing a reply' &&
           !document.querySelector('.typing-row').hidden && document.querySelector('.reply-timer').textContent !== ''`,
        ),
      `${provider} resumes the reply with the same model button focused and locked`,
    );
    assert.ok(
      beforeOffline > 0 && elapsedSeconds((await readProgress()).elapsed) >= beforeOffline,
      `${provider} keeps the elapsed time for the same reply across reconnect`,
    );
    await assert.rejects(
      dispatch('control-options', { id: activeSession.record.id, kind: 'model' }),
      /Controls aren’t available/,
    );
    step(`${provider}: a finished reply is saved and unlocks once`);
    // Observe the unlock itself. A round trip to the renderer can outlast the
    // wait for the last line, and polling can miss a brief premature unlock.
    await evalVoid(
      shellContents,
      `(() => {
        const button = window.focusedModel;
        const changes = [];
        const observer = new MutationObserver(() => {
          if (!button.hasAttribute('aria-disabled')) {
            changes.push([document.querySelector('#reply-state').textContent, document.activeElement === button]);
          }
        });
        observer.observe(button, { attributes: true, attributeFilter: ['aria-disabled'] });
        window.readModelUnlocks = () => { observer.disconnect(); return changes; };
      })()`,
    );
    await evalVoid(
      contents,
      'window.finishReply(); delete window.finishReply; delete window.holdReply',
    );
    await until(
      () => state().current?.count === 2 && Boolean(state().current?.savedAt),
      `${provider} archive capture`,
    );
    await until(
      () =>
        evalBool(
          shellContents,
          '!document.querySelector(".chat-thread.writing") && document.querySelector("#reply-state").textContent === "Reply complete" && document.querySelector(".answer-body")?.textContent.includes("Select a gesture.")',
        ),
      'finished rich answer',
    );
    assert.deepEqual(
      await evalUnknown(shellContents, 'window.readModelUnlocks()'),
      [['Reply complete', true]],
      `${provider} unlocks the focused model only when the last line has settled`,
    );
    assert.equal(
      (await readProgress()).visible,
      false,
      `${provider} hides the shared indicator when the reply finishes`,
    );
    assert.ok(
      await evalBool(
        shellContents,
        `${model}?.textContent === ${JSON.stringify(changedModel)} && !${model}.disabled && !${model}.hasAttribute('aria-disabled') && !${model}.title.includes('reply to finish') && document.querySelector('#session-status').classList.contains('verified')`,
      ),
      `${provider} unlocks the current model after the reply`,
    );
    assert.ok(
      await evalBool(
        shellContents,
        `${sameModel} && document.activeElement === window.focusedModel`,
      ),
      `${provider} keeps keyboard focus on the same button when the reply ends`,
    );

    step(`${provider}: focus stays in the draft and a rich answer renders`);
    // Repeat the provider transitions after the user moves focus back into the draft.
    await evalVoid(
      contents,
      `document.body.insertAdjacentHTML('beforeend', '<button id="focus-stop" aria-label="Stop generating"></button>')`,
    );
    await until(
      () => evalBool(shellContents, `${model}.getAttribute('aria-disabled') === 'true'`),
      `${provider} locks the model again`,
    );
    await evalVoid(shellContents, "document.querySelector('#chat-draft').focus()");
    await evalVoid(
      contents,
      `document.querySelector('#fixture-picker').textContent = ${JSON.stringify(initialModel)}`,
    );
    await until(
      () => evalBool(shellContents, `${model}.textContent === ${JSON.stringify(initialModel)}`),
      `${provider} changes the model while the draft has focus`,
    );
    const draftFocused = `${sameModel} && document.activeElement === document.querySelector('#chat-draft')`;
    assert.ok(
      await evalBool(shellContents, draftFocused),
      `${provider} leaves focus in the draft after a model change`,
    );
    await evalVoid(contents, "document.querySelector('#focus-stop').remove()");
    await until(
      () =>
        evalBool(shellContents, `!${model}.hasAttribute('aria-disabled') && !${model}.disabled`),
      `${provider} unlocks the model again`,
    );
    assert.ok(
      await evalBool(shellContents, draftFocused),
      `${provider} leaves focus in the draft when the reply ends`,
    );
    await evalVoid(shellContents, 'delete window.focusedModel');
    await evalVoid(
      contents,
      "document.querySelector('#fixture-picker').remove(); delete window.fixtureDelay; delete window.updateHeader",
    );
    assert.equal(
      await evalString(shellContents, 'document.querySelector("#chat-draft").value'),
      'Next draft',
    );
    assert.equal(
      await evalString(shellContents, 'document.querySelector("#chat-status").textContent'),
      '',
    );
    assert.equal(
      await evalString(shellContents, 'document.querySelector(".answer-body a").href'),
      'https://example.com/gestures',
    );
    assert.ok(
      await evalBool(
        shellContents,
        'Boolean(document.querySelector(".answer-body table") && document.querySelector(".chat-code pre code"))',
      ),
    );
    step(`${provider}: an interactive result works inside its message`);
    await until(() => current()?.panel === 'inline', 'widget mounted inside its message');
    await checkBounds();
    assert.ok(
      await evalBool(
        shellContents,
        '!document.querySelector(".chat-scroll").hidden && !document.querySelector(".send-chat").disabled && !document.querySelector(".answer-by")',
      ),
    );
    const widget = `document.querySelector('[data-just-chat-result] iframe').contentDocument.querySelector('#gesture')`;
    await until(
      () =>
        evalBool(
          contents,
          `(() => {
            const frame = document.querySelector('[data-just-chat-result] iframe');
            const button = frame?.contentDocument.querySelector('#gesture');
            if (!button) return false;
            const box = frame.getBoundingClientRect(), rect = button.getBoundingClientRect();
            const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
            if (document.elementFromPoint(box.x + frame.clientLeft + x, box.y + frame.clientTop + y) !== frame
              || frame.contentDocument.elementFromPoint(x, y) !== button) return false;
            button.click();
            return button.textContent === 'Right edge';
          })()`,
        ),
      `${provider} hit-test and activate the inline iframe control`,
    );
    if (provider === CHATGPT_ID) {
      try {
        await writeFile(
          path.join(output, 'gesture-guest.png'),
          (await contents.capturePage()).toPNG(),
        );
      } catch (error: unknown) {
        if (errorMessage(error) !== 'UnknownVizError') throw error;
      }
      await capture('unified-chat.png');
    }
    const currentState = state().current;
    assert.ok(currentState);
    const id = currentState.id;
    await current()?.pending;
    assert.equal((await archive.get(id)).messages[0]?.content, marker);

    step(`${provider}: the keyboard reaches session options`);
    await click('#session-status');
    await until(async () => !(await providerOnscreen()), 'widget under session options');
    await checkOptionsKeyboard(shellContents, until, provider);
    await checkComposerCycle(shellContents, until, `${provider} interactive result`);

    step(`${provider}: History from a chat (Claude only)`);
    if (provider === CLAUDE_ID) {
      const size = win.getSize();
      const originalWidth = size[0] ?? 1320;
      const originalHeight = size[1] ?? 900;
      if (!hiddenCheck) {
        win.focus();
        contents.focus();
      }
      contents.emit(
        'before-input-event',
        {
          preventDefault() {
            return undefined;
          },
        },
        {
          type: 'keyDown',
          key: 'K',
          meta: process.platform === 'darwin',
          control: process.platform !== 'darwin',
        },
      );
      await until(async () => {
        const hv = historyView();
        return Boolean(
          hv?.getVisible() &&
          (await evalBool(hv.webContents, 'document.activeElement.id === "search"')),
        );
      }, 'search shortcut from provider');
      const activeHistoryView = historyView();
      assert.ok(activeHistoryView);
      const hvContents = activeHistoryView.webContents;
      assert.equal(await providerOnscreen(), false);

      await evalVoid(
        hvContents,
        'document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))',
      );
      await until(() => !activeHistoryView.getVisible(), 'history flyout dismissed');

      await click('#history-toggle');
      await until(
        () => evalBool(hvContents, 'document.querySelector("#history").classList.contains("open")'),
        'history flyout reopened',
      );
      const minSize = win.getMinimumSize();
      const minWidth = minSize[0] ?? 980;
      const minHeight = minSize[1] ?? 660;
      win.setSize(minWidth, minHeight);
      await until(
        () => evalBool(shellContents, `window.innerWidth <= ${String(minWidth)}`),
        'minimum shell width',
      );
      assert.equal(await providerOnscreen(), false);
      assert.ok(
        await evalBool(shellContents, 'document.documentElement.scrollWidth <= window.innerWidth'),
      );
      await evalVoid(
        hvContents,
        "const search = document.querySelector('#search'); search.value = 'no fixture matches'; search.dispatchEvent(new Event('input'))",
      );
      await until(
        () =>
          evalBool(
            hvContents,
            'Boolean(document.querySelector(".history-empty")) && !document.querySelector(".history-row")',
          ),
        'the completed search replaces the prior rows with the empty state',
      );
      await evalVoid(
        hvContents,
        "search.value = 'Local-only smoke'; search.dispatchEvent(new Event('input'))",
      );
      await until(
        () => evalBool(hvContents, 'Boolean(document.querySelector(".history-row"))'),
        'search found the saved chat',
      );
      await evalVoid(hvContents, 'document.querySelector(".history-row").click()');
      await until(
        () =>
          evalBool(
            shellContents,
            'Boolean(document.querySelector(".transcript .transcript-text"))',
          ),
        'local transcript',
      );
      assert.equal(await providerOnscreen(), false);
      assert.equal(
        await evalString(shellContents, 'document.querySelector(".transcript-text").textContent'),
        marker,
      );
      await capture('archive.png');
      assert.ok(
        await evalBool(
          shellContents,
          `document.querySelector('.transcript-note').innerText.includes('Continue in new chat')`,
        ),
      );
      await click('[data-action="rename"]');
      await evalVoid(
        shellContents,
        "document.querySelector('#rename-input').value = 'Renamed fixture'; document.querySelector('#rename-form').requestSubmit()",
      );
      await until(
        () =>
          evalBool(
            shellContents,
            'document.querySelector(".transcript-heading h2").textContent === "Renamed fixture"',
          ),
        'renamed transcript heading',
      );
      assert.equal((await archive.get(id)).title, 'Renamed fixture');
      await click('[data-action="return"]');
      await checkBounds();
      assert.equal(
        await readInlineResult(
          contents,
          until,
          'inline widget after returning to the conversation',
          `${widget}.textContent`,
          z.string(),
        ),
        'Right edge',
      );
      assert.equal(current()?.contents, contents);
      win.setSize(originalWidth, originalHeight);
      await until(
        () => evalBool(shellContents, `window.innerWidth === ${String(originalWidth)}`),
        'restored shell width',
      );
      await checkBounds();
      results.push(
        'The inline widget keeps its selection across history, window resizing and return to the conversation.',
      );
    }

    step(`${provider}: Original view shows the unmodified page and blocks downloads`);
    assert.ok(
      await evalBool(
        shellContents,
        `!document.querySelector('#view-toggle').hidden &&
        document.querySelector('[data-action="view-mode"][data-mode="unified"]').getAttribute('aria-pressed') === 'true' &&
        document.querySelector('[data-action="view-mode"][data-mode="original"]').getAttribute('aria-pressed') === 'false'`,
      ),
      `${provider} shows the view toggle in Unified mode`,
    );
    await click('[data-action="view-mode"][data-mode="original"]');
    await until(() => state().current?.panel === 'original', `${provider} opens original view`);
    await checkBounds();
    assert.ok(
      await evalBool(
        shellContents,
        `document.querySelector('[data-action="view-mode"][data-mode="unified"]').getAttribute('aria-pressed') === 'false' &&
        document.querySelector('[data-action="view-mode"][data-mode="original"]').getAttribute('aria-pressed') === 'true' &&
        document.querySelector('.live-panel > header').hidden &&
        document.querySelector('.chat-thread').hidden &&
        document.querySelector('.chat-bottom').hidden &&
        document.querySelector('#live-region').clientWidth === window.innerWidth &&
        document.documentElement.scrollWidth <= window.innerWidth`,
      ),
      `${provider} Original view renders the full provider webpage without a duplicate panel header`,
    );
    assert.equal(
      current()?.resultStyle,
      null,
      `${provider} removes injected inline CSS in Original view`,
    );
    assert.ok(
      await evalBool(
        contents,
        '!document.querySelector("[data-just-chat-result]") && Boolean(document.querySelector("header, bard-sidenav, main"))',
      ),
      `${provider} shows the unmodified provider webpage in Original view`,
    );
    if (provider === CHATGPT_ID) await capture('original-view.png');
    await checkBlockedDownload(provider, contents, shellContents, until);
    step(`${provider}: Original view survives Settings (Claude only)`);
    if (provider === CLAUDE_ID) {
      // Switching to another screen and returning preserves Original view while parking the guest.
      await click('[data-action="privacy"]');
      await until(
        async () =>
          state().screen === 'privacy' &&
          !(await providerOnscreen()) &&
          (await evalBool(shellContents, 'document.querySelector("#view-toggle").hidden')),
        'Original view parks guest and hides view toggle on Settings',
      );
      await click('[data-action="return"]');
      await until(
        () => state().screen === 'provider' && state().current?.panel === 'original',
        'Return to chat restores Original view',
      );
      await checkBounds();
    }
    step(`${provider}: details over Original view, then back to Unified`);
    await click('#session-status');
    await checkBounds();
    assert.ok(
      await evalBool(
        shellContents,
        `(() => {
      const details = document.querySelector('#chat-options');
      const guest = document.querySelector('webview[data-mounted="original"]');
      return details.checkVisibility() && guest.getBoundingClientRect().top >= details.getBoundingClientRect().bottom;
    })()`,
      ),
      `${provider} stays visible below session details`,
    );
    results.push(`${provider} stayed visible below session details in Original view.`);
    await click('#session-status');
    await checkBounds();
    await click('[data-action="view-mode"][data-mode="unified"]');
    await until(() => current()?.panel === 'inline', `${provider} returns to Unified view`);
    await checkBounds();
    assert.ok(
      await evalBool(
        shellContents,
        `document.querySelector('[data-action="view-mode"][data-mode="unified"]').getAttribute('aria-pressed') === 'true' &&
        document.querySelector('[data-action="view-mode"][data-mode="original"]').getAttribute('aria-pressed') === 'false' &&
        !document.querySelector('.chat-thread').hidden &&
        !document.querySelector('.chat-bottom').hidden &&
        document.querySelector('#chat-draft').value === 'Next draft'`,
      ),
      `${provider} restores Unified view, composer draft, and inline widget`,
    );

    step(`${provider}: files, diagrams, composer controls and limits`);
    await checkFileAndDiagram(provider, contents, shellContents, until, current, capture, dispatch);
    step(`${provider}: losing private mode locks sending and keeps the draft`);
    if (provider === GEMINI_ID) {
      // Removing Temporary Chat and immediately issuing StreamGenerate in the same tick must be blocked live.
      const raced = await evalString(
        contents,
        `(async () => {
          const label = document.querySelector('#private-label');
          label.remove();
          try {
            await fetch('https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate', {
              method: 'POST',
              headers: { 'content-type': 'application/x-www-form-urlencoded' },
              body: 'f.req=' + encodeURIComponent(JSON.stringify([null, JSON.stringify([['raced prompt']])])),
            });
            return 'allowed';
          } catch {
            return 'blocked';
          }
        })()`,
      );
      assert.equal(
        raced,
        'blocked',
        'Gemini blocks StreamGenerate immediately after mode-off without a stale window',
      );
    } else {
      await evalVoid(contents, 'document.querySelector("#private-label").remove()');
    }
    await until(() => !state().current?.verified, `${provider} re-lock`);
    await evalVoid(
      shellContents,
      "(() => { const draft = document.querySelector('#chat-draft'); draft.value = 'Keep my draft'; draft.dispatchEvent(new Event('input')); })()",
    );
    assert.ok(await evalBool(shellContents, 'document.querySelector(".send-chat").disabled'));
    await click('#recover-chat');
    await checkBounds();
    assert.ok(
      await evalBool(
        shellContents,
        "document.querySelector('#live-region').clientWidth > innerWidth * 0.9 && document.querySelector('.chat-bottom').hidden",
      ),
      'provider setup uses the available window',
    );
    await click('#close-panel');
    await until(async () => !(await providerOnscreen()), 'private recovery view closed');
    assert.equal(
      await evalString(shellContents, 'document.querySelector("#chat-draft").value'),
      'Keep my draft',
    );
    const prevented = await evalBool(
      contents,
      "(() => { const event = new MouseEvent('click', { bubbles: true, cancelable: true }); document.querySelector('[aria-label=\"Send message\"]').dispatchEvent(event); return event.defaultPrevented; })()",
    );
    assert.equal(prevented, true);

    step(`${provider}: a pasted sign-in link (Claude only)`);
    if (provider === CLAUDE_ID) {
      await until(
        () => evalBool(shellContents, '!document.querySelector("[data-action=paste-link]").hidden'),
        'Claude sign-in action',
      );
      await evalVoid(shellContents, 'document.querySelector("[data-action=paste-link]").click()');
      const submitLink = (url: string): Promise<void> =>
        evalVoid(
          shellContents,
          `document.querySelector("#claude-link").value = ${JSON.stringify(url)}; document.querySelector("#claude-sign-in").requestSubmit()`,
        );
      await until(
        async () => !(await providerOnscreen()),
        'provider view is below the email-link dialog',
      );
      assert.ok(
        await evalBool(
          shellContents,
          'document.querySelector("#claude-link-dialog").matches(":modal")',
        ),
      );
      await capture('claude-email-link.png');
      const previousURL = contents.getURL();
      await submitLink('https://example.org/magic-link#fixture');
      await until(
        () =>
          evalBool(
            shellContents,
            'Boolean(document.querySelector("#claude-link-error").textContent)',
          ),
        'inline sign-in error',
      );
      assert.equal(contents.getURL(), previousURL);
      const link = 'https://claude.ai/magic-link?client=fixture#token%2Bfixture';
      await submitLink(link);
      await until(
        () => contents.getURL() === link && Boolean(state().current?.verified),
        'Claude email link in the original view',
      );
      await until(
        () =>
          evalBool(
            shellContents,
            '!document.querySelector("#claude-link-dialog").open && !document.querySelector("#claude-link").value',
          ),
        'sign-in field cleared',
      );
      assert.equal(state().current?.id, id);
      results.push(
        'Claude sign-in field rejects unrelated links and opens a fixture email link in the original session.',
      );
    }

    step(`${provider}: a saved chat resumes in a fresh session`);
    await dispatch('resume', { id });
    await until(() => Boolean(state().current?.verified), `${provider} fresh private session`);
    const resumedSession = current();
    assert.ok(resumedSession);
    // A background request while opening the chat must not appear as a failed send.
    await evalVoid(resumedSession.contents, 'hideIndicators()');
    await until(
      () => !resumedSession.verified,
      `${provider} temporarily loses the private indicator`,
    );
    const blockedRequest = `fetch('/messages', { method: 'POST' }).then(() => false, () => true)`;
    assert.ok(await evalBool(resumedSession.contents, blockedRequest));
    assert.equal(state().notice, '');
    assert.equal(state().current?.deliveryIssue, '');
    await evalVoid(resumedSession.contents, 'window.restoreIndicators()');
    await until(
      () => resumedSession.verified && resumedSession.composerReady && !resumedSession.loading,
      `${provider} can choose saved messages after verification`,
    );
    step(`${provider}: continuing with saved context`);
    await evalVoid(
      resumedSession.contents,
      `(() => {
        window.legacyTurns = true;
        window.holdSend = true;
        window.fixtureReply = 'Continuing with the saved context.';
        const picker = document.createElement('select');
        picker.dataset.testid = 'model-selector';
        picker.add(new Option(${JSON.stringify(initialModel)}));
        picker.add(new Option(${JSON.stringify(changedModel)}));
        document.body.append(picker);
      })()`,
    );
    await until(
      () =>
        evalBool(
          shellContents,
          `${model}?.textContent === ${JSON.stringify(initialModel)} && !${model}.disabled &&
           document.querySelector('#context-count')?.options.length === 3 &&
           document.querySelector('#shell-notice').hidden &&
           document.querySelector('#chat-status').textContent === ''`,
        ),
      `${provider} shows the saved messages without a warning after verification`,
    );
    await evalVoid(shellContents, `window.focusedModel = ${model}; window.focusedModel.click()`);
    const otherModel = "document.querySelector('.composer-option[aria-checked=false]')";
    await until(
      () => evalBool(shellContents, `${otherModel}?.checkVisibility()`),
      `${provider} offers model choices alongside the saved messages`,
    );
    await evalVoid(
      shellContents,
      `(() => {
      ${otherModel}.click();
      const choice = document.querySelector('#context-count');
      choice.focus();
      choice.value = '2';
      choice.dispatchEvent(new Event('change'));
    })()`,
    );
    await until(
      () =>
        evalBool(
          shellContents,
          `${model}.textContent === ${JSON.stringify(changedModel)} && !${model}.disabled`,
        ),
      `${provider} applies the model while choosing saved messages`,
    );
    assert.ok(
      await evalBool(
        shellContents,
        `${sameModel} && document.activeElement === document.querySelector('#context-count') &&
         document.querySelector('.composer-menu').hidden &&
         document.querySelector('.saved-context pre').textContent.includes(${JSON.stringify(marker)})`,
      ),
      `${provider} leaves focus and the preview in the context picker`,
    );
    // The provider can signal activity before the first live question appears.
    await evalVoid(
      resumedSession.contents,
      `document.body.insertAdjacentHTML('beforeend', '<button id="early-stop" aria-label="Stop generating"></button>')`,
    );
    await until(
      () =>
        resumedSession.generating &&
        evalBool(shellContents, `${model}.getAttribute('aria-disabled') === 'true'`),
      `${provider} locks the model before a new question appears`,
    );
    assert.ok(
      await evalBool(
        shellContents,
        `${sameModel} && document.activeElement === document.querySelector('#context-count') &&
         document.querySelectorAll('.saved-copy .chat-turn').length === 2 &&
         !document.querySelector('.reply-activity')`,
      ),
      `${provider} keeps activity out of the saved turns without moving focus`,
    );
    await evalVoid(resumedSession.contents, "document.querySelector('#early-stop').remove()");
    await until(
      () =>
        !resumedSession.generating &&
        evalBool(shellContents, `!${model}.hasAttribute('aria-disabled') && !${model}.disabled`),
      `${provider} unlocks the existing model button before sending`,
    );
    assert.deepEqual(shellErrors, []);
    await sendText('Continue, please.');
    await until(
      () =>
        resumedSession.sending &&
        evalBool(resumedSession.contents, "typeof window.resumeSend === 'function'"),
      `${provider} submits the question with the selected context`,
    );
    assert.equal(
      resumedSession.controls.find(control => control.kind === 'model')?.label,
      changedModel,
      `${provider} keeps the selected model when Send reports only private mode`,
    );
    await evalVoid(shellContents, `${model}.click()`);
    assert.ok(
      await evalBool(
        shellContents,
        `${draftFocused} && ${model}.getAttribute('aria-disabled') === 'true' &&
         document.querySelector('#context-count').disabled && document.querySelector('.composer-menu').hidden`,
      ),
      `${provider} locks both controls during submission and leaves focus in the draft`,
    );
    await assert.rejects(
      dispatch('control-options', { id, kind: 'model' }),
      /Controls aren’t available/,
    );
    await assert.rejects(
      dispatch('control-select', { id, kind: 'model', label: initialModel }),
      /Controls aren’t available/,
    );
    await evalVoid(resumedSession.contents, 'window.resumeSend()');
    await until(() => state().current?.count === 4, `${provider} resumed archive merge`);
    await until(
      () =>
        evalBool(
          shellContents,
          "document.querySelector('#reply-state').textContent === 'Reply complete'",
        ),
      `${provider} finishes the resumed reply`,
    );
    assert.deepEqual(shellErrors, []);
    assert.deepEqual(
      await evalUnknown(
        shellContents,
        `({
        sameButton: ${sameModel},
        focused: document.activeElement.id,
        contextHidden: document.querySelector('.saved-context').hidden,
        disabled: ${model}?.disabled,
        ariaDisabled: ${model}?.getAttribute('aria-disabled'),
        label: ${model}?.textContent
      })`,
      ),
      {
        sameButton: true,
        focused: 'chat-draft',
        contextHidden: true,
        disabled: false,
        ariaDisabled: null,
        label: changedModel,
      },
      `${provider} restores the same model button without moving focus after the resumed reply`,
    );
    await evalVoid(shellContents, 'delete window.focusedModel');
    assert.equal(resumedSession.delivery, null);
    assert.equal(state().current?.deliveryIssue, '');
    assert.equal(state().current?.missingMessage, '');
    await current()?.pending;
    const continued = (await archive.get(id)).messages[2];
    assert.deepEqual(continued, {
      role: 'user',
      content: 'Continue, please.',
      includedMessages: 2,
    });
    step(`${provider}: a new provider address starts a new record`);
    // Starting another native conversation must create a different local record,
    // even when the provider pushes the new route before unmounting the old DOM.
    if (provider !== MISTRAL_ID) {
      await evalVoid(
        resumedSession.contents,
        "history.pushState({}, '', '/chat/11111111-1111-4111-8111-111111111111')",
      );
      await until(
        () => current()?.nativeKey === '11111111-1111-4111-8111-111111111111',
        `${provider} promotes native route key`,
      );
    } else {
      assert.equal(current()?.nativeKey, 'temporary');
    }
    const secondRoute =
      provider === MISTRAL_ID ? '/work' : '/chat/44444444-4444-4444-8444-444444444444';
    const expectedSecondKey =
      provider === MISTRAL_ID ? 'other:/work' : '44444444-4444-4444-8444-444444444444';
    await evalVoid(
      resumedSession.contents,
      `history.pushState({}, '', ${JSON.stringify(secondRoute)})`,
    );
    await until(
      () => state().current?.id !== id && current()?.nativeKey === expectedSecondKey,
      `${provider} native new-chat boundary (A -> B)`,
    );
    const idAfterFirstRouteSwitch = state().current?.id;
    assert.ok(idAfterFirstRouteSwitch && idAfterFirstRouteSwitch !== id);
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(state().current?.count, 0, `${provider} delayed DOM unmount leaked old messages`);
    // Even if the provider navigates A -> empty B -> C (including Mistral /work/temporary-chat
    // -> /work -> /work/temporary-chat) and remounts A's outgoing transcript under C,
    // main and preload must keep ignoring it.
    await evalVoid(
      resumedSession.contents,
      `(() => {
        const root = document.querySelector('#messages');
        window.__staleCopies = [...root.children].map(child => child.cloneNode(true));
        root.replaceChildren();
      })()`,
    );
    await new Promise(resolve => setTimeout(resolve, 200));
    const thirdRoute =
      provider === MISTRAL_ID
        ? '/work/temporary-chat'
        : '/chat/55555555-5555-4555-8555-555555555555';
    const expectedThirdKey =
      provider === MISTRAL_ID ? 'temporary' : '55555555-5555-4555-8555-555555555555';
    await evalVoid(
      resumedSession.contents,
      `(() => {
        history.pushState({}, '', ${JSON.stringify(thirdRoute)});
        const root = document.querySelector('#messages');
        const firstCopy = (window.__staleCopies || [])[0];
        if (firstCopy) root.replaceChildren(firstCopy.cloneNode(true));
      })()`,
    );
    await until(
      () =>
        state().current?.id !== idAfterFirstRouteSwitch &&
        current()?.nativeKey === expectedThirdKey,
      `${provider} consecutive route transition (empty B -> C)`,
    );
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(
      state().current?.count,
      0,
      `${provider} partial remounted outgoing prompt leaked into new chat`,
    );
    await evalVoid(
      resumedSession.contents,
      `(() => {
        const root = document.querySelector('#messages');
        const replyCopy = (window.__staleCopies || [])[1];
        if (replyCopy) {
          const extended = replyCopy.cloneNode(true);
          extended.textContent = (extended.textContent || '') + ' Final sentence.';
          root.append(extended);
        }
      })()`,
    );
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(
      state().current?.count,
      0,
      `${provider} quarantined remount leaked after reply gained text`,
    );
    await evalVoid(
      resumedSession.contents,
      `(() => {
        const root = document.querySelector('#messages');
        root.replaceChildren(...(window.__staleCopies || []));
        delete window.__staleCopies;
      })()`,
    );
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(
      state().current?.count,
      0,
      `${provider} remounted outgoing transcript leaked into new chat`,
    );
    await evalVoid(
      resumedSession.contents,
      `(() => {
        const root = document.querySelector('#messages');
        root.replaceChildren();
        const node = document.createElement('div');
        node.setAttribute('data-message-author-role', 'user');
        node.textContent = 'Fresh native conversation';
        root.append(node);
      })()`,
    );
    await until(
      () =>
        state().current?.count === 1 &&
        state().current?.messages[0]?.content === 'Fresh native conversation',
      `${provider} captures fresh native chat after delayed DOM replacement`,
    );
    assert.equal((await archive.get(id)).messages.length, 4);
    step(`${provider}: address tracking and full navigation`);
    if (provider !== MISTRAL_ID) {
      const secondId = state().current?.id;
      const prefix = provider === GEMINI_ID ? '/app/' : '/chat/';
      await evalVoid(
        resumedSession.contents,
        `history.pushState({}, '', '${prefix}22222222-2222-4222-8222-222222222222')`,
      );
      await until(
        () => current()?.nativeKey === '22222222-2222-4222-8222-222222222222',
        `${provider} tracks native conversation key`,
      );
      await evalVoid(
        resumedSession.contents,
        `location.assign('${prefix}33333333-3333-4333-8333-333333333333')`,
      );
      await until(
        () =>
          state().current?.id !== secondId &&
          current()?.nativeKey === '33333333-3333-4333-8333-333333333333' &&
          Boolean(state().current?.verified),
        `${provider} full-page conversation navigation creates a new local record`,
      );
      if (provider === CHATGPT_ID) {
        step('ChatGPT: numbered turns are captured and replaced on an address change');
        const thirdId = state().current?.id;
        assert.ok(thirdId);
        await evalVoid(
          resumedSession.contents,
          `(() => {
            const root = document.querySelector('#messages');
            root.innerHTML = '<article data-testid="conversation-turn-1"><div data-message-author-role="user">Turn A1</div></article><article data-testid="conversation-turn-2"><div data-message-author-role="assistant"><div class="markdown"><p>Turn A2</p></div></div></article>';
          })()`,
        );
        await until(
          () => state().current?.count === 2 && state().current?.messages[1]?.content === 'Turn A2',
          'ChatGPT captures positional turns before route switch',
        );
        await evalVoid(
          resumedSession.contents,
          `(() => {
            history.pushState({}, '', '/c/44444444-4444-4444-8444-444444444444');
            const root = document.querySelector('#messages');
            root.innerHTML = '<article data-testid="conversation-turn-1"><div data-message-author-role="user">Turn B1</div></article><article data-testid="conversation-turn-2"><div data-message-author-role="assistant"><div class="markdown"><p>Turn B2</p></div></div></article>';
          })()`,
        );
        await until(
          () =>
            state().current?.id !== thirdId &&
            state().current?.count === 2 &&
            state().current?.messages[0]?.content === 'Turn B1' &&
            state().current?.messages[1]?.content === 'Turn B2',
          'ChatGPT captures replaced positional turns on native route switch',
        );
        step('ChatGPT: returning to a chat restores its record');
        const fourthId = state().current?.id;
        assert.ok(fourthId);
        await current()?.pending;
        // Returning to chat A through /new (A -> /new -> A) must restore A's local record ID
        // instead of promoting the blank /new conversation into a duplicate History entry, and
        // preload must retain A's saved proof across saving B so flushing unchanged unverified A
        // succeeds without unverified-dirty.
        await evalVoid(
          resumedSession.contents,
          `(() => {
            history.pushState({}, '', '/');
            document.querySelector('#messages').replaceChildren();
          })()`,
        );
        await until(
          () => current()?.nativeKey === 'new' && state().current?.id !== fourthId,
          'ChatGPT navigates to /new before returning to saved route A',
        );
        await evalVoid(
          resumedSession.contents,
          `(() => {
            history.pushState({}, '', '/chat/33333333-3333-4333-8333-333333333333');
            const root = document.querySelector('#messages');
            root.innerHTML = '<article data-testid="conversation-turn-1"><div data-message-author-role="user">Turn A1</div></article><article data-testid="conversation-turn-2"><div data-message-author-role="assistant"><div class="markdown"><p>Turn A2</p></div></div></article>';
          })()`,
        );
        await until(
          () => state().current?.id === thirdId && state().current?.count === 2,
          'returning through /new restores original route A archive ID',
        );
        await evalVoid(
          resumedSession.contents,
          'document.querySelector("#private-label")?.remove()',
        );
        await until(
          () => !state().current?.verified,
          'ChatGPT loses private verification on restored A',
        );
        await dispatch('check');
        await new Promise(resolve => setTimeout(resolve, 200));
        assert.equal(state().current?.verified, false);
        await dispatch('new', { provider: CHATGPT_ID });
        await until(
          () => Boolean(state().current?.verified && state().current?.count === 0),
          'switch succeeds on unchanged unverified route A after saving B and returning through /new',
        );
        step('ChatGPT: a collapsed echo of the same text in another chat');
        // End-to-end Finding 2 check: on route A capture "Please summarize." + outgoing reply,
        // switch to B, send a multiline draft ending in "Please summarize.", render B's collapsed
        // echo (clearing main's pending delivery), then render B's distinct reply and verify main
        // archives both turns cleanly.
        const collapsedSession = current();
        assert.ok(collapsedSession);
        await evalVoid(
          collapsedSession.contents,
          `(() => {
            history.pushState({}, '', '/c/55555555-5555-4555-8555-555555555555');
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="ca1">Please summarize.</div><div data-message-author-role="assistant" data-message-id="ca2">Sure, here is A summary.</div>';
          })()`,
        );
        await until(
          () =>
            current()?.nativeKey === '55555555-5555-4555-8555-555555555555' &&
            state().current?.count === 2,
          'captures outgoing chat A before collapsed-echo transition',
        );
        const collapsedAId = state().current?.id;
        assert.ok(collapsedAId);
        await current()?.pending;
        await evalVoid(
          collapsedSession.contents,
          `(() => {
            history.pushState({}, '', '/c/66666666-6666-4666-8666-666666666666');
            document.querySelector('#messages').replaceChildren();
          })()`,
        );
        await until(
          () =>
            current()?.nativeKey === '66666666-6666-4666-8666-666666666666' &&
            state().current?.count === 0,
          'switches to empty chat B for collapsed-echo send',
        );
        const collapsedBId = state().current?.id;
        assert.ok(collapsedBId);
        await evalVoid(collapsedSession.contents, 'window.fixtureDelay = 60000');
        await dispatch('send', {
          id: collapsedBId,
          text: 'Multiline intro for B.\n\nPlease summarize.',
        });
        await evalVoid(
          collapsedSession.contents,
          `(() => {
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="cb1">Please summarize.</div>';
          })()`,
        );
        await until(
          () =>
            state().current?.id === collapsedBId &&
            state().current?.count === 1 &&
            !state().current?.sending &&
            state().current?.messages[0]?.content === 'Multiline intro for B.\n\nPlease summarize.',
          'main acknowledges collapsed echo on B and restores multiline draft',
        );
        await evalVoid(
          collapsedSession.contents,
          `(() => {
            const root = document.querySelector('#messages');
            const reply = document.createElement('div');
            reply.setAttribute('data-message-author-role', 'assistant');
            reply.setAttribute('data-message-id', 'cb2');
            reply.textContent = 'Distinct reply for chat B.';
            root.append(reply);
          })()`,
        );
        await until(
          () =>
            state().current?.id === collapsedBId &&
            state().current?.count === 2 &&
            state().current?.messages[1]?.content === 'Distinct reply for chat B.',
          'main accepts B reply after acknowledging collapsed prompt echo',
        );
        await evalVoid(collapsedSession.contents, 'window.fixtureDelay = 50');
        step('ChatGPT: renaming while a save is in progress');
        // Rename cached inactive route A while simultaneously returning to A and saving new
        // messages: the archive must retain both the new title and all 4 messages.
        const renameCachedA = dispatch('rename', {
          id: collapsedAId,
          title: 'Renamed cached route A',
        });
        await evalVoid(
          collapsedSession.contents,
          `(() => {
            history.pushState({}, '', '/c/55555555-5555-4555-8555-555555555555');
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="ca1">Please summarize.</div><div data-message-author-role="assistant" data-message-id="ca2">Sure, here is A summary.</div><div data-message-author-role="user" data-message-id="ca3">Follow-up on cached A</div><div data-message-author-role="assistant" data-message-id="ca4">New cached route A reply</div>';
          })()`,
        );
        await renameCachedA;
        await until(
          () => state().current?.id === collapsedAId && state().current?.count === 4,
          'cached route A captures new turns alongside concurrent rename',
        );
        await current()?.pending;
        const renamedCachedA = await archive.get(collapsedAId);
        assert.equal(renamedCachedA.title, 'Renamed cached route A');
        assert.equal(renamedCachedA.messages.length, 4);
        assert.equal(renamedCachedA.messages[3]?.content, 'New cached route A reply');

        step('ChatGPT: a hidden tail updates when prompt text overlaps');
        // Returning to cached route A with a virtualized tail viewport showing ONLY the latest
        // exchange [ca3, ca4-updated] where ca3's text also appeared on an outgoing route must
        // recognize ca3/ca4 ownership at their saved positions and persist the updated reply.
        await evalVoid(
          collapsedSession.contents,
          `(() => {
            history.pushState({}, '', '/c/77777777-7777-4777-8777-777777777777');
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="cc1">Distinct prompt C1</div><div data-message-author-role="assistant" data-message-id="cc2">Distinct reply C1</div><div data-message-author-role="user" data-message-id="cc3">Follow-up on cached A</div><div data-message-author-role="assistant" data-message-id="cc4">Reply on route C</div>';
          })()`,
        );
        await until(
          () =>
            current()?.nativeKey === '77777777-7777-4777-8777-777777777777' &&
            state().current?.count === 4,
          'captures outgoing route C with shared prompt text',
        );
        await evalVoid(
          collapsedSession.contents,
          `(() => {
            history.pushState({}, '', '/c/55555555-5555-4555-8555-555555555555');
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="ca3">Follow-up on cached A</div><div data-message-author-role="assistant" data-message-id="ca4">Updated virtualized reply on A</div>';
          })()`,
        );
        await until(
          () =>
            state().current?.id === collapsedAId &&
            state().current?.count === 4 &&
            state().current?.messages[3]?.content === 'Updated virtualized reply on A',
          'restored cached route A updates virtualized tail reply when prompt overlaps outgoing route',
        );
        await current()?.pending;
        assert.equal(
          (await archive.get(collapsedAId)).messages[3]?.content,
          'Updated virtualized reply on A',
        );
        step('ChatGPT: an ordinary history address does not block read, reload or switch');
        // Round 21 Finding 1: opening an ordinary (unverified) ChatGPT history route after
        // saving a private exchange at / must not block local History reads, reload, or switching.
        await dispatch('new', { provider: CHATGPT_ID });
        await until(
          () => Boolean(state().current?.verified && state().current?.count === 0),
          'opens fresh ChatGPT Temporary Chat at / before ordinary history check',
        );
        const tempSession = current();
        assert.ok(tempSession);
        const tempId = state().current?.id;
        assert.ok(tempId);
        await evalVoid(
          tempSession.contents,
          `(() => {
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="tmp-u1">Private temporary prompt</div><div data-message-author-role="assistant" data-message-id="tmp-a1">Private temporary reply</div>';
          })()`,
        );
        await until(
          () =>
            state().current?.id === tempId &&
            state().current?.count === 2 &&
            state().current?.messages[1]?.content === 'Private temporary reply',
          'saves ChatGPT Temporary Chat exchange at /',
        );
        await current()?.pending;
        await evalVoid(
          tempSession.contents,
          `(() => {
            history.pushState({}, '', '/c/88888888-8888-4888-8888-888888888888');
            document.querySelector('#private-label')?.remove();
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="ord-u1">Ordinary history prompt</div><div data-message-author-role="assistant" data-message-id="ord-a1">Ordinary history reply</div>';
          })()`,
        );
        await until(
          () => !state().current?.verified,
          'ordinary ChatGPT history route is unverified',
        );
        const readSaved = await dispatch('read', { id: tempId });
        assert.equal(readSaved.messages[1]?.content, 'Private temporary reply');
        await dispatch('reload');
        await until(() => !current()?.loading, 'reload succeeds on ordinary ChatGPT history route');
        await dispatch('new', { provider: CHATGPT_ID });
        await until(
          () => Boolean(state().current?.verified && state().current?.count === 0),
          'switching succeeds from ordinary ChatGPT history route',
        );
        step('ChatGPT: a sign-in redirect after saving');
        // Round 21 Finding 2: redirecting from a saved ChatGPT Temporary Chat at / to
        // auth.openai.com must drain queued saves and allow local reads and switching without timeout.
        const authRedirectSession = current();
        assert.ok(authRedirectSession);
        const authSavedId = state().current?.id;
        assert.ok(authSavedId);
        await evalVoid(
          authRedirectSession.contents,
          `(() => {
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="auth-u1">Before sign-in redirect</div><div data-message-author-role="assistant" data-message-id="auth-a1">Saved before sign-in redirect</div>';
          })()`,
        );
        await until(
          () =>
            state().current?.id === authSavedId &&
            state().current?.count === 2 &&
            state().current?.messages[1]?.content === 'Saved before sign-in redirect',
          'saves ChatGPT Temporary Chat before sign-in redirect',
        );
        await current()?.pending;
        await evalVoid(
          authRedirectSession.contents,
          "location.assign('https://auth.openai.com/u/login')",
        );
        await until(
          () => current()?.contents.getURL().startsWith('https://auth.openai.com/') === true,
          'navigates to auth.openai.com sign-in page',
        );
        const readAfterRedirect = await dispatch('read', { id: authSavedId });
        assert.equal(readAfterRedirect.messages[1]?.content, 'Saved before sign-in redirect');
        await dispatch('new', { provider: CHATGPT_ID });
        await until(
          () => Boolean(state().current?.verified && state().current?.count === 0),
          'switching succeeds from auth.openai.com redirect without snapshot timeout',
        );
        step('ChatGPT: a sign-in redirect before the echo keeps the prompt');
        // Round 22 Finding 2: a sign-in redirect before echo must preserve the submitted prompt
        // as recoverable missing text through sign-in and back to the provider.
        const authPendingSession = current();
        assert.ok(authPendingSession);
        await evalVoid(authPendingSession.contents, 'window.fixtureDelay = 14000');
        await dispatch('send', {
          id: authPendingSession.record.id,
          text: 'Recoverable prompt across sign-in',
        });
        await evalVoid(
          authPendingSession.contents,
          "location.assign('https://auth.openai.com/u/login')",
        );
        await until(
          () =>
            current()?.contents.getURL().startsWith('https://auth.openai.com/') === true &&
            state().current?.missingMessage === 'Recoverable prompt across sign-in',
          'sign-in redirect preserves unacknowledged prompt as missingMessage',
        );
        await evalVoid(
          authPendingSession.contents,
          "location.assign('https://chatgpt.com/?temporary-chat=true')",
        );
        await until(
          () =>
            Boolean(state().current?.verified) &&
            state().current?.missingMessage === 'Recoverable prompt across sign-in',
          'returning from sign-in keeps recoverable prompt available',
        );
        step('Claude: a promoted address without the private label refuses to save');
        // Round 22 Finding 1: promoting /new -> /chat/<id> while a partial reply finishes and
        // private verification disappears must block premature truncation until re-verified.
        await dispatch('new', { provider: CLAUDE_ID });
        await until(
          () => Boolean(state().current?.verified && state().current?.count === 0),
          'opens fresh Claude Incognito at /new for promotion truncation check',
        );
        const promoSession = current();
        assert.ok(promoSession);
        const promoId = state().current?.id;
        assert.ok(promoId);
        await evalVoid(
          promoSession.contents,
          `(() => {
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="p-u1">Explain promotion</div><div data-message-author-role="assistant" data-message-id="p-a1">First half of reply</div>';
          })()`,
        );
        await until(
          () =>
            state().current?.id === promoId &&
            state().current?.count === 2 &&
            state().current?.messages[1]?.content === 'First half of reply',
          'saves partial reply on Claude /new',
        );
        await current()?.pending;
        await evalVoid(
          promoSession.contents,
          `(() => {
            history.pushState({}, '', '/chat/99999999-9999-4999-8999-999999999999');
            document.querySelector('#private-label')?.remove();
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="p-u1">Explain promotion</div><div data-message-author-role="assistant" data-message-id="p-a1">First half of reply and second half</div>';
          })()`,
        );
        await until(
          () => !state().current?.verified,
          'Claude loses private indicator when promoted to permanent URL',
        );
        await assert.rejects(
          () => dispatch('read', { id: promoId }),
          /Just Chat couldn’t confirm private mode to save the latest messages\./,
          'refuses to flush truncated reply when promoted route drops private verification',
        );
        step('Claude: History stays usable while the open chat is unsaved');
        // Round 34 MAJOR 2 & Round 35 MINOR 5: an unrelated saved conversation in History must
        // remain readable, renamable, and exportable even when the active live conversation is
        // unverified-dirty or has a held pending write.
        const unrelatedSaved = state().records.find(r => r.id !== promoId);
        assert.ok(unrelatedSaved, 'expected an earlier saved conversation for History check');
        const readUnrelated = await dispatch('read', { id: unrelatedSaved.id });
        assert.equal(readUnrelated.id, unrelatedSaved.id);
        const renamedUnrelatedTitle = 'History rename during unverified chat';
        await dispatch('rename', { id: unrelatedSaved.id, title: renamedUnrelatedTitle });
        assert.equal(
          state().records.find(r => r.id === unrelatedSaved.id)?.title,
          renamedUnrelatedTitle,
          'renaming an unrelated saved conversation succeeds while active chat is unverified-dirty',
        );
        const exportTempPath = path.join(
          os.tmpdir(),
          `just-chat-smoke-export-${String(Date.now())}.md`,
        );
        const originalShowSaveDialog = dialog.showSaveDialog.bind(dialog);
        dialog.showSaveDialog = (): Promise<SaveDialogReturnValue> =>
          Promise.resolve({ canceled: false, filePath: exportTempPath });
        try {
          await dispatch('export', { id: unrelatedSaved.id });
          const exportedMarkdown = await readFile(exportTempPath, 'utf8');
          assert.ok(
            exportedMarkdown.includes(`# ${renamedUnrelatedTitle}`),
            'exported Markdown includes the selected saved record title',
          );
          const firstUnrelatedMessage = readUnrelated.messages[0]?.content ?? '';
          assert.ok(
            firstUnrelatedMessage.length > 0 && exportedMarkdown.includes(firstUnrelatedMessage),
            'exported Markdown contains the selected saved record content',
          );
        } finally {
          dialog.showSaveDialog = originalShowSaveDialog;
          await rm(exportTempPath, { force: true });
        }
        step('Claude: a held write does not block the open chat');
        // Round 35 MAJOR 3 & Round 36 MAJOR 3 / MINOR 1: held pending writes on an unrelated
        // record must never block History read/rename/retry, and each check is deadline-bounded so
        // cleanup always runs in finally.
        const withDeadline = async <T>(
          promise: Promise<T>,
          ms: number,
          label: string,
        ): Promise<T> => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            return await Promise.race([
              promise,
              new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => {
                  reject(new Error(`Timed out after ${String(ms)}ms: ${label}`));
                }, ms);
              }),
            ]);
          } finally {
            clearTimeout(timer);
          }
        };
        let releaseLiveWriteGate: (() => void) | undefined;
        const liveWriteGate = new Promise<void>(resolve => {
          releaseLiveWriteGate = resolve;
        });
        promoSession.pendingByRecord.set(promoId, liveWriteGate);
        promoSession.pending = promoSession.pending.then(() => liveWriteGate);
        try {
          const readWhileLiveWriteHeld = await withDeadline(
            dispatch('read', { id: unrelatedSaved.id }),
            2000,
            'read unrelated saved chat while active write held',
          );
          assert.equal(readWhileLiveWriteHeld.id, unrelatedSaved.id);
          await withDeadline(
            dispatch('rename', {
              id: unrelatedSaved.id,
              title: 'History rename while unrelated write held',
            }),
            2000,
            'rename unrelated saved chat while active write held',
          );
          assert.equal(
            state().records.find(r => r.id === unrelatedSaved.id)?.title,
            'History rename while unrelated write held',
            'unrelated History read and rename complete without waiting for held live write',
          );
          // Round 36 MAJOR 3 path B: retrying a failed save on an inactive record must only drain
          // that record, not the held active record.
          const unrelatedRecordForRetry = await archive.get(unrelatedSaved.id);
          promoSession.failedRecords.set(unrelatedSaved.id, {
            revision: promoSession.saveRevision + 1,
            record: unrelatedRecordForRetry,
          });
          const readAfterScopedRetry = await withDeadline(
            dispatch('read', { id: unrelatedSaved.id }),
            2000,
            'scoped failed-save retry on inactive record while active write held',
          );
          assert.equal(readAfterScopedRetry.id, unrelatedSaved.id);
          assert.equal(promoSession.failedRecords.has(unrelatedSaved.id), false);
        } finally {
          promoSession.failedRecords.delete(unrelatedSaved.id);
          promoSession.pendingByRecord.delete(promoId);
          releaseLiveWriteGate?.();
        }
        step('Claude: verifying again saves the full reply');
        await evalVoid(
          promoSession.contents,
          `(() => {
            const badge = document.createElement('span');
            badge.id = 'private-label';
            badge.textContent = 'Incognito chat';
            document.querySelector('header')?.append(badge);
          })()`,
        );
        await until(
          () =>
            Boolean(state().current?.verified) &&
            state().current?.messages[1]?.content === 'First half of reply and second half',
          'captures full promoted reply once private indicator returns',
        );
        const readFullPromo = await dispatch('read', { id: promoId });
        assert.equal(readFullPromo.messages[1]?.content, 'First half of reply and second half');
        step('Claude: a held write on another chat does not block this one');
        // Round 36 MAJOR 3 path A: holding a write on inactive chat A in the same guest must not
        // block active-record History read or rename on chat B.
        await evalVoid(
          promoSession.contents,
          `(() => {
            history.pushState({}, '', '/chat/99999999-9999-4999-8999-888888888888');
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="sb-u1">Chat B prompt</div><div data-message-author-role="assistant" data-message-id="sb-a1">Chat B reply</div>';
          })()`,
        );
        await until(
          () =>
            current()?.nativeKey === '99999999-9999-4999-8999-888888888888' &&
            state().current?.messages[1]?.content === 'Chat B reply',
          'saves Chat B in same guest before scoped active read-flush check',
        );
        await current()?.pending;
        const chatBId = state().current?.id;
        assert.ok(chatBId && chatBId !== promoId);
        let releaseInactiveWriteGate: (() => void) | undefined;
        const inactiveWriteGate = new Promise<void>(resolve => {
          releaseInactiveWriteGate = resolve;
        });
        promoSession.pendingByRecord.set(promoId, inactiveWriteGate);
        promoSession.pending = promoSession.pending.then(() => inactiveWriteGate);
        try {
          const readChatB = await withDeadline(
            dispatch('read', { id: chatBId }),
            2000,
            'active-record read flush on Chat B while inactive Chat A write held',
          );
          assert.equal(readChatB.messages[1]?.content, 'Chat B reply');
          await withDeadline(
            dispatch('rename', { id: chatBId, title: 'Chat B renamed while Chat A write held' }),
            2000,
            'active-record rename on Chat B while inactive Chat A write held',
          );
          assert.equal(
            state().records.find(r => r.id === chatBId)?.title,
            'Chat B renamed while Chat A write held',
          );
        } finally {
          promoSession.pendingByRecord.delete(promoId);
          releaseInactiveWriteGate?.();
        }
        step('Claude and Mistral: an unsent prompt survives the login page');
        // Round 23 Finding 1: same-host sign-in redirects (/login on Claude & Mistral) must also
        // preserve unacknowledged prompts across sign-in and back to the provider.
        for (const [sameHostProvider, loginUrl, returnUrl] of [
          [CLAUDE_ID, 'https://claude.ai/login', 'https://claude.ai/new?incognito'],
          [
            MISTRAL_ID,
            'https://chat.mistral.ai/login',
            'https://chat.mistral.ai/work/temporary-chat',
          ],
        ] as const) {
          await dispatch('new', { provider: sameHostProvider });
          await until(
            () => Boolean(state().current?.verified && state().current?.count === 0),
            `opens ${sameHostProvider} before same-host sign-in prompt preservation check`,
          );
          const sameHostSession = current();
          assert.ok(sameHostSession);
          await evalVoid(sameHostSession.contents, 'window.fixtureDelay = 14000');
          const promptText = `Recoverable ${sameHostProvider} prompt across /login`;
          await dispatch('send', { id: sameHostSession.record.id, text: promptText });
          await evalVoid(sameHostSession.contents, `location.assign(${JSON.stringify(loginUrl)})`);
          await until(
            () =>
              current()?.contents.getURL().startsWith(loginUrl) === true &&
              state().current?.missingMessage === promptText,
            `${sameHostProvider} /login preserves unacknowledged prompt as missingMessage`,
          );
          await evalVoid(sameHostSession.contents, `location.assign(${JSON.stringify(returnUrl)})`);
          await until(
            () =>
              Boolean(state().current?.verified) && state().current?.missingMessage === promptText,
            `returning from ${sameHostProvider} /login keeps recoverable prompt available`,
          );
        }
        step('Claude: an earlier identical turn does not clear recovery');
        // Round 23 Finding 2: repeating an earlier prompt in an existing conversation and
        // redirecting to sign-in before the repeat echoes must keep Edit message visible on return.
        await dispatch('new', { provider: CLAUDE_ID });
        await until(
          () => Boolean(state().current?.verified && state().current?.count === 0),
          'opens Claude before repeat-prompt sign-in recovery check',
        );
        const repeatSession = current();
        assert.ok(repeatSession);
        await evalVoid(
          repeatSession.contents,
          `(() => {
            history.pushState({}, '', '/chat/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="rep-u1">Repeat prompt</div><div data-message-author-role="assistant" data-message-id="rep-a1">First repeat reply</div>';
          })()`,
        );
        await until(
          () =>
            current()?.nativeKey === 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' &&
            state().current?.count === 2,
          'saves initial repeat prompt on persistent Claude route',
        );
        await current()?.pending;
        await evalVoid(repeatSession.contents, 'window.fixtureDelay = 14000');
        await dispatch('send', { id: repeatSession.record.id, text: 'Repeat prompt' });
        await evalVoid(repeatSession.contents, "location.assign('https://claude.ai/login')");
        await until(
          () =>
            current()?.contents.getURL().startsWith('https://claude.ai/login') === true &&
            state().current?.missingMessage === 'Repeat prompt',
          'preserves repeat prompt on /login',
        );
        await evalVoid(
          repeatSession.contents,
          "location.assign('https://claude.ai/chat/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')",
        );
        await until(
          () =>
            Boolean(state().current?.verified) &&
            current()?.nativeKey === 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          'returns to existing Claude route after sign-in',
        );
        await evalVoid(
          repeatSession.contents,
          `(() => {
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="rep-u1">Repeat prompt</div><div data-message-author-role="assistant" data-message-id="rep-a1">First repeat reply</div>';
          })()`,
        );
        await new Promise(resolve => setTimeout(resolve, 350));
        assert.equal(
          state().current?.missingMessage,
          'Repeat prompt',
          'earlier identical turn must not clear unsent repeat recovery after sign-in',
        );
        step('ChatGPT: a resumed chat recovers its question after sign-in');
        // A sign-in redirect must recover the question independently of saved text.
        const resumedArchiveId = tempId;
        for (const delivered of [false, true]) {
          await dispatch('resume', { id: resumedArchiveId });
          await until(
            () => Boolean(state().current?.verified && state().current?.id === resumedArchiveId),
            'opens resumed archive before sign-in redirect check',
          );
          const resumedBeforeAuth = current();
          assert.ok(resumedBeforeAuth);
          await evalVoid(resumedBeforeAuth.contents, 'window.fixtureDelay = 14000');
          const resumedPayload = delivered
            ? 'Question already delivered'
            : 'Resumed follow-up across sign-in';
          const savedCount = resumedBeforeAuth.baseline.length;
          await dispatch('send', {
            id: resumedArchiveId,
            text: resumedPayload,
            context: {
              sessionId: resumedBeforeAuth.sessionId,
              count: savedCount,
            },
          });
          const submitted = resumedBeforeAuth.submittedText;
          assert.ok(submitted.includes('Private temporary reply'));
          await evalVoid(
            resumedBeforeAuth.contents,
            "location.assign('https://auth.openai.com/u/login')",
          );
          await until(
            () =>
              current()?.contents.getURL().startsWith('https://auth.openai.com/') === true &&
              state().current?.id === resumedArchiveId &&
              state().current?.missingMessage === resumedPayload,
            'sign-in redirect preserves resumed archive ID and question',
          );
          await evalVoid(
            resumedBeforeAuth.contents,
            "location.assign('https://chatgpt.com/?temporary-chat=true')",
          );
          await until(
            () =>
              Boolean(state().current?.verified) &&
              state().current?.id === resumedArchiveId &&
              current()?.continuation === null &&
              state().current?.missingMessage === resumedPayload,
            'returning from sign-in keeps the question without reattaching saved messages',
          );
          assert.match(state().current?.deliveryIssue ?? '', /select them again/);

          assert.equal(
            await evalString(shellContents, 'document.querySelector("#context-count").value'),
            '0',
          );
          if (delivered) {
            await evalVoid(
              resumedBeforeAuth.contents,
              `
          (() => {
            const prompt = document.createElement('div');
            prompt.dataset.messageAuthorRole = 'user';
            prompt.textContent = ${JSON.stringify(submitted)};
            document.querySelector('#messages').append(prompt);
          })()
          `,
            );
          } else {
            await dispatch('send', { id: resumedArchiveId, text: resumedPayload });
          }
          await until(
            () =>
              state().current?.id === resumedArchiveId &&
              state().current?.missingMessage === '' &&
              state().current?.deliveryIssue === '' &&
              state().current?.messages[savedCount]?.content === resumedPayload,
            'the first question is confirmed once after sign-in',
          );
          await resumedBeforeAuth.pending;
          const recovered = (await archive.get(resumedArchiveId)).messages;
          assert.deepEqual(recovered[savedCount], {
            role: 'user',
            content: resumedPayload,
            includedMessages: delivered ? savedCount : 0,
          });
          assert.equal(
            recovered.slice(savedCount).filter(message => message.role === 'user').length,
            1,
          );
        }
        step('ChatGPT: sign-in navigation during a read releases the read');
        // Round 22, 23 & 28 MINOR: navigating to an auth origin while the provider renderer is
        // blocked during an active flush must release the flush early via did-start-navigation (< 950ms).
        await dispatch('new', { provider: CHATGPT_ID });
        await until(
          () => Boolean(state().current?.verified && state().current?.count === 0),
          'opens ChatGPT before active-flush auth redirect check',
        );
        const midFlushSession = current();
        assert.ok(midFlushSession);
        const midFlushId = state().current?.id;
        assert.ok(midFlushId);
        await evalVoid(
          midFlushSession.contents,
          `(() => {
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="mf-u1">Mid-flush prompt</div><div data-message-author-role="assistant" data-message-id="mf-a1">Mid-flush reply</div>';
          })()`,
        );
        await until(
          () =>
            state().current?.id === midFlushId &&
            state().current?.messages[1]?.content === 'Mid-flush reply',
          'saves exchange before mid-flush auth redirect',
        );
        await current()?.pending;
        void midFlushSession.contents
          .executeJavaScript(
            '(() => { const end = Date.now() + 2500; while (Date.now() < end) {} })()',
          )
          .catch(() => undefined);
        await new Promise(resolve => setTimeout(resolve, 60));
        const flushStartedAt = Date.now();
        const flushReadPromise = dispatch('read', { id: midFlushId });
        await new Promise(resolve => setTimeout(resolve, 80));
        void midFlushSession.contents
          .loadURL('https://auth.openai.com/u/login?delay=1500')
          .catch(() => undefined);
        const midFlushRead = await flushReadPromise;
        const flushElapsedMs = Date.now() - flushStartedAt;
        assert.equal(midFlushRead.messages[1]?.content, 'Mid-flush reply');
        assert.ok(
          flushElapsedMs < 950,
          `expected mid-flush auth navigation to release flush at navigation start before commit/timeout (took ${String(flushElapsedMs)}ms)`,
        );
        await until(
          () => current()?.contents.getURL().startsWith('https://auth.openai.com/') === true,
          'auth redirect finishes after mid-flush read release',
        );
        step('Mistral: a resumed chat keeps its record across login');
        // Round 24 Finding 1: Mistral resumed Temporary Chat completing one follow-up then hitting
        // /login before the next prompt echoes must keep the same archive ID when resent.
        await dispatch('new', { provider: MISTRAL_ID });
        await until(
          () => Boolean(state().current?.verified && state().current?.count === 0),
          'opens Mistral Temporary Chat before resumed split check',
        );
        const mistralSeedSession = current();
        assert.ok(mistralSeedSession);
        const mistralResumedId = state().current?.id;
        assert.ok(mistralResumedId);
        await evalVoid(
          mistralSeedSession.contents,
          `(() => {
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="ms-u1">Initial Mistral prompt</div><div data-message-author-role="assistant" data-message-id="ms-a1">Initial Mistral reply</div>';
          })()`,
        );
        await until(
          () =>
            state().current?.id === mistralResumedId &&
            state().current?.messages[1]?.content === 'Initial Mistral reply',
          'saves initial Mistral archive before resume',
        );
        await current()?.pending;
        await dispatch('resume', { id: mistralResumedId });
        await until(
          () => Boolean(state().current?.verified && state().current?.id === mistralResumedId),
          'resumes Mistral archive',
        );
        const mistralSession = current();
        assert.ok(mistralSession);
        await dispatch('send', {
          id: mistralResumedId,
          text: 'First resumed Mistral follow-up',
          context: { sessionId: mistralSession.sessionId, count: 2 },
        });
        await until(
          () =>
            state().current?.id === mistralResumedId &&
            state().current?.count === 4 &&
            !state().current?.generating,
          'completes first follow-up on resumed Mistral archive',
        );
        await current()?.pending;
        const mistralBeforeLogin = current();
        assert.ok(mistralBeforeLogin);
        await evalVoid(mistralBeforeLogin.contents, 'window.fixtureDelay = 14000');
        await dispatch('send', {
          id: mistralResumedId,
          text: 'Second resumed Mistral follow-up',
        });
        await evalVoid(
          mistralBeforeLogin.contents,
          "location.assign('https://chat.mistral.ai/login')",
        );
        await until(
          () =>
            current()?.contents.getURL().startsWith('https://chat.mistral.ai/login') === true &&
            state().current?.id === mistralResumedId &&
            state().current?.missingMessage === 'Second resumed Mistral follow-up',
          'Mistral /login preserves resumed archive ID and second follow-up question',
        );
        // Round 25 Finding 3: returning via intermediate /work before /work/temporary-chat must
        // keep the resumed archive ID and recoverable follow-up.
        await evalVoid(
          mistralBeforeLogin.contents,
          "location.assign('https://chat.mistral.ai/work')",
        );
        await until(
          () =>
            Boolean(
              current()?.contents.getURL().endsWith('/work') === true &&
              state().current?.id === mistralResumedId &&
              state().current?.missingMessage.endsWith('Second resumed Mistral follow-up'),
            ),
          'intermediate /work keeps resumed archive ID and recoverable follow-up',
        );
        await evalVoid(
          mistralBeforeLogin.contents,
          "location.assign('https://chat.mistral.ai/work/temporary-chat')",
        );
        await until(
          () =>
            Boolean(
              state().current?.verified &&
              state().current?.id === mistralResumedId &&
              state().current?.missingMessage === 'Second resumed Mistral follow-up',
            ),
          'returning from Mistral /login -> /work -> Temporary Chat keeps resumed archive ID and follow-up question',
        );
        // Sharing saved text after a sign-in redirect requires another explicit choice.
        const recoveredMistralDraft = state().current?.missingMessage ?? '';
        assert.equal(recoveredMistralDraft, 'Second resumed Mistral follow-up');
        assert.equal(mistralBeforeLogin.baseline.length, 4);
        await dispatch('send', {
          id: mistralResumedId,
          text: recoveredMistralDraft,
          context: { sessionId: mistralBeforeLogin.sessionId, count: 4 },
        });
        await until(
          () =>
            Boolean(
              state().current?.id === mistralResumedId &&
              state().current?.count === 6 &&
              state().current?.messages.some(m => m.content === 'Second resumed Mistral follow-up'),
            ),
          'resending second Mistral follow-up with context stays in the original resumed archive',
        );
        await current()?.pending;
        assert.equal((await archive.get(mistralResumedId)).messages.length, 6);
        step('Claude: login redirects through Google to the emailed link');
        // Round 24 Findings 2, 3, 4 & Round 25 Finding 1: HTTP 302 from /login -> Google OAuth
        // and /sso -> Google OAuth with prompt=select_account must not be cancelled.
        await dispatch('new', { provider: CLAUDE_ID });
        await until(
          () => Boolean(state().current?.verified && state().current?.count === 0),
          'opens Claude before magic-link and OAuth recovery checks',
        );
        const claudeFlowSession = current();
        assert.ok(claudeFlowSession);
        await evalVoid(
          claudeFlowSession.contents,
          `(() => {
            history.pushState({}, '', '/chat/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="cf-u1">Original Claude prompt</div><div data-message-author-role="assistant" data-message-id="cf-a1">Original Claude reply</div>';
          })()`,
        );
        await until(
          () =>
            current()?.nativeKey === 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' &&
            state().current?.count === 2,
          'saves persistent Claude chat before /login -> OAuth -> /magic-link check',
        );
        await current()?.pending;
        await evalVoid(claudeFlowSession.contents, 'window.fixtureDelay = 14000');
        await dispatch('send', {
          id: claudeFlowSession.record.id,
          text: 'Follow-up across magic link',
        });
        // Round 25 Finding 1a: HTTP 302 directly from /login to Google OAuth account chooser
        await claudeFlowSession.contents.loadURL('https://claude.ai/login?redirect=google');
        await until(
          () =>
            current()
              ?.contents.getURL()
              .startsWith('https://accounts.google.com/o/oauth2/v2/auth') === true &&
            state().current?.missingMessage === 'Follow-up across magic link',
          'HTTP 302 from /login to Google OAuth account chooser loads without cancellation',
        );
        // Round 25 Finding 1b & Round 26 Finding 1: Google OAuth 302 from /o/oauth2/v2/auth to
        // /v3/signin/identifier with prompt=select_account still present must succeed.
        await claudeFlowSession.contents.loadURL(
          'https://accounts.google.com/o/oauth2/v2/auth?client_id=test&prompt=select_account&response_type=code&step=identifier',
        );
        await until(
          () =>
            current()
              ?.contents.getURL()
              .startsWith('https://accounts.google.com/v3/signin/identifier') === true &&
            state().current?.missingMessage === 'Follow-up across magic link',
          'Google OAuth 302 to /v3/signin/identifier with prompt=select_account succeeds',
        );
        // Round 24 Finding 2: /magic-link stays inside sign-in and keeps recovery until returning to /chat/<id>
        await claudeFlowSession.contents.loadURL('https://claude.ai/magic-link?token=fixture');
        await until(
          () =>
            current()?.contents.getURL().startsWith('https://claude.ai/magic-link') === true &&
            state().current?.missingMessage === 'Follow-up across magic link',
          'Claude /magic-link preserves pending follow-up',
        );
        await claudeFlowSession.contents.loadURL(
          'https://claude.ai/chat/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        );
        await until(
          () =>
            Boolean(state().current?.verified) &&
            current()?.nativeKey === 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' &&
            state().current?.missingMessage === 'Follow-up across magic link',
          'returning to persistent Claude chat after /magic-link preserves pending follow-up',
        );
        // Finding 3: once the returning transcript contains the delivered follow-up, Edit message clears
        await evalVoid(
          claudeFlowSession.contents,
          `(() => {
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="cf-u1">Original Claude prompt</div><div data-message-author-role="assistant" data-message-id="cf-a1">Original Claude reply</div><div data-message-author-role="user" data-message-id="cf-u2">Follow-up across magic link</div><div data-message-author-role="assistant" data-message-id="cf-a2">Delivered reply after sign-in</div>';
          })()`,
        );
        await until(
          () =>
            state().current?.count === 4 &&
            state().current?.missingMessage === '' &&
            state().current?.deliveryIssue === '',
          'delivered follow-up in returning transcript clears auth recovery Edit message',
        );
        step('Claude: a cancelled navigation restores verification');
        // Round 26 Finding 2 & MINOR 4: direct /sso 302 from a fresh verified Claude chat reaches
        // Google OAuth, and a cancelled navigation leaving the original document active restores
        // verification so switching chats succeeds without manual Check private mode.
        await dispatch('new', { provider: CLAUDE_ID });
        await until(
          () => Boolean(state().current?.verified && state().current?.count === 0),
          'opens fresh Claude chat before cancelled navigation and direct /sso 302 checks',
        );
        const cancelledNavSession = current();
        assert.ok(cancelledNavSession);
        const originalURL = cancelledNavSession.contents.getURL();
        // The fixture holds the slow-nav response for 3 s, so stopping as soon as the navigation
        // starts lands well before the new document commits.
        const abortedURL = 'https://claude.ai/chat/aborted-nav?slow-nav=1&delay=3000';
        const navigationStarted = new Promise<void>(resolve => {
          const onStart = (
            _event: unknown,
            url: string,
            inPlace: boolean,
            isMainFrame: boolean,
          ): void => {
            if (!isMainFrame || inPlace || url !== abortedURL) return;
            cancelledNavSession.contents.off('did-start-navigation', onStart);
            resolve();
          };
          cancelledNavSession.contents.on('did-start-navigation', onStart);
        });
        const abortedNav = cancelledNavSession.contents.loadURL(abortedURL).catch(() => undefined);
        // A load that fails before it starts fails the pending check below instead of hanging here.
        await Promise.race([navigationStarted, abortedNav]);
        assert.equal(current()?.pendingNavigation, true, 'navigation to cancel is still pending');
        cancelledNavSession.contents.stop();
        await abortedNav;
        assert.equal(
          cancelledNavSession.contents.getURL(),
          originalURL,
          'cancelled navigation leaves the original Claude document active',
        );
        await until(
          () => Boolean(state().current?.verified),
          'cancelled navigation restores verification on the active Claude document',
        );
        await dispatch('new', { provider: CLAUDE_ID });
        await until(
          () => Boolean(state().current?.verified && state().current?.count === 0),
          'switching chats succeeds immediately after a cancelled navigation',
        );
        step('Claude: History can be read during single sign-on');
        const directSsoSession = current();
        assert.ok(directSsoSession);
        // Round 27 Finding 1: opening a saved History chat while Claude's /sso -> Google OAuth
        // redirect is pending must not clear signInNavigation or block Google's prompt=select_account.
        const pendingSsoNav = directSsoSession.contents.loadURL(
          'https://claude.ai/sso?redirect=google&delay=250',
        );
        await new Promise(resolve => setTimeout(resolve, 60));
        const readDuringPendingSso = await dispatch('read', { id: tempId });
        assert.equal(readDuringPendingSso.messages[1]?.content, 'Private temporary reply');
        await pendingSsoNav;
        await until(
          () =>
            current()
              ?.contents.getURL()
              .startsWith('https://accounts.google.com/o/oauth2/v2/auth') === true,
          'pending /sso 302 reaches Google OAuth account chooser even when History is read mid-navigation',
        );
        step('ChatGPT: a background session request does not lock the composer');
        // Round 28 Finding 1: a background fetch('/api/auth/session') while unverified must not
        // set signInNavigation or block re-verification once the private indicator returns.
        await dispatch('new', { provider: CHATGPT_ID });
        await until(
          () => Boolean(state().current?.verified && state().current?.count === 0),
          'opens ChatGPT before background /api/auth/session fetch check',
        );
        const sessionFetchTarget = current();
        assert.ok(sessionFetchTarget);
        await evalVoid(
          sessionFetchTarget.contents,
          'document.querySelector("#private-label")?.remove()',
        );
        await until(
          () => !state().current?.verified,
          'ChatGPT drops verification before background /api/auth/session fetch',
        );
        await evalVoid(
          sessionFetchTarget.contents,
          "fetch('/api/auth/session').then(r => r.text())",
        );
        await evalVoid(
          sessionFetchTarget.contents,
          `(() => {
            const badge = document.createElement('span');
            badge.id = 'private-label';
            badge.textContent = 'Temporary Chat';
            document.querySelector('header')?.append(badge);
          })()`,
        );
        await dispatch('check');
        await until(
          () => Boolean(state().current?.verified),
          'background /api/auth/session fetch does not lock composer after private mode returns',
        );
        step('Claude: a check during reload into single sign-on does not hang');
        // Round 29 Finding 1: clicking Check private mode while a reload is pending must not
        // restore verified from the outgoing document or block a subsequent /sso -> Google redirect.
        await dispatch('new', { provider: CLAUDE_ID });
        await until(
          () => Boolean(state().current?.verified && state().current?.count === 0),
          'opens Claude before reload + check private mode sign-in redirect check',
        );
        const reloadSsoSession = current();
        assert.ok(reloadSsoSession);
        await evalVoid(
          reloadSsoSession.contents,
          "history.replaceState({}, '', '/new?incognito&reload-sso=1&delay=250')",
        );
        await dispatch('reload');
        await dispatch('check');
        await until(
          () =>
            current()
              ?.contents.getURL()
              .startsWith('https://accounts.google.com/o/oauth2/v2/auth') === true &&
            state().current?.loading === false,
          'Check private mode during pending reload does not block /sso -> Google OAuth or leave loading stuck',
        );
        step('Claude: slow navigation does not hold up reading');
        // Round 30 Finding 1 & Round 31 Finding 1 / MINOR 2:
        // 1) A slow top-level provider navigation must keep History reads responsive WHILE the
        //    navigation is still pending.
        // 2) If the outgoing DOM finishes a reply while that slow navigation is pending, switching
        //    chats must refuse to silently destroy the view and lose the end of the reply.
        await dispatch('new', { provider: CLAUDE_ID });
        await until(
          () => Boolean(state().current?.verified && state().current?.count === 0),
          'opens Claude before slow-navigation History read and interrupted-reply checks',
        );
        const slowNavSession = current();
        assert.ok(slowNavSession);
        const slowNavId = state().current?.id;
        assert.ok(slowNavId);
        await evalVoid(
          slowNavSession.contents,
          `(() => {
            history.pushState({}, '', '/chat/cccccccc-cccc-4ccc-8ccc-cccccccccccc');
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="sn-u1">Saved before slow nav</div><div data-message-author-role="assistant" data-message-id="sn-a1">Saved reply before slow nav</div>';
          })()`,
        );
        await until(
          () =>
            current()?.nativeKey === 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' &&
            state().current?.messages[1]?.content === 'Saved reply before slow nav',
          'saves Claude transcript before slow navigation',
        );
        await current()?.pending;
        // Schedule the reply ending inside the outgoing document BEFORE loadURL so executeJavaScript
        // does not wait for the slow navigation to commit.
        await evalVoid(
          slowNavSession.contents,
          `(() => {
            window.setTimeout(() => {
              const reply = document.querySelector('[data-message-id="sn-a1"]');
              if (reply) reply.textContent = 'Saved reply before slow nav — final ending';
            }, 200);
          })()`,
        );
        const slowReadStartedAt = Date.now();
        const slowLoad = slowNavSession.contents
          .loadURL('https://claude.ai/new?incognito&slow-nav=1&delay=2500')
          .catch(() => undefined);
        await until(
          () => current()?.pendingNavigation === true,
          'slow same-origin navigation enters pendingNavigation',
        );
        const readDuringSlowNav = await dispatch('read', { id: slowNavId });
        assert.equal(readDuringSlowNav.messages[1]?.content, 'Saved reply before slow nav');
        assert.equal(
          current()?.pendingNavigation,
          true,
          'History read returned while slow navigation was still pending',
        );
        assert.ok(
          Date.now() - slowReadStartedAt < 1200,
          'History read did not wait for slow navigation to commit',
        );
        await new Promise(resolve => setTimeout(resolve, 260));
        assert.equal(
          current()?.pendingNavigation,
          true,
          'slow navigation is still pending before switch check',
        );
        await assert.rejects(
          () => dispatch('new', { provider: CHATGPT_ID }),
          /still updating and could not be saved/,
          'switching chats refuses to silently discard unsaved reply text during pending navigation',
        );
        await slowLoad;
        step('Claude: same-site navigation during a read releases the read');
        // Round 31 MINOR 2: a same-origin navigation starting while a read flush is already active
        // on a stalled renderer must release the flush early via did-start-navigation (< 950ms).
        await until(
          () => Boolean(state().current?.verified),
          'slow same-origin navigation finishes before active-flush same-origin test',
        );
        const sameOriginFlushSession = current();
        assert.ok(sameOriginFlushSession);
        await evalVoid(
          sameOriginFlushSession.contents,
          `(() => {
            history.pushState({}, '', '/chat/abababab-abab-4bab-8bab-abababababab');
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="so-u1">Same-origin active flush prompt</div><div data-message-author-role="assistant" data-message-id="so-a1">Same-origin active flush reply</div>';
          })()`,
        );
        await until(
          () =>
            current()?.nativeKey === 'abababab-abab-4bab-8bab-abababababab' &&
            state().current?.messages[1]?.content === 'Same-origin active flush reply',
          'saves active record before same-origin active-read-flush release test',
        );
        await current()?.pending;
        const sameOriginFlushId = state().current?.id;
        assert.ok(sameOriginFlushId);
        void sameOriginFlushSession.contents
          .executeJavaScript(
            '(() => { const end = Date.now() + 2500; while (Date.now() < end) {} })()',
          )
          .catch(() => undefined);
        await new Promise(resolve => setTimeout(resolve, 60));
        const sameOriginStartedAt = Date.now();
        const sameOriginReadPromise = dispatch('read', { id: sameOriginFlushId });
        await until(
          () => current()?.activeFlush !== null,
          'read flush starts on active record before same-origin navigation',
        );
        const sameOriginNav = sameOriginFlushSession.contents
          .loadURL('https://claude.ai/new?incognito&slow-nav=1&delay=1500')
          .catch(() => undefined);
        const sameOriginRead = await sameOriginReadPromise;
        const sameOriginElapsedMs = Date.now() - sameOriginStartedAt;
        assert.equal(sameOriginRead.messages[1]?.content, 'Same-origin active flush reply');
        assert.ok(
          sameOriginElapsedMs < 950,
          `expected same-origin navigation to release active read flush before 1200ms timeout (took ${String(sameOriginElapsedMs)}ms)`,
        );
        await sameOriginNav;
        step('Claude: navigation that starts while closing is refused');
        // Round 32: reverse-order race — when a same-origin navigation starts WHILE a close flush
        // is already waiting for the renderer, switching chats must not succeed and drop an unsaved
        // reply ending, even if the navigation later commits to a different route during retries.
        await until(
          () => Boolean(state().current?.verified),
          'same-origin nav settles before reverse-order close-flush check',
        );
        const reverseRaceSession = current();
        assert.ok(reverseRaceSession);
        await evalVoid(
          reverseRaceSession.contents,
          `(() => {
            history.pushState({}, '', '/chat/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee');
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="rr-u1">Reverse race prompt</div><div data-message-author-role="assistant" data-message-id="rr-a1">Reverse race partial</div>';
          })()`,
        );
        await until(
          () =>
            current()?.nativeKey === 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' &&
            state().current?.messages[1]?.content === 'Reverse race partial',
          'saves partial reply before reverse-order close-flush race',
        );
        await current()?.pending;
        // Block the renderer briefly (~160ms), then append the unsaved ending right before yielding
        // so the close flush starts with pendingNavigation=false and navigation begins mid-flush.
        void reverseRaceSession.contents
          .executeJavaScript(
            `(() => {
              const end = Date.now() + 180;
              while (Date.now() < end) {}
              const reply = document.querySelector('[data-message-id="rr-a1"]');
              if (reply) reply.textContent = 'Reverse race partial — final ending';
            })()`,
          )
          .catch(() => undefined);
        await new Promise(resolve => setTimeout(resolve, 40));
        const reverseSwitchPromise = dispatch('new', { provider: CHATGPT_ID });
        await new Promise(resolve => setTimeout(resolve, 40));
        const reverseNav = reverseRaceSession.contents
          .loadURL('https://claude.ai/new?incognito&slow-nav=1&delay=250')
          .catch(() => undefined);
        await assert.rejects(
          () => reverseSwitchPromise,
          /still updating and could not be saved/,
          'same-origin navigation starting mid-close-flush refuses to drop unsaved reply ending',
        );
        assert.equal(
          state().current?.provider,
          CLAUDE_ID,
          'rejected close flush kept the Claude session open instead of switching to ChatGPT',
        );
        await reverseNav;
        await until(
          () => Boolean(state().current?.verified),
          'reverse-order nav settles before fast-commit close-flush check',
        );
        step('Claude: a fast page commit while closing is refused');
        // Round 33: fast-commit race — when a same-origin navigation commits BEFORE the outgoing
        // renderer replies to providerFlush, did-navigate replaces target.record and resets
        // verification flags before onNavigate runs; switching chats must still reject.
        const fastCommitSession = current();
        assert.ok(fastCommitSession);
        await evalVoid(
          fastCommitSession.contents,
          `(() => {
            history.pushState({}, '', '/chat/ffffffff-ffff-4fff-8fff-ffffffffffff');
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="fc-u1">Fast commit prompt</div><div data-message-author-role="assistant" data-message-id="fc-a1">Fast commit partial</div>';
          })()`,
        );
        await until(
          () =>
            current()?.nativeKey === 'ffffffff-ffff-4fff-8fff-ffffffffffff' &&
            state().current?.messages[1]?.content === 'Fast commit partial',
          'saves partial reply before fast-commit close-flush race',
        );
        await current()?.pending;
        void fastCommitSession.contents
          .executeJavaScript(
            `(() => {
              const reply = document.querySelector('[data-message-id="fc-a1"]');
              if (reply) reply.textContent = 'Fast commit partial — final ending';
              const end = Date.now() + 300;
              while (Date.now() < end) {}
            })()`,
          )
          .catch(() => undefined);
        await new Promise(resolve => setTimeout(resolve, 40));
        const fastCommitSwitchPromise = dispatch('new', { provider: CHATGPT_ID });
        await new Promise(resolve => setTimeout(resolve, 40));
        const fastCommitNav = fastCommitSession.contents
          .loadURL('https://claude.ai/new?incognito')
          .catch(() => undefined);
        await assert.rejects(
          () => fastCommitSwitchPromise,
          /still updating and could not be saved/,
          'fast same-origin commit mid-close-flush refuses to drop unsaved reply ending',
        );
        assert.equal(
          state().current?.provider,
          CLAUDE_ID,
          'rejected fast-commit close flush kept the Claude session open',
        );
        await fastCommitNav;
        await until(
          () => Boolean(state().current?.verified),
          'fast-commit nav settles before Round 34 close-flush guard checks',
        );
        step('Claude: an address change between save attempts is refused');
        // Round 34 MAJOR 1: switching routes during the 150ms retry delay while a follow-up prompt
        // is still pending delivery must reject the close flush AND preserve the prompt for recovery.
        const retryGapSession = current();
        assert.ok(retryGapSession);
        await evalVoid(
          retryGapSession.contents,
          `(() => {
            history.pushState({}, '', '/chat/11111111-2222-4333-8444-555555555555');
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="rg-u1">Retry gap base prompt</div><div data-message-author-role="assistant" data-message-id="rg-a1">Retry gap base reply</div>';
          })()`,
        );
        await until(
          () =>
            current()?.nativeKey === '11111111-2222-4333-8444-555555555555' &&
            state().current?.messages[1]?.content === 'Retry gap base reply',
          'saves base chat before retry-gap route-switch check',
        );
        await current()?.pending;
        const retryGapId = state().current?.id;
        assert.ok(retryGapId);
        await evalVoid(retryGapSession.contents, 'window.fixtureDelay = 14000');
        await dispatch('send', {
          id: retryGapId,
          text: 'Pending follow-up before route switch',
        });
        // The provider may take longer than the retry delay to answer the first request.
        const waitForCloseRetry = (label: string): Promise<void> =>
          until(
            () =>
              current() === retryGapSession &&
              retryGapSession.flushMode === 'close' &&
              retryGapSession.flushPromise !== null &&
              retryGapSession.activeFlush === null,
            label,
          );
        const retryGapSwitchPromise = dispatch('new', { provider: CHATGPT_ID });
        retryGapSwitchPromise.catch(() => undefined);
        await waitForCloseRetry('close flush waits for a retry before route switch');
        await evalVoid(
          retryGapSession.contents,
          `(() => {
            history.pushState({}, '', '/chat/22222222-3333-4444-8555-666666666666');
            const root = document.querySelector('#messages');
            if (root) root.innerHTML = '';
          })()`,
        );
        await assert.rejects(
          () => retryGapSwitchPromise,
          /still updating and could not be saved/,
          'route switch during close-flush retry delay rejects instead of closing on the new chat',
        );
        assert.equal(
          state().current?.provider,
          CLAUDE_ID,
          'rejected retry-gap close flush kept the Claude session open',
        );
        assert.equal(
          state().current?.missingMessage,
          'Pending follow-up before route switch',
          'unacknowledged follow-up is preserved for Edit message recovery after route switch',
        );
        // Round 35 MAJOR 2: a second non-auth route switch must keep the recovered prompt intact.
        await evalVoid(
          retryGapSession.contents,
          `(() => {
            history.pushState({}, '', '/chat/22222222-3333-4444-8555-777777777777');
            const root = document.querySelector('#messages');
            if (root) root.innerHTML = '';
          })()`,
        );
        await until(
          () => current()?.nativeKey === '22222222-3333-4444-8555-777777777777',
          'second non-auth route switch commits',
        );
        assert.equal(
          state().current?.missingMessage,
          'Pending follow-up before route switch',
          'recovered prompt stays available across a second non-auth route switch',
        );
        step('Claude: the login page between save attempts keeps the close guard');
        // Round 35 MAJOR 1: a sign-in redirect during a close flush retry delay must NOT discard
        // a known unsaved reply, and must keep the close failure pending across /login until the
        // original record is saved.
        await evalVoid(
          retryGapSession.contents,
          `(() => {
            window.fixtureDelay = 0;
            history.pushState({}, '', '/chat/77777777-8888-4999-8aaa-bbbbbbbbbbbb');
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="sl-u1">Sign-in close prompt</div><div data-message-author-role="assistant" data-message-id="sl-a1">Sign-in close partial</div>';
          })()`,
        );
        await until(
          () =>
            current()?.nativeKey === '77777777-8888-4999-8aaa-bbbbbbbbbbbb' &&
            state().current?.messages[1]?.content === 'Sign-in close partial',
          'saves partial reply before sign-in close-flush check',
        );
        await current()?.pending;
        const signInCloseId = state().current?.id;
        assert.ok(signInCloseId);
        await evalVoid(
          retryGapSession.contents,
          `(() => {
            document.querySelector('#private-label')?.remove();
            const reply = document.querySelector('[data-message-id="sl-a1"]');
            if (reply) reply.textContent = 'Sign-in close partial — unsaved ending';
          })()`,
        );
        await until(
          () => !state().current?.verified,
          'drops private verification before sign-in close-flush check',
        );
        const signInClosePromise = dispatch('new', { provider: CHATGPT_ID });
        signInClosePromise.catch(() => undefined);
        await waitForCloseRetry('close flush waits for a retry before /login redirect');
        const signInRedirectNav = retryGapSession.contents
          .loadURL('https://claude.ai/login')
          .catch(() => undefined);
        await assert.rejects(
          () => signInClosePromise,
          /still updating and could not be saved/,
          'sign-in redirect during close-flush retry delay refuses to discard known unsaved reply',
        );
        assert.equal(state().current?.provider, CLAUDE_ID);
        await signInRedirectNav;
        await until(
          () => current()?.contents.getURL().startsWith('https://claude.ai/login') === true,
          'reaches Claude /login with pending unsaved close failure',
        );
        await assert.rejects(
          () => dispatch('new', { provider: CHATGPT_ID }),
          /still updating and could not be saved/,
          'second close attempt on /login stays blocked until the original record is saved',
        );
        await retryGapSession.contents.loadURL(
          'https://claude.ai/chat/77777777-8888-4999-8aaa-bbbbbbbbbbbb',
        );
        await until(
          () =>
            Boolean(state().current?.verified) &&
            current()?.nativeKey === '77777777-8888-4999-8aaa-bbbbbbbbbbbb' &&
            state().current?.id === signInCloseId,
          'returns from /login to original chat',
        );
        // Round 36 MAJOR 2: returning to the original chat and rendering only the previously
        // archived partial reply must NOT clear unsavedCloseGuard.
        await evalVoid(
          retryGapSession.contents,
          `(() => {
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="sl-u1">Sign-in close prompt</div><div data-message-author-role="assistant" data-message-id="sl-a1">Sign-in close partial</div>';
          })()`,
        );
        await until(
          () => state().current?.messages[1]?.content === 'Sign-in close partial',
          're-renders old partial reply after returning from /login',
        );
        await current()?.pending;
        assert.ok(
          current()?.unsavedCloseGuard !== null,
          'saving the unchanged partial reply keeps unsavedCloseGuard active',
        );
        await assert.rejects(
          () => dispatch('new', { provider: CHATGPT_ID }),
          /still updating and could not be saved/,
          'close stays blocked when returning chat only shows the earlier partial reply',
        );
        await evalVoid(
          retryGapSession.contents,
          `(() => {
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="sl-u1">Sign-in close prompt</div><div data-message-author-role="assistant" data-message-id="sl-a1">Sign-in close partial — unsaved ending</div>';
          })()`,
        );
        await until(
          () =>
            state().current?.messages[1]?.content === 'Sign-in close partial — unsaved ending' &&
            current()?.unsavedCloseGuard === null,
          'saving the updated reply clears the pending close guard',
        );
        await current()?.pending;
        step('Claude: committed single sign-on between save attempts keeps the guard');
        // Round 36 MAJOR 1: a committed same-host /sso redirect during the retry delay must also
        // engage unsavedCloseGuard and block a second close attempt on /sso.
        await evalVoid(
          retryGapSession.contents,
          `(() => {
            document.querySelector('#private-label')?.remove();
            const reply = document.querySelector('[data-message-id="sl-a1"]');
            if (reply) reply.textContent = 'Sign-in close partial — unsaved ending + sso tail';
          })()`,
        );
        await until(
          () => !state().current?.verified,
          'drops private verification before committed /sso close-flush check',
        );
        const ssoClosePromise = dispatch('new', { provider: CHATGPT_ID });
        ssoClosePromise.catch(() => undefined);
        await waitForCloseRetry('close flush waits for a retry before /sso redirect');
        const ssoCommitNav = retryGapSession.contents
          .loadURL('https://claude.ai/sso')
          .catch(() => undefined);
        await assert.rejects(
          () => ssoClosePromise,
          /still updating and could not be saved/,
          'committed /sso redirect during retry delay rejects close flush',
        );
        await ssoCommitNav;
        await until(
          () => current()?.contents.getURL().startsWith('https://claude.ai/sso') === true,
          'commits Claude /sso with unsavedCloseGuard still active',
        );
        assert.ok(
          current()?.unsavedCloseGuard !== null,
          'committed /sso redirect sets unsavedCloseGuard',
        );
        await assert.rejects(
          () => dispatch('new', { provider: CHATGPT_ID }),
          /still updating and could not be saved/,
          'second close attempt on committed /sso stays blocked until original record saves',
        );
        await retryGapSession.contents.loadURL(
          'https://claude.ai/chat/77777777-8888-4999-8aaa-bbbbbbbbbbbb',
        );
        await until(
          () =>
            Boolean(state().current?.verified) &&
            current()?.nativeKey === '77777777-8888-4999-8aaa-bbbbbbbbbbbb' &&
            state().current?.id === signInCloseId,
          'returns from /sso to original chat',
        );
        await evalVoid(
          retryGapSession.contents,
          `(() => {
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="sl-u1">Sign-in close prompt</div><div data-message-author-role="assistant" data-message-id="sl-a1">Sign-in close partial — unsaved ending + sso tail</div>';
          })()`,
        );
        await until(
          () =>
            state().current?.messages[1]?.content ===
              'Sign-in close partial — unsaved ending + sso tail' &&
            current()?.unsavedCloseGuard === null,
          'saving the updated reply after /sso clears unsavedCloseGuard',
        );
        await current()?.pending;
        step('Claude: single sign-on while saves drain keeps the guard');
        // Round 37 MAJOR 1 & MAJOR 4: /sso committing DURING the initial save drain must engage
        // unsavedCloseGuard, and returning with a SHORTER final replacement must clear it.
        const drainSsoSession = current();
        assert.ok(drainSsoSession);
        let releaseDrainSsoGate: (() => void) | undefined;
        const drainSsoGate = new Promise<void>(resolve => {
          releaseDrainSsoGate = resolve;
        });
        drainSsoSession.pendingByRecord.set(signInCloseId, drainSsoGate);
        drainSsoSession.pending = drainSsoSession.pending.then(() => drainSsoGate);
        await evalVoid(
          drainSsoSession.contents,
          `(() => {
            document.querySelector('#private-label')?.remove();
            const reply = document.querySelector('[data-message-id="sl-a1"]');
            if (reply) reply.textContent = 'Sign-in close partial — unsaved ending + drain sso';
          })()`,
        );
        await until(
          () => !state().current?.verified,
          'drops private verification before /sso-during-drain check',
        );
        const drainSsoClosePromise = dispatch('new', { provider: CHATGPT_ID });
        drainSsoClosePromise.catch(() => undefined);
        const drainSsoNav = drainSsoSession.contents
          .loadURL('https://claude.ai/sso')
          .catch(() => undefined);
        await until(
          () => current()?.contents.getURL().startsWith('https://claude.ai/sso') === true,
          'commits /sso while initial save drain is still held open',
        );
        drainSsoSession.pendingByRecord.delete(signInCloseId);
        releaseDrainSsoGate?.();
        await assert.rejects(
          () => drainSsoClosePromise,
          /still updating and could not be saved/,
          '/sso committing during initial save drain engages unsavedCloseGuard and rejects close',
        );
        await drainSsoNav;
        assert.ok(
          current()?.unsavedCloseGuard !== null,
          '/sso during initial save drain leaves unsavedCloseGuard active',
        );
        await drainSsoSession.contents.loadURL(
          'https://claude.ai/chat/77777777-8888-4999-8aaa-bbbbbbbbbbbb',
        );
        await until(
          () =>
            Boolean(state().current?.verified) &&
            current()?.nativeKey === '77777777-8888-4999-8aaa-bbbbbbbbbbbb' &&
            state().current?.id === signInCloseId,
          'returns from drain /sso to original chat before shorter-final check',
        );
        await evalVoid(
          drainSsoSession.contents,
          `(() => {
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="sl-u1">Sign-in close prompt</div><div data-message-author-role="assistant" data-message-id="sl-a1">Short final.</div>';
          })()`,
        );
        await until(
          () =>
            state().current?.messages[1]?.content === 'Short final.' &&
            current()?.unsavedCloseGuard === null,
          'shorter final reply saves durably and clears unsavedCloseGuard',
        );
        await current()?.pending;
        step('Claude: pending single sign-on keeps the guard until a save');
        // Round 38 MAJOR 2 & MINOR 6: a dirty chat with a delayed /sso navigation ALREADY pending
        // when New Chat starts must still protect the committed provider document, and a
        // formatting-only save (same words + new formatting) must clear unsavedCloseGuard.
        await evalVoid(
          drainSsoSession.contents,
          `(() => {
            document.querySelector('#private-label')?.remove();
            const reply = document.querySelector('[data-message-id="sl-a1"]');
            if (reply) reply.textContent = 'Short final. — unsaved pending-sso ending';
          })()`,
        );
        await until(
          () => !state().current?.verified,
          'drops verification with unsaved ending before pending-sso close check',
        );
        let releasePendingSsoGate: (() => void) | undefined;
        const pendingSsoGate = new Promise<void>(resolve => {
          releasePendingSsoGate = resolve;
        });
        drainSsoSession.pendingByRecord.set(signInCloseId, pendingSsoGate);
        drainSsoSession.pending = drainSsoSession.pending.then(() => pendingSsoGate);
        const delayedPendingSsoNav = drainSsoSession.contents
          .loadURL('https://claude.ai/sso?delay=200')
          .catch(() => undefined);
        await until(
          () => current()?.signInNavigation === true,
          'delayed /sso enters signInNavigation while committed URL is still the private chat',
        );
        const pendingSsoClosePromise = dispatch('new', { provider: CHATGPT_ID });
        pendingSsoClosePromise.catch(() => undefined);
        await until(
          () => current()?.contents.getURL().startsWith('https://claude.ai/sso') === true,
          'delayed /sso commits during initial save drain',
        );
        drainSsoSession.pendingByRecord.delete(signInCloseId);
        releasePendingSsoGate?.();
        await assert.rejects(
          () => pendingSsoClosePromise,
          /still updating and could not be saved/,
          'dirty close started while /sso was already pending engages unsavedCloseGuard',
        );
        await delayedPendingSsoNav;
        assert.ok(current()?.unsavedCloseGuard !== null);
        await drainSsoSession.contents.loadURL(
          'https://claude.ai/chat/77777777-8888-4999-8aaa-bbbbbbbbbbbb',
        );
        await until(
          () =>
            Boolean(state().current?.verified) &&
            current()?.nativeKey === '77777777-8888-4999-8aaa-bbbbbbbbbbbb' &&
            state().current?.id === signInCloseId,
          'returns from delayed /sso before formatting-only recovery check',
        );
        await evalVoid(
          drainSsoSession.contents,
          `(() => {
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="sl-u1">Sign-in close prompt</div><div data-message-author-role="assistant" data-message-id="sl-a1"><p><code>Short final.</code></p></div>';
          })()`,
        );
        await until(
          () =>
            state().current?.messages[1]?.content === 'Short final.' &&
            current()?.unsavedCloseGuard === null,
          'formatting-only durable save clears unsavedCloseGuard',
        );
        await current()?.pending;
        step('Claude: single sign-on interrupting the first check refuses to close');
        // Round 39 MAJOR 2: delaying the first flush response on a dirty Claude document and
        // starting /sso while the check is outstanding must keep the unsaved reply protected.
        await evalVoid(
          drainSsoSession.contents,
          `(() => {
            document.querySelector('#private-label')?.remove();
            const reply = document.querySelector('[data-message-id="sl-a1"]');
            if (reply) reply.textContent = 'Short final. — unsaved interrupted-check ending';
          })()`,
        );
        await until(
          () => !state().current?.verified,
          'drops verification with unsaved ending before interrupted-check /sso test',
        );
        void drainSsoSession.contents
          .executeJavaScript(
            '(() => { const end = Date.now() + 220; while (Date.now() < end) {} })()',
          )
          .catch(() => undefined);
        await new Promise(resolve => setTimeout(resolve, 30));
        const interruptedClosePromise = dispatch('new', { provider: CHATGPT_ID });
        interruptedClosePromise.catch(() => undefined);
        await new Promise(resolve => setTimeout(resolve, 40));
        const interruptedSsoNav = drainSsoSession.contents
          .loadURL('https://claude.ai/sso?delay=60')
          .catch(() => undefined);
        await assert.rejects(
          () => interruptedClosePromise,
          /still updating and could not be saved/,
          'sign-in redirect interrupting first close check on dirty document rejects close',
        );
        await interruptedSsoNav;
        assert.ok(current()?.unsavedCloseGuard !== null);
        await drainSsoSession.contents.loadURL(
          'https://claude.ai/chat/77777777-8888-4999-8aaa-bbbbbbbbbbbb',
        );
        await until(
          () =>
            Boolean(state().current?.verified) &&
            current()?.nativeKey === '77777777-8888-4999-8aaa-bbbbbbbbbbbb' &&
            state().current?.id === signInCloseId,
          'returns to clean Claude chat after interrupted-check /sso test',
        );
        await evalVoid(
          drainSsoSession.contents,
          `(() => {
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="sl-u1">Sign-in close prompt</div><div data-message-author-role="assistant" data-message-id="sl-a1">Short final saved cleanly.</div>';
          })()`,
        );
        await until(
          () =>
            state().current?.messages[1]?.content === 'Short final saved cleanly.' &&
            current()?.unsavedCloseGuard === null,
          'saves clean reply before Round 39 MAJOR 3 clean-drain /sso test',
        );
        await current()?.pending;
        step('Claude: a clean chat closes during single sign-on');
        // Round 39 MAJOR 3: a confirmed-clean chat whose drain is held open while /sso commits
        // must close cleanly without installing a false unsavedCloseGuard.
        let releaseCleanSsoGate: (() => void) | undefined;
        const cleanSsoGate = new Promise<void>(resolve => {
          releaseCleanSsoGate = resolve;
        });
        drainSsoSession.pendingByRecord.set(signInCloseId, cleanSsoGate);
        drainSsoSession.pending = drainSsoSession.pending.then(() => cleanSsoGate);
        const cleanPendingSsoNav = drainSsoSession.contents
          .loadURL('https://claude.ai/sso?delay=200')
          .catch(() => undefined);
        await until(
          () => current()?.signInNavigation === true,
          'clean chat starts delayed /sso while drain is held open',
        );
        const cleanSsoClosePromise = dispatch('new', { provider: CLAUDE_ID });
        await until(
          () => current()?.contents.getURL().startsWith('https://claude.ai/sso') === true,
          'delayed /sso commits during clean chat drain',
        );
        drainSsoSession.pendingByRecord.delete(signInCloseId);
        releaseCleanSsoGate?.();
        await cleanSsoClosePromise;
        await cleanPendingSsoNav;
        await until(
          () => Boolean(state().current?.verified && state().current?.provider === CLAUDE_ID),
          'clean chat leaves normally when /sso commits during initial save drain',
        );
        step('Claude: reused and missing reply identifiers');
        // Round 39 MAJOR 5 & MINOR: full desktop IPC test for repeated-reply acceptance,
        // reused/positional key rejection, and prompt virtualization retention.
        const repeatReplySession = current();
        assert.ok(repeatReplySession);
        await evalVoid(
          repeatReplySession.contents,
          `(() => {
            history.pushState({}, '', '/chat/12121212-3434-4565-8787-909090909090');
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="re-u1">Repeat origin E</div><div data-message-author-role="assistant" data-message-id="re-a1">Exact shared answer from E</div>';
          })()`,
        );
        await until(
          () =>
            current()?.nativeKey === '12121212-3434-4565-8787-909090909090' &&
            state().current?.messages[1]?.content === 'Exact shared answer from E',
          'saves outgoing chat E before IPC repeated-reply check',
        );
        await current()?.pending;
        await evalVoid(
          repeatReplySession.contents,
          `(() => {
            history.pushState({}, '', '/chat/23232323-4545-4676-8898-010101010101');
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="rf-u1">Distinct prompt F</div>';
          })()`,
        );
        await until(
          () =>
            current()?.nativeKey === '23232323-4545-4676-8898-010101010101' &&
            state().current?.messages.length === 1 &&
            state().current?.messages[0]?.content === 'Distinct prompt F',
          'acknowledges distinct prompt on chat F',
        );
        const repeatFId = state().current?.id;
        assert.ok(repeatFId);
        await current()?.pending;
        // Reused outgoing native ID and ID-less assistant nodes must stay rejected over IPC.
        await evalVoid(
          repeatReplySession.contents,
          `(() => {
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="rf-u1">Distinct prompt F</div><div data-message-author-role="assistant" data-message-id="re-a1">Exact shared answer from E</div>';
          })()`,
        );
        await new Promise(resolve => setTimeout(resolve, 200));
        assert.equal(
          (await archive.get(repeatFId)).messages.length,
          1,
          'reused outgoing native ID stays rejected over IPC',
        );
        await evalVoid(
          repeatReplySession.contents,
          `(() => {
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="rf-u1">Distinct prompt F</div><div data-message-author-role="assistant">Exact shared answer from E</div>';
          })()`,
        );
        await new Promise(resolve => setTimeout(resolve, 200));
        assert.equal(
          (await archive.get(repeatFId)).messages.length,
          1,
          'ID-less repeated assistant node stays rejected over IPC',
        );
        // Fresh provider native ID repeating E's sentence after F's distinct prompt IS accepted.
        await evalVoid(
          repeatReplySession.contents,
          `(() => {
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="rf-u1">Distinct prompt F</div><div data-message-author-role="assistant" data-message-id="rf-a1">Exact shared answer from E</div>';
          })()`,
        );
        await until(
          () =>
            state().current?.id === repeatFId &&
            state().current?.messages.length === 2 &&
            state().current?.messages[1]?.content === 'Exact shared answer from E',
          'fresh native ID repeated reply saves to chat F archive over IPC',
        );
        await current()?.pending;
        // Virtualizing F's prompt out of view and then returning with final text must keep saving.
        await evalVoid(
          repeatReplySession.contents,
          `(() => {
            const root = document.querySelector('#messages');
            const prompt = root.querySelector('[data-message-id="rf-u1"]');
            prompt?.remove();
          })()`,
        );
        await new Promise(resolve => setTimeout(resolve, 200));
        await evalVoid(
          repeatReplySession.contents,
          `(() => {
            const root = document.querySelector('#messages');
            const reply = root.querySelector('[data-message-id="rf-a1"]');
            const prompt = document.createElement('div');
            prompt.setAttribute('data-message-author-role', 'user');
            prompt.setAttribute('data-message-id', 'rf-u1');
            prompt.textContent = 'Distinct prompt F';
            if (reply) {
              reply.textContent = 'Exact shared answer from E — finalized after scroll';
              root.prepend(prompt);
            }
          })()`,
        );
        await until(
          () =>
            state().current?.id === repeatFId &&
            state().current?.messages[1]?.content ===
              'Exact shared answer from E — finalized after scroll',
          'repeated reply retains established identity across prompt virtualization and saves final text',
        );
        await current()?.pending;
        assert.equal(
          (await archive.get(repeatFId)).messages[1]?.content,
          'Exact shared answer from E — finalized after scroll',
        );
        step('Claude: reading one chat while another is unsaved');
        // Re-open the previous chat ID for the Round 37 MAJOR 3 read-switch check.
        const readSwitchId = repeatFId;
        // Round 37 MAJOR 3: History read for chat A whose write is pending must not fail if the
        // provider switches to chat B and B becomes unverified-dirty while A's write drains.
        const readSwitchSession = current();
        assert.ok(readSwitchSession);
        let releaseReadAGate: (() => void) | undefined;
        const readAGate = new Promise<void>(resolve => {
          releaseReadAGate = resolve;
        });
        readSwitchSession.pendingByRecord.set(readSwitchId, readAGate);
        readSwitchSession.pending = readSwitchSession.pending.then(() => readAGate);
        const readAPromise = dispatch('read', { id: readSwitchId });
        try {
          await evalVoid(
            readSwitchSession.contents,
            `(() => {
              history.pushState({}, '', '/chat/88888888-9999-4aaa-8bbb-cccccccccccc');
              const root = document.querySelector('#messages');
              root.innerHTML = '<div data-message-author-role="user" data-message-id="rb-u1">Chat B prompt</div><div data-message-author-role="assistant" data-message-id="rb-a1">Chat B partial</div>';
            })()`,
          );
          await until(
            () =>
              current()?.nativeKey === '88888888-9999-4aaa-8bbb-cccccccccccc' &&
              state().current?.messages[1]?.content === 'Chat B partial',
            'switches to Chat B and saves its partial reply while Chat A read is draining',
          );
          await evalVoid(
            readSwitchSession.contents,
            `(() => {
              document.querySelector('#private-label')?.remove();
              const reply = document.querySelector('[data-message-id="rb-a1"]');
              if (reply) reply.textContent = 'Chat B partial — unsaved dirty ending';
            })()`,
          );
          await until(
            () => !state().current?.verified,
            'Chat B drops verification with unsaved changes while Chat A read is draining',
          );
        } finally {
          readSwitchSession.pendingByRecord.delete(readSwitchId);
          releaseReadAGate?.();
        }
        const readAResult = await readAPromise;
        assert.equal(readAResult.id, readSwitchId);
        assert.equal(
          readAResult.messages[1]?.content,
          'Exact shared answer from E — finalized after scroll',
        );
        // Restore verification on Chat B before continuing.
        await evalVoid(
          readSwitchSession.contents,
          `(() => {
            const badge = document.createElement('span');
            badge.id = 'private-label';
            badge.textContent = 'Incognito chat';
            document.querySelector('header')?.append(badge);
          })()`,
        );
        await until(
          () => Boolean(state().current?.verified),
          'restores verification before Round 37 archive-limit check',
        );
        step('Claude: a reply past the size limit shows one error and keeps the saved copy');
        // Round 37 MAJOR 2: growing a reply past the 2 MB archive limit must keep the committed
        // archive intact, allow History read, and offer explicit discard when starting New Chat.
        const overflowChatId = state().current?.id;
        assert.ok(overflowChatId);
        await evalVoid(
          readSwitchSession.contents,
          `(() => {
            const reply = document.querySelector('[data-message-id="rb-a1"]');
            if (reply) reply.textContent = 'x'.repeat(2_100_000);
          })()`,
        );
        await until(
          () => current()?.archiveLimitReached === true,
          'oversized reply triggers archiveLimitReached without overwriting committed archive',
        );
        await until(
          () =>
            evalBool(
              shellContents,
              `document.querySelector('#shell-notice.error:not([hidden]) #notice-text')?.textContent.includes('2,000 messages')`,
            ),
          'the first oversized update shows an error',
        );
        await click('#dismiss-notice');
        const overflowNotice = state().noticeId;
        const overflowId = readSwitchSession.archiveLimitOverflow?.id;
        await evalVoid(
          readSwitchSession.contents,
          `document.querySelector('[data-message-id="rb-a1"]').textContent = 'y'.repeat(2_100_000); void 0`,
        );
        await until(
          () =>
            readSwitchSession.archiveLimitReached &&
            readSwitchSession.archiveLimitOverflow?.id !== overflowId,
          'another oversized update reaches the archive',
        );
        assert.equal(state().noticeId, overflowNotice, 'the same background error stays dismissed');
        assert.ok(await evalBool(shellContents, "document.querySelector('#shell-notice').hidden"));
        const committedBeforeOverflow = await dispatch('read', { id: overflowChatId });
        assert.equal(
          committedBeforeOverflow.messages[1]?.content,
          'Chat B partial — unsaved dirty ending',
          'History read returns intact committed transcript after 2 MB overflow',
        );
        step('Claude: declining to delete keeps the chat');
        const originalMessageBoxDescriptor = Object.getOwnPropertyDescriptor(
          dialog,
          'showMessageBox',
        );
        let nextDialogResponse = 0;
        let dialogCallCount = 0;
        dialog.showMessageBox = (
          _parent: unknown,
          options?: MessageBoxOptions,
        ): Promise<MessageBoxReturnValue> => {
          dialogCallCount++;
          if (options?.message === 'Delete this saved chat?') {
            assert.match(options.detail ?? '', /unsaved text in this chat/);
            return Promise.resolve({ response: nextDialogResponse, checkboxChecked: false });
          }
          assert.equal(options?.message, 'Discard all unsaved text?');
          assert.match(options.detail ?? '', /2,000 messages or 2,000,000 characters/);
          return Promise.resolve({ response: nextDialogResponse, checkboxChecked: false });
        };
        try {
          await dispatch('delete', { id: overflowChatId });
          assert.equal(dialogCallCount, 1, 'declining deletion keeps the open chat');
          assert.equal(state().current?.id, overflowChatId);
          assert.ok(state().records.some(record => record.id === overflowChatId));
          assert.deepEqual(
            (await archive.get(overflowChatId)).messages,
            committedBeforeOverflow.messages,
          );
          step('Claude: past the size limit while unverified or partly hidden');
          // Round 38 MAJOR 3: losing private verification after 2 MB overflow must still allow
          // History read and offer the overflow discard dialog on New Chat.
          await evalVoid(
            readSwitchSession.contents,
            "document.querySelector('#private-label')?.remove()",
          );
          await until(
            () => !state().current?.verified,
            'drops private verification after 2 MB overflow',
          );
          const unverifiedOverflowRead = await dispatch('read', { id: overflowChatId });
          assert.equal(
            unverifiedOverflowRead.messages[1]?.content,
            'Chat B partial — unsaved dirty ending',
            'History read still returns committed copy after overflow + lost verification',
          );
          nextDialogResponse = 0;
          dialogCallCount = 0;
          await assert.rejects(
            () => dispatch('new', { provider: CHATGPT_ID }),
            /2,000 messages or 2,000,000 characters/,
            'canceling discard dialog keeps unverified oversized chat open',
          );
          assert.equal(dialogCallCount, 1, 'discard dialog was offered even while unverified');
          assert.equal(state().current?.id, overflowChatId);
          // Restore verification and test Round 38 MAJOR 4:
          // - virtualizing the overflowing turn out of view must leave archiveLimitReached true
          // - replacing the overflowing turn with a shorter final reply must clear it and unlock send
          await evalVoid(
            readSwitchSession.contents,
            `(() => {
              const badge = document.createElement('span');
              badge.id = 'private-label';
              badge.textContent = 'Incognito chat';
              document.querySelector('header')?.append(badge);
              const root = document.querySelector('#messages');
              root.innerHTML = '<div data-message-author-role="user" data-message-id="rb-u1">Chat B prompt</div>';
            })()`,
          );
          await until(
            () => Boolean(state().current?.verified),
            'restores verification with overflowing turn virtualized out of view',
          );
          await dispatch('read', { id: overflowChatId });
          assert.equal(
            current()?.archiveLimitReached,
            true,
            'virtualized snapshot omitting overflowing turn keeps archiveLimitReached set',
          );
          // Round 39 MAJOR 1: New Chat while overflowing reply is virtualized out of view must
          // still offer the discard dialog instead of closing silently.
          nextDialogResponse = 0;
          dialogCallCount = 0;
          await assert.rejects(
            () => dispatch('new', { provider: CHATGPT_ID }),
            /2,000 messages or 2,000,000 characters/,
            'New Chat still prompts before discarding a virtualized 2 MB overflow',
          );
          assert.equal(dialogCallCount, 1, 'discard dialog was offered for virtualized overflow');
          assert.equal(state().current?.id, overflowChatId);
          step('Claude: a held or failing recovery write');
          // Round 39 MAJOR 4a: a held short recovery write must NOT clear a newer overflow that
          // occurred before the older recovery write completed.
          const originalArchiveSave = archive.save.bind(archive);
          let holdNextSave = true;
          let releaseHeldRecoverySave: (() => void) | undefined;
          const heldRecoverySaveGate = new Promise<void>(resolve => {
            releaseHeldRecoverySave = resolve;
          });
          let failNextSaveOnce = false;
          archive.save = async (record: ConversationRecord): Promise<ConversationRecord> => {
            if (holdNextSave && record.id === overflowChatId) {
              holdNextSave = false;
              await heldRecoverySaveGate;
            }
            if (failNextSaveOnce && record.id === overflowChatId) {
              failNextSaveOnce = false;
              throw new Error('ENOSPC: simulated recovery write failure');
            }
            return originalArchiveSave(record);
          };
          try {
            await evalVoid(
              readSwitchSession.contents,
              `(() => {
                const root = document.querySelector('#messages');
                root.innerHTML = '<div data-message-author-role="user" data-message-id="rb-u1">Chat B prompt</div><div data-message-author-role="assistant" data-message-id="rb-a1">Held short recovery</div>';
              })()`,
            );
            await until(
              () => state().current?.messages[1]?.content === 'Held short recovery',
              'queues held short recovery write for overflow #1',
            );
            const overflowIdBeforeSecond = current()?.archiveLimitOverflow?.id;
            assert.ok(overflowIdBeforeSecond);
            await evalVoid(
              readSwitchSession.contents,
              `(() => {
                const reply = document.querySelector('[data-message-id="rb-a1"]');
                if (reply) reply.textContent = 'w'.repeat(2_100_000);
              })()`,
            );
            await until(
              () =>
                current()?.archiveLimitReached === true &&
                current()?.archiveLimitOverflow?.id !== overflowIdBeforeSecond,
              'records newer overflow #2 while older recovery write is still held',
            );
            releaseHeldRecoverySave?.();
            await current()?.pending;
            assert.equal(
              current()?.archiveLimitReached,
              true,
              'completing older recovery write must not clear newer overflow #2',
            );
            // Round 39 MAJOR 4b: if a short recovery write fails once and succeeds on retry,
            // archiveLimitReached must clear and unlock Send.
            failNextSaveOnce = true;
            await evalVoid(
              readSwitchSession.contents,
              `(() => {
                const root = document.querySelector('#messages');
                root.innerHTML = '<div data-message-author-role="user" data-message-id="rb-u1">Chat B prompt</div><div data-message-author-role="assistant" data-message-id="rb-a1">Short recovery answer</div>';
              })()`,
            );
            await until(
              () =>
                state().current?.messages[1]?.content === 'Short recovery answer' &&
                current()?.failedRecords.has(overflowChatId) === true,
              'first short recovery write fails and is recorded for retry',
            );
            assert.equal(current()?.archiveLimitReached, true);
            await dispatch('read', { id: overflowChatId });
            await until(
              () =>
                current()?.failedRecords.has(overflowChatId) === false &&
                current()?.archiveLimitReached === false,
              'successful retry of short recovery write clears archiveLimitReached',
            );
          } finally {
            releaseHeldRecoverySave?.();
            archive.save = originalArchiveSave;
          }
          step('Claude to ChatGPT: follow-up after recovery, and discarding on reload');
          await current()?.pending;
          await dispatch('send', { id: overflowChatId, text: 'Small follow-up after recovery' });
          await until(
            () =>
              state().current?.messages.some(
                m => m.content === 'Small follow-up after recovery',
              ) === true && !state().current?.generating,
            'small follow-up succeeds after shorter reply clears archiveLimitReached',
          );
          await current()?.pending;
          // Trigger overflow again to verify confirming discard opens a fresh chat cleanly.
          await evalVoid(
            readSwitchSession.contents,
            `(() => {
              const reply = document.querySelector('[data-message-id="rb-a1"]');
              if (reply) reply.textContent = 'x'.repeat(2_100_000);
            })()`,
          );
          await until(
            () => current()?.archiveLimitReached === true,
            're-triggers archiveLimitReached before confirming discard dialog',
          );
          await evalVoid(
            readSwitchSession.contents,
            `(() => {
            document.querySelector('#messages').replaceChildren();
            history.pushState({}, '', '/chat/99999999-2222-4333-8444-222222222222');
          })()`,
          );
          await until(
            () => Boolean(state().current?.verified && state().current?.id !== overflowChatId),
            'leaves the oversized chat on the provider page',
          );
          assert.equal(readSwitchSession.archiveLimitReached, false);
          dialogCallCount = 0;
          await assert.rejects(
            dispatch('new', { provider: CHATGPT_ID }),
            /2,000 messages or 2,000,000 characters/,
          );
          assert.equal(dialogCallCount, 1, 'a previous chat still has unsaved overflow');
          const savedBeforeReload = await archive.get(overflowChatId);
          nextDialogResponse = 1;
          await dispatch('reload');
          await until(
            () => !readSwitchSession.loading && readSwitchSession.verified,
            'reload after discarding unsaved text',
          );
          assert.equal(dialogCallCount, 2);
          assert.equal(readSwitchSession.overflows.size, 0);
          assert.deepEqual(
            (await archive.get(overflowChatId)).messages,
            savedBeforeReload.messages,
          );
          await dispatch('new', { provider: CHATGPT_ID });
          assert.equal(dialogCallCount, 2, 'the discarded text does not prompt again');
          await until(
            () => Boolean(state().current?.verified && state().current?.provider === CHATGPT_ID),
            'confirming discard of unsaved overflow opens ChatGPT cleanly',
          );
          step('ChatGPT: grouped reply fragments past the size limit');
          // Round 38 MAJOR 1: rejecting an oversized grouped ChatGPT reply must NOT splice
          // previously committed streamed fragments out of memory.
          const gptOverflowSession = current();
          assert.ok(gptOverflowSession);
          const gptOverflowId = state().current?.id;
          assert.ok(gptOverflowId);
          await evalVoid(
            gptOverflowSession.contents,
            `(() => {
              const root = document.querySelector('#messages');
              root.innerHTML =
                '<article data-testid="conversation-turn-1"><div data-message-author-role="user" data-message-id="go-u1">Fragment prompt</div></article>' +
                '<article data-testid="conversation-turn-2"><div data-message-author-role="assistant" data-message-id="go-f1">First fragment</div></article>' +
                '<article data-testid="conversation-turn-3"><div data-message-author-role="assistant" data-message-id="go-f2">Second fragment</div></article>';
            })()`,
          );
          await until(
            () =>
              state().current?.messages.length === 3 &&
              state().current?.messages[2]?.content === 'Second fragment',
            'commits two streamed ChatGPT fragments before grouped overflow check',
          );
          await current()?.pending;
          await evalVoid(
            gptOverflowSession.contents,
            `(() => {
              const root = document.querySelector('#messages');
              root.innerHTML =
                '<article data-testid="conversation-turn-1"><div data-message-author-role="user" data-message-id="go-u1">Fragment prompt</div></article>' +
                '<article data-testid="conversation-turn-2">' +
                '<div data-message-author-role="assistant" data-message-id="go-f1">' + 'y'.repeat(1_100_000) + '</div>' +
                '<div data-message-author-role="assistant" data-message-id="go-f2">' + 'z'.repeat(1_100_000) + '</div>' +
                '</article>';
            })()`,
          );
          await until(
            () => current()?.archiveLimitReached === true,
            'rejects oversized grouped ChatGPT reply without mutating staged fragments',
          );
          await evalVoid(
            gptOverflowSession.contents,
            `(() => {
              const root = document.querySelector('#messages');
              root.innerHTML =
                '<article data-testid="conversation-turn-1"><div data-message-author-role="user" data-message-id="go-u1">Fragment prompt</div></article>';
            })()`,
          );
          await until(() => {
            const turns = gptOverflowSession.lastRawSnapshotTranscript;
            return turns?.length === 1 && turns[0]?.[1] === 'Fragment prompt';
          }, 'ChatGPT reports only the prompt after the oversized reply leaves the page');
          await dispatch('read', { id: gptOverflowId });
          await current()?.pending;
          const gptCommitted = await archive.get(gptOverflowId);
          assert.equal(
            gptCommitted.messages.length,
            3,
            'virtualization after rejected grouped ChatGPT overflow keeps both fragments intact',
          );
          assert.equal(gptCommitted.messages[1]?.content, 'First fragment');
          assert.equal(gptCommitted.messages[2]?.content, 'Second fragment');
          nextDialogResponse = 1;
          dialogCallCount = 0;
          await dispatch('delete', { id: gptOverflowId });
          assert.equal(dialogCallCount, 1, 'deleting an oversized chat asks once');
          assert.ok(!state().records.some(record => record.id === gptOverflowId));
          await assert.rejects(archive.get(gptOverflowId), { code: 'ENOENT' });
          await dispatch('new', { provider: CLAUDE_ID });
          await until(
            () => Boolean(state().current?.verified && state().current?.provider === CLAUDE_ID),
            'returns to fresh Claude session after ChatGPT grouped overflow check',
          );
        } finally {
          if (originalMessageBoxDescriptor) {
            Object.defineProperty(dialog, 'showMessageBox', originalMessageBoxDescriptor);
          }
        }
        step('Claude: switching while saves drain is refused');
        const postOverflowSession = current();
        assert.ok(postOverflowSession);
        // Round 34 MINOR 1a: deterministic pending-save drain guard — switching routes while
        // drainPendingSaves is held open before attempt 0 must reject a close flush.
        await evalVoid(
          postOverflowSession.contents,
          `(() => {
            window.fixtureDelay = 0;
            history.pushState({}, '', '/chat/33333333-4444-4555-8666-777777777777');
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="dr-u1">Drain guard prompt</div><div data-message-author-role="assistant" data-message-id="dr-a1">Drain guard reply</div>';
          })()`,
        );
        await until(
          () =>
            current()?.nativeKey === '33333333-4444-4555-8666-777777777777' &&
            state().current?.messages[1]?.content === 'Drain guard reply',
          'saves chat before pending-save drain guard check',
        );
        await current()?.pending;
        const drainGuardSession = current();
        assert.ok(drainGuardSession);
        let releaseDrainGate: (() => void) | undefined;
        const drainGate = new Promise<void>(resolve => {
          releaseDrainGate = resolve;
        });
        drainGuardSession.pending = drainGuardSession.pending.then(() => drainGate);
        const drainSwitchPromise = dispatch('new', { provider: CHATGPT_ID });
        drainSwitchPromise.catch(() => undefined);
        await evalVoid(
          drainGuardSession.contents,
          `(() => {
            history.pushState({}, '', '/chat/44444444-5555-4666-8777-888888888888');
            const root = document.querySelector('#messages');
            if (root) root.innerHTML = '';
          })()`,
        );
        await until(
          () => current()?.nativeKey === '44444444-5555-4666-8777-888888888888',
          'route changes while close flush is draining pending saves',
        );
        releaseDrainGate?.();
        await assert.rejects(
          () => drainSwitchPromise,
          /still updating and could not be saved/,
          'route switch during drainPendingSaves rejects close flush',
        );
        assert.equal(state().current?.provider, CLAUDE_ID);
        step('Claude: an in-page address change while closing is refused');
        // Round 34 MINOR 1b: deterministic in-page route change while activeFlush is active.
        await evalVoid(
          drainGuardSession.contents,
          `(() => {
            history.pushState({}, '', '/chat/55555555-6666-4777-8888-999999999999');
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="ip-u1">In-page flush prompt</div><div data-message-author-role="assistant" data-message-id="ip-a1">In-page flush partial</div>';
          })()`,
        );
        await until(
          () =>
            current()?.nativeKey === '55555555-6666-4777-8888-999999999999' &&
            state().current?.messages[1]?.content === 'In-page flush partial',
          'saves chat before in-page active-flush guard check',
        );
        await current()?.pending;
        void drainGuardSession.contents
          .executeJavaScript(
            `(() => {
              const end = Date.now() + 200;
              while (Date.now() < end) {}
              const reply = document.querySelector('[data-message-id="ip-a1"]');
              if (reply) reply.textContent = 'In-page flush partial — unsaved ending';
              history.pushState({}, '', '/chat/66666666-7777-4888-8999-aaaaaaaaaaaa');
              const root = document.querySelector('#messages');
              if (root) root.innerHTML = '';
            })()`,
          )
          .catch(() => undefined);
        await new Promise(resolve => setTimeout(resolve, 40));
        const inPageSwitchPromise = dispatch('new', { provider: CHATGPT_ID });
        inPageSwitchPromise.catch(() => undefined);
        const inPageWaitStart = Date.now();
        while (current()?.activeFlush === null && Date.now() - inPageWaitStart < 1000) {
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        assert.ok(
          current()?.activeFlush !== null,
          'close flush is active before in-page route change commits',
        );
        await assert.rejects(
          () => inPageSwitchPromise,
          /still updating and could not be saved/,
          'in-page route switch during active close flush rejects instead of losing unsaved ending',
        );
        assert.equal(state().current?.provider, CLAUDE_ID);
        await until(
          () => current()?.nativeKey === '66666666-7777-4888-8999-aaaaaaaaaaaa',
          'in-page route change finishes before reload-through-SSO check',
        );
        step('Claude: reloading through single sign-on keeps the record');
        // Round 30 Finding 2: reloading a verified persistent Claude conversation through SSO and
        // returning to the same native chat URL must keep the original archive ID instead of splitting.
        await dispatch('new', { provider: CLAUDE_ID });
        await until(
          () => Boolean(state().current?.verified && state().current?.count === 0),
          'opens Claude before reload-through-SSO archive continuity check',
        );
        const reloadKeepIdSession = current();
        assert.ok(reloadKeepIdSession);
        const reloadKeepId = state().current?.id;
        assert.ok(reloadKeepId);
        await evalVoid(
          reloadKeepIdSession.contents,
          `(() => {
            history.pushState({}, '', '/chat/dddddddd-dddd-4ddd-8ddd-dddddddddddd?reload-sso=1&delay=80');
            const root = document.querySelector('#messages');
            root.innerHTML = '<div data-message-author-role="user" data-message-id="rk-u1">Before reload SSO</div><div data-message-author-role="assistant" data-message-id="rk-a1">Reply before reload SSO</div>';
          })()`,
        );
        await until(
          () =>
            current()?.nativeKey === 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' &&
            state().current?.id === reloadKeepId &&
            state().current?.messages[1]?.content === 'Reply before reload SSO',
          'saves persistent Claude chat before reload through SSO',
        );
        await current()?.pending;
        await dispatch('reload');
        await until(
          () =>
            current()
              ?.contents.getURL()
              .startsWith('https://accounts.google.com/o/oauth2/v2/auth') === true,
          'reload redirects persistent Claude chat through SSO to Google OAuth',
        );
        await reloadKeepIdSession.contents.loadURL(
          'https://claude.ai/chat/dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        );
        await until(
          () =>
            Boolean(state().current?.verified) &&
            current()?.nativeKey === 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' &&
            state().current?.id === reloadKeepId,
          'returning to same persistent Claude URL after reload-through-SSO preserves original archive ID',
        );
      }
    }
    step(`${provider}: a long chat with virtualised turns`);
    await dispatch('new', { provider });
    await until(
      () =>
        Boolean(
          state().current?.verified && state().current?.composerReady && !state().current?.count,
        ),
      `${provider} opens an empty chat for long replies`,
    );
    const longChat = current();
    assert.ok(longChat);
    await evalVoid(
      longChat.contents,
      `(() => {
      const isGemini = ${JSON.stringify(provider === GEMINI_ID)};
      const isClaude = ${JSON.stringify(provider === CLAUDE_ID)};
      const root = document.querySelector('#messages');
      const input = document.querySelector('textarea,[contenteditable]');
      const earlier = [];
      let round = 0;
      document.querySelector('[aria-label="Send message"]').onclick = () => {
        round++;
        const prompt = input.value ?? input.innerText;
        if ('value' in input) input.value = ''; else input.textContent = '';
        const append = (role, value) => {
          const row = document.createElement('div');
          // Reduced provider markup. Only the structure and the order in which rows
          // appeared in the long-chat recordings are significant.
          let body = row;
          if (isClaude) {
            row.setAttribute('role','article');
            const turn = document.createElement('div');
            turn.dataset.turnKey = 'exchange-' + round;
            row.append(turn);
            body = role === 'user' ? turn.appendChild(document.createElement('div')) : turn;
            body.dataset.testid = role + '-message';
          } else if (isGemini) {
            row.innerHTML = role === 'user'
              ? '<user-query><div class="query-text"><p class="query-text-line"></p></div></user-query>'
              : '<model-response><message-content></message-content></model-response>';
            body = row.querySelector('.query-text-line, message-content');
          } else {
            row.dataset.messageAuthorRole = role;
            row.dataset.messageId = role + round;
          }
          body.style.whiteSpace = 'pre-wrap';
          body.textContent = value;
          root.append(row);
          return body;
        };
        const firstReply = root.children[1];
        if (isGemini) {
          if (round === 2) {
            firstReply.style.cssText = 'content-visibility:auto; contain-intrinsic-size:1000px; position:absolute; top:-20000px';
          }
          if (round === 4) {
            root.children[3].remove();
            firstReply.remove();
          }
        } else if (round === 3) {
          root.children[2].remove();
          root.children[0].remove();
        } else if (round === 4) {
          root.children[2].remove();
          root.children[1].remove();
        }
        if (round === 5) {
          // Restore earlier exchanges as new nodes, keeping the fourth in place.
          while (root.children.length > 2) root.firstElementChild.remove();
          root.prepend(...earlier);
        }
        append('user', prompt);
        const reply = append('assistant', 'Part ' + round);
        const stop = document.createElement('button');
        stop.setAttribute('aria-label', 'Stop generating');
        document.body.append(stop);
        window.finishReply = answer => {
          if (isGemini && round === 2) firstReply.removeAttribute('style');
          reply.textContent = answer;
          if (round <= 3) {
            earlier.push(root.lastElementChild.previousElementSibling.cloneNode(true),root.lastElementChild.cloneNode(true));
          }
          stop.remove();
        };
      };
    })()`,
    );
    const expected: string[] = [];
    for (let round = 1; round <= 6; round++) {
      const prompt = `List ${String(round <= 4 ? round : 1)}`;
      if (round === 6) {
        await click('[data-action="view-mode"][data-mode="original"]');
        await until(() => state().current?.panel === 'original', `${provider} opens Original view`);
        await evalVoid(
          longChat.contents,
          `(() => {
          const input = document.querySelector('textarea,[contenteditable]');
          if ('value' in input) input.value = 'List 1'; else input.textContent = 'List 1';
          document.querySelector('[aria-label="Send message"]').click();
        })()`,
        );
      } else {
        await sendText(prompt);
      }
      await until(
        () =>
          Boolean(
            state().current?.generating &&
            state().current?.messages.at(-1)?.content === `Part ${String(round)}`,
          ),
        `${provider} starts long reply ${String(round)}`,
      );
      assert.deepEqual(
        state().current?.messages.map(m => m.content),
        [...expected, prompt, `Part ${String(round)}`],
      );
      const answer = Array.from(
        { length: 80 },
        (_, i) => `Part ${String(round)} line ${String(i + 1)}`,
      ).join('\n');
      expected.push(prompt, answer);
      await evalVoid(longChat.contents, `window.finishReply(${JSON.stringify(answer)})`);
      await until(
        () => !state().current?.generating && state().current?.messages.at(-1)?.content === answer,
        `${provider} finishes long reply ${String(round)}`,
      );
      if (round === 6) await click('[data-action="view-mode"][data-mode="unified"]');
      await until(
        () =>
          evalBool(
            shellContents,
            `document.querySelector('#reply-state')?.textContent === 'Reply complete' &&
          document.querySelectorAll('.chat-turn').length === ${String(expected.length)} &&
          document.querySelector('#chat-status')?.textContent === '' && document.querySelector('#edit-missing')?.hidden`,
          ),
        `${provider} shows each turn once without a delivery warning after reply ${String(round)}`,
      );
      assert.deepEqual(
        await evalSchema(
          shellContents,
          `[...document.querySelectorAll('.chat-turn :is(.transcript-text,.answer-body)')].map(el => el.innerText)`,
          stringArraySchema,
        ),
        expected,
      );
      const lastKey = state().current?.liveKeys[expected.length - 1];
      assert.ok(lastKey);
      if (provider === CLAUDE_ID)
        assert.ok(lastKey.endsWith('/assistant/turn/exchange-' + String(round)));
      assert.equal(longChat.delivery, null);
      await longChat.pending;
      assert.deepEqual(
        (await archive.get(longChat.record.id)).messages.map(m => m.content),
        expected,
      );
    }
    const reopened = await dispatch('read', { id: longChat.record.id });
    assert.deepEqual(
      reopened.messages.map(m => m.content),
      expected,
    );
    results.push(
      `${provider}: isolated renderer, verified private label, transcript capture, re-lock, fresh-session resume, and archive merge passed.`,
      `${provider} kept four long exchanges and repeats from both views in Unified view and History.`,
    );
  }

  step('ChatGPT: a delayed send keeps the next draft and shows waiting');
  await dispatch('new', { provider: CHATGPT_ID });
  await until(
    () => Boolean(state().current?.verified && state().current?.composerReady),
    'private editor ready for delayed send',
  );
  const delayedSession = current();
  assert.ok(delayedSession);
  const delayed = delayedSession.contents;
  await evalVoid(delayed, 'window.fixtureDelay = 14000');
  const enterDraft = (text: string): Promise<void> =>
    evalVoid(
      shellContents,
      `(() => {
        const input = document.querySelector('#chat-draft');
        input.value = ${JSON.stringify(text)}; input.dispatchEvent(new Event('input'));
      })()`,
    );
  await enterDraft('Delayed message');
  await click('.send-chat');
  await enterDraft('My next message');
  await until(
    () => evalBool(shellContents, '!document.querySelector(".typing-row").hidden'),
    'waiting animation before provider echo',
  );
  const pendingClock = (await readProgress()).elapsed;
  await until(
    async () => (await readProgress()).elapsed !== pendingClock,
    'shared timer advances before the provider echo',
  );
  step('ChatGPT: reduced motion stops the waiting animation');
  shellContents.debugger.attach('1.3');
  try {
    for (const [preference, animation] of [
      ['reduce', 'none'],
      ['no-preference', 'reply-hover'],
    ] as const) {
      await shellContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: preference }],
      });
      await until(
        () =>
          evalBool(
            shellContents,
            `getComputedStyle(document.querySelector('.typing-orb')).animationName === ${JSON.stringify(animation)}`,
          ),
        'circle follows motion preference',
      );
      assert.equal(
        await evalString(
          shellContents,
          'getComputedStyle(document.querySelector(".typing-mark ellipse")).animationName',
        ),
        'none',
      );
      assert.ok(
        await evalBool(
          shellContents,
          'Number(document.querySelector(".typing-mark circle").getAttribute("cy")) < Number(document.querySelector(".typing-mark ellipse").getAttribute("cy"))',
        ),
      );
      if (preference === 'no-preference') {
        const motion = await evalSchema(
          shellContents,
          `(() => {
            const effect = document.querySelector('.typing-orb').getAnimations()[0].effect;
            const positions = effect.getKeyframes().map(frame => new DOMMatrix(frame.transform).m42);
            return { travel: Math.max(...positions) - Math.min(...positions), period: effect.getTiming().duration };
          })()`,
          motionSchema,
        );
        assert.ok(
          motion.travel >= 8 && motion.period <= 1500,
          'waiting motion is visible at chat scale',
        );
      }
    }
  } finally {
    shellContents.debugger.detach();
  }
  step('ChatGPT: a missing echo can be edited until it arrives');
  await until(
    () =>
      evalBool(
        shellContents,
        '!document.querySelector("#edit-missing").hidden && document.querySelector(".typing-row").hidden',
      ),
    'missing echo can be edited',
    16000,
  );
  await until(
    () =>
      evalBool(
        shellContents,
        'document.querySelector("#edit-missing").hidden && document.querySelector(".chat-turn.user")?.innerText === "Delayed message"',
      ),
    'late echo clears the delivery notice',
  );
  assert.equal(
    await evalString(shellContents, 'document.querySelector("#chat-draft").value'),
    'My next message',
  );
  step('ChatGPT: the kept draft sends');
  await evalVoid(delayed, 'window.fixtureDelay = 50');
  await until(
    async () =>
      Boolean(
        state().current?.messages.at(-1)?.content.includes('Select a gesture.') &&
        !state().current?.generating &&
        (await evalBool(
          shellContents,
          `(() => {
              const send = document.querySelector('.send-chat'), draft = document.querySelector('#chat-draft');
              if (send.disabled || draft.value !== 'My next message' || !document.querySelector('.typing-row').hidden) return false;
              send.click(); return draft.value === '' && document.querySelector('.reply-timer').textContent === '0:00';
            })()`,
        )),
      ),
    'send the preserved draft when the delayed reply finishes',
  );
  step('ChatGPT: two interactive results in one chat');
  await until(
    () => state().current?.count === 4 && Boolean(state().current?.liveKeys[3]),
    'second send with inline widget present',
  ).catch(async (error: unknown) => {
    const c = state().current;
    throw new Error(
      `${errorMessage(error)} ${JSON.stringify({
        count: c?.count,
        keys: c?.liveKeys,
        sending: c?.sending,
        generating: c?.generating,
        roles: c?.messages.map(m => m.role),
        submitted: current()?.submittedText,
        status: await evalString(
          shellContents,
          "document.querySelector('#chat-status').textContent",
        ),
      })}`,
    );
  });
  await evalVoid(
    shellContents,
    "document.querySelectorAll('.inline-result')[1].scrollIntoView({ block: 'center' })",
  );
  await until(
    () => current()?.panel === 'inline' && current()?.resultKey === state().current?.liveKeys[3],
    'second result appears inline on scroll',
  ).catch(async (error: unknown) => {
    const slots = await evalUnknown(
      shellContents,
      "[...document.querySelectorAll('.inline-result')].map(n => ({ key: n.dataset.key, top: n.getBoundingClientRect().top, height: n.offsetHeight }))",
    );
    throw new Error(
      `${errorMessage(error)} ${JSON.stringify({ slots, keys: state().current?.liveKeys, active: current()?.resultKey })}`,
    );
  });
  // Both replies have rendered their own controls. The fallback button is hidden.
  const gesture = (index: number) =>
    `document.querySelectorAll('.inline-result')[${String(index)}]?.querySelector('.widget-content')?.shadowRoot?.querySelector('#gesture')`;
  const selections = (first: string, second: string) =>
    evalBool(
      shellContents,
      `${gesture(0)}?.textContent === ${JSON.stringify(first)} && ${gesture(1)}?.textContent === ${JSON.stringify(second)}`,
    );
  await until(() => selections('Left edge', 'Left edge'), 'both inline guides have controls');
  await clickElement(shellContents, gesture(0));
  await until(
    () =>
      current()?.panel === 'inline' &&
      current()?.resultKey === state().current?.liveKeys[1] &&
      selections('Right edge', 'Left edge'),
    'clicking the first guide changes only its selection',
  ).catch(async (error: unknown) => {
    const slots = await evalUnknown(
      shellContents,
      "[...document.querySelectorAll('.inline-result')].map(n => ({ key: n.dataset.key, top: n.getBoundingClientRect().top, height: n.offsetHeight }))",
    );
    throw new Error(
      `${errorMessage(error)} ${JSON.stringify({ slots, keys: state().current?.liveKeys, active: current()?.resultKey, panel: current()?.panel })}`,
    );
  });
  step('ChatGPT: a tall result, wheel scrolling and reading position');
  await editInlineResult(
    delayed,
    until,
    'the inline widget grows to 1400px',
    "(document.querySelector('[data-just-chat-result] iframe').style.height = '1400px', document.querySelector('[data-just-chat-result] iframe').contentDocument.body.style.minHeight = '1400px')",
  );
  await until(() => (state().current?.resultHeight ?? 0) > 1400, 'natural widget height').catch(
    async (error: unknown) => {
      const rects = await evalUnknown(
        delayed,
        "[...document.querySelectorAll('[data-message-author-role=assistant]')].map(n => ({ height: n.offsetHeight, frame: n.querySelector('iframe')?.offsetHeight, mode: n.dataset.justChatResult }))",
      );
      throw new Error(
        `${errorMessage(error)} ${JSON.stringify({ rects, height: current()?.resultHeight, active: current()?.resultKey, keys: current()?.liveKeys })}`,
      );
    },
  );
  await evalVoid(shellContents, "document.querySelector('.chat-scroll').scrollTop = 350");
  await checkBounds();
  await until(
    () =>
      evalBool(
        delayed,
        "document.querySelector('[data-just-chat-result]')?.getBoundingClientRect().top === 0 && window.scrollY === 0",
      ),
    'scrolled widget clips above the transcript',
  );
  await checkLiveScroll(delayed, shellContents);
  const scrollPosition = (): Promise<number> =>
    evalNumber(shellContents, "document.querySelector('.chat-scroll').scrollTop");
  const initialTop = await scrollPosition();
  const guestViewport = await readInlineResult(
    delayed,
    until,
    'guest viewport before the transcript scrolls',
    "({ height: innerHeight, y: scrollY, top: document.querySelector('[data-just-chat-result]').getBoundingClientRect().top })",
    z.unknown(),
  );
  // A scroll in the transcript must translate the whole guest with its message.
  // Its viewport and the provider's own scroll position stay fixed.
  await evalVoid(shellContents, "document.querySelector('.chat-scroll').scrollTop += 110");
  await checkBounds();
  assert.equal(await scrollPosition(), initialTop + 110);
  assert.deepEqual(
    await readInlineResult(
      delayed,
      until,
      'guest viewport after the transcript scrolls',
      "({ height: innerHeight, y: scrollY, top: document.querySelector('[data-just-chat-result]').getBoundingClientRect().top })",
      z.unknown(),
    ),
    guestViewport,
  );
  await evalVoid(
    delayed,
    "document.querySelectorAll('.markdown')[1].append(' More streamed text.')",
  );
  await until(
    () => Boolean(state().current?.messages.at(-1)?.content.includes('More streamed text.')),
    'streamed text after scrolling back',
  );
  assert.equal(await scrollPosition(), initialTop + 110);
  const pointer = await evalSchema(
    shellContents,
    `(() => {
      const card = document.querySelector('.inline-result[data-live] .widget-content'), rect = card.getBoundingClientRect();
      const scroller = document.querySelector('.chat-scroll').getBoundingClientRect();
      const x = Math.round(rect.x + 10), y = Math.round(Math.max(rect.top, scroller.top) + 20);
      return { x, y, hit: document.elementFromPoint(x, y)?.tagName ?? null };
    })()`,
    pointerHitSchema,
  );
  assert.equal(pointer.hit, 'DIV', 'the unified reply receives pointer input');
  shellContents.debugger.attach();
  try {
    await shellContents.debugger.sendCommand('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: pointer.x,
      y: pointer.y,
      deltaX: 0,
      deltaY: 84,
    });
    await until(
      async () => (await scrollPosition()) > initialTop + 110,
      'wheel over the widget scrolls the transcript',
    );
  } finally {
    shellContents.debugger.detach();
  }
  assert.equal(await evalNumber(delayed, 'scrollY'), 0);
  step('ChatGPT: a long embedded document has one scrollbar');
  await editInlineResult(
    delayed,
    until,
    'a long page is added to the inline widget',
    `(() => {
      const frame = document.querySelector('[data-just-chat-result] iframe');
      const longPage = frame.contentDocument.createElement('div');
      longPage.style.height = '1650px'; frame.contentDocument.body.append(longPage);
    })()`,
  );
  await until(
    () =>
      evalBool(
        shellContents,
        `(() => {
          const local = document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot?.querySelector('[data-embedded-widget]');
          return Boolean(local) && local.clientHeight > 1650 && local.scrollHeight <= local.clientHeight + 1;
        })()`,
      ),
    'the transcript accommodates a long embedded document without a second scrollbar',
  );
  step('ChatGPT: an inline result matches light and dark');
  const modeBeforeTest: AppearanceMode = nativeTheme.themeSource;
  try {
    for (const mode of ['light', 'dark'] as const) {
      await dispatch('appearance', { mode });
      const shellPaper = await evalString(
        shellContents,
        "getComputedStyle(document.querySelector('.provider-surface')).backgroundColor",
      );
      await until(
        () =>
          evalBool(
            delayed,
            `(() => {
              const root = document.querySelector('[data-just-chat-result]');
              if (!root) return false;
              const doc = root.querySelector('iframe').contentDocument;
              return getComputedStyle(root.querySelector('.markdown')).backgroundColor === ${JSON.stringify(shellPaper)}
                && doc.defaultView.getComputedStyle(doc.body).backgroundColor === ${JSON.stringify(shellPaper)}
                && doc.querySelector('#gesture').dataset.jcPaper === 'selected'
                && doc.defaultView.getComputedStyle(doc.querySelector('#gesture')).color !== doc.defaultView.getComputedStyle(doc.querySelector('#gesture')).backgroundColor;
            })()`,
          ),
        `inline text and embedded control match ${mode} chat`,
      );
    }
  } finally {
    await dispatch('appearance', { mode: modeBeforeTest });
  }
  step('ChatGPT: a streaming reply does not move the reader');
  await evalVoid(
    shellContents,
    "document.querySelector('.chat-scroll').scrollTop = document.querySelector('.chat-scroll').scrollHeight",
  );
  await clickElement(shellContents, gesture(1));
  await until(
    () =>
      current()?.resultKey === state().current?.liveKeys[3] &&
      (current()?.resultHeight ?? 0) > 0 &&
      selections('Right edge', 'Right edge'),
    'clicking the second guide preserves the first selection',
  ).catch(async (error: unknown) => {
    const geometry = await evalUnknown(
      shellContents,
      "(() => { const s = document.querySelector('.chat-scroll'); return { top: s.scrollTop, max: s.scrollHeight - s.clientHeight, slots: [...s.querySelectorAll('.inline-result')].map(n => [n.dataset.key, n.offsetHeight, n.getBoundingClientRect().top]) }; })()",
    );
    throw new Error(
      `${errorMessage(error)} ${JSON.stringify({ geometry, key: current()?.resultKey, keys: state().current?.liveKeys })}`,
    );
  });
  await checkBounds();
  await evalVoid(
    shellContents,
    "const timeline = document.querySelector('.chat-scroll'); timeline.scrollTop = timeline.scrollHeight - timeline.clientHeight - 12",
  );
  const readingPosition = await scrollPosition();
  await evalVoid(
    delayed,
    "document.querySelectorAll('.markdown')[1].append(Object.assign(document.createElement('p'), { textContent: 'A much longer reply. '.repeat(150) }))",
  );
  await until(
    () => Boolean(state().current?.messages.at(-1)?.content.includes('A much longer reply.')),
    'last paragraph streamed',
  );
  await checkBounds();
  assert.equal(
    await scrollPosition(),
    readingPosition,
    'streaming leaves the reader near the end in place',
  );
  step('ChatGPT: choices and tables paint while scrolling');
  await checkInteractiveReply(delayed, shellContents, state);
  step('ChatGPT: results at phone sizes');
  await checkWidgetHandoff(delayed, shellContents, until, path.join(output, 'phone-resolution'));
  step('ChatGPT: a changed account asks to send again');
  await evalVoid(delayed, 'window.fixtureAccountChanged = true');
  await enterDraft('Account change test');
  await until(
    () => evalBool(shellContents, '!document.querySelector(".send-chat").disabled'),
    'composer ready',
  );
  await click('.send-chat');
  await until(
    () =>
      evalBool(
        shellContents,
        'document.querySelector("#chat-status").textContent.includes("account changed") && !document.querySelector("#edit-missing").hidden',
      ),
    'provider resend notice in the chat',
  ).catch(async (error: unknown) => {
    const alert = await evalUnknown(delayed, 'document.querySelector("#fixture-alert")?.innerText');
    const status = await evalString(
      shellContents,
      'document.querySelector("#chat-status").textContent',
    );
    throw new Error(
      `${errorMessage(error)} ${JSON.stringify({
        alert,
        status,
        accountChanged: current()?.accountChanged,
        submitted: current()?.submittedText,
        roles: state().current?.messages.map(m => m.role),
      })}`,
    );
  });
  // The notice can reach the app before the snapshot that adds the prompt to the chat. A prompt
  // added later scrolls the new turn into view, so wait for it before the count and scroll checks.
  await until(
    () =>
      !state().current?.sending &&
      state().current?.messages.at(-1)?.content === 'Account change test',
    'prompt behind the account notice is in the chat',
  );
  const countBeforeEdit = state().current?.count;
  await click('#edit-missing');
  assert.equal(
    await evalString(shellContents, 'document.querySelector("#chat-draft").value'),
    'Account change test',
  );
  assert.equal(state().current?.count, countBeforeEdit);
  results.push(
    'Delayed delivery preserves the next draft and reconciles the late echo. Only the logo circle moves, and reduced motion stops it. Multiple widgets switch inline and clip to the transcript.',
  );
  step('ChatGPT: switching views keeps the scroll position');
  // Dedicated Original <-> Unified toggle verification: scroll restoration, live message
  // capture while in Original view, toggling during generation, and switching from result panel.
  await evalVoid(shellContents, "document.querySelector('.chat-scroll').scrollTop = 180");
  const scrollBeforeOriginal = await scrollPosition();
  assert.ok(scrollBeforeOriginal > 0, 'long transcript is scrolled before toggling to Original');
  await click('[data-action="view-mode"][data-mode="original"]');
  await until(() => state().current?.panel === 'original', 'toggles long chat to Original view');
  await checkBounds();
  await click('[data-action="view-mode"][data-mode="unified"]');
  await until(() => state().current?.panel !== 'original', 'returns from Original to Unified view');
  assert.equal(
    await scrollPosition(),
    scrollBeforeOriginal,
    'returning from Original view restores the Unified scroll position',
  );
  step('Claude: sending from Original view');
  await dispatch('new', { provider: CLAUDE_ID });
  await until(
    () => state().current?.provider === CLAUDE_ID && Boolean(state().current?.verified),
    'fresh Claude chat for Original-view live capture check',
  );
  const originalSession = current();
  assert.ok(originalSession);
  await click('[data-action="view-mode"][data-mode="original"]');
  await until(() => state().current?.panel === 'original', 'switches fresh chat to Original view');
  await checkBounds();
  await evalVoid(
    originalSession.contents,
    `(() => {
      window.fixtureDelay = 150;
      window.fixtureGenerateMs = 1500;
      const box = document.querySelector('[contenteditable]');
      box.textContent = 'Sent directly in original view';
      document.querySelector('[aria-label="Send message"]').click();
    })()`,
  );
  await until(
    () => Boolean(state().current?.generating),
    'Original view starts generation and keeps generating state updated',
  );
  assert.equal(
    (await readProgress()).visible,
    false,
    'Unified typing indicator stays hidden while in Original view',
  );
  await click('[data-action="view-mode"][data-mode="unified"]');
  await until(async () => {
    const progress = await readProgress();
    return Boolean(
      state().current?.generating && progress.visible && progress.placed && progress.single,
    );
  }, 'returning to Unified during generation shows the shared logo and timer above the composer');
  await until(
    () =>
      !state().current?.generating &&
      state().current?.count === 2 &&
      evalBool(
        shellContents,
        '!document.querySelector(".chat-thread.writing") && document.querySelector(".answer-body")?.textContent.includes("Select a gesture.")',
      ),
    'reply started in Original view finishes and archives in Unified view',
  );
  assert.equal(
    (await readProgress()).visible,
    false,
    'shared indicator hides once the reply finishes',
  );
  const liveKey = state().current?.liveKeys[1];
  assert.ok(liveKey, 'expected liveKey for result panel handoff check');
  await dispatch('panel', { id: originalSession.record.id, mode: 'result', key: liveKey });
  await until(() => state().current?.panel === 'result', 'opens isolated original answer panel');
  await click('[data-action="view-mode"][data-mode="original"]');
  await until(
    () => state().current?.panel === 'original' && current()?.resultStyle === null,
    'Original toggle upgrades from isolated result panel to full provider webpage',
  );
  await checkBounds();
  await click('[data-action="view-mode"][data-mode="unified"]');
  await until(() => current()?.panel === 'inline', 'Unified toggle returns from Original view');
  results.push(
    'The Unified/Original toggle switches cleanly between the unified chat UI and the unmodified provider webpage while preserving drafts, scroll position, privacy guards, and local archiving.',
  );
  step('Settings page renders');
  await dispatch('screen', { screen: 'privacy' });
  await until(
    () => evalBool(shellContents, 'Boolean(document.querySelector(".privacy-page"))'),
    'privacy screen',
  );
  await capture('privacy.png');
  step('An unsaved reply asks before switching, closing or quitting');
  await checkSaveRecovery(context);
  results.push(
    'An unsettled reply prompts before switching, closing or quitting. Staying keeps the chat open and discarding preserves saved text.',
  );
  step('The window stayed hidden and the app logged no errors');
  if (hiddenCheck) assert.ok(!win.isVisible() && !win.isFocused());
  assert.deepEqual(shellErrors, []);
  results.push(
    'No renderer console errors. All provider responses in this smoke test were fixtures; no live requests or user accounts were used.',
  );
  await writeFile(
    path.join(output, 'desktop-smoke.json'),
    JSON.stringify(
      {
        electron: process.versions.electron,
        hiddenWindow: hiddenCheck,
        results,
        checkedAt: new Date().toISOString(),
        liveProviderVerification: false,
      },
      null,
      2,
    ),
  );
  // Test records are isolated from the real archive.
  await rm(archive.directory, { recursive: true, force: true });
  await archive.init();
  await refresh();
}

async function checkLiveScroll(guest: WebContents, host: WebContents): Promise<void> {
  const original = await evalNumber(host, "document.querySelector('.chat-scroll').scrollTop");
  await editInlineResult(
    guest,
    until,
    'scroll marker is added to the inline widget',
    `(() => {
      const doc = document.querySelector('[data-just-chat-result] iframe').contentDocument;
      const ns = 'http://www.w3.org/2000/svg', svg = doc.createElementNS(ns, 'svg'), rect = doc.createElementNS(ns, 'rect');
      svg.id = 'scroll-marker'; svg.setAttribute('width', '100'); svg.setAttribute('height', '240');
      svg.style.cssText = 'display:block;margin-top:760px'; rect.setAttribute('width', '100'); rect.setAttribute('height', '240');
      svg.append(rect); doc.body.append(svg);
    })()`,
  );
  const root = "document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot";
  const marker = `${root}?.querySelector('#scroll-marker')`;
  await until(() => evalBool(host, `Boolean(${marker})`), 'local diagram mounted');
  const markerPosition = () =>
    evalSchema(
      host,
      `(() => {
        const rect = ${marker}.getBoundingClientRect();
        return { x: Math.round(rect.left + 40), y: Math.round(rect.top + 100) };
      })()`,
      pointSchema,
    );
  const sample = async (
    point: { x: number; y: number },
    rgb: readonly [number, number, number],
  ): Promise<void> => {
    const frame = await host.capturePage();
    const bitmap = frame.crop({ ...point, width: 3, height: 3 }).toBitmap();
    const actual: readonly [number, number, number] = [
      bitmap[2] ?? 0,
      bitmap[1] ?? 0,
      bitmap[0] ?? 0,
    ];
    assert.ok(
      actual.every((n, i) => Math.abs(n - (rgb[i] ?? 0)) < 8),
      `local diagram at its actual coordinates: ${JSON.stringify({ point, expected: rgb, actual })}`,
    );
  };
  host.debugger.attach();
  try {
    const samples: readonly (readonly [number, readonly [number, number, number]])[] = [
      [0, [17, 139, 102]],
      [90, [196, 78, 31]],
      [-70, [42, 102, 187]],
    ];
    for (const [offset, rgb] of samples) {
      await editInlineResult(
        guest,
        until,
        'scroll marker changes color',
        `document.querySelector('[data-just-chat-result] iframe').contentDocument.querySelector('#scroll-marker rect').style.fill = 'rgb(${rgb.join(',')})'`,
      );
      await until(
        () =>
          evalBool(
            host,
            `getComputedStyle(${marker}.firstElementChild).fill === 'rgb(${rgb.join(', ')})'`,
          ),
        'diagram redraw arrived',
      );
      await evalVoid(
        host,
        `(() => {
          const scroll = document.querySelector('.chat-scroll'), rect = ${marker}.getBoundingClientRect();
          scroll.scrollTop += rect.top + 100 - scroll.getBoundingClientRect().top - 200 + ${String(offset)};
        })()`,
      );
      await evalVoid(
        host,
        'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))',
      );
      const point = await markerPosition();
      await sample(point, rgb);
      const wheelStart = await evalNumber(host, "document.querySelector('.chat-scroll').scrollTop");
      await host.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        ...point,
        deltaX: 0,
        deltaY: offset > 0 ? -30 : 30,
      });
      await until(
        async () =>
          (await evalNumber(host, "document.querySelector('.chat-scroll').scrollTop")) !==
          wheelStart,
        'wheel passes from diagram to transcript',
      );
      await sample(await markerPosition(), rgb);
      await new Promise(resolve => setTimeout(resolve, 220));
      await sample(await markerPosition(), rgb);
      assert.equal(await evalNumber(guest, 'scrollY'), 0);
    }
  } finally {
    host.debugger.detach();
    await evalVoid(host, `document.querySelector('.chat-scroll').scrollTop = ${String(original)}`);
  }
}

async function checkInteractiveReply(
  guest: WebContents,
  shellContents: WebContents,
  state: () => PublicState,
): Promise<void> {
  await editInlineResult(
    guest,
    until,
    'choices and reference table are added to the inline result',
    `(() => {
      const section = document.createElement('section');
      section.innerHTML = '<div id="choices"><button aria-pressed="true" style="background:white">Home</button><button aria-pressed="false" style="background:#111">Lock</button><button disabled>Unavailable</button><button aria-pressed="false" style="background:orange">App</button></div><div id="visual-choices"><button class="primary">Left</button><button class="secondary">Right</button></div><h3>Quick reference</h3><table><tr><th>Gesture</th><th>Result</th></tr><tr><td>Bottom edge</td><td>App grid</td></tr></table><p>End of reference.</p>';
      section.querySelector('#choices').onclick = e => {
        for (const b of e.currentTarget.querySelectorAll('[aria-pressed]')) b.setAttribute('aria-pressed', String(b === e.target));
      };
      section.querySelector('#visual-choices').onclick = e => {
        for (const b of e.currentTarget.children) b.className = b === e.target ? 'primary' : 'secondary';
      };
      document.querySelector('[data-just-chat-result]').append(section);
    })()`,
  );
  const states = (selector: string) =>
    evalSchema(
      guest,
      `[...document.querySelector(${JSON.stringify(selector)}).children].map(b => b.dataset.jcPaper ?? '')`,
      stringArraySchema,
    );
  await until(
    async () => (await states('#choices')).join() === 'selected,control,disabled,control',
    'selected, available and disabled controls',
  );
  const colors = () =>
    evalSchema(
      guest,
      "Array.from(document.querySelector('#choices').children, b => getComputedStyle(b).backgroundColor)",
      stringArraySchema,
    );
  const initial = await colors();
  assert.equal(initial[1], initial[3], 'all available choices share one fill');
  assert.equal(new Set(initial).size, 3);
  await evalVoid(guest, "document.querySelector('#choices button:nth-child(2)').click()");
  await until(
    async () => (await states('#choices')).join() === 'control,selected,disabled,control',
    'the highlight follows the selection',
  );
  assert.deepEqual(await colors(), [initial[1], initial[0], initial[2], initial[1]]);
  await evalVoid(guest, "document.querySelector('#visual-choices button:last-child').click()");
  await until(
    async () => (await states('#visual-choices')).join() === 'control,selected',
    'CSS-only selection follows a transferred style',
  );
  await evalVoid(guest, "document.querySelector('#visual-choices button').click()");
  await until(
    async () => (await states('#visual-choices')).join() === 'selected,control',
    'CSS-only choice switches back',
  );
  await until(
    () =>
      evalBool(
        shellContents,
        "document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot?.querySelector('section table')?.textContent.includes('App grid')",
      ),
    'read-only reference table rendered in the transcript',
  );
  const version = state().current?.panelVersion;
  await evalVoid(
    shellContents,
    "window.referenceTable = document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot?.querySelector('section table'); window.referenceTable.scrollIntoView({ block: 'center' })",
  );
  for (const offset of [-24, 16, -12, 20]) {
    await evalVoid(
      shellContents,
      `document.querySelector('.chat-scroll').scrollBy(0, ${String(offset)})`,
    );
    const label = await evalSchemaOrNull(
      shellContents,
      `(() => {
        const cell = window.referenceTable.querySelector('td'), range = document.createRange();
        range.selectNodeContents(cell);
        const rect = range.getBoundingClientRect();
        if (cell.isConnected && cell.contains(cell.getRootNode().elementFromPoint(rect.left + 2, rect.top + 2))) {
          return { x: Math.floor(rect.x), y: Math.floor(rect.y), width: Math.ceil(rect.width), height: Math.ceil(rect.height) };
        }
        return null;
      })()`,
      rectSchema,
    );
    assert.ok(label, 'the same table stays visible while scrolling in either direction');
    // Sample a presented frame. Offscreen Chromium can deliver the previous
    // compositor frame immediately after a JavaScript scroll.
    await evalVoid(
      shellContents,
      'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))',
    );
    const shot = await shellContents.capturePage();
    const pixels = shot.crop(label).toBitmap();
    let brightest = 0;
    let darkest = 255;
    for (let i = 0; i < pixels.length; i += 4) {
      const green = pixels[i + 1] ?? 0;
      brightest = Math.max(brightest, green);
      darkest = Math.min(darkest, green);
    }
    if (brightest - darkest <= 60) {
      await writeFile(path.join(app.getPath('temp'), 'justchat-reference-frame.png'), shot.toPNG());
      throw new Error(
        `Missing painted table cell ${JSON.stringify({ label, size: shot.getSize(), brightest, darkest, offset })}`,
      );
    }
  }
  assert.equal(state().current?.panelVersion, version);
  await editInlineResult(
    guest,
    until,
    'reference table cell changes',
    "document.querySelector('[data-just-chat-result] section table td').textContent = 'Top edge'",
  );
  await until(
    () =>
      evalBool(
        shellContents,
        "document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot?.querySelector('section table')?.textContent.includes('Top edge')",
      ),
    'reference table updates from the provider',
  );
  await editInlineResult(
    guest,
    until,
    'reference table gains a control',
    "document.querySelector('[data-just-chat-result] section table th').append(document.createElement('button'))",
  );
  await until(
    () =>
      evalBool(
        shellContents,
        "Boolean(document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot?.querySelector('section table th button'))",
      ),
    'a table gaining controls returns to the live document',
  );
  await editInlineResult(
    guest,
    until,
    'embedded reference table replaces the choices',
    `(() => {
      const root = document.querySelector('[data-just-chat-result]');
      root.querySelector('#choices').parentElement.remove();
      const doc = root.querySelector('iframe').contentDocument;
      const table = doc.createElement('div'); table.setAttribute('role', 'table');
      table.innerHTML = '<div role="row"><div role="columnheader">Gesture</div></div><div role="row"><div role="cell">Left edge swipe</div></div>';
      doc.body.append(table);
    })()`,
  );
  await until(
    () =>
      evalBool(
        shellContents,
        "document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot?.querySelector('[role=cell]')?.textContent === 'Left edge swipe'",
      ),
    'an embedded reference table follows the same scrolling path',
  );
}

export async function runLiveCheck({
  dispatch,
  current,
  state,
  developmentRoot,
}: LiveCheckContext): Promise<void> {
  const output = path.join(developmentRoot, 'tooling', 'verification');
  await mkdir(output, { recursive: true });
  const results: Record<string, unknown>[] = [];
  for (const provider of PROVIDER_IDS) {
    await dispatch('new', { provider });
    const active = current();
    if (!active) throw new Error('Active provider missing.');
    const contents = active.contents;
    // Wait for sign-in controls or the app shell, without entering any prompt.
    await until(
      () =>
        evalBool(
          contents,
          'Boolean(document.querySelector("button, input, [role=textbox]"))',
        ).catch(() => false),
      `${provider} page controls`,
      12000,
    ).catch(() => undefined);
    await evalVoid(
      contents,
      'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
    ).catch(() => undefined);
    const page = await evalUnknown(
      contents,
      '({ title: document.title, url: location.href, hasPassword: Boolean(document.querySelector("input[type=password]")), hasComposer: Boolean(document.querySelector("[contenteditable=true], #prompt-textarea")), visibleText: document.body.innerText.slice(0, 1400) })',
    ).catch((error: unknown) => ({ error: errorMessage(error) }));
    const pageObj = typeof page === 'object' && page !== null ? page : { page };
    const entry: Record<string, unknown> = {
      provider,
      ...pageObj,
      privateIndicatorDetected: state().current?.verified ?? false,
      error: state().error || null,
    };
    results.push(entry);
    try {
      await writeFile(
        path.join(output, `${provider}-signed-out.png`),
        (await contents.capturePage()).toPNG(),
      );
    } catch (error: unknown) {
      entry['captureError'] = errorMessage(error);
    }
  }
  await writeFile(
    path.join(output, 'live-signed-out.json'),
    JSON.stringify(
      {
        results,
        checkedAt: new Date().toISOString(),
        messagesSent: 0,
        signedInVerification: false,
      },
      null,
      2,
    ),
  );
}
