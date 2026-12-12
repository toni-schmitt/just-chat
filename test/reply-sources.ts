import assert from 'node:assert/strict';
import { shell } from 'electron';
import { type LiveSession, type SmokeContext } from '../src/desktop/test-hooks.ts';
import { GEMINI_ID, MISTRAL_ID, PROVIDER_IDS } from '../src/shared/ids.ts';
import { evalBool, evalNumber, evalVoid } from './eval-helpers.ts';
import { type UntilFn } from './inline-result.ts';

const widget = "document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot";
const unified = "document.querySelector('#view-toggle [data-mode=unified]').click()";
const reference = 'https://example.org/orders';
const prose =
  '<td>Delivery is available on weekdays. Please call the front desk before leaving the package.</td>';
const comparisons = [2, 3].map(count => `<table><tr>${prose.repeat(count)}</tr></table>`).join('');
const orders = `<table>
  <thead><tr><th>Date</th><th>Customer</th><th>Product</th><th>Quantity</th><th>Unit price</th><th>Discount</th><th>Tax</th><th>Total</th><th>Status</th><th>Notes</th></tr></thead>
  <tbody><tr><td>12/11/2026</td><td>Woodbridge</td><td>Headphones</td><td>4</td><td>$350.00</td><td>10%</td><td>$63.00</td><td>$1,323.00</td><td>Dispatched</td><td>The customer requested delivery on Monday. Leave the package with the front desk before noon.</td></tr></tbody>
</table>`;

export async function checkReplySources(
  { dispatch, current, shellContents, state }: SmokeContext,
  until: UntilFn,
): Promise<void> {
  const open = Object.getOwnPropertyDescriptor(shell, 'openExternal');
  assert.ok(open);
  const opened: string[] = [];
  try {
    shell.openExternal = url => {
      opened.push(url);
      return Promise.resolve();
    };
    for (const provider of PROVIDER_IDS) {
      await dispatch('new', { provider });
      const session = current();
      assert.ok(session);
      const { contents } = session;
      await until(() => session.verified && session.composerReady, `${provider} opens`);
      const citation = `<cite><a href="${reference}">Orders</a></cite>`;
      const table =
        provider === GEMINI_ID
          ? `<div class="table-block-component"><response-element><table-block><div class="table-block new-table-style compact-tables"><div class="table-content-wrapper"><div class="table-content">${orders}</div></div></div></table-block></response-element></div>`
          : orders;
      const summary = '<table><tr><th>Quantity</th><td>4</td></tr></table>';
      const body = `<div class="markdown">${table}${summary}${comparisons}${citation}</div>`;
      const answer =
        provider === GEMINI_ID
          ? `<model-response><message-content>${body}</message-content></model-response>`
          : `<div data-message-author-role="assistant">${body}</div>`;
      const question =
        provider === GEMINI_ID
          ? '<user-query><p class="query-text-line">List orders with sources.</p></user-query>'
          : '<div data-message-author-role="user">List orders with sources.</div>';
      await evalVoid(
        contents,
        `document.querySelector('#messages').innerHTML = ${JSON.stringify(question + answer)}`,
      );
      await until(
        () =>
          evalBool(
            shellContents,
            "document.querySelector('.chat-thread .chat-table')?.checkVisibility()",
          ),
        `${provider} shows the orders`,
      );
      assert.ok(
        await evalBool(
          shellContents,
          `(() => {
        const wrap = document.querySelector('.chat-thread .chat-table');
        wrap.parentElement.style.width = '702px';
        wrap.scrollLeft = 100;
        const lines = selector => {
          const range = document.createRange();
          range.selectNodeContents(wrap.querySelector(selector));
          return range.getClientRects().length;
        };
        const notes = wrap.querySelector('td:last-child').clientWidth;
        const summary = document.querySelectorAll('.chat-thread .chat-table')[1];
        return wrap.clientWidth === 702 && wrap.scrollLeft > 0 && lines('th:nth-child(4)') === 1 && lines('td:nth-child(5)') === 1
          && notes >= 240 && notes < 480 && lines('td:last-child') <= 4
          && summary.scrollWidth === summary.clientWidth
          && wrap.parentElement.scrollWidth <= wrap.parentElement.clientWidth;
      })()`,
        ),
        `${provider} scrolls inside the table, keeps Quantity and $350.00 intact and gives notes room to wrap`,
      );
      for (const count of [2, 3]) {
        assert.ok(
          await evalBool(
            shellContents,
            `(() => {
            const wrap = document.querySelectorAll('.chat-thread .chat-table')[${String(count)}];
            const cells = [...wrap.querySelectorAll('td')];
            return wrap.clientWidth === 702 && wrap.scrollWidth === wrap.clientWidth &&
              cells.length === ${String(count)} && cells.every(cell => {
                const range = document.createRange();
                range.selectNodeContents(cell);
                return range.getClientRects().length > 1;
              });
          })()`,
          ),
          `${provider} wraps ${String(count)} prose columns without scrolling at 702px`,
        );
      }
      await evalVoid(
        shellContents,
        "document.querySelector('.chat-thread .chat-table').parentElement.style.removeProperty('width')",
      );
      opened.length = 0;
      await evalVoid(
        shellContents,
        "document.querySelector('.chat-thread .chat-citation').click()",
      );
      await until(() => opened.length > 0, `${provider} opens a citation`);
      assert.deepEqual(opened, [reference]);
      if (provider === MISTRAL_ID) {
        await checkMistralSources(session, shellContents, until);
        assert.deepEqual(opened, [reference]);
      }
      if (provider === GEMINI_ID) {
        await checkGeminiEditor(session, shellContents, dispatch, until);
        await checkSourceLinks(session, shellContents, until, opened);
        await checkGeminiChip(session, shellContents, until, opened);
        opened.length = 0;
        await evalVoid(contents, "window.open('https://example.org/blocked'); void 0");
        await until(
          () => state().notice.includes('Original view'),
          'blocked popups explain where to check the reply',
        );
        assert.doesNotMatch(state().notice, /provider view|copy/i);
        await evalVoid(
          shellContents,
          "document.querySelector('#view-toggle [data-mode=original]').click()",
        );
        await until(() => session.panel === 'original', 'check the same link in Original view');
        await evalVoid(contents, "window.open('https://example.org/blocked'); void 0");
        await until(
          () => state().notice === 'External links are blocked here.',
          'Original view does not promise a copy action',
        );
        assert.deepEqual(opened, []);
        await evalVoid(shellContents, unified);
        await until(() => session.panel === 'inline', 'return to the Gemini reply');
      }
    }
  } finally {
    Object.defineProperty(shell, 'openExternal', open);
  }
}

