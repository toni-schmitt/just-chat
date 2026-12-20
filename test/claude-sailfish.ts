import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import type { WebContents, WebFrameMain } from 'electron';
import { z } from 'zod';
import type { PrivateCheckContext } from '../src/desktop/test-hooks.ts';
import { evalBool, evalSchema, evalSchemaOrNull, evalString, evalVoid } from './eval-helpers.ts';
import { liveWidgetFrame } from './inline-result.ts';

const projected =
  "document.querySelector('.inline-result[data-projected] .widget-content')?.shadowRoot";
const gesture =
  '^(?:lock(?:ed| screen)?|home|right edge|bottom edge|app grid|notification banners?|banners|gestures)$';

export const COMPOSER_PROGRESS_SCRIPT = `(() => {
  const row = document.querySelector('.typing-row');
  const logo = row?.querySelector('.typing-orb');
  const clock = row?.querySelector('.reply-timer');
  const form = document.querySelector('.chat-composer');
  const bounds = row?.getBoundingClientRect();
  const composer = form?.getBoundingClientRect();
  return {
    visible: Boolean(row?.checkVisibility({ visibilityProperty: true })),
    placed: Boolean(bounds?.height && composer && bounds.bottom <= composer.top + 1 &&
      Math.abs(row.querySelector('.typing-mark').getBoundingClientRect().left - composer.left) < 2),
    single: document.querySelectorAll('.typing-orb').length === 1 && document.querySelectorAll('.reply-timer').length === 1,
    animated: Boolean(logo?.checkVisibility({ visibilityProperty: true }) &&
      (matchMedia('(prefers-reduced-motion: reduce)').matches || logo.getAnimations().some(a => a.playState === 'running'))),
    elapsed: clock?.textContent ?? '',
  };
})()`;

export const composerProgressSchema = z.object({
  visible: z.boolean(),
  placed: z.boolean(),
  single: z.boolean(),
  animated: z.boolean(),
  elapsed: z.string(),
});
export type ComposerProgress = z.infer<typeof composerProgressSchema>;

const pointSchema = z.object({ x: z.number(), y: z.number() });
export type Point = z.infer<typeof pointSchema>;

export interface ClickFrameTarget {
  readonly url: string;
  readonly point: Point;
  readonly source?: WebFrameMain;
}

export async function controlPoint(
  frame: WebFrameMain | WebContents,
  expression: string,
): Promise<Point | null> {
  return evalSchemaOrNull(
    frame,
    `(() => {
      const button = ${expression};
      if (!button?.checkVisibility({ visibilityProperty: true })) return null;
      button.scrollIntoView({ block: 'center', inline: 'nearest' });
      const { x, y, width, height } = button.getBoundingClientRect();
      if (!width || !height) return null;
      return { x: x + width / 2, y: y + height / 2 };
    })()`,
    pointSchema,
  );
}

const getTargetsResultSchema = z.object({
  targetInfos: z.array(
    z.object({
      targetId: z.string(),
      type: z.string(),
      url: z.string(),
    }),
  ),
});
const attachResultSchema = z.object({ sessionId: z.string() });

