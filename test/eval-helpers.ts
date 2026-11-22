import { type z } from 'zod';

export interface EvalTarget {
  executeJavaScript(code: string): Promise<unknown>;
}

export function evalUnknown(target: EvalTarget, code: string): Promise<unknown> {
  return target.executeJavaScript(code);
}

export async function evalVoid(target: EvalTarget, code: string): Promise<void> {
  await target.executeJavaScript(code);
}

export async function evalBool(target: EvalTarget, code: string): Promise<boolean> {
  return Boolean(await target.executeJavaScript(code));
}

export async function evalString(target: EvalTarget, code: string): Promise<string> {
  const value = await target.executeJavaScript(code);
  return typeof value === 'string' ? value : '';
}

export async function evalNumber(target: EvalTarget, code: string): Promise<number> {
  const value = await target.executeJavaScript(code);
  return typeof value === 'number' ? value : Number.NaN;
}

export async function evalSchema<T>(
  target: EvalTarget,
  code: string,
  schema: z.ZodType<T>,
): Promise<T> {
  const value = await target.executeJavaScript(code);
  return schema.parse(value);
}

export async function evalSchemaOrNull<T>(
  target: EvalTarget,
  code: string,
  schema: z.ZodType<T>,
): Promise<T | null> {
  const value = await target.executeJavaScript(code);
  if (value === null || value === undefined) return null;
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