async function checkMistralSources(
  session: LiveSession,
  shellContents: SmokeContext['shellContents'],
  until: UntilFn,
): Promise<void> {
  const { contents } = session;
  await evalVoid(
    contents,
    `(() => {
    const answer = document.querySelector('[data-message-author-role=assistant]');
    answer.innerHTML = '<div><div><div class="markdown-container-style"><p>Orders <a class="markdown-link" href="${reference}">Order totals</a></p></div><button type="button" aria-controls="list" aria-expanded="false">Sources</button><div id="list" hidden></div><button type="button" id="sources">Sources</button></div></div>';
    const details = document.createElement('p');
    details.textContent = 'Orders are grouped by delivery address. '.repeat(400);
    answer.querySelector('p').before(details);
    const inline = document.createElement('button');
    inline.type = 'button';
    inline.id = 'inline-sources';
    inline.textContent = 'Sources';
    inline.onclick = () => { inline.textContent = 'Expanded'; };
    answer.querySelector('.markdown-container-style').append(inline);
    answer.insertAdjacentHTML('afterend', '<div data-message-author-role="user">More details</div><div data-message-author-role="assistant">' + 'A later reply. '.repeat(600) + '</div>');
    answer.querySelector('[aria-controls]').onclick = () => {
      answer.querySelector('#list').hidden = false;
    };
    answer.querySelector('#sources').onclick = () => {
      const panel = document.createElement('div');
      panel.style.cssText = 'position:fixed;top:10px;right:10px';
      panel.innerHTML = '<a id="source-entry" href="${reference}">Order totals</a>';
      document.body.append(panel);
    };
  })()`,
  );
  await until(
    () => evalBool(shellContents, `${widget}?.querySelector('#sources')?.checkVisibility()`),
    'Mistral shows Sources',
  );
  await evalVoid(
    shellContents,
    `${widget}.querySelector('#sources').scrollIntoView({ block: 'center' })`,
  );
  await evalVoid(shellContents, `${widget}.querySelector('[aria-controls]').click()`);
  await until(
    () => evalBool(shellContents, `${widget}?.querySelector('#list')?.checkVisibility()`),
    'inline accordion opens',
  );
  assert.equal(session.panel, 'inline');
  await evalVoid(shellContents, `${widget}.querySelector('#inline-sources').click()`);
  await until(
    () =>
      evalBool(
        shellContents,
        `${widget}?.querySelector('#inline-sources')?.textContent === 'Expanded'`,
      ),
    'a Sources button inside the answer acts inline',
  );
  assert.equal(session.panel, 'inline');
  const position = await evalNumber(
    shellContents,
    "document.querySelector('.chat-scroll').scrollTop",
  );
  assert.ok(position > 0);
  await evalVoid(shellContents, `${widget}.querySelector('#sources').click()`);
  await until(
    () =>
      session.panel === 'original' &&
      evalBool(contents, "document.querySelector('#source-entry')?.checkVisibility()"),
    'Mistral shows the source list outside the reply',
  );
  await evalVoid(shellContents, unified);
  await until(() => session.panel === 'inline', 'back to the Mistral conversation');
  assert.equal(
    await evalNumber(shellContents, "document.querySelector('.chat-scroll').scrollTop"),
    position,
  );
}