export async function clickAt(
  contents: WebContents,
  point: Point | null,
  frames: readonly ClickFrameTarget[] = [],
): Promise<void> {
  assert.ok(point, 'The test action must be visible.');
  let clickPoint = point;
  const attach = !contents.debugger.isAttached();
  if (attach) contents.debugger.attach('1.3');
  try {
    let sessionId: string | undefined;
    if (frames.length) {
      const targetsRaw: unknown = await contents.debugger.sendCommand('Target.getTargets');
      const { targetInfos } = getTargetsResultSchema.parse(targetsRaw);
      const iframes = targetInfos.filter(target => target.type === 'iframe');
      for (const frame of frames) {
        const matches = iframes.filter(target => target.url === frame.url);
        if (matches.length > 1 && !frame.source) continue;
        // Even sibling frames can share a URL. Check the same window path
        // we hit-tested rather than assuming CDP lists them in DOM order.
        let path = '';
        if (matches.length > 1) {
          for (let child = frame.source; child?.parent; child = child.parent) {
            const index = child.parent.frames.indexOf(child);
            assert.ok(index >= 0);
            path = `[${String(index)}]${path}`;
          }
        }
        for (const candidate of matches) {
          const attachedRaw: unknown = await contents.debugger.sendCommand(
            'Target.attachToTarget',
            {
              targetId: candidate.targetId,
              flatten: true,
            },
          );
          const attached = attachResultSchema.parse(attachedRaw);
          if (path) {
            const response: unknown = await contents.debugger.sendCommand(
              'Runtime.evaluate',
              { expression: `window.top${path} === window` },
              attached.sessionId,
            );
            if (
              !z.object({ result: z.object({ value: z.boolean() }) }).parse(response).result.value
            ) {
              await contents.debugger.sendCommand('Target.detachFromTarget', attached);
              continue;
            }
          }
          sessionId = attached.sessionId;
          clickPoint = frame.point;
          break;
        }
        if (sessionId) break;
      }
    }
    await contents.debugger.sendCommand(
      'Input.dispatchMouseEvent',
      { type: 'mouseMoved', ...clickPoint },
      sessionId,
    );
    for (const type of ['mousePressed', 'mouseReleased']) {
      await contents.debugger.sendCommand(
        'Input.dispatchMouseEvent',
        { type, ...clickPoint, button: 'left', clickCount: 1 },
        sessionId,
      );
    }
  } finally {
    if (attach) contents.debugger.detach();
  }
}

export async function clickElement(contents: WebContents, expression: string): Promise<void> {
  await clickAt(contents, await controlPoint(contents.mainFrame, expression));
}

// Hidden Electron hosts don't forward debugger input into a separate guest.
// Check every hit target at the real screen position before sending the
// pointer event to the document Chromium paints there.
export async function clickLiveWidget(
  guest: WebContents,
  shell: WebContents,
  frame: WebFrameMain,
  expression: string,
): Promise<void> {
  // A follow-up preview can be below the fold. Chromium pauses animation
  // callbacks in clipped child frames, so wait on the shell before measuring.
  await evalVoid(
    shell,
    'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
  );
  const point = await controlPoint(frame, expression);
  assert.ok(point, 'The live widget control is visible.');
  const coords = `${String(point.x)}, ${String(point.y)}`;
  assert.ok(
    await evalBool(frame, `(${expression}).contains(document.elementFromPoint(${coords}))`),
  );
  const targets = [{ url: frame.url, point, source: frame }];
  let outer = frame;
  for (let parent = frame.parent; parent && parent !== guest.mainFrame; parent = parent.parent) {
    assert.ok(await evalBool(parent, `document.elementFromPoint(${coords})?.matches('iframe')`));
    targets.push({ url: parent.url, point, source: parent });
    outer = parent;
  }
  const index = guest.mainFrame.frames.indexOf(outer);
  const guestPoint = await evalSchema(
    guest,
    `(() => {
      const target = Array.from(document.querySelectorAll('iframe[data-jc-live-frame]:popover-open'))
        .find(node => node.contentWindow === window.frames[${String(index)}]);
      if (!target) return null;
      const box = target.getBoundingClientRect();
      const x = box.x + ${String(point.x)}, y = box.y + ${String(point.y)};
      return document.elementFromPoint(x,y) === target ? { x, y } : null;
    })()`,
    pointSchema,
  );
  assert.ok(
    await evalBool(
      shell,
      `(async () => {
    const view = document.querySelector('.provider-surface[data-live-frame] webview[data-mounted=inline]');
    if (!view || view.inert) return false;
    const scroller = view.closest('.chat-scroll'), clip = scroller.getBoundingClientRect();
    const {x,y} = ${JSON.stringify(guestPoint)};
    scroller.scrollTop += view.getBoundingClientRect().top + y - clip.top - clip.height / 2;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const rect = view.getBoundingClientRect();
    return document.elementFromPoint(rect.x + x, rect.y + y) === view;
  })()`,
    ),
    'The live control is in the visible chat and receives input.',
  );
  await clickAt(guest, guestPoint, targets);
}

