import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { appearanceModeSchema, type AppearanceMode } from '../shared/models.ts';

function isNodeErrno(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    error.code === code
  );
}

export async function readAppearance(directory: string): Promise<AppearanceMode> {
  try {
    const raw: unknown = JSON.parse(
      await readFile(path.join(directory, 'appearance.json'), 'utf8'),
    );
    const parsed = appearanceModeSchema.safeParse(raw);
    return parsed.success ? parsed.data : 'system';
  } catch (error: unknown) {
    if (isNodeErrno(error, 'ENOENT') || error instanceof SyntaxError) return 'system';
    throw error;
  }
}

export async function saveAppearance(directory: string, mode: unknown): Promise<void> {
  const parsed = appearanceModeSchema.safeParse(mode);
  if (!parsed.success) throw new Error('Choose “Use system setting”, “Light” or “Dark”.');
  const file = path.join(directory, 'appearance.json');
  const temp = `${file}.${String(process.pid)}.tmp`;
  await writeFile(temp, JSON.stringify(parsed.data) + '\n', { mode: 0o600 });
  await rename(temp, file);
}
