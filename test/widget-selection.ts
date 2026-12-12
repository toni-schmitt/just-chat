import assert from 'node:assert/strict';
import { nativeTheme } from 'electron';
import { z } from 'zod';
import type { SmokeContext } from '../src/desktop/test-hooks.ts';
import { CHATGPT_ID, CLAUDE_ID, type ProviderId } from '../src/shared/ids.ts';
import { evalBool, evalSchema, evalVoid } from './eval-helpers.ts';
import { editInlineResult, type UntilFn } from './inline-result.ts';

// Selection lives in a parent class. The status changes immediately, but the
// drawing finishes later without a DOM mutation or resize.
function gestureGuide(provider: ProviderId): string {
  const choices =
    provider === CHATGPT_ID
      ? `button { position: relative; z-index: 0; background: transparent; color: #ededed }
       .west #left, .east #right { color: #0d0d0d }
       .west #left::before, .east #right::before {
         content: ""; position: absolute; inset: 0; z-index: -1; border-radius: 8px; background: #ededed;
       }`
      : `button { background: white; color: black }
       .west #left, .east #right { background: #222; color: white }`;
  return `<!doctype html><meta charset="utf-8"><style>
  button { border-radius: 8px; padding: 8px }
  ${choices}
  section { position: relative }
  section::after { content: ""; position: absolute; inset: 0; z-index: 3; pointer-events: none; border: 1px solid #999 }
  #tabs button { background: transparent; color: #6b7280; transition: color 150ms }
  #tabs button.active { color: #2563eb }
  #left i::before { content: "←" }
  #right i::before { content: "→" }
  #phone { position: relative; width: 200px; height: 360px; border: 2px solid #222; border-radius: 12px }
  #phone::before, #phone::after { content: ""; position: absolute }
  #phone::before { width: 40px; height: 8px; background: #111; left: 80px }
  #phone::after { inset: 3px; border: 1px solid #666 }
  #phone i::after { content: "☝"; position: absolute; top: 40px; left: 45px }
  #a,#b { fill: transparent; transition: fill ${provider === CLAUDE_ID ? '150ms' : '400ms'} linear }
  g { opacity: 0; transition: opacity ${provider === CLAUDE_ID ? '150ms' : '450ms'} linear }
  .west #a, .east #b { fill: rgb(55,138,221) }
  .west #back, .east #next { opacity: 1 }
</style>
<section class="west">
  <button id="left"><i></i>Left edge</button><button id="right"><i></i>Right edge</button>
  <div id="phone"><i></i><svg width="200" height="360" viewBox="0 0 200 360">
    <rect id="bezel" x="20" y="10" width="160" height="340" rx="20" fill="#222"/>
    <rect id="screen" x="32" y="50" width="136" height="280" rx="8" fill="#eee"/>
    <rect id="notch" x="80" y="20" width="40" height="8" fill="#666"/>
    <rect x="75" y="335" width="50" height="5" fill="#eee"/>
    <rect id="a" x="32" y="70" width="10" height="240"/><rect id="b" x="158" y="70" width="10" height="240"/>
    <g id="back"><path d="M50 180l12 -6v12z"/></g><g id="next"><path d="M150 180l-12 -6v12z"/></g>
  </svg></div>
  <output id="status">Left edge selected</output>
</section>
<button id="plain" style="background:transparent;color:#374151">
  Help <span id="slate" style="color:#334155">topics</span>
  <span id="badge" style="background:#e5e7eb;color:#111"><b id="count">3</b></span>
</button>
<div id="tabs"><button class="active">One</button><button>Two</button></div>
<script>
  const tabs = document.querySelectorAll('#tabs button');
  for (const tab of tabs) tab.onclick = () => {
    for (const peer of tabs) peer.classList.toggle('active', peer === tab);
  };
  const buttons = document.querySelectorAll('section button');
  function select(button) {
    if (${String(provider === CLAUDE_ID)}) {
      for (const peer of buttons) peer.setAttribute('aria-pressed', String(button === peer));
    }
    document.querySelector('section').className = button.id === 'right' ? 'east' : 'west';
    document.querySelector('output').textContent = button.textContent + ' selected';
  }
  for (const button of buttons) button.onclick = () => select(button);
  select(buttons[0]);
</script>`;
}

