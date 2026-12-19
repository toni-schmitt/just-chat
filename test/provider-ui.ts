import assert from 'node:assert/strict';
import type { WebContents, WebFrameMain } from 'electron';
import { z } from 'zod';
import { type LiveSession, type TypedDispatch } from '../src/desktop/test-hooks.ts';
import {
  CHATGPT_ID,
  CLAUDE_ID,
  GEMINI_ID,
  MISTRAL_ID,
  type ProviderId,
} from '../src/shared/ids.ts';
import { checkBlockedDownload } from './attachment-check.ts';
import {
  clickAt,
  clickElement,
  clickLiveWidget,
  COMPOSER_PROGRESS_SCRIPT,
  composerProgressSchema,
} from './claude-sailfish.ts';
import {
  errorMessage,
  evalBool,
  evalNumber,
  evalSchema,
  evalString,
  evalUnknown,
  evalVoid,
} from './eval-helpers.ts';
import { editInlineResult, liveWidgetFrame, type UntilFn } from './inline-result.ts';
import { checkDiagramKeyboard } from './keyboard-check.ts';

const pointSchema = z.object({ x: z.number(), y: z.number() });
const hostedFrameSchema = z.object({ x: z.number(), y: z.number(), url: z.string() });
const backButtonSchema = z.object({
  x: z.number(),
  y: z.number(),
  belowTitlebar: z.boolean(),
  noDrag: z.boolean(),
});

const unifiedAuditSchema = z.object({
  linkColor: z.string(),
  linkFont: z.string(),
  citePill: z.boolean(),
  codeHeaders: z.number(),
  oldCodeHeadGone: z.boolean(),
  codeLang: z.string().nullable(),
  captionsClear: z.boolean(),
  fixedRows: z.string(),
  tableAligned: z.boolean(),
  tableScrolled: z.boolean(),
  tableStyled: z.boolean(),
  thBtnClean: z.boolean(),
  maskGone: z.boolean(),
  diagramBarTitle: z.string().nullable(),
  diagramBtnsVisible: z.boolean(),
  previewActive: z.boolean(),
  defaultBtnRadius: z.number(),
  defaultBtnHeight: z.number(),
  switchThumbBg: z.string(),
  canvasWidth: z.number(),
  chromeOmitted: z.boolean(),
  timestampOmitted: z.boolean(),
  notPartial: z.boolean(),
});

const lightAuditSchema = z.object({
  rootBg: z.string(),
  btnBg: z.string(),
  btnColor: z.string(),
  areaBg: z.string(),
  selectHeight: z.number(),
  inactiveDiagBg: z.string(),
  activeDiagBg: z.string(),
  activeDiagColor: z.string(),
  barColor: z.string(),
});

const previewProofSchema = z.object({
  node: z.string(),
  bridge: z.string(),
  origin: z.string(),
  storage: z.string(),
  network: z.string(),
});

