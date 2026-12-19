import type { WebContents, WebFrameMain } from 'electron';
import { z } from 'zod';
import { evalBool, evalNumber, evalUnknown, type EvalTarget } from './eval-helpers.ts';

export type UntilFn = (
  check: () => boolean | Promise<boolean>,
  label: string,
  timeout?: number,
) => Promise<void>;

const INLINE_RESULT = "document.querySelector('[data-just-chat-result=inline]')";

export async function liveWidgetFrame(
  guest: WebContents,
  shell: WebContents,
): Promise<WebFrameMain | null> {
  if (
    !(await evalBool(
      shell,
      `Boolean(document.querySelector('.provider-surface[data-live-frame] webview[data-mounted=inline]:not([inert])')?.checkVisibility({ visibilityProperty:true, opacityProperty:true }))`,
    ))
  )
    return null;
  const index = await evalNumber(
    guest,
    `(() => {
    const f = ${INLINE_RESULT}?.querySelector('iframe[data-jc-live-frame]:popover-open');
    if (!f || f.clientWidth !== innerWidth || !f.clientHeight) return -1;
    const box = f.getBoundingClientRect();
    if (box.top < 0 || box.bottom > innerHeight ||
      (document.querySelectorAll('iframe[data-jc-live-frame]:popover-open').length === 1 &&
       f.clientHeight !== innerHeight)) return -1;
    for (let i = 0; i < window.frames.length; i++) {
      if (window.frames[i] === f.contentWindow) return i;
    }
    return -1;
  })()`,
  );
  const outer = guest.mainFrame.frames[index];
  if (!outer || outer.detached) return null;
  for (const frame of outer.framesInSubtree) {
    if (
      !frame.detached &&
      (await evalBool(frame, "document.documentElement.hasAttribute('data-jc-frame')").catch(
        () => false,
      ))
    )
      return frame;
  }
  return null;
}

// The app removes the inline marker for a moment while it moves the result to another panel.
// Checking for the marker in the same script as the change leaves no gap for a move to land in.
// `until` retries only while the marker is missing; a script that throws still fails at once.
export async function editInlineResult(
  guest: EvalTarget,
  until: UntilFn,
  label: string,
  script: string,
): Promise<void> {
  await until(
    () => evalBool(guest, `${INLINE_RESULT} ? Promise.resolve(${script}).then(() => true) : false`),
    label,
  );
}

// Same check as editInlineResult, for a script whose value the step needs.
export async function readInlineResult<T>(
  guest: EvalTarget,
  until: UntilFn,
  label: string,
  script: string,
  schema: z.ZodType<T>,
): Promise<T> {
  let found: unknown = null;
  await until(async () => {
    found = await evalUnknown(
      guest,
      `${INLINE_RESULT} ? Promise.resolve(${script}).then(value => ({ value })) : null`,
    );
    return found !== null;
  }, label);
  return z.object({ value: schema }).parse(found).value;
}
