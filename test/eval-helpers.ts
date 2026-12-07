import { type z } from 'zod';

export interface EvalTarget {
  executeJavaScript(code: string): Promise<unknown>;
}

// Electron rejects a script that throws with only "Script failed to execute", so the error
// names the script.
async function run(target: EvalTarget, code: string): Promise<unknown> {
  try {
    return await target.executeJavaScript(code);
  } catch (error: unknown) {
    throw new Error(`${errorMessage(error)} Script: ${code.slice(0, 300)}`, { cause: error });
  }
}

export function evalUnknown(target: EvalTarget, code: string): Promise<unknown> {
  return run(target, code);
}

export async function evalVoid(target: EvalTarget, code: string): Promise<void> {
  await run(target, code);
}

export async function evalBool(target: EvalTarget, code: string): Promise<boolean> {
  return Boolean(await run(target, code));
}

export async function evalString(target: EvalTarget, code: string): Promise<string> {
  const value = await run(target, code);
  return typeof value === 'string' ? value : '';
}

export async function evalNumber(target: EvalTarget, code: string): Promise<number> {
  const value = await run(target, code);
  return typeof value === 'number' ? value : Number.NaN;
}

export async function evalSchema<T>(
  target: EvalTarget,
  code: string,
  schema: z.ZodType<T>,
): Promise<T> {
  const value = await run(target, code);
  return schema.parse(value);
}

export async function evalSchemaOrNull<T>(
  target: EvalTarget,
  code: string,
  schema: z.ZodType<T>,
): Promise<T | null> {
  const value = await run(target, code);
  if (value === null || value === undefined) return null;
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