export async function checkFileAndDiagram(
  provider: ProviderId,
  guest: WebContents,
  shell: WebContents,
  until: UntilFn,
  current: () => LiveSession | null,
  capture: (name: string) => Promise<void>,
  dispatch: TypedDispatch,
): Promise<void> {
  const root = "document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot";
  await checkUnifiedElements(provider, guest, shell, until, root, capture, dispatch);
  await checkComposerControlsAndLimits(provider, guest, shell, until, capture, dispatch);

  if (provider === CLAUDE_ID) {
    await checkClaudeVisualization(guest, shell, until, root, capture);
    await editInlineResult(
      guest,
      until,
      'Claude file card is added to the inline result',
      `(() => {
        const card = document.createElement('button'); card.id = 'file-card'; card.innerHTML = 'Gesture map<br>Code · HTML';
        card.onclick = () => {
          const pane = document.createElement('aside'); pane.innerHTML = '<h2>Gesture map</h2><button aria-label="Close preview">×</button><iframe title="gesture-map.html" src="https://www.claudeusercontent.com/fixture-claude-file"></iframe>';
          pane.querySelector('button').onclick = () => pane.remove(); document.body.append(pane);
        };
        const answer = document.querySelector('[data-just-chat-result=inline]');
        const activity = document.createElement('div'); activity.dataset.testid = 'tool-use'; activity.textContent = 'Creating a file 3m 8s';
        const progress = document.createElement('button'); progress.setAttribute('aria-expanded', 'false');
        progress.setAttribute('aria-label', 'Expand'); progress.innerHTML = 'Reckoning <span>3m</span> <span>8s</span>';
        const oldCopy = document.createElement('button'); oldCopy.setAttribute('aria-label', 'Copy answer');
        answer.append(activity, progress, oldCopy, card);
      })()`,
    );
    await until(
      () =>
        evalBool(
          shell,
          `${root}?.querySelector('#file-card')?.matches('button.answer-file') &&
          Boolean(${root}.querySelector('[data-standard-prose]')) && !${root}.textContent.includes('Creating a file') &&
          !${root}.textContent.includes('Reckoning') && !${root}.querySelector('[aria-label="Copy answer"]')`,
        ),
      'the Claude card uses Just Chat styles without the provider timer or reply actions',
    );
    await evalVoid(
      shell,
      "const s = document.querySelector('.chat-scroll'); s.scrollTop = s.scrollHeight",
    );
    await capture('unified-elements-file.png');
    await evalVoid(shell, `${root}.querySelector('#file-card').click()`);
    await until(
      () =>
        evalBool(
          shell,
          "document.querySelector('webview[data-mounted=file]')?.checkVisibility({ opacityProperty: true }) && document.querySelector('#panel-title').textContent === 'Gesture map'",
        ),
      'opened Claude file is visible in the app',
    ).catch(async (error: unknown) => {
      const native = await evalUnknown(
        guest,
        "({ pane: Boolean(document.querySelector('aside iframe')), marked: Boolean(document.querySelector('[data-just-chat-file]')) })",
      );
      const local = await evalUnknown(
        shell,
        "({ mounted: document.querySelector('webview')?.dataset.mounted, title: document.querySelector('#panel-title').textContent })",
      );
      throw new Error(`${errorMessage(error)} ${JSON.stringify({ native, local })}`);
    });
    const view = await evalSchema(
      shell,
      `(() => { const { x, y } = document.querySelector('webview[data-mounted=file]').getBoundingClientRect(); return { x, y }; })()`,
      pointSchema,
    );
    const hosted = await evalSchema(
      guest,
      `(() => {
        const frame = document.querySelector('[data-just-chat-file-frame]');
        const { left, top } = frame.getBoundingClientRect();
        return { x: left + frame.clientLeft, y: top + frame.clientTop, url: frame.src };
      })()`,
      hostedFrameSchema,
    );
    let frame: WebFrameMain | undefined;
    await until(async () => {
      frame = guest.mainFrame.frames.find(child => child.url === hosted.url);
      return Boolean(
        frame &&
        (await evalBool(frame, "Boolean(document.querySelector('button'))").catch(() => false)),
      );
    }, 'the hosted file loads');
    assert.ok(frame);
    const loadedFrame = frame;
    const local = await evalSchema(
      loadedFrame,
      `(() => { const b = document.querySelector('button').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`,
      pointSchema,
    );
    const target = { x: hosted.x + local.x, y: hosted.y + local.y };
    const point = { x: view.x + target.x, y: view.y + target.y };
    assert.equal(
      await evalString(
        shell,
        `document.elementFromPoint(${String(point.x)},${String(point.y)})?.localName ?? ''`,
      ),
      'webview',
    );
    assert.ok(
      await evalBool(
        guest,
        `document.elementFromPoint(${String(target.x)},${String(target.y)})?.hasAttribute('data-just-chat-file-frame')`,
      ),
    );
    await clickAt(guest, target, [{ url: loadedFrame.url, point: local }]);
    await until(
      () => evalBool(loadedFrame, "document.querySelector('button').textContent === '123'"),
      'pointer input reaches the visible cross-origin file preview',
      2500,
    );
    await checkBlockedDownload(provider, guest, shell, until);
    assert.equal(current()?.panel, 'file', 'the export notice keeps the Claude preview open');
    const prevVersion = await evalNumber(
      shell,
      "document.querySelector('.inline-result .widget-content')?.layoutPacket?.version ?? -1",
    );
    await evalVoid(shell, "document.querySelector('#close-panel').click()");
    await until(
      () =>
        evalBool(
          shell,
          `Boolean(${root}?.querySelector('#file-card')) && (document.querySelector('.inline-result[data-live] .widget-content')?.layoutPacket?.version ?? -1) > ${String(prevVersion)}`,
        ),
      'back returns to the live conversation',
    );
    assert.ok(await evalBool(guest, "!document.querySelector('aside iframe')"));
    await evalVoid(shell, `${root}.querySelector('#file-card').click()`);
    await until(
      () =>
        evalBool(
          shell,
          "document.querySelector('webview[data-mounted=file]')?.checkVisibility({ opacityProperty: true })",
        ),
      'Claude file reopens before off-origin check',
    );
    await evalVoid(
      guest,
      "document.querySelector('[data-just-chat-file-frame]').src = 'https://other.example/evil'",
    );
    await until(
      () =>
        evalBool(
          shell,
          "!document.querySelector('webview[data-mounted=file]') && document.querySelector('#notice-text')?.textContent.includes('allowed address')",
        ),
      'off-origin hosted file navigation closes the preview',
    );
    assert.ok(await evalBool(guest, "!document.querySelector('aside iframe')"));
  } else if (provider === MISTRAL_ID) {
    await editInlineResult(
      guest,
      until,
      'Mistral table is added to the inline result',
      `(() => {
        const section = document.createElement('section');
        section.innerHTML = '<div id="test-table" style="position:relative;left:50%;translate:-50%;width:100%;overflow-x:auto"><table style="min-width:1050px"><tr><th>Where</th><td>Last column</td></tr></table></div><section><header>mermaid <button aria-label="Expand preview">⛶</button></header><svg width="300" height="120" viewBox="0 0 300 120"><text y="40">Top Menu</text></svg></section>';
        section.querySelector('button').onclick = () => { document.body.dataset.wrongSurface = 'true'; };
        document.querySelector('[data-just-chat-result=inline]').append(section);
      })()`,
    );
    await until(
      () => evalBool(shell, `Boolean(${root}?.querySelector('#test-table'))`),
      'Mistral table ready',
    );
    assert.ok(
      await evalBool(
        shell,
        `(() => { const t = ${root}.querySelector('#test-table'); t.scrollLeft = t.scrollWidth; return Math.abs(t.getBoundingClientRect().left - t.parentElement.getBoundingClientRect().left) < 2 && t.scrollLeft > 0; })()`,
      ),
      'table begins at the text margin and the last column can be reached',
    );
    await evalVoid(shell, `${root}.querySelector('[aria-label="Expand preview"]').click()`);
    await until(
      () =>
        evalBool(
          shell,
          `${root}?.querySelector('dialog:modal svg')?.getBoundingClientRect().width > 500`,
        ),
      'expanded diagram is visible',
    );
    assert.ok(await evalBool(guest, '!document.body.dataset.wrongSurface'));
    const back = await evalSchema(
      shell,
      `(() => {
        const button = ${root}.querySelector('dialog button'), box = button.getBoundingClientRect();
        return {
          x: box.x + box.width / 2, y: box.y + box.height / 2,
          belowTitlebar: box.top > document.querySelector('.shell-bar').getBoundingClientRect().bottom,
          noDrag: getComputedStyle(button).getPropertyValue('-webkit-app-region') === 'no-drag',
        };
      })()`,
      backButtonSchema,
    );
    assert.ok(
      back.belowTitlebar && back.noDrag,
      'the Back button is outside the window drag region',
    );
    shell.debugger.attach('1.3');
    try {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await shell.debugger.sendCommand('Input.dispatchMouseEvent', {
          type,
          x: back.x,
          y: back.y,
          button: 'left',
          clickCount: 1,
        });
      }
    } finally {
      shell.debugger.detach();
    }
    await until(
      () =>
        evalBool(
          shell,
          `!${root}?.querySelector('dialog') && Boolean(${root}?.querySelector('svg'))`,
        ),
      'closing returns to the inline diagram',
    );
    const draft = await evalString(shell, "document.querySelector('#chat-draft').value");
    await evalVoid(
      guest,
      `(() => {
        document.querySelector('#private-label').hidden = true;
        const promo = document.createElement('div');
        promo.setAttribute('role', 'dialog');
        promo.innerHTML = '<h2>New Connectors, powered by MCP</h2><button>Later</button><button>View Connectors</button>';
        promo.querySelector('button').onclick = () => { window.newsDeferred = true; promo.remove(); };
        document.body.append(promo);
      })()`,
    );
    await until(
      () => evalBool(guest, 'window.newsDeferred === true'),
      'a late announcement is dismissed after initial verification',
    );
    await until(
      () =>
        evalBool(
          shell,
          "document.querySelector('.send-chat').disabled && !document.querySelector('#session-status').classList.contains('verified')",
        ),
      'dismissal alone does not unlock sending',
    );
    await evalVoid(guest, "document.querySelector('#private-label').hidden = false");
    await until(
      () =>
        evalBool(shell, "document.querySelector('#session-status').classList.contains('verified')"),
      'native exit control restores verification',
    );
    assert.equal(await evalString(shell, "document.querySelector('#chat-draft').value"), draft);
  } else if (provider === GEMINI_ID) {
    await editInlineResult(
      guest,
      until,
      'Gemini thoughts, Canvas chip and widget are added to the inline result',
      `(() => {
        const answer = document.querySelector('[data-just-chat-result=inline]');
        const thoughts = document.createElement('model-thoughts');
        thoughts.id = 'gemini-thoughts';
        thoughts.innerHTML = '<button aria-expanded="false">Show thinking</button><div class="thoughts-content">Internal Gemini chain of thought</div>';
        const chip = document.createElement('immersive-entry-chip');
        chip.innerHTML = '<button id="gemini-canvas-card">Gesture map<br>Code · HTML</button>';
        chip.querySelector('button').onclick = () => {
          const pane = document.createElement('extended-response-panel');
          pane.innerHTML = '<h2>Gesture map</h2><button aria-label="Close preview">×</button><iframe title="gesture-map.html" src="https://fixture.scf.usercontent.goog/fixture-gemini-canvas"></iframe>';
          pane.querySelector('button').onclick = () => pane.remove();
          document.body.append(pane);
        };
        const frame = document.createElement('iframe');
        frame.id = 'gemini-visual';
        frame.title = 'Sailfish gesture preview';
        frame.sandbox = 'allow-scripts';
        frame.src = 'https://fixture.scf.usercontent.goog/fixture-gemini-widget';
        answer.prepend(thoughts);
        answer.append(chip, frame);
      })()`,
    );
    await until(
      () =>
        evalBool(
          shell,
          `${root}?.querySelector('#gemini-canvas-card')?.matches('button.answer-file') &&
          Boolean(${root}.querySelector('#gem-phone')) &&
          ${root}.querySelector('#gemini-context')?.textContent === 'In app' &&
          !${root}.textContent.includes('Internal Gemini chain of thought') &&
          !${root}.textContent.includes('Gemini said')`,
        ),
      'Gemini projects Canvas card and scf.usercontent.goog widget while omitting model-thoughts and screen-reader chrome',
    );
    await evalVoid(shell, `${root}.querySelector('#gemini-context').click()`);
    await until(
      () =>
        evalBool(shell, `${root}?.querySelector('#gemini-context')?.textContent === 'Lock screen'`),
      'inline Gemini widget control updates from the sandbox frame',
    );
    await evalVoid(shell, `${root}.querySelector('#gemini-canvas-card').click()`);
    await until(
      () =>
        evalBool(
          shell,
          "Boolean(document.querySelector('webview[data-mounted=file]')?.checkVisibility({ opacityProperty: true }) && document.querySelector('#panel-title').textContent === 'Gesture map')",
        ),
      'opened Gemini Canvas preview is visible in the app',
    );
    const view = await evalSchema(
      shell,
      "(() => { const { x, y } = document.querySelector('webview[data-mounted=file]').getBoundingClientRect(); return { x, y }; })()",
      pointSchema,
    );
    const hosted = await evalSchema(
      guest,
      `(() => {
        const frame = document.querySelector('[data-just-chat-file-frame]');
        const { left, top } = frame.getBoundingClientRect();
        return { x: left + frame.clientLeft, y: top + frame.clientTop, url: frame.src };
      })()`,
      hostedFrameSchema,
    );
    let frame: WebFrameMain | undefined;
    await until(async () => {
      frame = guest.mainFrame.frames.find(child => child.url === hosted.url);
      if (!frame) return false;
      return evalBool(frame, "Boolean(document.querySelector('button'))").catch(() => false);
    }, 'the hosted Gemini Canvas file loads');
    assert.ok(frame);
    const loadedFrame = frame;
    const local = await evalSchema(
      loadedFrame,
      "(() => { const b = document.querySelector('button').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()",
      pointSchema,
    );
    const target = { x: hosted.x + local.x, y: hosted.y + local.y };
    const point = { x: view.x + target.x, y: view.y + target.y };
    assert.equal(
      await evalString(
        shell,
        `document.elementFromPoint(${String(point.x)}, ${String(point.y)})?.localName ?? ''`,
      ),
      'webview',
    );
    assert.ok(
      await evalBool(
        guest,
        `Boolean(document.elementFromPoint(${String(target.x)}, ${String(target.y)})?.hasAttribute('data-just-chat-file-frame'))`,
      ),
    );
    await clickAt(guest, target, [{ url: loadedFrame.url, point: local }]);
    await until(
      () => evalBool(loadedFrame, "document.querySelector('button').textContent === '456'"),
      'pointer input reaches the visible Gemini Canvas preview',
      2500,
    );
    const prevVersion = await evalNumber(
      shell,
      "document.querySelector('.inline-result .widget-content')?.layoutPacket?.version ?? -1",
    );
    await evalVoid(shell, "document.querySelector('#close-panel').click()");
    await until(
      () =>
        evalBool(
          shell,
          `Boolean(${root}?.querySelector('#gemini-canvas-card')) && (document.querySelector('.inline-result[data-live] .widget-content')?.layoutPacket?.version ?? -1) > ${String(prevVersion)}`,
        ),
      'back returns to the live Gemini conversation',
    );
    assert.ok(await evalBool(guest, "!document.querySelector('extended-response-panel iframe')"));
    // Re-open Canvas and confirm navigating the preview frame off scf.usercontent.goog closes the panel.
    await evalVoid(shell, `${root}.querySelector('#gemini-canvas-card').click()`);
    await until(
      () =>
        evalBool(
          shell,
          "Boolean(document.querySelector('webview[data-mounted=file]')?.checkVisibility({ opacityProperty: true }))",
        ),
      'Gemini Canvas reopens',
    );
    await evalVoid(
      guest,
      "document.querySelector('[data-just-chat-file-frame]').src = 'https://other.example/untrusted-preview'",
    );
    await until(
      () => evalBool(shell, "!document.querySelector('webview[data-mounted=file]')"),
      'untrusted Canvas navigation closes the file preview',
    );

    // Recording regression: Gemini generated image renders inline without broken overlay chrome,
    // keeps Temporary Chat verified when sidebar was open, and opens in the zoomable viewer modal.
    await editInlineResult(
      guest,
      until,
      'Gemini generated image is added to the inline result',
      `(() => {
        const answer = document.querySelector('[data-just-chat-result=inline]');
        const wrap = document.createElement('generated-image');
        wrap.id = 'gemini-generated-image';
        wrap.innerHTML = \`
          <single-image class="generated-image large">
            <div class="image-container">
              <div class="overlay-container">
                <button id="gemini-img-btn" class="image-button"><img id="gemini-img" src="/fixture-reference.png" alt="Sailfish gesture map, AI generated" style="width:260px;height:260px;display:block"></button>
                <animate-button><button aria-label="Animate image">Animate</button></animate-button>
                <copy-button><button aria-label="Copy image">Copy</button></copy-button>
                <download-generated-image-button><button aria-label="Download full size image">Download</button></download-generated-image-button>
              </div>
            </div>
          </single-image>\`;
        wrap.querySelector('#gemini-img-btn').onclick = () => { document.body.dataset.wrongImageSurface = 'true'; };
        answer.append(wrap);
      })()`,
    );
    await until(
      () =>
        evalBool(
          shell,
          `Boolean(${root}?.querySelector('#gemini-img')?.complete && ${root}.querySelector('#gemini-img').naturalWidth > 0 &&
          !${root}.querySelector('[aria-label="Animate image"]') &&
          !${root}.querySelector('[aria-label="Download full size image"]') &&
          document.querySelector('#session-status').classList.contains('verified'))`,
        ),
      'Gemini generated image projects inline without overlay chrome while staying verified',
    );
    assert.ok(
      await evalBool(
        guest,
        "!document.querySelector('#gemini-content')?.hasAttribute('aria-hidden')",
      ),
      'Gemini sidebar collapsed so bard-sidenav-content stays accessible at inline width',
    );
    await evalVoid(shell, `${root}.querySelector('#gemini-img-btn').click()`);
    await until(
      () =>
        evalBool(
          shell,
          `${root}?.querySelector('dialog.diagram-view:modal img')?.getBoundingClientRect().width > 120`,
        ),
      'clicking Gemini generated image opens the zoomable image modal',
    );
    assert.ok(
      await evalBool(guest, '!document.body.dataset.wrongImageSurface'),
      'clicking generated image opens Just Chat modal rather than hidden provider lightbox',
    );
    await evalVoid(
      shell,
      `${root}.querySelector('dialog.diagram-view [aria-label="Zoom in"]').click()`,
    );
    assert.equal(
      await evalString(
        shell,
        `${root}.querySelector('dialog.diagram-view [aria-label="Reset zoom"]').textContent`,
      ),
      '125%',
    );
    await evalVoid(shell, `${root}.querySelector('dialog.diagram-view button').click()`);
    await until(
      () =>
        evalBool(
          shell,
          `!${root}?.querySelector('dialog.diagram-view') && Boolean(${root}?.querySelector('#gemini-img'))`,
        ),
      'closing image modal returns to the inline generated image',
    );
  }

  if (provider === CHATGPT_ID || provider === CLAUDE_ID) {
    const html = `<h1>Downloaded guide</h1><button onclick="if(event.isTrusted)this.textContent='Left edge'">Try the gesture</button><script>
      window.previewProof = { node: typeof require, bridge: typeof window.justChat, origin: self.origin };
      try { localStorage.setItem('test', 'test'); } catch (error) { previewProof.storage = error.name; }
      fetch('/network-test').then(() => previewProof.network = 'allowed', () => previewProof.network = 'blocked');
    </script>`;
    await editInlineResult(
      guest,
      until,
      `${provider} download card is added to the inline result`,
      `(() => {
        const card = document.createElement(${JSON.stringify(provider === CHATGPT_ID ? 'a' : 'button')});
        card.id = 'download-card';
        if (card.localName === 'a') card.href = 'sandbox:/mnt/data/gesture-map.html';
        card.innerHTML = card.localName === 'a' ? 'Download and open the interactive guide' : 'Gesture map<br>Code · HTML';
        card.onclick = event => {
          event.preventDefault();
          const link = document.createElement('a');
          link.href = URL.createObjectURL(new Blob([${JSON.stringify(html)}], { type: 'text/html' }));
          link.download = 'gesture-map.html';
          document.body.append(link); link.click(); link.remove();
        };
        document.querySelector('[data-just-chat-result=inline]').append(card);
      })()`,
    );
    await until(
      () =>
        evalBool(shell, `${root}?.querySelector('#download-card')?.matches('button.answer-file')`),
      `${provider} has a local file button`,
    );
    if (provider === CHATGPT_ID) {
      // Simulate an interrupted download and confirm the card unlocks for retry with actionable text.
      guest.session.once('will-download', (_event, item) => {
        item.cancel();
      });
      await evalVoid(shell, `${root}.querySelector('#download-card').click()`);
      await until(
        () =>
          evalBool(
            shell,
            "!document.querySelector('.inline-result[data-live] .widget-content')?.hasAttribute('data-opening-file') && document.querySelector('#notice-text')?.textContent.includes('Couldn’t open that file. Try again.')",
          ),
        'failed download clears opening state and offers retry',
      );
    }
    await clickElement(shell, `${root}.querySelector('#download-card')`);
    await until(
      () => current()?.panel === 'file' && Boolean(current()?.filePreview?.view.getVisible()),
      `${provider} downloaded HTML opens in Just Chat`,
    );
    const previewView = current()?.filePreview;
    assert.ok(previewView);
    const preview = previewView.view.webContents;
    await until(
      () => evalBool(preview, "window.previewProof?.network === 'blocked'"),
      'the downloaded page cannot make requests',
    );
    assert.deepEqual(await evalSchema(preview, 'window.previewProof', previewProofSchema), {
      node: 'undefined',
      bridge: 'undefined',
      origin: 'null',
      storage: 'SecurityError',
      network: 'blocked',
    });
    await clickElement(preview, "document.querySelector('button')");
    await until(
      () => evalBool(preview, "document.querySelector('button').textContent === 'Left edge'"),
      'the rendered file responds to a trusted click',
    );
    await clickElement(shell, "document.querySelector('#close-panel')");
    await until(() => preview.isDestroyed(), 'returning closes the downloaded preview');
    await until(
      () => evalBool(shell, `Boolean(${root}?.querySelector('#download-card'))`),
      'returning preserves the file action',
    );
  }
}

