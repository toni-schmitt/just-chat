// Opt-in packaged-app QA. Each run owns one new private conversation.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { WebContents } from 'electron';
import { z } from 'zod';
import { type PrivateCheckContext } from '../src/desktop/test-hooks.ts';
import { type ProviderId } from '../src/shared/ids.ts';
import { clickLiveWidget } from './claude-sailfish.ts';
import {
  errorMessage,
  evalBool,
  evalNumber,
  evalSchema,
  evalString,
  evalVoid,
  type EvalTarget,
} from './eval-helpers.ts';
import { liveWidgetFrame } from './inline-result.ts';
import {
  startCapture,
  UNEXPECTED_PROVIDER_SCRIPT,
  type CaptureMetrics,
  type ScrollResults,
} from './matrix-frames.ts';

const SNAPSHOT_SCRIPT = `(side => {
  const visible = el => el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const assistant = '[data-turn="assistant"],[data-message-author-role="assistant"],[data-message-role="assistant"],[data-message-author="assistant"],[data-testid="assistant-message"],[data-testid="assistant-message-content"],.font-claude-message,[data-response-body],[data-dil-response],model-response';
  const select = selector => [...document.querySelectorAll(selector)].filter(visible);
  const roots = [];
  if (side === 'shell') {
    for (const el of select('.chat-turn.assistant .answer-body,.chat-turn.assistant .transcript-text,.chat-turn.assistant .widget-content')) roots.push(el.shadowRoot?.firstElementChild || el);
  } else if (side === 'embedded') {
    if (document.documentElement.hasAttribute('data-jc-frame')) roots.push(document.body);
  } else {
    const candidates = select(assistant);
    for (const el of candidates) if (!candidates.some(other => other !== el && other.contains(el))) roots.push(el);
    const result = document.querySelector('[data-just-chat-result]');
    if (result && !roots.some(el => el.contains(result) || result.contains(el))) roots.push(result);
  }

  const tags = {}, shadow = [], uses = [], blocks = [], structure = [], visuals = [], controls = [], frames = [];
  let liveOffset = null;
  function inspect(el) {
    if (el.nodeType === 3) { if (el.data.trim()) blocks.push(el.data.trim()); return; }
    if (el.nodeType !== 1 || el.matches('script,style,noscript,template,.chat-code-head,.chat-sources,.answer-actions,[hidden],[aria-hidden="true"],.katex-html')) return;
    const css = getComputedStyle(el);
    if (css.display === 'none' || css.visibility === 'hidden') return;
    const tag = el.localName;
    if (side === 'shell' && el.hasAttribute('data-live-frame')) liveOffset = blocks.length;
    tags[tag] = (tags[tag] || 0) + 1;
    if (el.shadowRoot) shadow.push(el.localName);
    if (tag === 'use') uses.push((el.getAttribute('href') || el.getAttribute('xlink:href') || '').split('?')[0].slice(0, 140));
    if (el.matches('button,[role=button]') && /^(copy(?: code| to clipboard)?|read aloud|good response|bad response|edit message|more actions)$/i.test((el.getAttribute('aria-label') || el.innerText || '').trim())) return;
    if (el.matches('h1,h2,h3,h4,h5,h6,table,tr,td,th,pre,li,blockquote')) structure.push([tag, (el.innerText || '').trim()]);
    if (el.matches('a[href]')) structure.push(['link', el.href]);
    if (el.matches('button,input,select,summary,[role=tab],[role=switch],[role=radio]')) controls.push([tag, tag === 'button' ? 'button' : el.type || '', el.innerText || el.getAttribute('aria-label') || '', el.checked ?? null, el.getAttribute('aria-pressed'), el.getAttribute('aria-selected')]);
    if (el.matches('canvas,video,img,svg') && el.getBoundingClientRect().width >= 45) visuals.push([tag, el.getAttribute('alt') || '', tag === 'svg' ? el.querySelectorAll('path,rect,circle,line,text,polygon,polyline').length : 1]);
    if (tag === 'iframe') {
      frames.push({
        title: el.title, origin: el.hasAttribute('srcdoc') ? 'srcdoc' : new URL(el.src || 'about:blank', location.href).origin,
        textOffset: blocks.length, readable: Boolean(el.contentDocument?.body),
      });
      if (el.contentDocument?.body) inspect(el.contentDocument.body);
    }
    if (tag === 'details' && !el.open) { if (el.querySelector('summary')) inspect(el.querySelector('summary')); return; }
    for (const child of el.shadowRoot?.childNodes || (tag === 'slot' && el.assignedNodes().length ? el.assignedNodes({ flatten: true }) : el.childNodes)) inspect(child);
  }
  for (const root of roots) inspect(root);
  return {
    roots: roots.length, tags, shadow, uses, blocks, structure, visuals, controls, frames,
    liveOffset, native: side === 'shell' && ${UNEXPECTED_PROVIDER_SCRIPT},
    user: side === 'shell' ? select('.chat-turn.user .transcript-text').map(el => el.innerText.trim()) : [],
    busy: side === 'shell' && Boolean(select('.chat-thread.writing').length),
  };
})`;

