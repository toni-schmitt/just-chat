import assert from 'node:assert/strict';
import type { WebContents } from 'electron';
import type { SmokeContext } from '../src/desktop/test-hooks.ts';
import { CHATGPT_ID, type ProviderId } from '../src/shared/ids.ts';
import {
  IPC_CHANNELS,
  providerReplyArgsSchema,
  type ProviderCommandRequest,
} from '../src/shared/ipc.ts';
import { clickLiveWidget } from './claude-sailfish.ts';
import { evalBool, evalString, evalVoid } from './eval-helpers.ts';
import { liveWidgetFrame, type UntilFn } from './inline-result.ts';

function press(shell: WebContents, keyCode: string, shortcut = false): void {
  const modifier = process.platform === 'darwin' ? 'meta' : 'control';
  const modifiers: ('meta' | 'control')[] = shortcut ? [modifier] : [];
  shell.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  if (!shortcut && keyCode.length === 1) shell.sendInputEvent({ type: 'char', keyCode });
  shell.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
}

const draft = "document.querySelector('#chat-draft')";
const focused =
  "document.activeElement.id === 'chat-draft' && document.activeElement.checkVisibility()";

export async function checkPreviewKeyboard(
  provider: ProviderId,
  { dispatch, current, shellContents: shell }: SmokeContext,
  until: UntilFn,
): Promise<void> {
  await dispatch('new', { provider });
  const session = current();
  assert.ok(session);
  const guest = session.contents;
  await until(() => session.verified && session.composerReady, 'ready for keyboard input');
  const guide = '<button onclick="this.textContent = Number(this.textContent) + 1">0</button>';
  const wrapped = `<iframe sandbox="allow-scripts" src="data:text/html,${encodeURIComponent(guide)}"></iframe>`;
  await evalVoid(
    guest,
    `window.fixtureDelay = 0;
    window.fixtureStream = answer => {
      answer.dataset.messageAuthorRole = 'assistant';
      answer.innerHTML = '<div class="markdown">Choose an edge.</div><button type="button">Left edge</button><iframe title="Guide" sandbox="allow-scripts"></iframe>';
      const frame = answer.querySelector('iframe');
      frame.srcdoc = window.guide;
      if (window.fixtureMessageId === 'tablet') {
        const wrapper = document.createElement('div');
        wrapper.style.cssText = 'height:150px;overflow:hidden';
        frame.replaceWith(wrapper);
        wrapper.append(frame);
      }
      document.querySelector('#messages').append(answer);
    }; void 0`,
  );
  const add = async (id: string) => {
    const previous = session.resultKey;
    const source = provider === CHATGPT_ID && id === 'phone' ? wrapped : guide;
    await evalVoid(
      guest,
      `window.fixtureMessageId = ${JSON.stringify(id)}; window.guide = ${JSON.stringify(source)}`,
    );
    await dispatch('send', { id: session.record.id, text: `Show a ${id} guide` });
    await until(
      async () =>
        session.reply.status === 'complete' &&
        session.resultKey !== previous &&
        Boolean(await liveWidgetFrame(guest, shell)),
      `${provider} opens the ${id} guide`,
    );
    const frame = await liveWidgetFrame(guest, shell);
    assert.ok(frame);
    return frame;
  };
  const first = await add('phone');
  const firstKey = session.resultKey;
  const firstVersion = session.panelVersion;
  const second = await add('tablet');
  const secondKey = session.resultKey;
  const version = session.panelVersion;
  const button = "document.querySelector('button')";
  await clickLiveWidget(guest, shell, first, button);
  await clickLiveWidget(guest, shell, second, button);
  const stale = [
    ['previous-session', firstVersion, firstKey],
    [session.sessionId, version, firstKey],
    [session.sessionId, firstVersion, firstKey + '-removed'],
  ];
  const expectRejection = async (activate: () => void | Promise<void>, label: string) => {
    let rejected = false;
    const onReply = (_event: unknown, ...args: unknown[]): void => {
      const reply = providerReplyArgsSchema.safeParse(args);
      if (reply.success && reply.data[2]?.canFocusWidget === false) rejected = true;
    };
    guest.ipc.on(IPC_CHANNELS.providerReply, onReply);
    try {
      await activate();
      await until(() => rejected, label);
    } finally {
      guest.ipc.off(IPC_CHANNELS.providerReply, onReply);
    }
  };
  await expectRejection(() => {
    guest.send(IPC_CHANNELS.providerCommand, {
      id: 'retired-slot',
      action: 'prepare-widget-focus',
      value: { key: firstKey, slot: 'retired' },
      expiresAt: Date.now() + 3000,
    } satisfies ProviderCommandRequest);
  }, 'the provider rejects a retired slot');
  assert.ok(
    await evalBool(
      shell,
      `Promise.all(${JSON.stringify(stale)}.map(args => window.justChat.focusWidget(...args)))
        .then(results => results.every(ready => ready === false))`,
    ),
    'the shell receives a rejection for every stale request',
  );
  assert.ok(guest.focusedFrame === second, 'stale focus requests leave the active guide alone');
  const focusReply = async (index: number, key: string): Promise<void> => {
    await evalVoid(shell, `document.querySelectorAll('.inline-result')[${String(index)}].focus()`);
    press(shell, key);
  };
  const tab = async (): Promise<void> => {
    guest.debugger.attach('1.3');
    try {
      for (const type of ['rawKeyDown', 'keyUp']) {
        await guest.debugger.sendCommand('Input.dispatchKeyEvent', {
          type,
          key: 'Tab',
          code: 'Tab',
          windowsVirtualKeyCode: 9,
        });
      }
    } finally {
      guest.debugger.detach();
    }
  };
  // Both guides remember a click on their last button. Send Tab at each
  // step of the handoff, even before the inner document receives focus.
  const outer = first.parent;
  assert.ok(outer);
  for (const [index, frame, key, entry] of [
    [0, first, 'Enter', guest.mainFrame],
    [1, second, 'Space', second],
    [0, first, 'Space', outer],
    [1, second, 'Enter', guest.mainFrame],
    [0, first, 'Enter', first],
  ] as const) {
    await evalVoid(
      entry,
      `window.entered = new Promise(resolve => {
        const timer = setTimeout(() => resolve(false), 5000);
        window.addEventListener('focus', () => { clearTimeout(timer); resolve(true) }, { once: true });
      }); void 0`,
    );
    await focusReply(index, key);
    assert.ok(
      await evalBool(entry, 'window.entered'),
      `${key} starts entering the requested guide`,
    );
    await tab();
    await until(
      () => evalBool(frame, `document.hasFocus() && document.activeElement === ${button}`),
      'an immediate Tab starts at the first control in the requested guide',
    );
    assert.equal(session.panelVersion, version, 'keyboard focus does not reopen a reply');
  }
  await tab();
  await until(
    () => evalBool(second, `document.hasFocus() && document.activeElement === ${button}`),
    'Tab continues into the next guide',
  );
  await tab();
  await until(() => evalBool(shell, focused), 'Tab skips the covered provider page');
  await focusReply(1, 'Enter');
  await until(() => guest.focusedFrame === second, 'Enter focuses the later guide');
  // The earlier click left Chromium's tab order at the last button.
  await tab();
  await until(
    () => evalBool(second, `document.hasFocus() && document.activeElement === ${button}`),
    'Tab enters a previously used guide from the start',
  );
  await tab();
  await until(() => evalBool(shell, focused), 'Tab reaches the Unified composer');

  // The slot can keep its cached height after the live preview disappears.
  const marker =
    "document.querySelector('.widget-content').shadowRoot.querySelector('[data-live-frame]')";
  const onReply = "document.activeElement === document.querySelector('.inline-result')";
  const trackActivation = `window.activationSeen = false;
    window.addEventListener('activate-result', () => { window.activationSeen = true }, { once: true })`;
  await evalVoid(
    shell,
    `${marker}.style.display = 'none'; window.dispatchEvent(new Event('resize')); ${trackActivation}`,
  );
  await focusReply(0, 'Enter');
  await until(() => evalBool(shell, 'window.activationSeen'), 'Enter activates the hidden reply');
  await evalVoid(shell, "window.justChat.invoke('state')");
  assert.equal(session.panelVersion, version, 'a hidden guide does not reopen');
  assert.ok(await evalBool(shell, onReply), 'activating a hidden guide leaves focus on its reply');
  await evalVoid(shell, `${marker}.style.display = ''; window.dispatchEvent(new Event('resize'))`);

  // The provider removes the first answer during activation. Reopening it
  // used to close the selected answer before the missing one could open.
  await evalVoid(
    guest,
    `(() => {
    const older = document.querySelector('[data-message-id=phone]');
    const remove = () => older.remove();
    older.querySelector('iframe').addEventListener('focus', remove, { once: true });
    document.querySelector('[data-just-chat-result=inline]').addEventListener('beforetoggle', remove, { once: true });
  })()`,
  );
  await focusReply(0, 'Enter');
  await until(
    async () =>
      first.detached &&
      (await evalBool(shell, "document.querySelectorAll('.inline-result').length === 1")) &&
      (await liveWidgetFrame(guest, shell)) === second,
    'the other guide stays visible when the focused answer disappears',
  );
  assert.equal(session.panelVersion, version, 'neither guide needed to reopen');
  await evalVoid(shell, "document.querySelector('[data-mode=original]').click()");
  await until(() => session.panel === 'original', 'switch to Original after removal');
  // Activate as soon as the slot returns, before the new binding arrives.
  const restoreAndFocus = (): Promise<void> =>
    evalVoid(
      shell,
      `(() => {
      const unsubscribe = window.justChat.subscribe(({ current }) => {
        const slot = document.querySelector('.inline-result');
        if (current?.panel === 'original' || !slot?.checkVisibility()) return;
        unsubscribe();
        slot.focus();
        slot.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      document.querySelector('[data-mode=unified]').click();
    })()`,
    );
  await restoreAndFocus();
  await until(
    async () => guest.focusedFrame === second && (await liveWidgetFrame(guest, shell)) === second,
    'the surviving guide receives the pending focus request in Unified',
  );
  await tab();
  await until(() => evalBool(second, `document.activeElement === ${button}`), 'Tab after restore');
  assert.equal(await evalString(second, `${button}.textContent`), '1');
  await clickLiveWidget(guest, shell, second, button);
  assert.equal(await evalString(second, `${button}.textContent`), '2');

  // A slow guide can finish after the transcript settles without changing
  // the size of its wrapper. Enter must not strand the next guide.
  const third = await add('watch');
  const onControl =
    "document.querySelector('.widget-content').shadowRoot.activeElement?.textContent === 'Left edge'";
  for (const destination of ['guide', 'composer', 'control', 'back']) {
    await evalVoid(shell, "document.querySelector('[data-mode=original]').click()");
    await until(() => session.panel === 'original', 'switch to Original before a delayed guide');
    await evalVoid(second, `window.savedButton = ${button}; document.body.replaceChildren()`);
    await restoreAndFocus();
    await until(
      () =>
        session.resultKey === secondKey &&
        evalBool(
          second,
          "document.documentElement.dataset.jcFrame === 'live' && !document.body.firstChild",
        ),
      'the requested guide is still loading',
    );
    await evalVoid(
      shell,
      'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
    );
    if (destination === 'composer') {
      await evalVoid(shell, `${draft}.focus()`);
      press(shell, 'a');
      await until(() => evalBool(shell, `${draft}.value === 'a'`), 'type while the guide loads');
    } else if (destination === 'control' || destination === 'back') {
      press(shell, 'Tab');
      await until(() => evalBool(shell, onControl), 'Tab reaches the button in the same reply');
      if (destination === 'back') {
        for (const type of ['keyDown', 'keyUp'] as const) {
          shell.sendInputEvent({ type, keyCode: 'Tab', modifiers: ['shift'] });
        }
        await until(() => evalBool(shell, onReply), 'Shift+Tab returns to the reply without Enter');
      }
    }
    await evalVoid(second, 'document.body.append(window.savedButton); delete window.savedButton');
    await until(
      async () => (await liveWidgetFrame(guest, shell)) === third,
      'the next guide returns without a resize',
    );
    if (destination === 'guide') {
      assert.ok(guest.focusedFrame === second, 'the first guide keeps keyboard focus');
    } else if (destination === 'composer') {
      press(shell, 'b');
      await until(
        () => evalBool(shell, `${focused} && ${draft}.value === 'ab'`),
        'the guide finishes loading without interrupting typing',
      );
      press(shell, 'Backspace');
      press(shell, 'Backspace');
    } else {
      assert.ok(
        await evalBool(shell, destination === 'control' ? onControl : onReply),
        'leaving the activating control cancels Enter even within the same reply',
      );
    }
  }
  assert.equal(await evalString(second, `${button}.textContent`), '2');
  await clickLiveWidget(guest, shell, third, button);
  assert.equal(await evalString(third, `${button}.textContent`), '1');

  // Activating a projected button beside a guide still needs the provider
  // to select the reply. Its removal must not briefly park the other guide.
  await evalVoid(
    guest,
    `document.querySelector('[data-just-chat-result=inline]').addEventListener('beforetoggle',
      () => document.querySelector('[data-message-id=tablet]').remove(), { once: true })`,
  );
  await evalVoid(
    shell,
    `window.guideParks = 0;
     window.stopCounting = window.justChat.onParkProvider(() => window.guideParks++);
     document.querySelector('.widget-content').shadowRoot.querySelector('button').click()`,
  );
  await until(
    async () =>
      second.detached &&
      (await evalBool(shell, "document.querySelectorAll('.inline-result').length === 1")),
    'the earlier reply disappeared while its button was activated',
  );
  await clickLiveWidget(guest, shell, third, button);
  assert.equal(await evalString(third, `${button}.textContent`), '2');
  assert.ok(await evalBool(shell, 'window.stopCounting(); window.guideParks === 0'));

  // Drop a pending request when its reply goes away before binding.
  const last = await add('laptop');
  await evalVoid(shell, "document.querySelector('[data-mode=original]').click()");
  await until(() => session.panel === 'original', 'switch to Original with both guides');
  await evalVoid(
    guest,
    `(() => {
      const pending = document.querySelector('[data-message-id=watch]');
      pending.addEventListener('beforetoggle', () => pending.remove(), { once: true });
    })()`,
  );
  await restoreAndFocus();
  await until(
    async () => third.detached && (await liveWidgetFrame(guest, shell)) === last,
    'losing a pending guide does not block the other guide from returning',
  );
  await clickLiveWidget(guest, shell, last, button);
  assert.equal(await evalString(last, `${button}.textContent`), '1');

  // The provider can discover a changed sandbox either during Enter or
  // during its regular check of the frames it kept from earlier replies.
  const peer = await add('desktop');
  const beforeRejection = session.panelVersion;
  await clickLiveWidget(guest, shell, peer, button);
  await evalVoid(
    peer,
    "window.reentered = false; addEventListener('focus', () => { window.reentered = true })",
  );
  const target = "document.querySelector('[data-message-id=laptop] iframe')";
  // Pause the guest clock so Enter reaches the binding before the
  // periodic check can retire it. The focus IPC still runs.
  guest.debugger.attach('1.3');
  try {
    await guest.debugger.sendCommand('Emulation.setVirtualTimePolicy', { policy: 'pause' });
    await evalVoid(guest, `${target}.sandbox.remove('allow-scripts')`);
    await expectRejection(
      () => focusReply(0, 'Enter'),
      'the provider rejects a guide with a changed sandbox',
    );
    assert.equal(session.panelVersion, beforeRejection, 'a rejected Enter does not reopen a guide');
    assert.ok(await evalBool(shell, onReply));
    assert.ok(await evalBool(guest, `document.activeElement !== ${target}`));

    // Press Enter again just after the shell has retired the binding.
    // There is no longer a live frame to send a focus request to.
    await evalVoid(
      shell,
      `(() => {
        ${draft}.focus();
        ${trackActivation};
        const unsubscribe = window.justChat.onWidgetLayout(({ key, layout }) => {
          const slot = document.querySelector('.inline-result');
          if (key !== slot.dataset.key || !layout.released) return;
          unsubscribe();
          slot.focus();
          slot.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });
      })()`,
    );
    // Let the guest check the sandbox and render the replacement as
    // the shell processes each update on its own clock.
    await until(async () => {
      await guest.debugger.sendCommand('Emulation.setVirtualTimePolicy', {
        policy: 'advance',
        budget: 250,
      });
      return evalBool(shell, `!${marker}`);
    }, 'the changed sandbox leaves live mode');
  } finally {
    guest.debugger.detach();
  }
  assert.equal(session.panelVersion, beforeRejection + 1, 'only the changed guide rebinds');
  assert.ok(
    await evalBool(shell, `window.activationSeen && ${onReply}`),
    'Enter after release activates the reply and leaves focus there',
  );
  assert.ok(await evalBool(guest, `document.activeElement !== ${target}`));
  assert.ok(await evalBool(peer, '!window.reentered && !document.hasFocus()'));
  await clickLiveWidget(guest, shell, peer, button);
  assert.equal(await evalString(peer, `${button}.textContent`), '2');
}

