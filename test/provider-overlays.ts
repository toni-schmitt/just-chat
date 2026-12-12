import assert from 'node:assert/strict';
import { type SmokeContext } from '../src/desktop/test-hooks.ts';
import { CHATGPT_ID, CLAUDE_ID } from '../src/shared/ids.ts';
import { clickElement } from './claude-sailfish.ts';
import { evalBool, evalString, evalVoid } from './eval-helpers.ts';
import { editInlineResult, type UntilFn } from './inline-result.ts';

const viewer = `(() => {
  const panel = document.createElement('aside');
  panel.innerHTML = '<header data-viewer-density="compact" data-testid="viewer"><div data-viewer-header-item><div data-viewer-header-overflow-row="true"><span data-viewer-header-overflow-action="download"><button aria-label="Download">↓</button></span></div></div></header>';
  document.body.append(panel);
  const header = document.querySelector('header');
  const close = document.createElement('button');
  close.setAttribute('aria-label', 'Close viewer');
  close.textContent = '×';
  const resize = () => {
    header.setAttribute('aria-hidden', String(innerWidth < 900));
    if (innerWidth < 900) close.remove();
    else panel.prepend(close);
  };
  panel.querySelector('button').onclick = () => { window.choice = 'Download'; };
  close.onclick = () => {
    window.removeEventListener('resize', resize);
    header.setAttribute('aria-hidden', 'true');
    panel.remove();
    window.choice = 'Close viewer';
  };
  window.addEventListener('resize', resize);
  resize();
})()`;

const download = `(() => {
  const frame = document.querySelector('[data-just-chat-result] iframe').contentDocument;
  frame.body.insertAdjacentHTML('beforeend', '<button id="more">More actions</button><button id="html" hidden>Download as HTML</button>');
  const html = frame.querySelector('#html');
  frame.querySelector('#more').onclick = () => { html.hidden = false; };
  html.onclick = () => {
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.innerHTML = '<h2>Download file</h2><p>This app wants to download a file to your device: result.html</p><button>Cancel</button><button>Download</button>';
    document.body.append(dialog);
    document.querySelector('header').setAttribute('aria-hidden', 'true');
    document.querySelector('main').setAttribute('aria-hidden', 'true');
    for (const button of dialog.querySelectorAll('button')) {
      button.onclick = () => {
        window.choice = button.textContent;
        dialog.remove();
        document.querySelector('main').removeAttribute('aria-hidden');
      };
    }
  };
})()`;