const snapshotFrameSchema = z.object({
  title: z.string(),
  origin: z.string(),
  textOffset: z.number(),
  readable: z.boolean(),
});

const snapshotDataSchema = z.object({
  roots: z.number(),
  tags: z.record(z.string(), z.number()),
  shadow: z.array(z.string()),
  uses: z.array(z.string()),
  blocks: z.array(z.string()),
  structure: z.array(z.unknown()),
  visuals: z.array(z.unknown()),
  controls: z.array(z.unknown()),
  frames: z.array(snapshotFrameSchema),
  liveOffset: z.number().int().nonnegative().nullable(),
  native: z.boolean(),
  user: z.array(z.string()),
  busy: z.boolean(),
});

interface SnapshotData extends z.infer<typeof snapshotDataSchema> {
  embedded?: number;
  frames: (z.infer<typeof snapshotFrameSchema> & { inspected?: boolean })[];
}

const inspectFrame = (
  frame: EvalTarget,
  side: 'provider' | 'shell' | 'embedded',
): Promise<SnapshotData> =>
  evalSchema(frame, `${SNAPSHOT_SCRIPT}(${JSON.stringify(side)})`, snapshotDataSchema);

function insertPreview(answer: SnapshotData, offset: number, part: SnapshotData): void {
  answer.blocks.splice(offset, 0, ...part.blocks);
  answer.structure.push(...part.structure);
  answer.visuals.push(...part.visuals);
  answer.controls.push(...part.controls);
}

const normalize = (text: string): string =>
  text.normalize('NFKC').replace(/[\s\u200b-\u200d\ufeff]+/gu, '');

interface ComparisonResult {
  readonly sourceRead: boolean;
  readonly exactText: boolean;
  readonly missing: string[];
  readonly structure: unknown[];
  readonly visuals: unknown[];
  readonly controls: unknown[];
  readonly sourceFrames: number;
  readonly embeddedCovered: boolean;
  readonly promptOnce: boolean;
  readonly nativeVisible: boolean;
  readonly stillWriting: boolean;
}

function compare(reference: SnapshotData, local: SnapshotData, prompt: string): ComparisonResult {
  // Compare answer text independent of how each document wraps inline spans.
  const joined = normalize(local.blocks.join(''));
  let cursor = 0;
  const missing: string[] = [];
  for (const block of reference.blocks) {
    const term = normalize(block);
    const found = joined.indexOf(term, cursor);
    if (found < 0) missing.push(block);
    else cursor = found + term.length;
  }
  function absent(source: readonly unknown[], shown: readonly unknown[]): unknown[] {
    const remaining = shown.map(item => normalize(JSON.stringify(item)));
    return source.filter(item => {
      const i = remaining.indexOf(normalize(JSON.stringify(item)));
      if (i < 0) return true;
      remaining.splice(i, 1);
      return false;
    });
  }
  return {
    sourceRead: reference.blocks.length > 0,
    exactText: joined === normalize(reference.blocks.join('')),
    missing,
    structure: absent(reference.structure, local.structure),
    visuals: absent(reference.visuals, local.visuals),
    controls: absent(reference.controls, local.controls),
    sourceFrames: reference.frames.length,
    embeddedCovered:
      reference.frames.length === (local.embedded ?? 0) &&
      reference.frames.every(f => f.readable || Boolean(f.inspected)),
    promptOnce: local.user.length === 1 && normalize(local.user[0] ?? '') === normalize(prompt),
    nativeVisible: local.native,
    stillWriting: local.busy,
  };
}