async function checkUnifiedElements(
  provider: ProviderId,
  guest: WebContents,
  shell: WebContents,
  until: UntilFn,
  root: string,
  capture: (name: string) => Promise<void>,
  dispatch: TypedDispatch,
): Promise<void> {
  await editInlineResult(
    guest,
    until,
    `${provider} unified elements are added to the inline result`,
    `(() => {
      const answer = document.querySelector('[data-just-chat-result=inline]');
      document.querySelector('#jc-unified-fixture')?.remove();
      const wrap = document.createElement('div');
      wrap.id = 'jc-unified-fixture';
      wrap.innerHTML = \`
        <div class="markdown" id="u-prose">
          <h3>Unified prose check</h3>
          <p>Check <code>inline_code()</code> and <a id="u-link" href="https://example.com/guide">Guide link</a> <sup class="citation"><a id="u-cite" href="https://example.com/source">1</a></sup></p>
          <blockquote>A clean native quote.</blockquote>
          <div id="u-gesture-pair" style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px">
            <section><strong>System edge swipe</strong><p style="line-height:16px;margin:2px 0">Starts at the screen edge.</p><p style="line-height:16px;margin:2px 0">Handled by the home screen.</p></section>
            <section><strong>Pulley menu</strong><p style="line-height:16px;margin:2px 0">Starts inside the app.</p><p style="line-height:16px;margin:2px 0">Handled by the current page.</p></section>
          </div>
          <p id="u-gesture-note">The pulley menu is not a system gesture.</p>
          <div id="u-gesture-tracks" style="display:grid;grid-template-rows:20px 34px"><span>Home</span><span>Apps</span></div>
          <div id="u-code-wrap">
            <div id="u-old-code-head"><span>python</span><button type="button">Copy code</button></div>
            <div><pre><code class="language-python">def swipe(edge):\\n    return edge</code></pre></div>
          </div>
          <div id="u-wide-table" style="position:relative;left:50%;translate:-50%;width:100%;overflow-x:auto">
            <table style="min-width:980px"><thead><tr><th><button id="u-th-sort" type="button" style="border:1px solid #888;background:#333;color:#fff;padding:6px">Edge</button></th><th>Result</th><th>Implementation</th></tr></thead>
            <tbody><tr><td>Top middle</td><td>Top Menu</td><td>compositor.qml:1426</td></tr></tbody></table>
          </div>
        </div>
        <div id="u-diagram-card">
          <div class="diag-head">
            <div class="diag-left">
              <svg id="u-diag-icon" viewBox="0 0 16 16" width="16" height="16"><path d="M2 2h12v12H2z"/></svg>
              <span id="u-mask-square" style="display:inline-block;width:14px;height:14px;background:#fff;-webkit-mask-image:url(data:image/svg+xml,%3Csvg%20xmlns=%27http://www.w3.org/2000/svg%27/%3E)"></span>
              <span>mermaid</span>
            </div>
            <div class="diag-right">
              <button id="u-diag-copy" type="button">Copy</button>
              <div style="width:90px;overflow:hidden;display:inline-flex">
                <button id="u-diag-code" type="button" aria-label="Code view" aria-pressed="false">Code view</button>
                <button id="u-diag-preview" type="button" aria-label="Preview" aria-pressed="true">Preview</button>
              </div>
              <button id="u-diag-expand" type="button" aria-label="Expand preview">Expand</button>
            </div>
          </div>
          <div class="diag-body">
            <svg id="u-diag-svg" viewBox="0 0 320 120" width="320" height="120"><rect width="320" height="120" rx="10" fill="#2c3e50"/><text x="20" y="65" fill="#fff">Swipe Flow</text></svg>
            <pre id="u-diag-pre" style="display:none">graph LR\\n  Edge --> TopMenu</pre>
          </div>
        </div>
        <div id="u-controls">
          <button id="u-default-btn" style="border-radius:0;background:#fff;color:#111">Plain button</button>
          <button id="u-switch" role="switch" aria-checked="false" style="width:42px;height:24px;border-radius:999px;padding:3px;display:inline-flex;align-items:center">
            <span id="u-switch-thumb" style="display:block;width:16px;height:16px;border-radius:999px;background:#fff"></span>
          </button>
          <textarea id="u-textarea" rows="2">Initial note</textarea>
          <select id="u-select"><option value="home">Home</option><option value="events">Events</option></select>
          <input id="u-range" type="range" min="0" max="100" value="40">
          <canvas id="u-canvas" width="180" height="64"></canvas>
        </div>
        <div id="u-chrome-actions" data-testid="message-actions">
          <button aria-label="Good response">Good</button>
          <button aria-label="Bad response">Bad</button>
        </div>
        <div id="u-pua-bar"><button>\\uE001</button><button>\\uE002</button></div>
        <button id="u-rewrite">Rewrite</button>
        <button id="u-more" aria-label="More options">More options</button>
        <span id="u-timestamp">10:51pm</span>
      \`;
      const ctx = wrap.querySelector('#u-canvas').getContext('2d');
      ctx.fillStyle = '#3b82f6'; ctx.fillRect(8, 10, 50, 44);
      ctx.fillStyle = '#10b981'; ctx.fillRect(68, 20, 50, 34);
      wrap.querySelector('#u-diag-code').onclick = () => {
        wrap.querySelector('#u-diag-code').setAttribute('aria-pressed', 'true');
        wrap.querySelector('#u-diag-preview').setAttribute('aria-pressed', 'false');
        wrap.querySelector('#u-diag-svg').style.display = 'none';
        wrap.querySelector('#u-diag-pre').style.display = 'block';
      };
      wrap.querySelector('#u-diag-preview').onclick = () => {
        wrap.querySelector('#u-diag-code').setAttribute('aria-pressed', 'false');
        wrap.querySelector('#u-diag-preview').setAttribute('aria-pressed', 'true');
        wrap.querySelector('#u-diag-svg').style.display = 'block';
        wrap.querySelector('#u-diag-pre').style.display = 'none';
      };
      wrap.querySelector('#u-switch').onclick = e => {
        const b = e.currentTarget;
        b.setAttribute('aria-checked', String(b.getAttribute('aria-checked') !== 'true'));
      };
      answer.append(wrap);
    })()`,
  );

  await until(
    () =>
      evalBool(
        shell,
        `Boolean(${root}?.querySelector('#u-diagram-card[data-jc-diagram-card]') && ${root}?.querySelector('.jc-code .jc-copy-btn') && ${root}?.querySelector('#u-canvas')?.localName === 'img')`,
      ),
    `${provider} renders all unified native elements`,
  );

  const audit = await evalSchema(
    shell,
    `(() => {
      const sr = ${root};
      const link = sr.querySelector('#u-link');
      const cite = sr.querySelector('#u-cite');
      const tableWrap = sr.querySelector('#u-wide-table');
      tableWrap.scrollLeft = tableWrap.scrollWidth;
      const defaultBtn = sr.querySelector('#u-default-btn');
      const thumb = sr.querySelector('#u-switch-thumb');
      const canvasImg = sr.querySelector('#u-canvas');
      const bar = sr.querySelector('[data-jc-diagram-bar]');
      const barBox = bar?.getBoundingClientRect();
      const diagBtns = ['#u-diag-copy', '#u-diag-code', '#u-diag-preview', '#u-diag-expand'].map(sel => bar?.querySelector(sel));
      const thBtn = sr.querySelector('#u-th-sort');
      const captions = sr.querySelectorAll('#u-gesture-pair section p:last-child');
      const note = sr.querySelector('#u-gesture-note').getBoundingClientRect();
      return {
        linkColor: getComputedStyle(link).color,
        linkFont: getComputedStyle(link).fontFamily,
        citePill: cite.classList.contains('jc-citation'),
        codeHeaders: sr.querySelectorAll('#u-code-wrap .jc-code-head').length,
        oldCodeHeadGone: !sr.querySelector('#u-old-code-head'),
        codeLang: sr.querySelector('#u-code-wrap .jc-code-lang')?.textContent ?? null,
        captionsClear: captions.length === 2 && [...captions].every(p => p.getBoundingClientRect().bottom <= note.top),
        fixedRows: getComputedStyle(sr.querySelector('#u-gesture-tracks')).gridTemplateRows,
        tableAligned: Math.abs(tableWrap.getBoundingClientRect().left - tableWrap.parentElement.getBoundingClientRect().left) < 2,
        tableScrolled: tableWrap.scrollLeft > 0,
        tableStyled: Boolean(sr.querySelector('#u-wide-table table[data-jc-table]')),
        thBtnClean: Boolean(thBtn) && parseFloat(getComputedStyle(thBtn).borderTopWidth) === 0 && getComputedStyle(thBtn).backgroundColor === 'rgba(0, 0, 0, 0)',
        maskGone: !sr.querySelector('#u-mask-square'),
        diagramBarTitle: bar?.getAttribute('data-jc-diagram-bar') ?? null,
        diagramBtnsVisible: Boolean(barBox) && diagBtns.every(btn => {
          if (!btn) return false;
          const r = btn.getBoundingClientRect();
          return r.width > 20 && r.right <= barBox.right + 2;
        }),
        previewActive: Boolean(sr.querySelector('#u-diag-preview')?.hasAttribute('data-jc-active')),
        defaultBtnRadius: parseFloat(getComputedStyle(defaultBtn).borderRadius),
        defaultBtnHeight: defaultBtn.getBoundingClientRect().height,
        switchThumbBg: getComputedStyle(thumb).backgroundColor,
        canvasWidth: canvasImg.naturalWidth,
        chromeOmitted: !sr.querySelector('#u-chrome-actions') && !sr.querySelector('#u-pua-bar') && !sr.querySelector('#u-rewrite') && !sr.querySelector('#u-more'),
        timestampOmitted: ${JSON.stringify(provider)} !== 'mistral' || !sr.querySelector('#u-timestamp'),
        notPartial: !document.querySelector('.inline-result[data-live]').hasAttribute('data-partial'),
      };
    })()`,
    unifiedAuditSchema,
  );

  assert.notEqual(
    audit.linkColor,
    'rgb(0, 0, 238)',
    `${provider} prose link uses Just Chat ink, not browser blue`,
  );
  assert.doesNotMatch(audit.linkFont, /Times/i, `${provider} prose link uses system sans-serif`);
  assert.equal(audit.citePill, true, `${provider} citation link renders as native pill`);
  assert.equal(audit.codeHeaders, 1, `${provider} renders one native code header`);
  assert.equal(audit.oldCodeHeadGone, true, `${provider} omits redundant provider code header`);
  assert.equal(audit.codeLang, 'python', `${provider} preserves code language`);
  assert.ok(audit.captionsClear, `${provider} keeps both captions above the next paragraph`);
  assert.equal(audit.fixedRows, '20px 34px', `${provider} keeps explicitly sized rows`);
  assert.equal(
    audit.tableAligned && audit.tableScrolled && audit.tableStyled,
    true,
    `${provider} aligns and styles wide tables`,
  );
  assert.equal(
    audit.thBtnClean,
    true,
    `${provider} strips bordered button chrome from sortable table headers`,
  );
  assert.equal(audit.maskGone, true, `${provider} drops CSS-mask solid square placeholder`);
  assert.equal(audit.diagramBarTitle, 'Mermaid', `${provider} titles unified diagram bar`);
  assert.equal(
    audit.diagramBtnsVisible,
    true,
    `${provider} renders all diagram bar controls cleanly without clipping`,
  );
  assert.equal(audit.previewActive, true, `${provider} highlights active Preview button`);
  assert.ok(
    audit.defaultBtnHeight >= 28 && audit.defaultBtnRadius >= audit.defaultBtnHeight / 2,
    `${provider} gives unstyled result buttons pill ends`,
  );
  assert.notEqual(
    audit.switchThumbBg,
    'rgba(0, 0, 0, 0)',
    `${provider} preserves toggle switch thumb visibility`,
  );
  assert.ok(audit.canvasWidth >= 180, `${provider} rasterizes painted canvas chart inline`);
  assert.equal(
    audit.chromeOmitted,
    true,
    `${provider} omits provider action bars, PUA icon rows, Rewrite, and More options`,
  );
  assert.equal(audit.timestampOmitted, true, `${provider} omits Mistral trailing timestamp`);
  assert.equal(
    audit.notPartial,
    true,
    `${provider} projects textarea and painted canvas natively without partial fallback`,
  );

  // Interactive native diagram controls: Code view toggle, native Copy, Expand + Zoom modal
  await evalVoid(shell, `${root}.querySelector('#u-diag-code').click()`);
  await until(
    () =>
      evalBool(
        shell,
        `${root}.querySelector('#u-diag-code')?.hasAttribute('data-jc-active') && ${root}.querySelector('#u-diag-pre')?.checkVisibility()`,
      ),
    `${provider} toggles diagram card to Code view`,
  );
  await evalVoid(shell, `${root}.querySelector('#u-diag-copy').click()`);
  await until(
    () => evalBool(shell, `${root}.querySelector('#u-diag-copy').textContent.includes('Copied')`),
    `${provider} copies diagram code locally`,
  );
  await evalVoid(shell, `${root}.querySelector('#u-diag-preview').click()`);
  await until(
    () =>
      evalBool(
        shell,
        `${root}.querySelector('#u-diag-preview')?.hasAttribute('data-jc-active') && ${root}.querySelector('#u-diag-svg')?.checkVisibility()`,
      ),
    `${provider} toggles diagram card back to Preview`,
  );
  await evalVoid(shell, `${root}.querySelector('#u-diag-expand').click()`);
  await until(
    () =>
      evalBool(
        shell,
        `${root}.querySelector('dialog.diagram-view:modal svg')?.getBoundingClientRect().width > 400`,
      ),
    `${provider} expands diagram in native modal`,
  );
  await evalVoid(
    shell,
    `${root}.querySelector('dialog.diagram-view [aria-label="Zoom in"]').click()`,
  );
  assert.equal(
    await evalString(
      shell,
      `${root}.querySelector('dialog.diagram-view [aria-label="Reset zoom"]').textContent`,
    ),
    '125%',
  );
  await evalVoid(shell, `${root}.querySelector('dialog.diagram-view button').click()`);
  await until(
    () => evalBool(shell, `!${root}.querySelector('dialog.diagram-view')`),
    `${provider} closes expanded diagram modal`,
  );

  await checkDiagramKeyboard(shell, until, root, provider);

  // Interactive switch, textarea, select, range slider forwarding
  await evalVoid(
    shell,
    `(() => {
    const root = ${root}, range = root.querySelector('#u-range');
    let writes = 0;
    const observer = new MutationObserver(records => { writes += records.length; });
    observer.observe(range, {attributes:true});
    window.checkRange = () => {
      observer.disconnect();
      delete window.checkRange;
      return root.querySelector('#u-range') === range && range.isConnected && writes === 0;
    };
  })()`,
  );
  await evalVoid(shell, `${root}.querySelector('#u-switch').click()`);
  await until(
    () =>
      evalBool(
        guest,
        "document.querySelector('#u-switch').getAttribute('aria-checked') === 'true'",
      ),
    `${provider} forwards toggle switch click`,
  );
  await until(
    () =>
      evalBool(
        shell,
        `${root}.querySelector('#u-switch')?.getAttribute('aria-checked') === 'true'`,
      ),
    `${provider} updates the switch in the chat`,
  );
  assert.ok(
    await evalBool(shell, 'window.checkRange()'),
    'changing the switch leaves the existing range control untouched',
  );
  assert.equal(
    await evalBool(shell, "document.querySelector('.typing-row').hidden"),
    true,
    `${provider} clicking an interactive control in a finished reply does not flash the typing indicator`,
  );
  await evalVoid(
    shell,
    `(() => { const t = ${root}.querySelector('#u-textarea'); t.value = 'Updated note'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`,
  );
  await until(
    () => evalBool(guest, "document.querySelector('#u-textarea').value === 'Updated note'"),
    `${provider} forwards textarea input`,
  );
  await evalVoid(
    shell,
    `(() => { const s = ${root}.querySelector('#u-select'); s.value = 'events'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`,
  );
  await until(
    () => evalBool(guest, "document.querySelector('#u-select').value === 'events'"),
    `${provider} forwards select input`,
  );
  await evalVoid(
    shell,
    `(() => { const r = ${root}.querySelector('#u-range'); r.value = '85'; r.dispatchEvent(new Event('input', { bubbles: true })); })()`,
  );
  await until(
    () => evalBool(guest, "document.querySelector('#u-range').value === '85'"),
    `${provider} forwards range slider input`,
  );

  // Native code block Copy button
  await evalVoid(shell, `${root}.querySelector('#u-code-wrap .jc-copy-btn').click()`);
  await until(
    () =>
      evalBool(
        shell,
        `${root}.querySelector('#u-code-wrap .jc-copy-btn').textContent.includes('Copied')`,
      ),
    `${provider} native code Copy button copies and confirms`,
  );

  // Unified activity row + multi-chunk streaming with >2s pause for ChatGPT and Mistral
  if (provider !== CLAUDE_ID) {
    await editInlineResult(
      guest,
      until,
      `${provider} activity row is added to the inline result`,
      `(() => {
        const answer = document.querySelector('[data-just-chat-result=inline]');
        const thinking = document.createElement('div'); thinking.id = 'u-live-think'; thinking.dataset.testid = 'thinking-status';
        thinking.textContent = 'Analyzing gesture zones';
        const streamWrap = document.createElement('div'); streamWrap.id = 'u-stream-wrap'; streamWrap.setAttribute('data-is-streaming', 'true');
        streamWrap.innerHTML = '<div data-message-author-role="assistant"><div class="markdown"><p>Chunk one…</p></div></div>';
        answer.prepend(thinking, streamWrap);
      })()`,
    );
    await until(
      () =>
        evalBool(
          shell,
          `document.querySelector('.reply-activity .current-task')?.textContent === 'Analyzing gesture zones' && !document.querySelector('.typing-row').hidden && document.querySelector('.send-chat').disabled && !${root}?.querySelector('#u-live-think')`,
        ),
      `${provider} shows unified activity row and shared indicator on outer streaming wrapper while omitting raw thinking block`,
    );
    const firstClock = await evalString(
      shell,
      "document.querySelector('.reply-timer').textContent",
    );
    await new Promise(resolve => setTimeout(resolve, 2100));
    assert.equal(
      await evalBool(
        shell,
        "!document.querySelector('.typing-row').hidden && document.querySelector('.send-chat').disabled",
      ),
      true,
      `${provider} keeps shared progress active and send locked across a >2s streaming pause`,
    );
    assert.notEqual(
      await evalString(shell, "document.querySelector('.reply-timer').textContent"),
      firstClock,
      `${provider} advances the shared reply timer during a streaming pause`,
    );
    await evalVoid(
      guest,
      "document.querySelector('#u-live-think')?.remove(); document.querySelector('#u-stream-wrap')?.remove();",
    );
    await until(
      () =>
        evalBool(
          shell,
          "document.querySelector('.reply-activity .current-task')?.textContent === 'Reply complete' && document.querySelector('.typing-row').hidden",
        ),
      `${provider} finishes unified activity row and hides shared indicator`,
    );
  }

  if (provider === CHATGPT_ID) {
    await dispatch('appearance', { mode: 'dark' });
    await until(
      () =>
        evalBool(
          shell,
          "getComputedStyle(document.querySelector('.provider-surface')).backgroundColor === 'rgb(36, 41, 37)'",
        ),
      'dark appearance for unified elements',
    );
    await evalVoid(
      shell,
      `${root}.querySelector('#u-diagram-card').scrollIntoView({ block: 'start' })`,
    );
    await capture('unified-elements-dark.png');
    await dispatch('appearance', { mode: 'light' });
    await until(
      () =>
        evalBool(
          shell,
          `getComputedStyle(document.querySelector('.provider-surface')).backgroundColor === 'rgb(255, 254, 250)' &&
          getComputedStyle(${root}.querySelector('#u-diag-preview')).backgroundColor ===
            getComputedStyle(document.querySelector('#view-toggle [aria-pressed=true]')).backgroundColor`,
        ),
      'light appearance settled for unified elements',
    );
    const lightAudit = await evalSchema(
      shell,
      `(() => {
        const sr = ${root};
        return {
          rootBg: getComputedStyle(sr.firstElementChild).backgroundColor,
          btnBg: getComputedStyle(sr.querySelector('#u-default-btn')).backgroundColor,
          btnColor: getComputedStyle(sr.querySelector('#u-default-btn')).color,
          areaBg: getComputedStyle(sr.querySelector('#u-textarea')).backgroundColor,
          selectHeight: sr.querySelector('#u-select').getBoundingClientRect().height,
          inactiveDiagBg: getComputedStyle(sr.querySelector('#u-diag-code')).backgroundColor,
          activeDiagBg: getComputedStyle(sr.querySelector('#u-diag-preview')).backgroundColor,
          activeDiagColor: getComputedStyle(sr.querySelector('#u-diag-preview')).color,
          barColor: getComputedStyle(sr.querySelector('[data-jc-diagram-bar] span')).color,
        };
      })()`,
      lightAuditSchema,
    );
    assert.equal(
      lightAudit.rootBg,
      'rgba(0, 0, 0, 0)',
      'projected root adapts transparently to light mode',
    );
    assert.equal(
      lightAudit.btnBg,
      'rgb(255, 252, 246)',
      'projected button switches to light surface',
    );
    assert.equal(
      lightAudit.btnColor,
      'rgb(25, 60, 58)',
      'projected button text switches to light ink',
    );
    assert.equal(
      lightAudit.areaBg,
      'rgb(255, 255, 255)',
      'projected textarea switches to light surface',
    );
    assert.ok(lightAudit.selectHeight >= 30, 'projected select keeps readable native height');
    assert.equal(
      lightAudit.inactiveDiagBg,
      'rgba(0, 0, 0, 0)',
      'inactive diagram toolbar button stays clean and borderless',
    );
    assert.equal(
      lightAudit.activeDiagBg,
      'rgb(32, 89, 78)',
      'active diagram toolbar button uses the selected segment fill',
    );
    assert.equal(
      lightAudit.activeDiagColor,
      'rgb(255, 253, 246)',
      'active diagram toolbar button uses the selected segment ink',
    );
    assert.equal(lightAudit.barColor, 'rgb(89, 94, 89)', 'diagram bar label uses light muted ink');
    await evalVoid(
      shell,
      `${root}.querySelector('#u-diagram-card').scrollIntoView({ block: 'start' })`,
    );
    await capture('unified-elements-light.png');
    await dispatch('appearance', { mode: 'system' });
  }
  await evalVoid(guest, "document.querySelector('#jc-unified-fixture')?.remove()");
  await until(
    () => evalBool(shell, `!${root}?.querySelector('#jc-unified-fixture')`),
    `${provider} cleans up unified elements fixture`,
  );
}