async function checkGeminiEditor(
  session: LiveSession,
  shellContents: SmokeContext['shellContents'],
  dispatch: SmokeContext['dispatch'],
  until: UntilFn,
): Promise<void> {
  const { contents } = session;
  const { id } = session.record;
  await evalVoid(
    shellContents,
    "document.querySelector('#view-toggle [data-mode=original]').click()",
  );
  await until(() => session.panel === 'original', 'edit the first Gemini question');
  await evalVoid(
    contents,
    `
    document.querySelector('#messages').firstElementChild.innerHTML =
      '<span class="user-query-container"><user-query-content class="user-query-container edit-mode">' +
      '<div class="user-query-container edit-mode"><div class="query-content edit-mode"><div class="edit-container">' +
      '<div class="edit-form rich-edit-form"><rich-textarea class="edit-rich-textarea ql-container">' +
      '<div class="ql-editor textarea" role="textbox" contenteditable="true" aria-label="Edit"><p>List orders with sources.</p></div>' +
      '</rich-textarea></div><div class="edit-button-area"><gem-button class="cancel-button"><button>Cancel</button></gem-button>' +
      '<gem-button><button>Update</button></gem-button></div></div></div></div></user-query-content></span>';
    window.fixtureDelay = 0;
    window.fixtureReply = 'Second answer';
  `,
  );
  await evalVoid(shellContents, unified);
  await until(() => session.panel === '' && session.composerReady, 'return to the Gemini composer');
  await dispatch('send', { id, text: 'Which arrived first?' });
  await until(
    () => session.record.messages.at(-1)?.content === 'Second answer',
    'Gemini answers the follow-up',
  );
  const saved = await dispatch('read', { id });
  assert.equal(saved.messages.length, 4);
  assert.equal(saved.messages[0]?.content, 'List orders with sources.');
  assert.equal(saved.messages[2]?.content, 'Which arrived first?');
}

async function checkSourceLinks(
  session: LiveSession,
  shellContents: SmokeContext['shellContents'],
  until: UntilFn,
  opened: string[],
): Promise<void> {
  const { contents } = session;
  const url = 'https://example.org/delivery';
  await evalVoid(
    contents,
    `(() => {
    const answer = document.querySelector('#messages').lastElementChild;
    answer.innerHTML = '<message-content><p>Delivery dates</p><cite><a href="${url}" role="button" tabindex="0"><span>Schedule</span></a><a href="https://user@example.org/" tabindex="0">Unsupported</a><a href="javascript:showDetails()" tabindex="0">Unsupported action</a></cite><button>Show details</button></message-content>';
    window.forwarded = 0;
    for (const a of answer.querySelectorAll('a')) a.onclick = e => { e.preventDefault(); window.forwarded++; };
    window.toggles = 0;
    for (const [index, href] of ['#', 'javascript:void(0)', '#', 'javascript:;', 'javascript:void 0'].entries()) {
      const toggle = document.createElement('a');
      toggle.href = href;
      if (index < 2) toggle.setAttribute('role', 'button');
      else toggle.tabIndex = 0;
      toggle.textContent = 'Show more';
      toggle.onclick = e => { e.preventDefault(); window.toggles++; };
      answer.append(toggle);
    }
    answer.querySelector('button').onclick = () => { window.details = true; };
  })()`,
  );
  await until(
    () => evalBool(shellContents, `${widget}?.querySelector('a span')?.checkVisibility()`),
    'Gemini shows the citation alongside live controls',
  );
  opened.length = 0;
  await evalVoid(
    shellContents,
    `
    ${widget}.querySelector('a span').click();
    for (const link of ${widget}.querySelectorAll('a:not(:has(span))')) link.click();
    ${widget}.querySelector('button').click();
  `,
  );
  await until(
    () => evalBool(contents, 'window.details'),
    'ordinary controls still reach the provider',
  );
  assert.deepEqual(opened, [url]);
  assert.equal(await evalNumber(contents, 'window.forwarded'), 0);
  assert.equal(await evalNumber(contents, 'window.toggles'), 5);
}