const claudeViewSchema = z.object({
  active: z.boolean(),
  label: z.string(),
  history: z.array(z.string()),
  progress: composerProgressSchema,
  source: z.boolean(),
  setup: z.boolean(),
  stalled: z.boolean(),
  replies: z.number(),
  prompts: z.number(),
});

const frameBoxSchema = z.object({ url: z.string(), x: z.number(), y: z.number() });
const stringArraySchema = z.array(z.string());

export async function verifyClaudeSailfish(
  { shellContents: shell, current, state }: PrivateCheckContext,
  submit: (shell: WebContents, text: string) => Promise<void>,
  waitFor: (
    check: () => boolean | Promise<boolean>,
    timeout: number,
    message: string,
  ) => Promise<void>,
): Promise<void> {
  const prompt = (
    await readFile(new URL('./sailfish-gesture-guide.md', import.meta.url), 'utf8')
  ).trimEnd();
  const activeSession = current();
  assert.ok(activeSession, 'Active Claude session required.');
  const source = activeSession.contents;
  await submit(shell, prompt);
  const start = Date.now();
  const seen = new Set<string>();
  const clockValues = new Set<string>();
  let expected = '';
  let expectedSince = 0;

  await waitFor(
    async () => {
      const native = await evalString(
        source,
        `(() => {
          const group = [...document.querySelectorAll('[data-cds="TurnStatus"][data-state="busy"]')].at(-1);
          return group?.querySelector(':scope > [data-cds-row-title]')?.getAttribute('data-cds-row-title') ||
            group?.querySelector(':scope > [role="status"]')?.textContent.trim() || '';
        })()`,
      );
      const view = await evalSchema(
        shell,
        `(() => {
          const row = document.querySelector('.reply-activity');
          return {
            active: Boolean(row?.classList.contains('active')),
            label: row?.querySelector('.current-task')?.textContent ?? '',
            history: [...(row?.querySelectorAll('li') ?? [])].map(item => item.textContent ?? ''),
            progress: ${COMPOSER_PROGRESS_SCRIPT},
            source: Boolean(${projected}?.querySelector('[data-cds="TurnStatus"]')),
            setup: !document.querySelector('#recover-chat').hidden,
            stalled: document.querySelector('#chat-status').textContent.startsWith('No reply yet.'),
            replies: document.querySelectorAll('.chat-turn.assistant').length,
            prompts: document.querySelectorAll('.chat-turn.user').length,
          };
        })()`,
        claudeViewSchema,
      );
      const chat = state().current;
      assert.ok(chat);
      if (chat.verified && chat.composerReady) {
        assert.equal(view.setup, false, 'Provider setup appeared during a verified conversation.');
      }
      assert.equal(view.source, false, 'Provider activity leaked into the projected reply.');
      if (view.active) {
        const { visible, placed, single, animated, elapsed } = view.progress;
        assert.ok(
          visible && placed && single && animated,
          'The shared logo and timer must appear once, above the composer.',
        );
        assert.match(elapsed, /^\d+:\d{2}$/);
        clockValues.add(elapsed);
        assert.equal(view.stalled, false, 'An active Claude turn was labelled as stalled.');
      }
      if (native !== expected) {
        expected = native;
        expectedSince = Date.now();
      }
      if (native && Date.now() - expectedSince > 1500) {
        assert.ok(
          view.history.includes(native),
          'A steady provider task never reached the unified activity history.',
        );
        if (view.active) assert.equal(view.label, native, 'The current task label did not update.');
        seen.add(native);
      }
      return (
        Date.now() - start > 3000 &&
        !chat.generating &&
        view.label === 'Reply complete' &&
        !view.active &&
        !view.progress.visible &&
        view.replies === 1 &&
        view.prompts === 1
      );
    },
    360000,
    'Claude did not finish one reply in Unified Chat.',
  );
  assert.ok(clockValues.size >= 2, 'The shared timer did not advance during the live reply.');
  console.log(
    'Claude activity recorded',
    seen.size,
    'distinct tasks and the shared logo and timer above the composer.',
  );

  const file = `${projected}?.querySelector('button.answer-file')`;
  const findControls = `root => [...(root?.querySelectorAll('button,[role=tab],[role=button]') || [])].filter(button =>
    !button.disabled &&
    button.getAttribute('aria-pressed') !== 'true' &&
    button.getAttribute('aria-selected') !== 'true' &&
    button.getAttribute('aria-checked') !== 'true' &&
    !button.hasAttribute('data-active') &&
    button.getAttribute('data-state') !== 'active' &&
    !('checked' in button && Boolean(button.checked)) &&
    new RegExp(${JSON.stringify(gesture)}, 'i').test(button.innerText.trim()))`;
  const inline = `(${findControls})(${projected})[0]`;
  const nativeControl = `(${findControls})(document)[0]`;
  await waitFor(
    async () => {
      if (await evalBool(shell, `Boolean(${file} || ${inline})`)) return true;
      const frame = await liveWidgetFrame(source, shell);
      return Boolean(frame && (await evalBool(frame, `Boolean(${nativeControl})`)));
    },
    20000,
    'No actionable file or gesture control appeared.',
  );

  if (await evalBool(shell, `Boolean(${file})`)) {
    await clickElement(shell, file);
    await waitFor(
      () => state().current?.panel === 'file',
      20000,
      'Clicking the live Claude file did not open a preview.',
    );
    const view = current()?.filePreview ?? null;
    const contents = view?.view.webContents ?? source;
    const preview: {
      documentFrame: WebFrameMain | null;
      offset: Point;
      viewport: Point | null;
      wrapper: { readonly url: string; readonly offset: Point } | null;
      candidates: string[];
    } = {
      documentFrame: null,
      offset: { x: 0, y: 0 },
      viewport: null,
      wrapper: null,
      candidates: [],
    };
    const controls = `(${findControls})(document.body)`;

    await waitFor(
      async () => {
        if (view) {
          const { width, height } = view.view.getBounds();
          if (!view.view.getVisible() || !width || !height) return false;
          preview.documentFrame = contents.mainFrame;
          preview.offset = { x: 0, y: 0 };
        } else {
          preview.viewport = await evalSchemaOrNull(
            shell,
            `(() => {
              const guest = document.querySelector('webview[data-mounted=file]');
              if (!guest?.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || guest.clientWidth < 100 || guest.clientHeight < 100) return null;
              const { x, y } = guest.getBoundingClientRect();
              return { x, y };
            })()`,
            pointSchema,
          );
          if (!preview.viewport) return false;
          const frame = await evalSchemaOrNull(
            source,
            `(() => {
              const node = document.querySelector('[data-just-chat-file-frame]');
              if (!node?.checkVisibility({ visibilityProperty: true })) return null;
              const { x, y, width, height } = node.getBoundingClientRect();
              return width > 100 && height > 100 ? { url: node.src, x: x + node.clientLeft, y: y + node.clientTop } : null;
            })()`,
            frameBoxSchema,
          );
          if (!frame || URL.parse(frame.url)?.origin !== 'https://www.claudeusercontent.com') {
            return false;
          }
          const matches = source.mainFrame.frames.filter(child => child.url === frame.url);
          if (matches.length !== 1 || !matches[0]) return false;
          preview.documentFrame = matches[0];
          preview.offset = { x: frame.x, y: frame.y };
          preview.wrapper = null;
          if (preview.documentFrame.frames.length === 1 && preview.documentFrame.frames[0]) {
            const inner = await evalSchemaOrNull(
              preview.documentFrame,
              `(() => {
                const frame = document.querySelector('iframe');
                const box = frame?.getBoundingClientRect();
                return box?.width > 0 && box.height > 0 ? { x: box.x + frame.clientLeft, y: box.y + frame.clientTop } : null;
              })()`,
              pointSchema,
            ).catch(() => null);
            if (!inner) return false;
            preview.wrapper = { url: preview.documentFrame.url, offset: inner };
            preview.documentFrame = preview.documentFrame.frames[0];
            preview.offset = { x: preview.offset.x + inner.x, y: preview.offset.y + inner.y };
          }
        }
        preview.candidates = await evalSchema(
          preview.documentFrame,
          `${controls}.map(button => button.innerText.trim())`,
          stringArraySchema,
        ).catch((): string[] => []);
        return preview.candidates.length > 0;
      },
      20000,
      'The preview did not render a usable gesture control.',
    );
    assert.ok(preview.documentFrame);
    const activeDocFrame = preview.documentFrame;
    const replyState = (): Promise<string> =>
      evalString(
        activeDocFrame,
        `JSON.stringify([
          document.body.innerText, [...document.querySelectorAll('button,input,select,[role=tab]')].map(n =>
            [n.checked, n.value, n.getAttribute('aria-pressed'), n.getAttribute('aria-selected'), n.className])
        ])`,
      );
    await evalVoid(
      activeDocFrame,
      `window.jcPointerHits = [];
      document.addEventListener('click', event => { if (event.isTrusted) window.jcPointerHits.push(event.target.innerText || event.target.localName); }, true)`,
    );
    let changed = false;
    for (let index = 0; index < Math.min(preview.candidates.length, 8); index++) {
      const point = await controlPoint(activeDocFrame, `${controls}[${String(index)}]`);
      if (!point) continue;
      const target = { x: point.x + preview.offset.x, y: point.y + preview.offset.y };
      if (!view && preview.viewport) {
        const inGuest = await evalBool(
          shell,
          `document.elementFromPoint(${String(preview.viewport.x + target.x)},${String(preview.viewport.y + target.y)})?.matches('webview[data-mounted=file]')`,
        );
        const inFile = await evalBool(
          source,
          `document.elementFromPoint(${String(target.x)},${String(target.y)})?.hasAttribute('data-just-chat-file-frame')`,
        );
        assert.ok(inGuest && inFile, 'The file control is covered by another surface.');
      }
      const before = await replyState();
      const hits = await evalSchema(activeDocFrame, 'window.jcPointerHits.length', z.number());
      // Hidden Electron hosts don't forward CDP input to a separate guest.
      const frames: ClickFrameTarget[] = view ? [] : [{ url: activeDocFrame.url, point }];
      if (preview.wrapper) {
        frames.push({
          url: preview.wrapper.url,
          point: { x: point.x + preview.wrapper.offset.x, y: point.y + preview.wrapper.offset.y },
        });
      }
      await clickAt(contents, target, frames);
      for (let i = 0; i < 4; i++) {
        await delay(250);
        const nextHits = await evalSchema(
          activeDocFrame,
          'window.jcPointerHits.length',
          z.number(),
        );
        if (nextHits > hits && (await replyState()) !== before) {
          changed = true;
          break;
        }
      }
      if (changed) break;
    }
    const finalHits = await evalSchema(activeDocFrame, 'window.jcPointerHits', stringArraySchema);
    assert.ok(
      changed,
      `The live HTML preview did not respond to pointer input. ${JSON.stringify({ candidates: preview.candidates, hits: finalHits })}`,
    );
    await clickElement(shell, "document.querySelector('#close-panel')");
    await waitFor(
      async () =>
        state().current?.panel !== 'file' &&
        Boolean(state().current?.composerReady) &&
        (await evalBool(shell, `Boolean(${file})`)),
      10000,
      'Back did not return to the file card and a ready composer.',
    );
    console.log('Claude live HTML file opened, responded to input, and returned to chat.');
  } else {
    const frame = await liveWidgetFrame(source, shell);
    const root = frame ? 'document' : projected;
    const controlSnapshotSchema = z.object({
      controlId: z.string().nullable(),
      label: z.string(),
      controlsId: z.string().nullable(),
      pressed: z.string().nullable(),
      selected: z.string().nullable(),
      ariaChecked: z.string().nullable(),
      checked: z.boolean().nullable(),
      active: z.boolean(),
      className: z.string(),
    });
    const widgetStateSchema = z.object({
      target: controlSnapshotSchema.nullable(),
      controlledPanelText: z.string().nullable(),
    });
    const readWidgetState = (
      controlId: string | null,
      controlsId: string | null,
      expectedLabel: string | null,
    ): Promise<z.infer<typeof widgetStateSchema> | null> =>
      evalSchemaOrNull(
        frame ?? shell,
        `(() => {
          const root = ${root};
          if (!root) return null;
          const allButtons = [...root.querySelectorAll('button,[role=tab],[role=button]')];
          const textOf = n => (n.innerText || n.textContent || n.getAttribute('aria-label') || '').trim();
          const wantedId = ${JSON.stringify(controlId)};
          const wantedLabel = ${JSON.stringify(expectedLabel)};
          let target = wantedId
            ? allButtons.find(n => n.getAttribute('data-jc-control') === wantedId) || null
            : wantedLabel ? null : ((${findControls})(root)[0] || null);
          if (!target && wantedLabel) {
            const labelMatches = allButtons.filter(n => textOf(n).toLowerCase() === wantedLabel);
            if (labelMatches.length === 1) target = labelMatches[0];
          }
          const panelId = target?.getAttribute('aria-controls') || ${JSON.stringify(controlsId)} || null;
          let controlledPanelText = null;
          if (panelId) {
            const panel = root.getElementById ? root.getElementById(panelId) : root.querySelector('[id="' + panelId.replace(/"/g, '\\\\"') + '"]');
            if (panel) controlledPanelText = (panel.innerText || panel.textContent || '').trim();
          }
          const targetSnapshot = target
            ? {
                controlId: target.getAttribute('data-jc-control'),
                label: textOf(target),
                controlsId: target.getAttribute('aria-controls'),
                pressed: target.getAttribute('aria-pressed'),
                selected: target.getAttribute('aria-selected'),
                ariaChecked: target.getAttribute('aria-checked'),
                checked: 'checked' in target ? Boolean(target.checked) : null,
                active: target.hasAttribute('data-active') || target.getAttribute('data-state') === 'active',
                className: typeof target.className === 'string' ? target.className : '',
              }
            : null;
          return { target: targetSnapshot, controlledPanelText };
        })()`,
        widgetStateSchema,
      );
    const before = await readWidgetState(null, null, null);
    assert.ok(before?.target, 'Inline widget gesture control disappeared before click.');
    const targetId = before.target.controlId;
    const targetLabel = before.target.label;
    const clickedLabel = targetLabel.toLowerCase();
    const controlsId = before.target.controlsId;
    const isActiveControl = (c: z.infer<typeof controlSnapshotSchema>): boolean =>
      c.pressed === 'true' ||
      c.selected === 'true' ||
      c.ariaChecked === 'true' ||
      c.checked === true ||
      c.active;
    const wasAlreadyActive = isActiveControl(before.target);
    const beforePanelLower = (before.controlledPanelText ?? '').toLowerCase();
    if (frame) {
      await clickLiveWidget(source, shell, frame, nativeControl);
    } else {
      assert.ok(targetId, 'Projected inline widget control is missing its data-jc-control handle.');
      const targetSelector = `${projected}?.querySelector(${JSON.stringify(`[data-jc-control="${targetId}"]`)})`;
      await clickElement(shell, targetSelector);
    }
    await waitFor(
      async () => {
        const after = await readWidgetState(targetId, controlsId, clickedLabel || null);
        if (!after) return false;
        const targetActivated = Boolean(
          after.target && !wasAlreadyActive && isActiveControl(after.target),
        );
        const afterPanelLower = (after.controlledPanelText ?? '').toLowerCase();
        const hasPanelRef = Boolean(after.target?.controlsId ?? controlsId);
        const controlledPanelChanged =
          hasPanelRef &&
          Boolean(clickedLabel) &&
          afterPanelLower.length > 0 &&
          afterPanelLower !== beforePanelLower &&
          afterPanelLower.includes(clickedLabel) &&
          !beforePanelLower.includes(clickedLabel);
        return targetActivated || controlledPanelChanged;
      },
      8000,
      `The live inline widget did not reflect selecting ${targetLabel || 'the gesture control'}.`,
    );
    console.log('Claude live inline widget responded inside Unified Chat.');
  }
  // Still exercise the result when the provider showed a single task.
  assert.ok(seen.size >= 2, 'This live reply did not exercise two distinct provider tasks.');
}