interface ControlSpec {
  readonly modelTestAttr?: string;
  readonly modelTestId: string;
  readonly models: readonly [string, string];
  readonly upgradeLabel?: string;
  readonly effortKind: 'menu' | 'toggle';
  readonly efforts?: readonly string[];
  readonly effortStart: string;
  readonly effortPick?: string;
  readonly angularMenu?: boolean;
}

async function checkComposerControlsAndLimits(
  provider: ProviderId,
  guest: WebContents,
  shell: WebContents,
  until: UntilFn,
  capture: (name: string) => Promise<void>,
  dispatch: TypedDispatch,
): Promise<void> {
  const spec: ControlSpec =
    provider === CLAUDE_ID
      ? {
          modelTestId: 'model-selector-dropdown',
          models: ['Opus 5.5', 'Sonnet 4.6'],
          effortKind: 'menu',
          efforts: ['Low', 'Medium', 'High'],
          effortStart: 'Medium',
          effortPick: 'High',
        }
      : provider === CHATGPT_ID
        ? {
            modelTestId: 'model-switcher-dropdown-button',
            models: ['ChatGPT 5.2', 'GPT-5 mini'],
            effortKind: 'menu',
            efforts: ['Instant', 'Thinking', 'Pro'],
            effortStart: 'Instant',
            effortPick: 'Thinking',
          }
        : provider === GEMINI_ID
          ? {
              modelTestAttr: 'data-test-id',
              modelTestId: 'bard-mode-menu-button',
              models: ['Auto', 'Everyday help'],
              upgradeLabel: 'Upgrade to Google AI Pro',
              effortKind: 'toggle',
              effortStart: 'Deep Think',
              angularMenu: true,
            }
          : {
              modelTestId: 'model-selector',
              models: ['Mistral Large', 'Mistral Small'],
              effortKind: 'toggle',
              effortStart: 'Think',
            };

  await evalVoid(
    guest,
    `(() => {
      document.querySelector('#jc-controls-fixture')?.remove();
      const spec = ${JSON.stringify(spec)};
      const box = document.createElement(spec.angularMenu ? 'bard-mode-switcher' : 'div');
      box.id = 'jc-controls-fixture';
      const mBtn = document.createElement('button');
      mBtn.id = 'jc-fix-model';
      mBtn.setAttribute(spec.modelTestAttr || 'data-testid', spec.modelTestId);
      mBtn.setAttribute('aria-haspopup', 'menu');
      mBtn.setAttribute('aria-expanded', 'false');
      let selectedModel = spec.models[0];
      function paintModel() {
        if (spec.angularMenu) {
          mBtn.innerHTML = '<span class="mode-label">' + selectedModel + '</span><mat-icon aria-hidden="true">keyboard_arrow_down</mat-icon>';
        } else {
          mBtn.textContent = selectedModel;
        }
      }
      paintModel();
      let openPop = null;
      function closePop() {
        if (openPop && box.dataset.delayClose) {
          const leaving = openPop;
          leaving.dataset.state = 'closed';
          leaving.inert = true;
          setTimeout(() => leaving.remove(), 950);
        } else openPop?.remove();
        openPop = null;
        mBtn.setAttribute('aria-expanded', 'false');
        eBtn.setAttribute('aria-expanded', 'false');
      }
      mBtn.onclick = () => {
        box.dataset.modelClicks = String(Number(box.dataset.modelClicks || 0) + 1);
        if (document.querySelector('[data-owner="model"][data-state="closed"]')) return;
        if (openPop && openPop.dataset.owner === 'model') { closePop(); return; }
        closePop();
        mBtn.setAttribute('aria-expanded', 'true');
        const pop = document.createElement('div');
        if (spec.angularMenu) pop.className = 'mat-mdc-menu-panel';
        pop.setAttribute('role', 'menu'); pop.dataset.owner = 'model';
        const promo = spec.upgradeLabel || 'Upgrade to Pro';
        for (const name of [...spec.models, promo]) {
          const item = document.createElement('button');
          if (spec.angularMenu) item.className = 'mat-mdc-menu-item';
          item.setAttribute('role', name === promo ? 'menuitem' : 'menuitemradio');
          if (name !== promo) item.setAttribute('aria-checked', String(selectedModel === name));
          item.innerHTML = name === promo ? promo : spec.angularMenu
            ? (selectedModel === name ? '<mat-icon fonticon="check" aria-hidden="true">check</mat-icon>' : '') + '<span class="mat-mdc-menu-item-text"><span>' + name + '</span><span>Fast private replies</span></span>'
            : '<div>' + name + '</div><div>Fast private replies</div>';
          item.onclick = () => { if (name !== promo && !box.dataset.refuse) { selectedModel = name; paintModel(); } closePop(); };
          pop.append(item);
        }
        if (box.dataset.hold) pop.hidden = true;
        openPop = pop; document.body.append(pop);
      };
      const eBtn = document.createElement('button');
      eBtn.id = 'jc-fix-effort';
      if (spec.effortKind === 'toggle') {
        eBtn.setAttribute('aria-pressed', 'false');
        eBtn.textContent = spec.effortStart;
        eBtn.onclick = () => {
          if (!openPop) eBtn.setAttribute('aria-pressed', String(eBtn.getAttribute('aria-pressed') !== 'true'));
        };
      } else {
        eBtn.setAttribute('aria-label', 'Thinking effort');
        eBtn.setAttribute('aria-haspopup', 'menu');
        eBtn.setAttribute('aria-expanded', 'false');
        eBtn.textContent = spec.effortStart;
        eBtn.onclick = () => {
          if (openPop && openPop.dataset.owner === 'effort') { closePop(); return; }
          closePop();
          eBtn.setAttribute('aria-expanded', 'true');
          const pop = document.createElement('div'); pop.setAttribute('role', 'menu'); pop.dataset.owner = 'effort';
          for (const name of spec.efforts) {
            const item = document.createElement('button');
            item.setAttribute('role', 'menuitemradio');
            item.setAttribute('aria-checked', String(eBtn.textContent === name));
            item.textContent = name;
            item.onclick = () => { eBtn.textContent = name; closePop(); };
            pop.append(item);
          }
          openPop = pop; document.body.append(pop);
        };
      }
      document.addEventListener('keydown', e => { if (e.key === 'Escape') closePop(); });
      box.append(mBtn, eBtn);
      document.body.append(box);
    })()`,
  );

  await until(
    () =>
      evalBool(
        shell,
        `document.querySelector('.composer-pill[data-control-kind="model"] .composer-pill-label')?.textContent === ${JSON.stringify(spec.models[0])} &&
        document.querySelector('.composer-pill[data-control-kind="effort"] .composer-pill-label')?.textContent === ${JSON.stringify(spec.effortStart)}`,
      ),
    `${provider} shows native model and effort pills in the unified composer`,
  );
  assert.equal(
    await evalBool(
      shell,
      "document.querySelector('#chat-draft').form.querySelector('button').classList.contains('send-chat')",
    ),
    true,
    `${provider} keeps send button first in composer form DOM`,
  );

  const modelButton = `document.querySelector('.composer-pill[data-control-kind="model"]')`;
  const openMenu = async () => {
    await evalVoid(shell, `${modelButton}.click()`);
    await until(
      () =>
        evalBool(
          shell,
          `document.querySelectorAll('.composer-option').length === ${String(spec.models.length)}`,
        ),
      `${provider} opens the model menu`,
    );
  };
  const delayNextDismissal = () =>
    evalVoid(guest, "document.querySelector('#jc-controls-fixture').dataset.delayClose = 'true'");
  const countClicksDuringDismissal = async () => {
    assert.ok(
      await evalBool(
        guest,
        `Boolean(document.querySelector('[data-owner="model"][data-state="closed"]'))`,
      ),
      'the previous provider popup is still closing',
    );
    await evalVoid(
      guest,
      `delete document.querySelector('#jc-controls-fixture').dataset.delayClose;
       document.querySelector('#jc-controls-fixture').dataset.modelClicks = '0';`,
    );
  };
  const modelClicks = () =>
    evalString(guest, "document.querySelector('#jc-controls-fixture').dataset.modelClicks");
  if (provider === MISTRAL_ID) {
    await evalVoid(guest, "document.querySelector('#jc-fix-effort').hidden = true");
    await until(
      () =>
        evalBool(shell, `!document.querySelector('.composer-pill[data-control-kind="effort"]')`),
      'Mistral shows only the model picker',
    );
    await delayNextDismissal();
    await openMenu();
    assert.ok(
      await evalBool(
        shell,
        `(() => {
          const button = ${modelButton};
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
          if (!document.activeElement.matches('.composer-option:enabled')) return false;
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
          return document.activeElement === button && document.querySelector('.composer-menu').hidden;
        })()`,
      ),
      'Escape returns focus to the Mistral model button',
    );
    await new Promise(resolve => setTimeout(resolve, 230));
    await countClicksDuringDismissal();
    await evalVoid(
      shell,
      `(() => {
        const button = ${modelButton};
        button.focus();
        button.click(); button.click(); button.click();
      })()`,
    );
    await until(
      () =>
        evalBool(
          shell,
          `${modelButton}.getAttribute('aria-expanded') === 'true' && !${modelButton}.disabled &&
           !document.querySelector('.composer-menu').hidden &&
           document.querySelectorAll('.composer-option:enabled').length === 2`,
        ),
      'Mistral keeps both choices after a rapid open, close and reopen during dismissal',
      8500,
    );
    assert.equal(
      await modelClicks(),
      '1',
      'the three clicks trigger just one new read after the old menu closes',
    );
    await evalVoid(
      shell,
      "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))",
    );
    await evalVoid(guest, "document.querySelector('#jc-fix-effort').hidden = false");
    await until(
      () =>
        evalBool(
          shell,
          `Boolean(document.querySelector('.composer-pill[data-control-kind="effort"]'))`,
        ),
      'Mistral restores the effort toggle before the next menu read',
    );
  }
  await evalVoid(guest, "document.querySelector('#jc-controls-fixture').dataset.hold = 'true'");
  await evalVoid(shell, `${modelButton}.click()`);
  await until(
    () => evalBool(guest, `Boolean(document.querySelector('[data-owner="model"][hidden]'))`),
    `${provider} opens the provider popup before its rows appear`,
  );
  await evalVoid(shell, `${modelButton}.click(); ${modelButton}.click()`);
  await evalVoid(
    guest,
    `delete document.querySelector('#jc-controls-fixture').dataset.hold; document.querySelector('[data-owner="model"]').hidden = false;`,
  );
  await until(
    () =>
      evalBool(
        shell,
        `document.querySelectorAll('.composer-option').length === ${String(spec.models.length)}`,
      ),
    `${provider} keeps options when reopened during a provider read`,
  );
  assert.ok(
    await evalBool(
      shell,
      `(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    const item = document.activeElement;
    const style = getComputedStyle(item);
    const outlined = item.matches('.composer-option') && style.outlineStyle === 'solid' && parseFloat(style.outlineWidth) >= 2;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    return outlined && document.querySelector('.composer-menu').hidden;
  })()`,
    ),
    `${provider} outlines keyboard focus and closes on Tab`,
  );
  await openMenu();
  await dispatch('screen', { screen: 'home' });
  const menuClosed = `document.querySelector('.composer-menu').hidden &&
    ${modelButton}.getAttribute('aria-expanded') === 'false'`;
  await until(
    () => evalBool(shell, menuClosed),
    `${provider} closes the model menu when leaving the provider`,
  );
  await dispatch('screen', { screen: 'provider' });
  await until(
    () => evalBool(shell, `${modelButton}.checkVisibility() && ${menuClosed}`),
    `${provider} returns to the composer without reopening the menu`,
  );
  await openMenu();
  await evalVoid(shell, "document.querySelector('#chat-draft').focus()");
  assert.ok(
    await evalBool(shell, "document.querySelector('.composer-menu').hidden"),
    `${provider} closes the menu when focus leaves`,
  );
  await openMenu();
  await evalVoid(shell, "document.querySelector('#history-toggle').click()");
  await until(
    () =>
      evalBool(
        shell,
        `document.querySelector('#history-toggle').getAttribute('aria-expanded') === 'true' && document.querySelector('.composer-menu').hidden`,
      ),
    `${provider} dismisses the menu behind History`,
  );
  await evalVoid(shell, "document.querySelector('#history-toggle').click()");
  await until(
    () =>
      evalBool(
        shell,
        `document.querySelector('#history-toggle').getAttribute('aria-expanded') === 'false'`,
      ),
    `${provider} closes History`,
  );
  await openMenu();
  await evalVoid(shell, `document.querySelector('.composer-option[aria-checked="true"]').click()`);
  assert.ok(
    await evalBool(
      shell,
      "document.querySelector('#chat-status').textContent.includes('already selected')",
    ),
  );
  await evalVoid(guest, "document.querySelector('#jc-controls-fixture').dataset.refuse = 'true'");
  await openMenu();
  await evalVoid(
    shell,
    `document.querySelector('.composer-option[aria-checked="false"]').click();
     document.querySelector('#chat-draft').focus()`,
  );
  await until(
    () =>
      evalBool(
        shell,
        `document.querySelector('#chat-status').textContent.includes(${JSON.stringify(spec.models[1])}) && document.querySelector('#chat-status').textContent.includes('Original view')`,
      ),
    `${provider} names a refused choice and how to recover`,
  );
  assert.ok(
    await evalBool(shell, "document.activeElement === document.querySelector('#chat-draft')"),
    `${provider} leaves focus in the draft when the user moved there during the choice`,
  );
  await evalVoid(guest, "delete document.querySelector('#jc-controls-fixture').dataset.refuse");
  if (provider === MISTRAL_ID) await delayNextDismissal();
  await openMenu();
  if (provider === MISTRAL_ID) await countClicksDuringDismissal();
  if (provider === CHATGPT_ID) {
    await dispatch('appearance', { mode: 'dark' });
    await until(
      () =>
        evalBool(
          shell,
          "getComputedStyle(document.querySelector('.provider-surface')).backgroundColor === 'rgb(36, 41, 37)'",
        ),
      'dark appearance for composer controls',
    );
    await capture('composer-controls-dark.png');
  }
  await evalVoid(
    shell,
    `(() => {
      const item = document.querySelector('.composer-option[aria-checked="false"]');
      item.focus();
      item.click();
    })()`,
  );
  await until(
    () =>
      evalBool(
        shell,
        `${modelButton}.textContent === ${JSON.stringify(spec.models[1])} && document.activeElement === ${modelButton}`,
      ),
    `${provider} returns focus to the updated model button after a menu choice`,
  );
  assert.equal(
    await evalString(shell, "document.querySelector('#chat-status').textContent"),
    '',
    `${provider} clears a refusal after a successful choice`,
  );
  assert.equal(
    await evalString(
      guest,
      "document.querySelector('#jc-fix-model .mode-label')?.textContent || document.querySelector('#jc-fix-model').textContent",
    ),
    spec.models[1],
    `${provider} forwards model selection to the hidden provider page`,
  );
  if (provider === MISTRAL_ID)
    assert.equal(await modelClicks(), '1', 'choosing a model waits for the old popup to close');

  // Switch effort (toggle for Mistral, menu for Claude/ChatGPT)
  if (spec.effortKind === 'toggle') {
    const toggle = `document.querySelector('.composer-pill[data-control-kind="effort"]')`;
    await evalVoid(shell, `${modelButton}.click(); ${toggle}.focus(); ${toggle}.click()`);
    await until(
      () =>
        evalBool(
          shell,
          `${toggle}.getAttribute('aria-pressed') === 'true' && document.activeElement === ${toggle}`,
        ),
      `${provider} waits for the model popup to close and restores focus to the effort toggle`,
    );
    assert.equal(
      await evalString(
        guest,
        "document.querySelector('#jc-fix-effort').getAttribute('aria-pressed')",
      ),
      'true',
    );
  } else {
    const efforts = spec.efforts ?? [];
    const effortPick = spec.effortPick ?? '';
    await evalVoid(
      shell,
      'document.querySelector(\'.composer-pill[data-control-kind="effort"]\').click()',
    );
    await until(
      () =>
        evalBool(
          shell,
          `!document.querySelector('.composer-menu').hidden && document.querySelectorAll('.composer-option').length === ${String(efforts.length)}`,
        ),
      `${provider} opens unified effort menu`,
    );
    await evalVoid(
      shell,
      `[...document.querySelectorAll('.composer-option')].find(b => b.textContent.includes(${JSON.stringify(effortPick)})).click()`,
    );
    await until(
      () =>
        evalBool(
          shell,
          `document.querySelector('.composer-pill[data-control-kind="effort"] .composer-pill-label')?.textContent === ${JSON.stringify(effortPick)}`,
        ),
      `${provider} updates unified effort pill after selection`,
    );
    assert.equal(
      await evalString(guest, "document.querySelector('#jc-fix-effort').textContent"),
      effortPick,
    );
  }

  if (provider === CHATGPT_ID) {
    await evalVoid(
      guest,
      `(() => {
      document.querySelector('#jc-fix-effort').remove();
      const trigger = document.querySelector('#jc-fix-model');
      trigger.textContent = '6 Medium';
      trigger.onclick = () => {
        const panel = document.createElement('div');
        panel.setAttribute('role', 'menu');
        panel.innerHTML = '<div role="menuitem" aria-label="Select model">6 Medium</div>' +
          '<button role="menuitem">Reset to default</button>' +
          '<div><span role="status">Medium, 2 of 4.</span><div role="menuitem" aria-label="Power" tabindex="-1"></div></div>' +
          '<div hidden><div role="menuitemradio">Latest</div><div role="menuitemradio" data-model-selected="true">GPT-6</div></div>';
        // Fill the provider's model list up to the per-setting limit.
        for (let i = 0; i < 22; i++) {
          const choice = document.createElement('div');
          choice.setAttribute('role', 'menuitemradio');
          choice.textContent = 'GPT-5.' + i;
          panel.lastElementChild.append(choice);
        }
        panel.querySelector('[aria-label="Select model"]').onclick = () => { panel.lastElementChild.hidden = false; };
        panel.querySelector('button').onclick = () => { trigger.dataset.reset = 'true'; };
        panel.querySelector('[aria-label="Power"]').onkeydown = event => {
          if (event.key !== 'ArrowRight') return;
          panel.querySelector('[role="status"]').textContent = 'High, 3 of 4.';
          trigger.textContent = '6 High';
        };
        panel.onkeydown = event => { if (event.key === 'Escape') panel.remove(); };
        document.body.append(panel);
      };
    })()`,
    );
    await until(
      () => evalBool(shell, `${modelButton}.textContent === '6 Medium'`),
      'the provider replaces separate controls with a combined picker',
    );
    await evalVoid(shell, `${modelButton}.click()`);
    await until(
      () =>
        evalBool(
          shell,
          `document.querySelectorAll('.composer-option[data-control-kind="effort"]').length === 4`,
        ),
      'ChatGPT shows Power levels even when the model list is full',
    );
    assert.ok(
      await evalBool(
        shell,
        `document.querySelector('.composer-menu').getAttribute('aria-label') === 'Choose model and thinking effort' &&
      document.getElementById(document.querySelector('.composer-menu').getAttribute('aria-describedby'))?.textContent.includes('Resetting the default in Original view can change the model for future Temporary chats') &&
      document.querySelectorAll('.composer-option[data-control-kind="model"]').length === 24 &&
      document.querySelector('.composer-option[data-option-label="GPT-6"]').getAttribute('aria-checked') === 'true' &&
      !document.querySelector('.composer-option[data-option-label="Reset to default"]')`,
      ),
    );
    await evalVoid(
      shell,
      `document.querySelector('.composer-option[data-option-label="Level 3 of 4"]').click()`,
    );
    await until(
      () => evalBool(shell, `${modelButton}.textContent === '6 High' && !${modelButton}.disabled`),
      'the combined picker changes effort through the provider slider',
    );
    assert.ok(await evalBool(guest, "!document.querySelector('#jc-fix-model').dataset.reset"));
  }

  // Usage limit detection: banner shows immediately with warning tone, blocks send without clicking provider Send, and preserves draft
  await evalVoid(
    guest,
    `(() => {
      window.__jcLimitSendClicks = 0;
      const sendBtn = document.querySelector('button[aria-label*="Send" i],[data-testid="send-button"]');
      if (sendBtn) sendBtn.addEventListener('click', () => { window.__jcLimitSendClicks++; });
      const b = document.createElement('div'); b.id = 'jc-limit-fixture';
      b.innerHTML = '<span>You’ve hit your limit for ${provider} messages.</span> <span>Resets Nov 25 at 5:00 AM.</span> <a href="/usage">View your usage details.</a>';
      document.body.append(b);
    })()`,
  );
  await until(
    () =>
      evalBool(
        shell,
        "document.querySelector('#chat-status').dataset.tone === 'limit' && document.querySelector('#chat-status').textContent.includes('Resets Nov 25 at 5:00 AM.') && document.querySelector('.typing-row').hidden",
      ),
    `${provider} surfaces provider usage limit immediately without waiting indefinitely`,
  );
  if (provider === CHATGPT_ID) {
    await dispatch('appearance', { mode: 'light' });
    await until(
      () =>
        evalBool(
          shell,
          "getComputedStyle(document.querySelector('.provider-surface')).backgroundColor === 'rgb(255, 254, 250)'",
        ),
      'light appearance for usage limit banner',
    );
    await capture('composer-controls-light.png');
    await dispatch('appearance', { mode: 'system' });
  }
  const savedDraft = await evalString(shell, "document.querySelector('#chat-draft').value");
  await evalVoid(
    shell,
    "(() => { const d = document.querySelector('#chat-draft'); d.value = 'Blocked by quota'; d.dispatchEvent(new Event('input')); d.form.requestSubmit(); })()",
  );
  await until(
    () =>
      evalBool(
        shell,
        "document.querySelector('#chat-draft').value === 'Blocked by quota' && document.querySelector('.typing-row').hidden && document.querySelector('#chat-status').dataset.tone === 'limit'",
      ),
    `${provider} restores draft and keeps spinner hidden when send hits usage limit`,
  );
  assert.equal(
    await evalNumber(guest, 'window.__jcLimitSendClicks'),
    0,
    `${provider} does not click provider Send button while usage limit is active`,
  );
  await evalVoid(
    shell,
    `(() => { const d = document.querySelector('#chat-draft'); d.value = ${JSON.stringify(savedDraft)}; d.dispatchEvent(new Event('input')); })()`,
  );
  await evalVoid(
    guest,
    "document.querySelector('#jc-controls-fixture')?.remove(); document.querySelector('#jc-limit-fixture')?.remove();",
  );
  await until(
    () =>
      evalBool(
        shell,
        "document.querySelector('.composer-pill')?.disabled && document.querySelector('.composer-pill-label').textContent === 'Model' && document.querySelector('#chat-status').dataset.tone === ''",
      ),
    `${provider} cleans up composer controls and usage limit fixture`,
  );

  // Missing-composer recovery on a verified session after replies exist
  if (provider === CLAUDE_ID) {
    await evalVoid(
      shell,
      "(() => { const d = document.querySelector('#chat-draft'); d.value = 'Keep during recovery'; d.dispatchEvent(new Event('input')); })()",
    );
    await evalVoid(
      guest,
      '(() => { const c = document.querySelector(\'[contenteditable="true"],textarea\'); if (c) { window.__jcHiddenComposer = c; c.hidden = true; } })()',
    );
    await until(
      () =>
        evalBool(
          shell,
          "!document.querySelector('#recover-chat').hidden && document.querySelector('#chat-status').textContent.includes('message box') && document.querySelector('.send-chat').disabled",
        ),
      'claude reveals Open provider setup when composer disappears after a reply',
      5000,
    );
    assert.equal(
      await evalString(shell, "document.querySelector('#chat-draft').value"),
      'Keep during recovery',
      'missing composer recovery preserves typed draft',
    );
    await evalVoid(
      guest,
      'if (window.__jcHiddenComposer) { window.__jcHiddenComposer.hidden = false; delete window.__jcHiddenComposer; }',
    );
    await until(
      () =>
        evalBool(
          shell,
          "document.querySelector('#recover-chat').hidden && !document.querySelector('.send-chat').disabled",
        ),
      'claude hides Open provider setup once composer returns',
    );
    await evalVoid(
      shell,
      `(() => { const d = document.querySelector('#chat-draft'); d.value = ${JSON.stringify(savedDraft)}; d.dispatchEvent(new Event('input')); })()`,
    );
  }
}

