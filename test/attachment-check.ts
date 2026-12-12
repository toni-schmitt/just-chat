import assert from 'node:assert/strict';
import { ipcMain, type WebContents } from 'electron';
import { z } from 'zod';
import { type SmokeContext } from '../src/desktop/test-hooks.ts';
import { CHATGPT_ID, CLAUDE_ID, type ProviderId } from '../src/shared/ids.ts';
import { IPC_CHANNELS } from '../src/shared/ipc.ts';
import { attachmentMarkup } from './attachment-fixtures.ts';
import { clickAt, clickElement } from './claude-sailfish.ts';
import { evalBool, evalNumber, evalSchema, evalVoid } from './eval-helpers.ts';
import { type UntilFn } from './inline-result.ts';

export async function checkBlockedDownload(
  provider: ProviderId,
  guest: WebContents,
  shell: WebContents,
  until: UntilFn,
): Promise<void> {
  const csv = provider !== CLAUDE_ID;
  await evalVoid(
    guest,
    `(() => {
    const pane = document.createElement('${csv ? 'header' : 'dialog'}');
    pane.id = 'export';
    pane.innerHTML = '<span data-viewer-header-overflow-action="download"><button aria-label="Download">Download</button></span>';
    document.body.prepend(pane);
    if (pane.showModal && document.querySelector('[data-just-chat-file]')) {
      pane.showModal();
    } else if (pane.showModal) {
      const menu = document.createElement('button');
      menu.id = 'export-menu';
      menu.setAttribute('aria-haspopup', 'dialog');
      menu.textContent = 'Download as HTML';
      menu.onclick = () => { menu.remove(); pane.showModal(); };
      document.body.prepend(menu);
    }
  })()`,
  );
  const button = "document.querySelector('#export button')";
  // The dialog is centered in the guest. Changing views or dismissing a
  // notice resizes the guest after the shell, moving the button mid-click.
  const height = await evalNumber(
    shell,
    "document.querySelector('webview[data-mounted]').clientHeight",
  );
  const width = await evalNumber(
    shell,
    "document.querySelector('webview[data-mounted]').clientWidth",
  );
  const readyToClick = () =>
    evalBool(
      guest,
      `(() => {
        const button = ${button};
        button.scrollIntoView({ block: 'center', inline: 'nearest' });
        const box = button.getBoundingClientRect();
        return Math.abs(innerHeight - ${String(height)}) <= 1 &&
          Math.abs(innerWidth - ${String(width)}) <= 1 &&
          button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      })()`,
    );
  const notice = () =>
    evalBool(
      shell,
      `!document.querySelector('#shell-notice').hidden &&
    document.querySelector('#notice-text').textContent.includes('can’t save downloads')`,
    );
  if (await evalBool(guest, "Boolean(document.querySelector('#export-menu'))")) {
    await clickElement(guest, "document.querySelector('#export-menu')");
    await until(
      () => evalBool(guest, "document.querySelector('#export').open"),
      'export dialog opens',
    );
    assert.equal(await notice(), false, 'opening the export dialog does not warn about a download');
  }
  await until(readyToClick, `${provider} shows the Download button at its final position`);
  await evalVoid(
    guest,
    `${button}.onclick = event => { event.currentTarget.dataset.clicked = 'true'; }; void 0`,
  );
  await clickElement(guest, button);
  await until(
    () => evalBool(guest, `${button}.dataset.clicked === 'true'`),
    `${provider} receives the Download click`,
  );
  await until(notice, `${provider} explains when Download starts nothing`);
  await evalVoid(shell, "document.querySelector('#dismiss-notice').click()");
  await until(readyToClick, `${provider} restores the Download button after dismissing the notice`);
  let blocked = false;
  guest.session.once('will-download', event => {
    blocked = event.defaultPrevented;
  });
  await evalVoid(
    guest,
    `${button}.onclick = () => {
    const link = document.createElement('a');
    link.download = 'guide.${csv ? 'csv' : 'html'}';
    link.href = URL.createObjectURL(new Blob(['Guide'], {type: 'text/${csv ? 'csv' : 'html'}'}));
    link.click();
  }; void 0`,
  );
  await clickElement(guest, button);
  await until(
    async () => blocked && (await notice()),
    `${provider} blocks a download and shows the notice again`,
  );
  await evalVoid(guest, "document.querySelector('#export').remove()");
  await evalVoid(shell, "document.querySelector('#dismiss-notice').click()");
}