async function checkGeminiChip(
  session: LiveSession,
  shellContents: SmokeContext['shellContents'],
  until: UntilFn,
  opened: string[],
): Promise<void> {
  const { contents } = session;
  const url = 'https://example.org/releases';
  const chip = `${widget}?.querySelector('button[data-jc-source-chip]')`;
  const dialog = `${widget}?.querySelector('dialog.reply-links[open]')`;
  opened.length = 0;
  await evalVoid(
    contents,
    `(() => {
    const answer = document.querySelector('#messages').lastElementChild;
    answer.innerHTML = '<message-content><p><response-element><link-block><a href="${url}">Node.js Releases page</a></link-block></response-element></p>' +
      '<p><sources-carousel-inline><source-inline-chip></source-inline-chip></sources-carousel-inline></p>' +
      '<p><a href="${url}">Same page</a><a href="https://user@example.org/">Unsupported</a>' +
      '<a href="https://example.org/guide">Upgrade guide</a></p></message-content>';
    // Insert the block separately so the HTML parser doesn't close the paragraph before it.
    answer.querySelector('source-inline-chip').innerHTML = '<div class="source-inline-chip-container luminous-sources">' +
      '<button aria-haspopup="dialog" aria-expanded="false" aria-label="Node.js">Node.js</button></div>';
    answer.querySelector('button').onclick = () => { window.forwarded++; };
  })()`,
  );
  await until(
    () => evalBool(shellContents, `${chip}?.checkVisibility()`),
    'Gemini shows the source chip',
  );
  shellContents.debugger.attach();
  try {
    await shellContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', {
      enabled: true,
    });
    const press = async (key: 'Enter' | 'Space' | 'Escape') => {
      const { code, text } = {
        Enter: { code: 13, text: '\r' },
        Space: { code: 32, text: ' ' },
        Escape: { code: 27, text: '' },
      }[key];
      for (const type of ['keyDown', 'keyUp']) {
        await shellContents.debugger.sendCommand('Input.dispatchKeyEvent', {
          type,
          key: key === 'Space' ? ' ' : key,
          code: key,
          windowsVirtualKeyCode: code,
          text: type === 'keyDown' ? text : '',
        });
      }
    };
    await evalVoid(shellContents, `${chip}.focus()`);
    await press('Enter');
    await until(
      () =>
        evalBool(
          shellContents,
          `${dialog}?.checkVisibility() && ${dialog}.querySelectorAll('a').length === 2 &&
      ${dialog}.querySelectorAll('a')[1].href === 'https://example.org/guide' &&
      ${widget}.activeElement === ${dialog}.querySelector('a') && ${dialog}.querySelector('a').textContent.includes('Node.js Releases page')`,
        ),
      'the chip lists only distinct links from its own reply',
    );
    assert.deepEqual(opened, []);
    await press('Enter');
    await until(
      () =>
        opened.length > 0 &&
        evalBool(shellContents, `!${dialog} && ${widget}.activeElement === ${chip}`),
      'choosing a link returns focus to the chip',
    );
    assert.deepEqual(opened, [url]);
    await evalVoid(
      contents,
      `document.querySelectorAll('#messages > :last-child a[href^="https://example.org/"]').forEach(link => link.remove())`,
    );
    await until(
      () =>
        evalBool(
          shellContents,
          `${chip}?.checkVisibility() && !${widget}.querySelector('a[href]')`,
        ),
      'the reply has no eligible links',
    );
    await evalVoid(shellContents, `${chip}.focus()`);
    await press('Space');
    await until(
      () =>
        evalBool(
          shellContents,
          `${dialog}?.ariaDescribedByElements?.[0]?.textContent.includes('Original view') &&
          !${dialog}.querySelector('a') && ${widget}.activeElement === ${dialog}.querySelector('button')`,
        ),
      'the empty dialog describes the fallback and focuses Close',
    );
    await press('Escape');
    await until(
      () => evalBool(shellContents, `!${dialog} && ${widget}.activeElement === ${chip}`),
      'Escape returns focus to the chip',
    );
  } finally {
    shellContents.debugger.detach();
  }
  await evalVoid(shellContents, `${chip}.click()`);
  await evalVoid(shellContents, `${dialog}.querySelector('button').click()`);
  assert.equal(await evalNumber(contents, 'window.forwarded'), 0);
  assert.deepEqual(opened, [url]);
  assert.equal(session.panel, 'inline');
}
