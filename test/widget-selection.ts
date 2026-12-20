import assert from 'node:assert/strict';
import { nativeTheme } from 'electron';
import { z } from 'zod';
import type { SmokeContext } from '../src/desktop/test-hooks.ts';
import { CHATGPT_ID, CLAUDE_ID, GEMINI_ID, type ProviderId } from '../src/shared/ids.ts';
import {
  clickLiveWidget,
  COMPOSER_PROGRESS_SCRIPT,
  composerProgressSchema,
} from './claude-sailfish.ts';
import { evalBool, evalSchema, evalVoid } from './eval-helpers.ts';
import { editInlineResult, liveWidgetFrame, type UntilFn } from './inline-result.ts';

// Selection lives in a parent class. The status changes immediately, but the
// drawing finishes later without a DOM mutation or resize.
function gestureGuide(provider: ProviderId): string {
  const choices =
    provider === CHATGPT_ID
      ? `body { background: #0d0d0d; color: #ededed }
       button { position: relative; z-index: 0; background: transparent; color: #ededed }
       @media (prefers-color-scheme: light) { section button { background: #0d0d0d } }
       .west #left, .east #right { color: #0d0d0d }
       .west #left::before, .east #right::before {
         content: ""; position: absolute; inset: 0; z-index: -1; border-radius: 8px; background: #ededed;
       }`
      : `body { background: white; color: black }
       button { background: white; color: black }
       .west #left, .east #right { background: #222; color: white }
       @media (prefers-color-scheme: dark) {
         body, button { background: #222; color: white }
         .west #left, .east #right { background: white; color: black }
       }`;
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
<div style="background:white">
  <div style="background:#eee;border-radius:8px">
    <button id="plain" style="background:transparent;color:#374151">
      Help <span id="slate" style="color:#334155">topics</span>
      <span id="badge" style="background:#e5e7eb;color:#111"><b id="count">3</b></span>
    </button>
  </div>
  <div id="tabs"><button class="active">One</button><button>Two</button></div>
</div>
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
      answer.innerHTML = '<div class="markdown"><strong>Choose an edge.</strong></div><iframe title="Gesture guide"></iframe>';
      const frame = answer.querySelector('iframe');
      frame.height = '460';
      frame.sandbox = 'allow-scripts';
      frame.srcdoc = ${JSON.stringify(html)};
      // Two documents in one reply exercise the filtered, multi-frame path.
      const legend = document.createElement('iframe');
      legend.sandbox = 'allow-scripts';
      legend.srcdoc = \`<style>
        button { font:16px serif; border-radius:100px }
        #legend-row { display:flex; width:100% }
        [role=switch] { position:relative; margin-left:auto }
        [role=switch]::after { content:""; position:absolute; width:14px; height:14px; background:white; border-radius:50% }
      </style>
      <div id="legend-row">
        <button id="legend-key" data-state="off" onclick="this.dataset.state='on';this.textContent='Swipe inward'">Gesture legend</button>
        <button role="switch" aria-checked="false">Labels</button>
      </div>\`;
      window.legendLayouts = [];
      window.addEventListener('message', event => {
        if (event.source === legend.contentWindow && typeof event.data?.layout === 'string') {
          window.legendLayouts.push({ binding: event.data.jcWidget, layout: event.data.layout });
        }
      });
      window.showLegend = () => {
        if (!${String(nested || provider === CLAUDE_ID)}) {
          const accessible = document.createElement('iframe');
          accessible.height = frame.height;
          accessible.title = frame.title;
          accessible.srcdoc = frame.srcdoc;
          frame.replaceWith(accessible);
        }
        answer.append(legend);
      };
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
  // The provider initially paints the selection through a class on the
  // group, sometimes using an empty ::before instead of a button fill.
  const themedChoice = (scope: string, right: boolean): string => `(() => {
    const area = ${scope};
    const selected = area?.querySelector('#${right ? 'right' : 'left'}');
    const idle = area?.querySelector('#${right ? 'left' : 'right'}');
    if (!selected || !idle) return false;
    const sample = document.createElement('span');
    document.body.append(sample);
    const matches = (button, fill, ink) => {
      sample.style.cssText = 'background:var(--' + fill + ');color:var(--' + ink + ')';
      const style = getComputedStyle(button), expected = getComputedStyle(sample);
      return style.backgroundColor === expected.backgroundColor && style.color === expected.color &&
        style.fontSize === '13px' && parseFloat(style.borderRadius) >= button.offsetHeight / 2;
    };
    const matchesTheme = matches(selected, 'jc-water', 'jc-on-water') && matches(idle, 'jc-field', 'jc-ink');
    sample.remove();
    return matchesTheme && area.querySelector('#status')?.textContent ===
      '${right ? 'Right' : 'Left'} edge selected';
  })()`;
  await until(async () => Boolean(await liveWidgetFrame(guest, shell)), 'running gesture guide');
  const picker = await liveWidgetFrame(guest, shell);
  assert.ok(picker);
  await until(() => evalBool(picker, themedChoice('document', false)), 'initial highlighted edge');
  const previous = nativeTheme.themeSource;
  try {
    for (const mode of ['light', 'dark'] as const) {
      const right = mode === 'light';
      await dispatch('appearance', { mode });
      await until(
        () =>
          evalBool(
            picker,
            `matchMedia('(prefers-color-scheme: ${mode})').matches && ${themedChoice('document', !right)}`,
          ),
        `the ${mode} guide keeps the previous choice`,
      );
      await clickLiveWidget(
        guest,
        shell,
        picker,
        `document.querySelector('#${right ? 'right' : 'left'}')`,
      );
      await until(
        () => evalBool(picker, themedChoice('document', right)),
        'the running guide moves its highlight with the selection',
      );
      await evalVoid(
        picker,
        `document.querySelector('#right').style.marginLeft = '${right ? '1px' : '0'}'`,
      );
      assert.ok(
        await evalBool(picker, themedChoice('document', right)),
        'a later change to one button preserves the group highlight',
      );
    }
  } finally {
    await dispatch('appearance', { mode: previous });
  }
  await evalVoid(guest, 'window.showLegend()');
  await until(
    () =>
      evalBool(
        shell,
        `Boolean(${root}?.querySelector('#right') && ${root}.textContent.includes('Gesture legend') &&
      !document.querySelector('.provider-surface[data-live-frame]'))`,
      ),
    `${provider} shows both the guide and legend`,
  );
  assert.ok(
    await evalBool(
      guest,
      `window.legendLayouts.length > 0 && window.legendLayouts.every(({binding, layout}, i, all) =>
        binding !== all[i-1]?.binding || layout !== all[i-1]?.layout)`,
    ),
    'binding a sandbox does not deliver its initial layout twice',
  );
  await evalVoid(shell, `${root}.querySelector('#legend-key').click()`);
  await until(
    () => evalBool(shell, `${root}.querySelector('#legend-key')?.textContent === 'Swipe inward'`),
    `${provider} routes the second control to the correct same-address frame`,
  );
  assert.ok(
    await evalBool(
      shell,
      `(() => {
      const key = ${root}.querySelector('#legend-key');
      const thumb = ${root}.querySelector('[role=switch] > span[aria-hidden=true]');
      return key.dataset.jcPaper === 'selected' && parseFloat(getComputedStyle(key).borderRadius) >= key.offsetHeight / 2 &&
        getComputedStyle(key).fontSize === '13px' && thumb?.offsetWidth === 14;
    })()`,
    ),
    'data-state choices use the chat style and the switch keeps its thumb',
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
      if (root !== document || document.documentElement.hasAttribute('data-jc-frame')) {
        return ${themedChoice(scope, right)};
      }
      if (${String(nested)}) {
        const pill = getComputedStyle(active, '::before');
        return pill?.backgroundColor === 'rgb(237, 237, 237)' &&
          css(chosen).color === 'rgb(13, 13, 13)' && css(idle).color === 'rgb(237, 237, 237)' &&
          getComputedStyle(inactive, '::before').content === 'none';
      }
      if (${String(provider === CLAUDE_ID)}) {
        return active.getAttribute('aria-pressed') === 'true' && inactive.getAttribute('aria-pressed') === 'false' &&
          css(chosen).backgroundColor !== css(idle).backgroundColor;
      }
      const dark = matchMedia('(prefers-color-scheme: dark)').matches;
      const black = 'rgb(34, 34, 34)', white = 'rgb(255, 255, 255)';
      return css(chosen).backgroundColor === (dark ? white : black) && css(idle).backgroundColor === (dark ? black : white);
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
            border-radius: 999px;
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
      if (area === document) {
        return chosen.dataset.color === 'selected' && idle.dataset.color === 'default' &&
          chosen.dataset.variant === 'solid' && idle.dataset.variant === 'plain';
      }
      const sample = document.createElement('span');
      document.body.append(sample);
      const matches = (button, fill, ink) => {
        sample.style.cssText = 'background:var(--' + fill + ');color:var(--' + ink + ')';
        const style = getComputedStyle(button), expected = getComputedStyle(sample);
        return style.backgroundColor === expected.backgroundColor && style.color === expected.color &&
          getComputedStyle(button.lastElementChild).color === expected.color && parseFloat(style.borderRadius) >= button.offsetHeight / 2 &&
          !button.querySelector('[aria-hidden=true]');
      };
      const correct = matches(chosen,'water','on-water') && matches(idle,'field','ink');
      sample.remove();
      return correct;
    })()`;
    await until(() => evalBool(guest, matchesChoice('document')), 'source choice settles');
    await until(
      () => evalBool(shell, matchesChoice(root)),
      'the selected component and its label follow the chat palette without a second fill',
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
  try {
    for (const mode of ['dark', 'light'] as const) {
      await dispatch('appearance', { mode });
      await until(
        () =>
          evalBool(
            shell,
            `matchMedia('(prefers-color-scheme: ${mode})').matches &&
          getComputedStyle(${root}.host).color === getComputedStyle(document.querySelector('.chat-turn.assistant')).color`,
          ),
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

  // The earlier filtered documents no longer send layouts. Their painted
  // backgrounds and labels must still change together with the chat.
  try {
    for (const mode of ['dark', 'light'] as const) {
      await dispatch('appearance', { mode });
      await until(
        () => evalBool(shell, `matchMedia('(prefers-color-scheme: ${mode})').matches`),
        `the chat uses the ${mode} palette`,
      );
      assert.ok(
        await evalBool(
          shell,
          `(() => {
            const area = ${root};
            const pages = Array.from(area.querySelectorAll('[data-embedded-widget]'));
            const sample = document.createElement('span');
            sample.style.cssText = 'background:var(--field);color:var(--ink)';
            document.body.append(sample);
            const expected = getComputedStyle(sample);
            const matches = pages.length === 2 && pages.every(page => {
              const style = getComputedStyle(page);
              return style.backgroundColor === expected.backgroundColor && style.color === expected.color;
            }) && getComputedStyle(area.querySelector('#status')).color === expected.color &&
            getComputedStyle(area.querySelector('strong')).color === expected.color;
            sample.remove();
            return matches;
          })()`,
        ),
        `${provider} keeps the earlier guide and legend readable in ${mode} mode`,
      );
    }
  } finally {
    await dispatch('appearance', { mode: previous });
  }
  assert.ok(
    await evalBool(
      shell,
      `(() => {
        const area = ${root}, host = area.host;
        const guide = area.querySelector('#status').closest('section');
        const legend = area.querySelector('#legend-row');
        const fits = () => [guide, legend].every(row => {
          const page = row.closest('[data-embedded-widget]'), style = getComputedStyle(page);
          const content = page.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          return Math.abs(row.offsetWidth - content) <= 1;
        }) && Math.abs(legend.querySelector('[role=switch]').getBoundingClientRect().right -
          legend.getBoundingClientRect().right) <= 1;
        if (!fits()) return false;
        const width = guide.offsetWidth, initial = host.style.width;
        try {
          host.style.width = (host.clientWidth - 48) + 'px';
          return guide.offsetWidth < width && fits();
        } finally {
          host.style.width = initial;
        }
      })()`,
    ),
    'cached guides fit a resized column and keep right-aligned controls in view',
  );

  if (provider === GEMINI_ID) {
    await evalVoid(
      guest,
      `window.fixtureStream = answer => {
        answer.innerHTML = '<message-content><div class="markdown markdown-main-panel"><response-element><mini-app><div>Generating interactive visual<div class="opt-in-luminous-spinner" style="height:16px"></div></div></mini-app></response-element></div></message-content>';
        document.querySelector('#messages').append(answer);
        window.finishPreview = () => {
          answer.querySelector('mini-app').innerHTML = '<div class="mini-app-placeholder"></div><div class="mini-app-container"><web-preview><iframe sandbox="allow-pointer-lock allow-popups allow-forms allow-popups-to-escape-sandbox allow-downloads allow-same-origin allow-scripts" src="https://fixture.scf.usercontent.goog/fixture-gemini-mini-app" title="Preview"></iframe></web-preview></div>';
        };
      }; void 0;`,
    );
    await send('Show a phone mini app');
    const progress = () => evalSchema(shell, COMPOSER_PROGRESS_SCRIPT, composerProgressSchema);
    await until(
      async () => session.generating && (await progress()).visible,
      'the Gemini visual continues loading after the text finishes',
    );
    const initial = await progress();
    assert.ok(initial.single && initial.placed && initial.animated);
    await until(
      async () => session.generating && (await progress()).elapsed !== initial.elapsed,
      'the clock advances while the visual is loading',
    );
    await evalVoid(guest, 'window.finishPreview()');
    await until(
      async () => !session.generating && Boolean(await liveWidgetFrame(guest, shell)),
      'the Gemini loader becomes a live document in the same turn',
    );
    await until(
      async () => session.reply.status === 'complete' && !(await progress()).visible,
      'the clock disappears when the mini app reply completes',
    );
    const preview = await liveWidgetFrame(guest, shell);
    assert.ok(preview);
    assert.ok(preview.url.startsWith('blob:https://fixture.scf.usercontent.goog/'));
    let blocked = false;
    guest.once('will-frame-navigate', event => {
      blocked = event.frame?.frameTreeNodeId === preview.frameTreeNodeId && event.defaultPrevented;
    });
    await evalVoid(preview, "location.assign('https://different.scf.usercontent.goog/preview')");
    await until(
      () => blocked && !preview.detached,
      'the active mini app cannot navigate to another Gemini sandbox',
    );
    const edge = "document.querySelector('#edge')";
    const selected = `${edge}.textContent === 'Right edge selected'`;
    const initialEdge = `${edge}.textContent === 'Right edge'`;
    await clickLiveWidget(guest, shell, preview, edge);
    await until(() => evalBool(preview, selected), 'the Gemini mini app receives a trusted click');
    // Both out-of-process frames have the same source URL. The provider
    // replaces the loader with a separate document for each guide.
    const firstKey = session.resultKey;
    await send('Show a tablet mini app');
    await until(
      () =>
        session.generating && evalBool(guest, "document.querySelectorAll('mini-app').length === 2"),
      'Gemini starts the second mini app',
    );
    await evalVoid(guest, 'window.finishPreview()');
    await until(
      async () =>
        !session.generating &&
        session.resultKey !== firstKey &&
        (await evalBool(
          guest,
          "document.querySelectorAll('iframe[data-jc-live-frame]:popover-open').length === 2",
        )) &&
        Boolean(await liveWidgetFrame(guest, shell)),
      'both hosted mini apps are visible at the same time',
    );
    const tablet = await liveWidgetFrame(guest, shell);
    assert.ok(tablet && tablet !== preview);
    assert.ok(await evalBool(tablet, initialEdge));
    await clickLiveWidget(guest, shell, tablet, edge);
    await until(() => evalBool(tablet, selected), 'the second hosted guide receives its own press');
    await evalVoid(guest, 'window.finishPreview()');
    await until(async () => {
      const replacement = await liveWidgetFrame(guest, shell);
      if (!replacement || replacement === tablet || replacement === preview) return false;
      return evalBool(replacement, initialEdge);
    }, 'replacing the second mini app binds its new document');
    assert.ok(await evalBool(preview, selected));
    await clickLiveWidget(guest, shell, preview, edge);
    await settled(true);
    return;
  }
  if (provider !== CHATGPT_ID) return;
  // The provider replaces a loading card with a new DOM node for the
  // same reply. Scrolling up during generation must not redirect the
  // binding to an older, already interactive guide.
  await evalVoid(
    guest,
    `window.fixtureStream = answer => {
      answer.dataset.messageAuthorRole = 'assistant';
      answer.dataset.messageId = 'running-preview';
      answer.innerHTML = '<div class="markdown">Phone gestures</div><button id="loading-guide">Loading</button><iframe title="Phone guide" src="about:blank" sandbox="allow-scripts allow-same-origin"></iframe>';
      const stop = document.createElement('button');
      stop.setAttribute('aria-label', 'Stop generating');
      document.body.append(stop);
      document.querySelector('#messages').append(answer);
      window.replacePreview = () => {
        const final = document.createElement('div');
        final.dataset.messageAuthorRole = 'assistant';
        final.dataset.messageId = answer.dataset.messageId;
        final.innerHTML = '<div class="markdown">Phone gestures</div><iframe title="Phone guide" sandbox="allow-scripts allow-same-origin"></iframe>';
        answer.replaceWith(final);
        window.attachPreview = (host, pending = false) => {
          const body = final.querySelector('iframe').contentDocument.body;
          const child = body.ownerDocument.createElement('iframe');
          child.sandbox = 'allow-scripts allow-same-origin';
          child.src = 'https://' + host + '/fixture-gesture-preview' + (pending ? '?pending' : '');
          body.replaceChildren(child);
        };
        stop.remove();
      };
    }; void 0;`,
  );
  await send('Show a runnable HTML preview');
  await until(
    () =>
      evalBool(
        shell,
        "Boolean(document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot?.querySelector('#loading-guide'))",
      ),
    'the loading preview has its own layout',
  );
  const key = session.resultKey;
  await evalVoid(shell, "document.querySelector('.chat-scroll').scrollTop = 0");
  await until(
    () =>
      evalBool(
        shell,
        "document.querySelector('.inline-result[data-live]')?.getBoundingClientRect().top > document.querySelector('.chat-scroll').getBoundingClientRect().bottom",
      ),
    'the new preview is below the visible guide',
  );
  await evalVoid(guest, 'window.replacePreview()');
  await until(
    () => !session.generating && session.resultKey === key,
    'keep the loading reply selected',
  );
  await evalVoid(guest, "window.attachPreview('web-sandbox.oaiusercontent.com.example.org')");
  await until(
    () =>
      guest.mainFrame.framesInSubtree.some(
        f => f.url.endsWith('.example.org/fixture-gesture-preview') && f.frames.length === 1,
      ),
    'the unrelated document inside the wrapper loads',
  );
  assert.equal(await liveWidgetFrame(guest, shell), null);
  await evalVoid(guest, "window.attachPreview('guide.web-sandbox.oaiusercontent.com')");
  await until(
    async () =>
      !session.generating &&
      session.resultKey === key &&
      Boolean(await liveWidgetFrame(guest, shell)),
    'the finished HTML mounts in the same reply even below the fold',
  );
  const live = await liveWidgetFrame(guest, shell);
  assert.ok(live);
  assert.equal(live.parent?.parent?.url, 'about:blank');
  assert.equal(
    live.parent.url,
    'https://guide.web-sandbox.oaiusercontent.com/fixture-gesture-preview',
  );
  await clickLiveWidget(guest, shell, live, "document.querySelector('#context')");
  await until(
    () => evalBool(live, "document.querySelector('#context').textContent === 'Home'"),
    'a trusted click reaches the guide through both wrappers',
  );
  await evalVoid(live, "document.body.style.height = '90px'");
  await until(
    () => evalBool(live, 'innerHeight === 90 && document.compatMode === "BackCompat"'),
    'a generated document without a doctype can shrink again',
  );
  // The same sandbox can finish loading before it has created its inner
  // document. Neither the provider nor its blank container navigates.
  await evalVoid(guest, "window.attachPreview('guide.web-sandbox.oaiusercontent.com', true)");
  await until(
    async () => Boolean((await liveWidgetFrame(guest, shell))?.url.endsWith('?pending')),
    'the loading document inside the blank container is active',
  );
  const placeholder = await liveWidgetFrame(guest, shell);
  assert.ok(placeholder);
  await evalVoid(
    placeholder,
    `(() => {
      const child = document.createElement('iframe');
      child.sandbox = 'allow-scripts';
      child.srcdoc = '<!doctype html><style>body{margin:0;height:810px}</style><button onclick="if(event.isTrusted)this.textContent=&quot;Done&quot;">Run</button>';
      document.body.replaceChildren(child);
    })()`,
  );
  await until(async () => {
    const frame = await liveWidgetFrame(guest, shell);
    return frame?.parent === placeholder && evalBool(frame, 'innerHeight === 810');
  }, 'the late inner document reports its own full height');
  const guideFrame = await liveWidgetFrame(guest, shell);
  assert.ok(guideFrame);
  await clickLiveWidget(guest, shell, guideFrame, "document.querySelector('button')");
  await until(
    () => evalBool(guideFrame, "document.querySelector('button').textContent === 'Done'"),
    'a trusted click reaches the guide after the loading page creates its inner document',
  );
  await settled(true);
  const wrapper = placeholder.parent;
  assert.ok(wrapper);
  let blockedSibling: boolean | undefined;
  guest.once('will-frame-navigate', event => {
    blockedSibling = event.frame?.parent === wrapper && event.defaultPrevented;
    event.preventDefault();
  });
  await evalVoid(
    wrapper,
    `(() => {
      const sibling = document.createElement('iframe');
      sibling.src = 'https://guide.web-sandbox.oaiusercontent.com/fixture-gesture-preview';
      document.body.append(sibling);
    })()`,
  );
  await until(() => blockedSibling !== undefined, 'the wrapper attempted to open a second guide');
  assert.ok(blockedSibling, 'the blank container only admits its single verified guide');
}