export async function checkAttachments(
  { current, dispatch, shellContents: shell }: SmokeContext,
  until: UntilFn,
): Promise<void> {
  await dispatch('new', { provider: CHATGPT_ID });
  await until(
    () => Boolean(current()?.verified && current()?.composerReady),
    'attachment chat ready',
  );
  const session = current();
  assert.ok(session);
  const guest = session.contents;
  await evalVoid(guest, "window.fixtureSplit = true; window.fixtureReply = 'Files ready'");
  await evalVoid(
    shell,
    `(() => {
    const input = document.querySelector('#chat-draft');
    input.value = 'Attach the guide'; input.dispatchEvent(new Event('input'));
  })()`,
  );
  // The main process can see a ready composer before the renderer enables Send.
  await until(
    () => evalBool(shell, "Boolean(document.querySelector('.send-chat:enabled'))"),
    'the attachment prompt is ready to send',
  );
  await clickElement(shell, "document.querySelector('.send-chat')");
  await until(
    () => evalBool(guest, 'Boolean(window.streamReply)'),
    'ChatGPT starts the attachment reply',
  );
  const root = "document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot";
  const checkPreview = async (id: string): Promise<void> => {
    await clickElement(shell, `${root}.querySelector('#${id}')`);
    await until(
      () => session.panel === 'file' && Boolean(session.filePreview?.view.getVisible()),
      `${id} opens a preview`,
    );
    const preview: WebContents | undefined = session.filePreview?.view.webContents;
    assert.ok(preview);
    preview.setBackgroundThrottling(false);
    await until(
      () => evalBool(preview, 'innerWidth > 100 && innerHeight > 100'),
      'preview has a viewport',
    );
    // A hidden child view can report its new size before it paints its first frame.
    await evalVoid(
      preview,
      'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))',
    );
    if (id.endsWith('csv')) {
      assert.equal(session.fileTitle, 'guide.csv');
      assert.ok(
        await evalBool(
          preview,
          "document.querySelectorAll('tr').length === 3 && document.querySelector('th').textContent === 'Side'",
        ),
      );
      // Click the word itself. Most of the full-width cell is empty space.
      const point = await evalSchema(
        preview,
        `(() => {
          const cell = document.querySelector('td');
          const range = document.createRange();
          range.selectNodeContents(cell);
          const box = range.getBoundingClientRect();
          const x = box.left + box.width / 2;
          const y = box.top + box.height / 2;
          if (!box.width || !box.height || document.elementFromPoint(x, y) !== cell) return null;
          cell.addEventListener('click', () => { cell.dataset.clicked = 'true'; }, { once: true });
          return { x, y };
        })()`,
        z.object({ x: z.number(), y: z.number() }),
      );
      await clickAt(preview, point);
      await until(
        () => evalBool(preview, "document.querySelector('td').dataset.clicked === 'true'"),
        `${id} receives the cell click`,
      );
      await until(
        () => evalBool(preview, "String(getSelection()).includes('Left')"),
        'click selects a CSV cell',
      );
    } else {
      assert.equal(session.fileTitle, 'guide.html');
      await clickElement(preview, "document.querySelector('button')");
      await until(
        () => evalBool(preview, "document.querySelector('button').textContent === 'Selected'"),
        'HTML responds to a click',
      );
    }
    preview.sendInputEvent({ type: 'keyDown', keyCode: 'F6' });
    await until(
      () => evalBool(shell, "document.activeElement.id === 'history-toggle'"),
      'F6 leaves the file',
    );
    await clickElement(shell, "document.querySelector('#close-panel')");
    await until(
      async () =>
        preview.isDestroyed() &&
        (await evalBool(shell, `Boolean(${root}?.querySelector('#${id}'))`)),
      `${id} returns to the same reply`,
    );
  };
  await evalVoid(
    guest,
    `(() => {
    window.streamReply('Creating the files');
    const parent = document.querySelector('[data-markdown-text-style]').parentElement;
    parent.innerHTML = ${JSON.stringify(attachmentMarkup('html'))};
    const annotation = parent.firstElementChild;
    window.lateCard = annotation.lastElementChild;
    window.lateCard.remove();
  })()`,
  );
  await until(
    () => session.generating && evalBool(shell, `Boolean(${root}?.querySelector('#link-html'))`),
    'the HTML link arrives while the file is being created',
  );
  await evalVoid(
    guest,
    `(() => {
    const annotation = document.querySelector('[data-response-annotation-target]');
    annotation.parentElement.dataset.responseBody = '';
    annotation.append(window.lateCard);
    document.querySelector('[aria-label="Stop generating"]').remove();
    window.downloadAttachment = (type, body) => {
      const link = document.createElement('a');
      link.download = 'guide.' + type;
      link.href = URL.createObjectURL(new Blob([body], {type:'text/' + type}));
      link.click();
    };
    window.htmlAttachment = '<h1>Guide</h1><button onclick="this.textContent=&quot;Selected&quot;">Left</button>';
    annotation.querySelector('[aria-label="Download file"]').onclick = () => window.downloadAttachment('html', window.htmlAttachment);
  })()`,
  );
  await until(
    () =>
      !session.generating &&
      evalBool(shell, `Boolean(${root}?.querySelector('#card-html.answer-file'))`),
    'the file card appears next to the streaming link',
  );
  await checkPreview('link-html');
  await checkPreview('card-html');
  await evalVoid(
    guest,
    `(() => {
    const response = document.querySelector('[data-response-body]');
    const sheet = document.createElement('div');
    sheet.innerHTML = '<div data-markdown-text-style>Download guide.csv</div><table><tr><td>Left</td></tr></table>';
    response.append(sheet);
    const viewer = document.createElement('aside');
    viewer.innerHTML = '<header data-viewer-density><button aria-label="Close viewer">Close</button></header>';
    document.body.append(viewer);
    viewer.querySelector('button').onclick = () => {
      viewer.remove();
      sheet.innerHTML = ${JSON.stringify(attachmentMarkup('csv'))};
      const ready = document.createElement('button');
      ready.id = 'ready-file'; ready.setAttribute('aria-label', 'Download guide.html');
      ready.innerHTML = 'guide.html<br>HTML file · Ready to open';
      response.append(ready);
      response.querySelector('#card-csv [aria-label="Download file"]').onclick = () => window.downloadAttachment('csv', 'Side,Action\\nLeft,Back\\nRight,Next');
      ready.onclick = () => window.downloadAttachment('html', window.htmlAttachment);
      const save = document.createElement('button');
      save.id = 'save-file'; save.textContent = 'Download file';
      response.append(save);
    };
  })()`,
  );
  await evalVoid(shell, `document.querySelector('[data-mode="original"]').click()`);
  const closeViewer = `document.querySelector('[aria-label="Close viewer"]')`;
  await until(
    () =>
      evalBool(
        shell,
        `Boolean(document.querySelector('webview[data-mounted="original"]:not([inert])')?.checkVisibility({ opacityProperty: true }))`,
      ),
    'Original view shows the provider page',
  );
  await until(
    () =>
      evalBool(
        guest,
        `!document.querySelector('[data-just-chat-result]') && ${closeViewer}?.checkVisibility()`,
      ),
    'the inline reply has closed and the viewer is visible',
  );
  await clickElement(guest, closeViewer);
  await until(
    () => evalBool(guest, `!${closeViewer} && Boolean(document.querySelector('#ready-file'))`),
    'closing the viewer reveals the CSV attachment',
  );
  await evalVoid(shell, `document.querySelector('[data-mode="unified"]').click()`);
  const ready = () =>
    evalBool(
      shell,
      `${root}?.querySelectorAll('button.answer-file').length === 5 &&
    ${root}.querySelectorAll('.answer-file-link').length === 2`,
    );
  await until(ready, 'both links, both cards and the ready button are actionable');
  for (const id of ['link-csv', 'card-csv', 'ready-file']) await checkPreview(id);

  const checkSaveNotice = async (label: string): Promise<void> => {
    await clickElement(shell, `${root}.querySelector('#save-file')`);
    await until(
      () =>
        evalBool(
          shell,
          `!document.querySelector('#shell-notice').hidden &&
    document.querySelector('#notice-text').textContent.includes('can’t save downloads')`,
        ),
      label,
    );
    assert.equal(session.filePreview, null);
    await evalVoid(shell, "document.querySelector('#dismiss-notice').click()");
  };
  await checkSaveNotice('Unified view explains when Download file starts nothing');
  await evalVoid(
    guest,
    `document.querySelector('#save-file').onclick = () => window.downloadAttachment('csv', 'Side,Action'); void 0`,
  );
  await checkSaveNotice('Unified view explains a blocked download');

  await evalVoid(guest, "document.querySelector('#ready-file').onclick = null");
  await clickElement(shell, `${root}.querySelector('#ready-file')`);
  await until(() => Boolean(session.fileOpening), 'the preview is pending');
  await until(
    () =>
      !session.fileOpening &&
      evalBool(
        shell,
        `!document.querySelector('#shell-notice').hidden &&
      document.querySelector('#notice-text').textContent.includes('Couldn’t open that file. Try again.')`,
      ),
    'a missing file times out and unlocks the card',
    12000,
  );
  await evalVoid(shell, "document.querySelector('#dismiss-notice').click()");

  // A file of a different type must not open or leave the card locked.
  await evalVoid(
    guest,
    `document.querySelector('#ready-file').onclick = () => document.querySelector('#save-file').click(); void 0`,
  );
  await clickElement(shell, `${root}.querySelector('#ready-file')`);
  await until(
    () =>
      !session.fileOpening &&
      evalBool(
        shell,
        `!document.querySelector('#shell-notice').hidden &&
    document.querySelector('#notice-text').textContent.includes('can’t preview this file')`,
      ),
    'mismatched download is refused and the card unlocks',
  );
  assert.equal(session.filePreview, null);
  await evalVoid(shell, "document.querySelector('#dismiss-notice').click()");

  // Hold a declared preview at about:blank while the old guest is destroyed.
  await evalVoid(
    guest,
    `document.querySelector('#ready-file').onclick = () => {
    document.body.append(document.createElement('iframe'));
  }; void 0`,
  );
  await clickElement(shell, `${root}.querySelector('#ready-file')`);
  await until(
    () => Boolean(session.fileOpening && guest.mainFrame.frames.length),
    'waiting for a blank frame',
  );
  const frame = guest.mainFrame.frames.find(child => child.url === 'about:blank');
  assert.ok(frame);
  ipcMain.emit(
    IPC_CHANNELS.providerFileReady,
    { sender: guest, senderFrame: guest.mainFrame },
    session.resultKey,
    'guide.html',
    frame.frameToken,
    'about:srcdoc',
  );
  await dispatch('new', { provider: CHATGPT_ID });
  await until(
    () => guest.isDestroyed() && Boolean(current()?.verified),
    'new chat closes a pending file',
  );
  assert.equal(current()?.filePreview, null);
}
