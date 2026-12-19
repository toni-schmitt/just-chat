import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as z from 'zod';
import { PROVIDER_IDS, type ProviderId } from '../shared/ids.ts';
import { setupStateSchema, setupStepSchema, type SetupState } from '../shared/models.ts';

const rawSetupFileSchema = z.object({
  step: z.unknown().optional(),
  confirmed: z.array(z.unknown()).optional(),
});

function hasNonEnoentCode(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    error.code !== 'ENOENT'
  );
}

export async function readSetup(directory: string): Promise<SetupState> {
  try {
    const raw: unknown = JSON.parse(
      await readFile(path.join(directory, 'provider-setup.json'), 'utf8'),
    );
    const parsedFile = rawSetupFileSchema.safeParse(raw);
    if (!parsedFile.success) return { step: 'welcome', confirmed: [] };
    const confirmedRaw = parsedFile.data.confirmed ?? [];
    const confirmed: ProviderId[] = PROVIDER_IDS.filter(id => confirmedRaw.includes(id));
    // Earlier builds had a separate provider selection step.
    const rawStep = parsedFile.data.step === 'choose' ? 'connect' : parsedFile.data.step;
    const parsedStep = setupStepSchema.safeParse(rawStep);
    const step = parsedStep.success ? parsedStep.data : 'welcome';
    return setupStateSchema.parse({ step, confirmed });
  } catch (error: unknown) {
    if (hasNonEnoentCode(error)) throw error;
    return { step: 'welcome', confirmed: [] };
  }
}

export async function saveSetup(directory: string, setup: SetupState): Promise<void> {
  const file = path.join(directory, 'provider-setup.json');
  const temp = `${file}.${String(process.pid)}.tmp`;
  await writeFile(temp, JSON.stringify(setup) + '\n', { mode: 0o600 });
  await rename(temp, file);
}