async function checkClaudeVisualization(
  guest: WebContents,
  shell: WebContents,
  until: UntilFn,
  root: string,
  capture: (name: string) => Promise<void>,
): Promise<void> {
  await until(
    async () =>
      (await evalNumber(guest, 'innerHeight')) >=
      (await evalNumber(shell, "document.querySelector('.chat-scroll').clientHeight")),
    'short Claude replies keep the provider viewport tall enough for its composer',
  );
  await editInlineResult(
    guest,
    until,
    'Claude task row is added to the inline result',
    `(() => {
      const answer = document.querySelector('[data-just-chat-result=inline]');
      const row = document.createElement('div'); row.id = 'native-claude-task';
      row.dataset.cds = 'TurnStatus'; row.dataset.state = 'pending';
      row.innerHTML = '<div class="native-task-label" tabindex="-1"><span>Picturing</span><button data-cds-row-toggle>›</button><span class="native-digits"></span></div><span role="status" aria-live="polite"></span>';
      answer.querySelector('.markdown').after(row);
      const stop = document.createElement('button'); stop.id = 'claude-stop'; stop.setAttribute('aria-label', 'Stop generating');
      document.body.append(stop);
    })()`,
  );
  await until(
    () =>
      evalBool(
        shell,
        `document.querySelector('.current-task')?.textContent === '' && !document.querySelector('.typing-row').hidden &&
        !document.querySelector('.chat-turn.assistant').textContent.includes('Claude is thinking') && !${root}?.querySelector('#native-claude-task')`,
      ),
    'pending activity is local before the provider has a title or timer',
  );
  const rowTop = await evalNumber(shell, "document.querySelector('.reply-activity').offsetTop");
  await evalVoid(
    shell,
    "window.originalClaudeSummary = document.querySelector('.reply-activity summary'); window.claudeFooter = document.querySelector('.typing-row')",
  );
  await evalVoid(
    guest,
    `(() => {
      document.querySelector('#native-claude-task').dataset.state = 'busy';
      const label = document.querySelector('.native-task-label');
      label.dataset.cdsRowTitle = 'Thinking'; label.prepend('ThinkingThinking');
      document.querySelector('.native-digits').textContent = '3 5 s36s';
    })()`,
  );
  await until(
    () => evalBool(shell, "document.querySelector('.current-task')?.textContent === 'Thinking'"),
    'the provider title excludes animated duplicates and digits',
  );
  assert.equal(
    await evalNumber(shell, "document.querySelector('.reply-activity').offsetTop"),
    rowTop,
    'the task uses the space already occupied by the waiting row',
  );
  assert.ok(
    await evalBool(
      shell,
      "document.querySelector('.reply-activity summary') === window.originalClaudeSummary",
    ),
  );
  assert.ok(await evalBool(shell, `!${root}?.querySelector('#native-claude-task')`));

  const toggle = async (open: boolean): Promise<void> => {
    const point = await evalSchema(
      shell,
      `(() => {
        const summary = document.querySelector('.reply-activity summary');
        summary.scrollIntoView({ block: 'center' });
        const { x, y, width, height } = summary.getBoundingClientRect();
        return { x: x + width - 12, y: y + height / 2 };
      })()`,
      pointSchema,
    );
    shell.debugger.attach('1.3');
    try {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await shell.debugger.sendCommand('Input.dispatchMouseEvent', {
          type,
          ...point,
          button: 'left',
          clickCount: 1,
        });
      }
    } finally {
      shell.debugger.detach();
    }
    assert.equal(
      await evalBool(shell, "document.querySelector('.reply-activity').open"),
      open,
      'click toggles the disclosure without waiting on Claude',
    );
    await until(
      () =>
        evalBool(
          shell,
          `new DOMMatrix(getComputedStyle(document.querySelector('.reply-activity summary i')).transform).b${open ? '> 0' : '< 0'}`,
        ),
      'the chevron updates without moving the pointer',
    );
  };

  await toggle(true);
  const task =
    'Laying out the phone’s touch zones and arranging the notification banner timeline and settings inside the guide';
  const progress = () => evalSchema(shell, COMPOSER_PROGRESS_SCRIPT, composerProgressSchema);
  assert.ok((await progress()).animated, 'the shared logo stays animated after the first task');
  await evalVoid(
    guest,
    `(() => {
      const label = document.querySelector('.native-task-label'), digits = document.querySelector('.native-digits');
      digits.textContent = ''; delete label.dataset.cdsRowTitle;
      label.dataset.cdsRow = '';
      setTimeout(() => {
        label.prepend(${JSON.stringify(task + task)});
        label.nextElementSibling.textContent = ${JSON.stringify(task)}; digits.textContent = '3m 8 s3m 9s';
      }, 700);
    })()`,
  );
  await new Promise(resolve => setTimeout(resolve, 260));
  assert.equal(
    await evalString(shell, "document.querySelector('.current-task').textContent"),
    'Thinking',
  );
  await until(
    () =>
      evalBool(
        shell,
        `document.querySelector('.current-task').textContent === ${JSON.stringify(task)} &&
        document.querySelector('.reply-activity').open && document.querySelector('.reply-activity ul').children.length === 2`,
      ),
    'the Claude activity disclosure stays open across task changes',
  );
  const { animated, placed, single } = await progress();
  assert.ok(
    animated && placed && single,
    'the same shared indicator stays above the composer as the task changes',
  );
  assert.ok(await evalBool(shell, "document.querySelector('.typing-row') === window.claudeFooter"));
  await evalVoid(
    guest,
    `(() => {
      const digits = document.querySelector('.native-digits');
      let packets = 0;
      const animation = setInterval(() => {
        digits.textContent = '3m ' + (packets % 60) + 's3m ' + ((packets + 1) % 60) + 's';
        if (++packets === 90) clearInterval(animation);
      }, 16);
    })()`,
  );
  await toggle(false);
  await capture('claude-active.png');
  await toggle(true);
  const timer = await evalString(shell, "document.querySelector('.reply-timer').textContent");
  await until(
    () =>
      evalBool(
        shell,
        `document.querySelector('.reply-timer').textContent !== ${JSON.stringify(timer)}`,
      ),
    'the local Claude timer advances',
  );
  assert.ok(
    await evalBool(
      shell,
      String.raw`(() => {
        const task = document.querySelector('.current-task'), timer = document.querySelector('.reply-timer'), input = document.querySelector('.chat-composer');
        return /^\d+:\d{2}$/.test(timer.textContent) &&
          Math.abs(task.getBoundingClientRect().left - input.getBoundingClientRect().left) < 2 &&
          timer.getBoundingClientRect().right <= input.getBoundingClientRect().right &&
          getComputedStyle(timer).whiteSpace === 'nowrap' && timer.offsetHeight < 22;
      })()`,
    ),
    'task starts at the chat margin and the timer stays on one line',
  );
  await editInlineResult(
    guest,
    until,
    'growing widget is added to the inline result',
    `(() => {
      const widget = document.createElement('div');
      widget.id = 'growing-widget'; widget.style.minHeight = '950px';
      widget.innerHTML = '<button>Gesture guide</button><p>Swipe left to begin.</p>';
      document.querySelector('[data-just-chat-result=inline]').append(widget);
    })()`,
  );
  await until(
    () => evalBool(shell, `(${root}?.querySelector('#growing-widget')?.offsetHeight || 0) >= 950`),
    'Claude projects the first part of the guide',
  );
  const position = await evalNumber(
    shell,
    `(() => {
      const scroll = document.querySelector('.chat-scroll');
      scroll.scrollTop = scroll.scrollHeight;
      return scroll.scrollTop;
    })()`,
  );
  assert.ok(position > 0);
  await evalVoid(guest, "document.querySelector('#growing-widget').style.minHeight = '1460px'");
  await until(
    () => evalBool(shell, `(${root}?.querySelector('#growing-widget')?.offsetHeight || 0) >= 1460`),
    'the projected guide grows',
  );
  assert.ok(
    Math.abs(
      (await evalNumber(shell, "document.querySelector('.chat-scroll').scrollTop")) - position,
    ) < 2,
    'growing the guide leaves the viewport in place',
  );
  await evalVoid(guest, "document.querySelector('#growing-widget').remove()");
  await evalVoid(
    guest,
    `new Promise(resolve => {
      const stop = document.querySelector('#claude-stop');
      const row = document.querySelector('#native-claude-task');
      row.dataset.state = 'idle';
      stop.remove();
      setTimeout(() => { document.body.append(stop); row.dataset.state = 'busy'; resolve(); }, 280);
    })`,
  );
  assert.equal(
    await evalString(shell, "document.querySelector('.current-task').textContent"),
    task,
    'a brief generation status change leaves the current task in place',
  );
  await evalVoid(
    guest,
    `(() => {
      document.querySelector('#claude-stop').remove();
      document.querySelector('.native-digits').remove();
      const notes = document.createElement('ul');
      notes.innerHTML = '<li>Provider-only step list</li>';
      const row = document.querySelector('#native-claude-task');
      row.dataset.state = 'done'; row.append(notes);
    })()`,
  );
  await until(
    () =>
      evalBool(shell, "document.querySelector('.current-task').textContent === 'Reply complete'"),
    'Claude finishes in the same activity row',
  );
  assert.ok(
    await evalBool(
      shell,
      "document.querySelector('.reply-activity summary') === window.originalClaudeSummary && document.querySelector('.reply-activity').open",
    ),
  );
  assert.equal(
    (await progress()).visible,
    false,
    'the shared indicator hides with the completed reply',
  );
  await toggle(false);
  await toggle(true);
  await capture('claude-completed.png');
  assert.ok(await evalBool(shell, `!${root}?.textContent.includes('Provider-only step list')`));
  for (const query of ['', '?wrapped']) {
    await editInlineResult(
      guest,
      until,
      `Claude visual${query ? ' (wrapped)' : ''} is added to the inline result`,
      `(() => {
        const answer = document.querySelector('[data-just-chat-result=inline]');
        answer.querySelector('iframe').remove();
        const frame = document.createElement('iframe'); frame.id = 'claude-visual';
        frame.title = 'visualize: Sailfish 5 2 gesture map';
        frame.sandbox = 'allow-scripts';
        frame.src = 'https://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.claudemcpcontent.com/fixture-claude-visualization' + ${JSON.stringify(query)};
        answer.append(frame);
      })()`,
    );
    await until(async () => {
      const frame = await liveWidgetFrame(guest, shell);
      return Boolean(
        frame &&
        (await evalBool(
          frame,
          "Boolean(document.querySelector('#phone')) && document.querySelector('#claude-context')?.textContent === 'In app' && innerHeight >= 190 && innerHeight < 260",
        )),
      );
    }, 'Claude’s visualization fits the diagram and button without an empty viewport below');
    const frame = await liveWidgetFrame(guest, shell);
    assert.ok(frame);
    await clickLiveWidget(guest, shell, frame, "document.querySelector('#claude-context')");
    await until(
      () =>
        evalBool(frame, "document.querySelector('#claude-context')?.textContent === 'Lock screen'"),
      `the inline Claude control updates in its own document${query ? ' (wrapped)' : ''}`,
    );
  }
  assert.equal(
    (await progress()).visible,
    false,
    'later widget updates leave the shared indicator hidden',
  );
  await editInlineResult(
    guest,
    until,
    'unavailable preview is added to the inline result',
    `(() => {
      const wrapper = document.createElement('div'); wrapper.id = 'unavailable-preview'; wrapper.style.minHeight = '1300px';
      wrapper.innerHTML = '<iframe src="https://other.example/test" title="Unsupported preview"></iframe>';
      document.querySelector('[data-just-chat-result=inline]').append(wrapper);
    })()`,
  );
  await until(
    () =>
      evalBool(
        shell,
        `(${root}?.querySelector('#unavailable-preview')?.offsetHeight ?? 1300) < 100`,
      ),
    'an unavailable frame does not leave a tall blank area',
  );
}
