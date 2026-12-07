import { z } from 'zod';
import { evalBool, evalUnknown, type EvalTarget } from './eval-helpers.ts';

export type UntilFn = (
  check: () => boolean | Promise<boolean>,
  label: string,
  timeout?: number,
) => Promise<void>;

const INLINE_RESULT = "document.querySelector('[data-just-chat-result=inline]')";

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
