import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const modes = ['system', 'light', 'dark'];

export async function readAppearance(directory) {
  try {
    const mode = JSON.parse(await readFile(path.join(directory, 'appearance.json'), 'utf8'));
    return modes.includes(mode) ? mode : 'system';
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return 'system';
    throw error;
  }
}

export async function saveAppearance(directory, mode) {
  if (!modes.includes(mode)) throw new Error('Choose “Use system setting”, “Light” or “Dark”.');
  const file = path.join(directory, 'appearance.json');
  const temp = file + '.' + process.pid + '.tmp';
  await writeFile(temp, JSON.stringify(mode) + '\n', { mode: 0o600 });
  await rename(temp, file);
}
