import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createAdapter } from '../desktop/dom-adapter.js';
import { themeAnswer } from '../desktop/provider-theme.js';
import { readAnswer } from '../desktop/provider-answer.js';
import { answerTags } from '../desktop/answer-format.js';
import { installFrameLayout, isWidgetDocument } from '../desktop/widget-frames.js';
import * as widget from '../desktop/widget-layout.js';
const widgetCode = Object.entries(widget).map(([name, value]) =>
  typeof value === 'function' ? value.toString() : 'const ' + name + ' = ' + JSON.stringify(value) + ';').join('\n');
const output = new URL('../.generated/', import.meta.url);
await mkdir(output, { recursive: true });
const colors = await readFile(new URL('../renderer/theme.css', import.meta.url), 'utf8');
const frameStyles = colors.replace(':root', 'html[data-jc-frame]') + await readFile(new URL('../renderer/result-theme.css', import.meta.url), 'utf8');
const frameRuntime = widgetCode + '\n' + themeAnswer.toString() + '\n' + installFrameLayout.toString();
await writeFile(new URL('widget-frame.js',output), '(token=>{'+frameRuntime+'\nreturn installFrameLayout(token,'+JSON.stringify(frameStyles)+')})');
const template = await readFile(new URL('../desktop/provider-preload.template.cjs', import.meta.url), 'utf8');
await writeFile(new URL('provider-preload.cjs', output), `'use strict';\nconst frameStyles = ${JSON.stringify(frameStyles)};\nconst answerTags = new Set(${JSON.stringify([...answerTags])});\n${widgetCode}\n${isWidgetDocument.toString()}\n${themeAnswer.toString()}\n${readAnswer.toString()}\n${createAdapter.toString()}\n${template}`);