export async function checkHomeHistoryKeyboard(shell: WebContents, until: UntilFn): Promise<void> {
  const backOnToolbar = () =>
    evalBool(
      shell,
      `!document.body.classList.contains('history-open') &&
        document.activeElement.id === 'history-toggle'`,
    );
  const open = async () => {
    press(shell, 'k', true);
    await until(
      () => evalBool(shell, "document.body.classList.contains('history-open')"),
      'History covers the provider cards',
    );
  };
  await open();
  press(shell, 'n', true);
  await until(
    () =>
      evalBool(
        shell,
        `!document.body.classList.contains('history-open') &&
          document.activeElement === document.querySelector('.launcher-choice') &&
          document.activeElement.checkVisibility({ visibilityProperty: true })`,
      ),
    'New chat closes History and focuses the first visible provider',
  );
  // Send Escape in the same task, before the visibility acknowledgement arrives.
  assert.ok(
    await evalBool(
      shell,
      `(() => {
        const toggle = document.querySelector('#history-toggle');
        toggle.click();
        if (toggle.getAttribute('aria-busy') !== 'true') return false;
        const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        document.activeElement.dispatchEvent(escape);
        return escape.defaultPrevented && !toggle.hasAttribute('aria-busy');
      })()`,
    ),
    'Escape cancels a pending History request',
  );
  await until(backOnToolbar, 'cancelling History returns focus to the toolbar');
  await open();
  // A native shortcut can move focus back to the shell under the overlay.
  shell.focus();
  press(shell, 'Escape');
  await until(backOnToolbar, 'Escape in the shell dismisses an open History panel');
}