export async function checkProviderOverlay(
  { dispatch, current, shellContents: shell }: SmokeContext,
  until: UntilFn,
  choice: 'Close viewer' | 'Cancel' | 'Download',
): Promise<void> {
  const spreadsheet = choice === 'Close viewer';
  const provider = spreadsheet ? CHATGPT_ID : CLAUDE_ID;
  await dispatch('new', { provider });
  const session = current();
  assert.ok(session);
  const { contents: guest } = session;
  const { id } = session.record;
  const waitForUI = (script: string, label: string) => until(() => evalBool(shell, script), label);
  const host = "document.querySelector('.inline-result[data-projected] .widget-content')";
  const widget = `${host}?.shadowRoot`;
  const recover = "document.querySelector('#recover-chat')";
  const unified = 'document.querySelector("[data-mode=unified]")';
  await until(() => session.verified && session.composerReady && !session.loading, 'private chat');
  await evalVoid(
    guest,
    `
    window.fixtureDelay = 0; window.fixtureGenerateMs = 300;
    if (!isChatGPT) document.querySelector('header').innerHTML = '<button aria-label="Exit incognito">Incognito</button>';
    document.querySelector('main').insertAdjacentHTML('beforeend', '<button data-testid="model-selector">Default</button>');
  `,
  );
  await dispatch('send', {
    id,
    text: spreadsheet ? 'Attach a CSV.' : 'Make an interactive guide.',
  });
  await waitForUI(
    `${widget}?.querySelector('#gesture') && document.querySelector('#reply-state').textContent === 'Reply complete' && document.querySelector('[data-control-kind=model]')`,
    'finished interactive reply',
  );
  await evalVoid(
    shell,
    `(() => {
    const draft = document.querySelector('#chat-draft');
    draft.value = 'Next question'; draft.dispatchEvent(new Event('input'));
  })()`,
  );
  await editInlineResult(
    guest,
    until,
    'open the provider overlay',
    spreadsheet ? viewer : download,
  );
  if (!spreadsheet) {
    for (const selector of ['#more', '#html']) {
      const button = `${widget}?.querySelector('${selector}')`;
      await waitForUI(`${button}?.checkVisibility()`, selector);
      await clickElement(shell, button);
    }
  }

  const openOriginal = async (): Promise<void> => {
    await waitForUI(
      `
      ${recover}.checkVisibility() && ${recover}.textContent === 'Open Original view' &&
      document.querySelector('#chat-status').textContent.includes('Open Original view') &&
      document.querySelector('#chat-status').textContent.includes('${spreadsheet ? 'file viewer' : 'Cancel or Download'}') &&
      document.querySelector('#status-label').textContent === '${spreadsheet ? 'File viewer open' : 'Download confirmation'}' &&
      document.querySelector('[data-action=paste-link]').hidden &&
      document.querySelector('.send-chat').disabled && document.querySelector('[data-control-kind=model]')?.disabled &&
      ${host}?.inert && ${host}.checkVisibility()`,
      `${choice} is pending in Unified view`,
    );
    assert.equal(session.verified, false);
    await assert.rejects(dispatch('send', { id, text: 'Blocked' }), /private chat/);
    await clickElement(shell, recover);
    await waitForUI(
      'document.querySelector("webview[data-mounted=original]")?.checkVisibility({opacityProperty:true})',
      'Original view shows the provider',
    );
    if (spreadsheet) {
      // The wider page reveals the header while the viewer is still open.
      await until(() => session.verified, 'wide ChatGPT header');
      assert.equal(session.panel, 'original');
    }
    assert.ok(await evalBool(guest, 'window.choice === undefined'));
  };
  await openOriginal();
  await clickElement(shell, unified);
  await openOriginal();

  await clickElement(
    guest,
    spreadsheet
      ? 'document.querySelector(\'aside button[aria-label="Close viewer"]\')'
      : `[...document.querySelectorAll('[role=dialog] button')].find(button => button.textContent === '${choice}')`,
  );
  await until(
    async () =>
      (await evalString(guest, 'window.choice')) === choice &&
      !session.overlay &&
      !session.verified,
    `${choice} leaves private mode unverified`,
  );
  await clickElement(shell, unified);
  await waitForUI(
    `${recover}.checkVisibility() && ${recover}.textContent === 'Open provider setup' && document.querySelector('.send-chat').disabled`,
    'closing alone does not unlock sending',
  );
  await evalVoid(guest, "document.querySelector('header').removeAttribute('aria-hidden')");
  await waitForUI(
    `
    ${recover}.hidden && document.querySelector('#chat-draft').value === 'Next question' &&
    document.querySelector('#session-status').classList.contains('verified') &&
    document.querySelector('[data-control-kind=model]:enabled') &&
    !document.querySelector('.send-chat').disabled && ${widget}?.querySelector('#gesture') && !${host}.inert`,
    'fresh verification restores the draft and result',
  );
  await clickElement(shell, `${widget}.querySelector('#gesture')`);
  await waitForUI(
    `${widget}?.querySelector('#gesture')?.textContent === 'Right edge'`,
    'result responds after return',
  );
  await evalVoid(guest, "window.fixtureReply = 'Follow-up reply'; window.legacyTurns = true");
  await clickElement(shell, "document.querySelector('.send-chat')");
  await waitForUI(
    "document.querySelector('.chat-turn:last-of-type')?.textContent.includes('Follow-up reply')",
    `follow-up after ${choice}`,
  );
  assert.equal(session.record.id, id);
  assert.deepEqual(
    session.record.messages.slice(2).map(row => row.content),
    ['Next question', 'Follow-up reply'],
  );
}