export async function checkWidgetSelection(
  provider: ProviderId,
  { dispatch, current, shellContents: shell }: SmokeContext,
  until: UntilFn,
): Promise<void> {
  await dispatch('new', { provider });
  const session = current();
  assert.ok(session);
  const guest = session.contents;
  await until(() => session.verified && session.composerReady, `${provider} opens a fresh chat`);
  const guide = gestureGuide(provider);
  const nested = provider === CHATGPT_ID;
  const html = nested
    ? `<iframe sandbox="allow-scripts" src="data:text/html,${encodeURIComponent(guide)}"></iframe>`
    : guide;
  await evalVoid(
    guest,
    `window.fixtureDelay = 0; window.fixtureGenerateMs = 100;
    window.fixtureStream = answer => {
      delete window.fixtureStream;
      answer.dataset.messageAuthorRole = 'assistant';
      answer.innerHTML = '<div class="markdown">Choose an edge.</div><iframe title="Gesture guide"></iframe>';
      const frame = answer.querySelector('iframe');
      frame.height = '460';
      if (${String(nested || provider === CLAUDE_ID)}) frame.sandbox = 'allow-scripts';
      frame.srcdoc = ${JSON.stringify(html)};
      document.querySelector('#messages').append(answer);
    }; void 0;`,
  );
  const send = async (text: string): Promise<void> => {
    await evalVoid(
      shell,
      `(() => {
      const draft = document.querySelector('#chat-draft');
      draft.value = ${JSON.stringify(text)};
      draft.dispatchEvent(new Event('input'));
    })()`,
    );
    await until(
      () => evalBool(shell, '!document.querySelector(".send-chat").disabled'),
      'Send enabled',
    );
    await evalVoid(shell, 'document.querySelector(".send-chat").click()');
  };
  await send('Show a gesture guide');
  const root = "document.querySelector('.inline-result .widget-content')?.shadowRoot";
  await until(
    () => evalBool(shell, `Boolean(${root}?.querySelector('#right'))`),
    `${provider} shows the guide`,
  );
  const frame = guest.mainFrame.frames[0];
  const source = nested ? frame?.frames[0] : frame;
  assert.ok(source);
  const matches = (scope: string, right: boolean): string => `(() => {
    const root = ${scope};
    if (!root?.querySelector('#right')) return false;
    const css = id => getComputedStyle(root.querySelector('#' + id));
    const chosen = '${right ? 'right' : 'left'}', idle = '${right ? 'left' : 'right'}';
    function marked() {
      const active = root.querySelector('#' + chosen), inactive = root.querySelector('#' + idle);
      if (${String(nested)}) {
        const box = active.querySelector(':scope > span');
        const pill = root === document ? getComputedStyle(active, '::before') : box && getComputedStyle(box);
        const idleInk = root === document ? 'rgb(237, 237, 237)' : getComputedStyle(root.host).color;
        return pill?.backgroundColor === 'rgb(237, 237, 237)' &&
          css(chosen).color === 'rgb(13, 13, 13)' && css(idle).color === idleInk &&
          !inactive.querySelector(':scope > span');
      }
      if (${String(provider === CLAUDE_ID)}) {
        return active.getAttribute('aria-pressed') === 'true' && inactive.getAttribute('aria-pressed') === 'false' &&
          css(chosen).backgroundColor !== css(idle).backgroundColor;
      }
      return css(chosen).backgroundColor === 'rgb(34, 34, 34)' && css(idle).backgroundColor === 'rgb(255, 255, 255)';
    }
    return marked() && root.querySelector('#status').textContent.includes('${right ? 'Right' : 'Left'} edge selected') &&
      css('${right ? 'b' : 'a'}').fill === 'rgb(55, 138, 221)' &&
      css('${right ? 'a' : 'b'}').fill === 'rgba(0, 0, 0, 0)' &&
      css('back').opacity === '${right ? '0' : '1'}' && css('next').opacity === '${right ? '1' : '0'}';
  })()`;
  const settled = async (right: boolean): Promise<void> => {
    await until(() => evalBool(source, matches('document', right)), `${provider} source selection`);
    await until(() => evalBool(shell, matches(root, right)), `${provider} projected selection`);
  };
  await settled(false);
  assert.ok(
    await evalBool(
      shell,
      `(() => {
    const guide = ${root}, phone = guide.querySelector('#phone');
    const overlay = guide.querySelector('section > span[aria-hidden=true]');
    return overlay && getComputedStyle(overlay).pointerEvents === 'none' &&
      getComputedStyle(guide.querySelector('#bezel')).fill === 'rgb(34, 34, 34)' &&
      getComputedStyle(guide.querySelector('#screen')).fill === 'rgb(238, 238, 238)' &&
      getComputedStyle(guide.querySelector('#notch')).fill === 'rgb(102, 102, 102)' &&
      getComputedStyle(phone).borderTopColor === 'rgb(34, 34, 34)' &&
      [...phone.children].some(el => getComputedStyle(el).backgroundColor === 'rgb(17, 17, 17)') &&
      [...phone.children].some(el => getComputedStyle(el).borderTopColor === 'rgb(102, 102, 102)') &&
      guide.querySelector('#left i').textContent === '←' && guide.querySelector('#right i').textContent === '→' &&
      phone.textContent.includes('☝') && !guide.querySelector('script,style,iframe');
  })()`,
    ),
    'the frame, notch and icons are passive drawing elements',
  );

  // ChatGPT can put these choices next to an image in the answer itself.
  if (provider === CHATGPT_ID) {
    await editInlineResult(
      guest,
      until,
      'add inline image choices',
      `(() => {
      const row = document.createElement('div');
      row.id = 'choices'; row.dataset.dComponent = '';
      row.innerHTML = \`
        <style>
          #choices button {
            position: relative; z-index: 0; background: transparent; color: #ededed;
            transition: opacity 150ms, color 150ms;
          }
          #choices button::before {
            content: ""; position: absolute; inset: 0; z-index: -1;
            background: transparent; transition-duration: 150ms;
            transition-property: opacity, background-color, transform, box-shadow, border-color;
          }
          #choices [data-variant=solid] { color: #0d0d0d }
          #choices [data-variant=solid]::before { background: #ededed }
        </style>
        <img alt="Guide" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24'%3E%3Ccircle cx='12' cy='12' r='8'/%3E%3C/svg%3E">
        <button data-d-component data-color="selected" data-variant="solid"><span>First</span></button>
        <button data-d-component data-color="default" data-variant="plain"><span>Second</span></button>\`;
      const buttons = row.querySelectorAll('button');
      for (const button of buttons) button.onclick = () => {
        for (const peer of buttons) {
          peer.dataset.color = peer === button ? 'selected' : 'default';
          peer.dataset.variant = peer === button ? 'solid' : 'plain';
        }
      };
      document.querySelector('[data-just-chat-result=inline]').append(row);
    })()`,
    );
  }
  const checkChoice = async (selected: number): Promise<void> => {
    if (provider !== CHATGPT_ID) return;
    const matchesChoice = (scope: string): string => `(() => {
      const area = ${scope};
      const buttons = area?.querySelectorAll('#choices button');
      if (buttons?.length !== 2) return false;
      const chosen = buttons[${String(selected)}], idle = buttons[${String(1 - selected)}];
      const fill = button => area === document ? getComputedStyle(button, '::before').backgroundColor :
        getComputedStyle(button.querySelector('[aria-hidden=true]')).backgroundColor;
      const ink = (button, color) => getComputedStyle(button).color === color &&
        getComputedStyle(button.lastElementChild).color === color;
      return fill(chosen) === 'rgb(237, 237, 237)' && fill(idle) === 'rgba(0, 0, 0, 0)' &&
        ink(chosen, 'rgb(13, 13, 13)') && ink(idle, area === document ? 'rgb(237, 237, 237)' : getComputedStyle(area.host).color);
    })()`;
    await until(() => evalBool(guest, matchesChoice('document')), 'source choice settles');
    await until(
      () => evalBool(shell, matchesChoice(root)),
      'the filled choice and its label stay together',
    );
  };
  const checkLabels = async (selected: number): Promise<void> => {
    await until(
      () =>
        evalBool(
          shell,
          `(() => {
          const area = ${root};
          const ink = getComputedStyle(area.host).color;
          const css = selector => getComputedStyle(area.querySelector(selector));
          const buttons = area.querySelectorAll('#tabs button');
          return css('#plain').color === ink && css('#slate').color === ink &&
            css('#badge').backgroundColor === 'rgb(229, 231, 235)' &&
            css('#badge').color === 'rgb(17, 17, 17)' && css('#count').color === 'rgb(17, 17, 17)' &&
            getComputedStyle(buttons[${String(selected)}]).color === 'rgb(37, 99, 235)' &&
            getComputedStyle(buttons[${String(1 - selected)}]).color === ink;
        })()`,
        ),
      'plain labels follow the theme while badges and selected tabs keep their colors',
    );
  };
  await checkChoice(0);
  const previous = nativeTheme.themeSource;
  try {
    for (const mode of ['dark', 'light'] as const) {
      await dispatch('appearance', { mode });
      const ink = mode === 'dark' ? 'rgb(237, 236, 232)' : 'rgb(41, 45, 42)';
      await until(
        () => evalBool(shell, `getComputedStyle(${root}.host).color === '${ink}'`),
        `the widget uses the ${mode} theme`,
      );
      for (const index of [1, 0]) {
        await evalVoid(shell, `${root}.querySelectorAll('#tabs button')[${String(index)}].click()`);
        await checkLabels(index);
      }
      if (provider === CHATGPT_ID) {
        for (const index of [1, 0, 1]) {
          await evalVoid(
            shell,
            `${root}.querySelectorAll('#choices button')[${String(index)}].click()`,
          );
          await checkChoice(index);
        }
      }
    }
  } finally {
    await dispatch('appearance', { mode: previous });
  }

  const point = await evalSchema(
    shell,
    `(() => {
    const button = ${root}.querySelector('#right');
    button.scrollIntoView({block:'center'});
    const {x,y,width,height} = button.getBoundingClientRect();
    return {x:x+width/2,y:y+height/2};
  })()`,
    z.object({ x: z.number(), y: z.number() }),
  );
  shell.debugger.attach();
  try {
    const press = { ...point, button: 'left', clickCount: 1 };
    await shell.debugger.sendCommand('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      ...press,
    });
    assert.ok(
      await evalBool(
        shell,
        `getComputedStyle(${root}.querySelector('#right')).filter === 'brightness(0.8)'`,
      ),
      'visible feedback while pressed',
    );
    await shell.debugger.sendCommand('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      ...press,
    });
  } finally {
    shell.debugger.detach();
  }
  await settled(true);
  assert.ok(
    await evalBool(
      shell,
      `getComputedStyle(${root}.querySelector('#right')).filter !== 'brightness(0.8)'`,
    ),
  );
  for (const right of [false, true]) {
    await evalVoid(shell, `${root}.querySelector('#${right ? 'right' : 'left'}').click()`);
    await settled(right);
  }
  for (const right of [false, true]) {
    await evalVoid(
      shell,
      `document.querySelector('[data-action="view-mode"][data-mode="original"]').click()`,
    );
    await until(
      () =>
        session.panel === 'original' &&
        evalBool(source, "!document.documentElement.hasAttribute('data-jc-frame')"),
      'unmodified Original view',
    );
    assert.ok(await evalBool(source, matches('document', !right)));
    await evalVoid(source, `document.querySelector('#${right ? 'right' : 'left'}').click()`);
    await until(() => evalBool(source, matches('document', right)), 'Original view settles');
    await evalVoid(
      shell,
      `document.querySelector('[data-action="view-mode"][data-mode="unified"]').click()`,
    );
    await until(() => session.panel === 'inline', 'return to Unified view');
    await settled(right);
    await checkLabels(0);
    await checkChoice(1);
  }
  await send('Give me another tip');
  await until(
    () =>
      evalBool(
        shell,
        `document.querySelectorAll('.chat-turn.assistant').length === 2 &&
    document.querySelector('#reply-state').textContent === 'Reply complete'`,
      ),
    'follow-up completes',
  );
  await settled(true);
  await checkLabels(0);
  await checkChoice(1);
}