export async function checkOptionsKeyboard(
  shell: WebContents,
  until: UntilFn,
  provider: string,
): Promise<void> {
  const options = "document.querySelector('#chat-options')";
  await until(
    () =>
      evalBool(
        shell,
        `${options}.checkVisibility() && ${options}.contains(document.activeElement)`,
      ),
    `${provider} focuses session options`,
  );
  press(shell, 'F6');
  await until(
    () => evalBool(shell, `${options}.hidden && ${focused}`),
    `${provider} F6 closes session options and returns to the composer`,
  );
}

export async function checkComposerCycle(
  shell: WebContents,
  until: UntilFn,
  label: string,
): Promise<void> {
  const before = await evalString(shell, `${draft}.value`);
  await evalVoid(
    shell,
    `${draft}.focus(); ${draft}.setSelectionRange(${draft}.value.length, ${draft}.value.length)`,
  );
  press(shell, 'F6');
  await until(
    () =>
      evalBool(
        shell,
        "document.activeElement.id === 'history-toggle' && document.activeElement.checkVisibility()",
      ),
    `${label} F6 reaches History`,
  );
  press(shell, 'F6');
  const word = 'test';
  for (const letter of word) press(shell, letter);
  await until(
    () => evalBool(shell, `${focused} && ${draft}.value === ${JSON.stringify(before + word)}`),
    `${label} second F6 returns typing to the composer`,
  );
  for (let remaining = word.length; remaining > 0; remaining--) press(shell, 'Backspace');
  await until(
    () => evalBool(shell, `${draft}.value === ${JSON.stringify(before)}`),
    `${label} restores draft`,
  );
}