interface MatrixRow {
  readonly provider: ProviderId;
  readonly attempt: number;
  submitted: boolean;
  finished: boolean;
  followed?: boolean;
  comparison?: ComparisonResult;
  interaction?: { readonly label: string; readonly changed: boolean };
  scroll?: ScrollResults;
  frames?: CaptureMetrics;
  error?: string;
}

async function check(
  context: PrivateCheckContext,
  submit: (shell: WebContents, text: string) => Promise<void>,
  provider: ProviderId,
  dir: string,
  prompt: string,
  row: MatrixRow,
): Promise<void> {
  const { dispatch, state, current, shellContents: shell } = context;
  await dispatch('new', { provider });
  for (let i = 0; i < 110 && !(state().current?.verified && state().current?.composerReady); i++) {
    await delay(250);
  }
  if (!state().current?.verified || !state().current?.composerReady) {
    throw new Error('Private composer unavailable; prompt was not sent.');
  }
  const active = current();
  if (!active) throw new Error('Active session unavailable.');
  const source = active.contents;
  const capture = await startCapture(shell, dir);
  try {
    capture.mark('generation');
    await submit(shell, prompt);
    row.submitted = true;
    let signature = '';
    let stableSince = 0;
    let settled = false;
    let retried = false;
    for (let i = 0; i < 420; i++) {
      await delay(650);
      const chat = state().current;
      if (!chat?.verified) {
        stableSince = Date.now();
        continue;
      }
      if (
        current()?.accountChanged &&
        chat.missingMessage === prompt &&
        !retried &&
        !chat.generating &&
        !chat.messages.some(m => m.role === 'assistant')
      ) {
        retried = true;
        await submit(shell, prompt);
      }
      if (!row.followed && chat.messages.some(m => m.role === 'assistant')) {
        row.followed = true;
        await evalVoid(
          shell,
          "document.querySelector('.chat-turn.assistant')?.scrollIntoView({ block: 'start' })",
        );
      }
      const answers = chat.messages.filter(m => m.role === 'assistant');
      const key = JSON.stringify([answers, chat.resultHeight]);
      if (!answers.length || chat.generating || key !== signature) {
        stableSince = Date.now();
        signature = key;
        continue;
      }
      const projected = await evalBool(
        shell,
        "Boolean(document.querySelector('.inline-result[data-projected]'))",
      );
      if (
        Date.now() - stableSince >
        (answers.some(m => m.hasLiveResult) && !projected ? 22000 : 8000)
      ) {
        if (chat.replyStatus !== 'complete') {
          throw new Error('The answer appeared without a completed reply.');
        }
        settled = true;
        break;
      }
    }
    if (!settled) {
      throw new Error(
        state().current?.verified
          ? 'No finished response within the test window.'
          : 'Private session unavailable after submission.',
      );
    }
    row.finished = true;
    capture.mark('finished');
    const reference = await inspectFrame(source, 'provider');
    // Only inspect embedded documents that the active verified result already
    // bound as its preview. Never inspect unrelated provider subframes.
    let inserted = 0;
    const foreign = reference.frames.filter(f => !f.readable);
    for (const frame of source.mainFrame.framesInSubtree) {
      if (
        frame === source.mainFrame ||
        !(await evalBool(frame, "document.documentElement?.hasAttribute('data-jc-frame')").catch(
          () => false,
        ))
      ) {
        continue;
      }
      const part = await inspectFrame(frame, 'embedded');
      const location = foreign.find(f => !f.inspected);
      if (part.roots && location) {
        insertPreview(reference, location.textOffset + inserted, part);
        inserted += part.blocks.length;
        location.inspected = true;
      }
    }
    const local = await inspectFrame(shell, 'shell');
    const live = await liveWidgetFrame(source, shell);
    if (local.liveOffset !== null) {
      if (!live || local.native)
        throw new Error('The preview did not fill its place in the reply.');
      insertPreview(local, local.liveOffset, await inspectFrame(live, 'embedded'));
    }
    local.embedded = await evalNumber(
      shell,
      "[...document.querySelectorAll('.widget-content')].reduce((n, el) => n + (el.shadowRoot?.querySelectorAll('[data-embedded-widget]').length || 0), 0)",
    );
    row.comparison = compare(reference, local, prompt);
    await writeFile(
      path.join(dir, 'answer-comparison.json'),
      JSON.stringify({ reference, local, comparison: row.comparison }, null, 2),
    );
    // Exercise one answer-local state change when the provider supplied a
    // gesture choice. File/download actions are outside this control check.
    const root = live ? 'document.body' : "document.querySelector('.widget-content')?.shadowRoot";
    const choice = `[...(${root}?.querySelectorAll('button,[role=tab],summary') || [])].find(b =>
      !b.disabled && /^(?:banners|notification banners|lock screen|right edge|quick events access)$/i.test(b.innerText.trim()) &&
      b.getAttribute('aria-selected') !== 'true' && b.getAttribute('aria-pressed') !== 'true')`;
    const label = await evalString(live ?? shell, `${choice}?.innerText.trim()`);
    if (label) {
      const readState = () => evalString(live ?? shell, `${root}?.innerHTML ?? ''`);
      const before = await readState();
      if (live) await clickLiveWidget(source, shell, live, choice);
      else await evalVoid(shell, `${choice}.click()`);
      await delay(1200);
      const after = await readState();
      row.interaction = { label, changed: Boolean(after) && after !== before };
    }
    capture.mark('scrolling');
    row.scroll = await capture.scroll();
  } finally {
    row.frames = await capture.finish();
  }
}

