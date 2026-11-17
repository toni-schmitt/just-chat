import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createAdapter } from '../desktop/dom-adapter.js';
const output = new URL('../.generated/', import.meta.url);
await mkdir(output, { recursive: true });
const template = await readFile(new URL('../desktop/provider-preload.template.cjs', import.meta.url), 'utf8');
await writeFile(new URL('provider-preload.cjs', output), `'use strict';\n${createAdapter.toString()}\n${template}`);