export async function checkDiagramKeyboard(
  shell: WebContents,
  until: UntilFn,
  root: string,
  provider: string,
): Promise<void> {
  const expand = `${root}.querySelector('#u-diag-expand')`;
  await evalVoid(shell, `${expand}.focus(); ${expand}.click()`);
  const inside = `Boolean(${root}.activeElement?.closest('dialog:modal'))`;
  await until(() => evalBool(shell, inside), `${provider} focuses the enlarged diagram`);
  // Observe the attempts themselves. A modal can silently reject focus, and
  // navigation and the History flyout can finish after the shortcuts arrive.
  await evalVoid(
    shell,
    `(() => {
      const log = window.diagramKeys = [];
      const listeners = new AbortController();
      const { signal } = listeners;
      window.addEventListener('keydown', event => {
        if (event.key === 'F6') log.push(event.defaultPrevented ? 'intercepted' : 'F6');
      }, { signal });
      document.querySelector('#new-chat').addEventListener('click', () => log.push('clicked'), { capture: true, signal });
      const unsubscribe = window.justChat.onShortcut(command => log.push(command));
      window.stopListening = () => { unsubscribe(); listeners.abort(); };
    })()`,
  );
  let historyRequested = false;
  const recordHistory = (): void => {
    historyRequested = true;
  };
  shell.ipc.on(IPC_CHANNELS.appHistoryToggle, recordHistory);
  try {
    press(shell, 'F6');
    await until(() => evalBool(shell, 'diagramKeys.length > 0'), `${provider} receives F6`);
    press(shell, 'k', true);
    press(shell, 'n', true);
    await until(
      () => evalBool(shell, "diagramKeys.includes('new')"),
      `${provider} receives the New conversation shortcut`,
    );
    assert.equal(await evalString(shell, 'diagramKeys.join()'), 'F6,search,new');
    // Round-trip to the main process after the renderer handled both commands.
    assert.equal(
      await evalString(shell, "window.justChat.invoke('state').then(state => state.screen)"),
      'provider',
    );
    assert.equal(historyRequested, false, `${provider} never requests History over the diagram`);
  } finally {
    shell.ipc.off(IPC_CHANNELS.appHistoryToggle, recordHistory);
    await evalVoid(
      shell,
      'stopListening(); delete window.stopListening; delete window.diagramKeys',
    );
  }
  assert.ok(
    await evalBool(
      shell,
      `${inside} && document.querySelector('#history-toggle').getAttribute('aria-expanded') === 'false'`,
    ),
    `${provider} keeps the diagram active without opening History`,
  );
  press(shell, 'Escape');
  await until(
    () =>
      evalBool(shell, `!${root}.querySelector('dialog') && ${root}.activeElement === ${expand}`),
    `${provider} Escape restores the expand button`,
  );
  press(shell, 'F6');
  await until(() => evalBool(shell, focused), `${provider} F6 leaves the inline controls`);
  await checkComposerCycle(shell, until, `${provider} after closing the diagram`);
}