export async function verifyMatrix(
  context: PrivateCheckContext,
  submit: (shell: WebContents, text: string) => Promise<void>,
  providers: readonly ProviderId[],
): Promise<boolean> {
  const output = path.join(context.developmentRoot, 'tooling', 'verification', 'sailfish-matrix');
  await mkdir(output, { recursive: true });
  const prompt = (
    await readFile(new URL('./sailfish-gesture-guide.md', import.meta.url), 'utf8')
  ).trimEnd();
  console.log('Matrix evidence:', output);
  const rows: MatrixRow[] = [];
  const roundArg = process.argv.find(arg => arg.startsWith('--round='));
  const first = Number(roundArg?.slice(8) ?? 1);
  const last = roundArg ? first : 3;
  if (![1, 2, 3].includes(first)) throw new Error('Invalid matrix round.');
  for (let attempt = first; attempt <= last; attempt++) {
    for (const provider of providers) {
      const row: MatrixRow = { provider, attempt, submitted: false, finished: false };
      const dir = path.join(output, `${provider}-${String(attempt)}`);
      await mkdir(dir, { recursive: true });
      console.log('Starting', provider, attempt);
      try {
        await check(context, submit, provider, dir, prompt, row);
      } catch (error: unknown) {
        row.error = errorMessage(error);
      }
      rows.push(row);
      await writeFile(path.join(output, 'results.json'), JSON.stringify(rows, null, 2));
      console.log('Finished', provider, attempt, row.error ?? 'evidence saved');
    }
  }
  return rows.every(row => {
    const c = row.comparison;
    return (
      !row.error &&
      Boolean(c?.exactText) &&
      Boolean(c?.promptOnce) &&
      Boolean(c?.sourceRead) &&
      Boolean(c?.embeddedCovered) &&
      !c?.stillWriting &&
      !c?.nativeVisible &&
      !row.frames?.nativeVisible &&
      row.interaction?.changed !== false &&
      c?.structure.length === 0 &&
      c.controls.length === 0 &&
      c.visuals.length === 0
    );
  });
}
