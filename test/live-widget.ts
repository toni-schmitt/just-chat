import assert from 'node:assert/strict';
import { nativeTheme } from 'electron';
import type { SmokeContext } from '../src/desktop/test-hooks.ts';
import { CHATGPT_ID, CLAUDE_ID, type ProviderId } from '../src/shared/ids.ts';
import { clickLiveWidget } from './claude-sailfish.ts';
import { evalBool, evalNumber, evalString, evalUnknown, evalVoid } from './eval-helpers.ts';
import { editInlineResult, liveWidgetFrame, type UntilFn } from './inline-result.ts';
import { UNEXPECTED_PROVIDER_SCRIPT } from './matrix-frames.ts';
import { holdNavigations, releaseNavigations } from './navigation-gate.ts';

// A copied canvas becomes a still image. Neither its pixels nor the listener
// below are part of the HTML. The progress bar and counter animate at a fixed size.
const interactiveGuide = `<!doctype html><meta charset="utf-8">
  <style>body{margin:0;min-height:1100px;background:#d6f1ef;color:#212425;font:18px serif}canvas{display:block}button{padding:10px}</style>
  <button id="side">Left edge</button><canvas width="240" height="90"></canvas>
  <output>0</output>
  <span aria-hidden="true" style="background:#111"><span style="color:white"><b style="background:#164758">Home</b></span></span>
  <span id="band" style="background:rgb(51,30,36);color:white">1</span>
  <script>
    const button = document.querySelector('#side');
    const ink = document.querySelector('canvas').getContext('2d');
    const counter = document.querySelector('output');
    let right = false;
    window.sizeSteps = [];
    window.onresize = () => {
      if (!window.growing || innerHeight + 'px' !== document.body.style.minHeight) return;
      window.sizeSteps.push([innerHeight, document.documentElement.scrollHeight]);
      const next = window.growing.shift();
      if (next) document.body.style.minHeight = next + 'px';
      else window.growing = null;
    };
    function draw() {
      button.textContent = right ? 'Right edge' : 'Left edge';
      button.setAttribute('aria-pressed',String(right));
      ink.fillStyle = right ? '#e03b37' : '#118a66';
      ink.fillRect(0,0,240,90);
    }
    button.addEventListener('pointerdown', e => { window.trustedPress = e.isTrusted });
    button.addEventListener('click', () => { right = !right; draw(); });
    window.animateGuide = () => new Promise(resolve => {
      let i = 0;
      function step() {
        counter.textContent = String(++i);
        ink.fillStyle = '#1376d8';
        ink.fillRect(0, 80, i * 8, 10);
        if (i < 25) requestAnimationFrame(step);
        else resolve();
      }
      step();
    });
    draw();
  </script>`;

const surface = "document.querySelector('.provider-surface[data-live-frame] webview')";
const slot = "document.querySelector('.inline-result[data-live] .widget-content')";

export async function checkLiveWidget(
  provider: ProviderId,
  { dispatch, current, shellContents: shell }: SmokeContext,
  until: UntilFn,
): Promise<void> {
  await dispatch('new', { provider });
  const session = current();
  assert.ok(session);
  const guest = session.contents;
  await until(() => session.verified && session.composerReady, `${provider} opens a private chat`);
  await evalVoid(guest, 'window.holdReply = true; window.fixtureDelay = 0');
  const send = async (prompt: string): Promise<void> => {
    await evalVoid(
      shell,
      `(() => {
      const draft = document.querySelector('#chat-draft');
      draft.value = ${JSON.stringify(prompt)};
      draft.dispatchEvent(new Event('input'));
    })()`,
    );
    await until(
      () => evalBool(shell, "!document.querySelector('.send-chat').disabled"),
      'Send enabled',
    );
    await evalVoid(shell, "document.querySelector('.send-chat').click()");
  };
  // The provider can display this prompt on one line. The original code
  // block still needs to match for the app to recognize a completed reply.
  const prompt = '```text\nLeft edge\nRight edge\n```\nShow a live gesture guide';
  if (provider === CHATGPT_ID) {
    // The live guide lost both fences but retained the closing line break.
    await evalVoid(
      guest,
      'window.received = []; window.fixtureUserText = "Left edge\\nRight edge\\n\\nShow a live gesture guide"',
    );
  }
  await send(prompt);
  await until(
    () => session.generating && session.panel === 'inline',
    `${provider} streams the guide`,
  );
  // An empty document can start rendering after the binding timeout,
  // without another load event on the outer frame.
  const placeholder =
    provider === CLAUDE_ID
      ? '<body><script>setTimeout(() => {document.body.textContent = "Loading guide"}, 4100)</script>'
      : '<p>Loading guide</p>';
  await editInlineResult(
    guest,
    until,
    'load the preview placeholder',
    `(() => {
    const answer = document.querySelector('[data-just-chat-result=inline]');
    const frame = document.createElement('iframe');
    frame.sandbox = 'allow-scripts';
    frame.title = 'Gesture guide';
    frame.srcdoc = ${JSON.stringify(placeholder)};
    const wrapper = document.createElement('div');
    wrapper.style.cssText = 'height:150px;max-height:150px;overflow:hidden';
    wrapper.append(frame);
    answer.querySelector('iframe').replaceWith(wrapper);
    window.finishReply();
  })()`,
  );
  await until(
    async () => !session.generating && Boolean(await liveWidgetFrame(guest, shell)),
    'the preview is still loading after the reply finishes',
  );
  if (provider === CHATGPT_ID) {
    const wrapper = await liveWidgetFrame(guest, shell);
    assert.ok(wrapper);
    await evalVoid(
      wrapper,
      `(() => {
        const inner = document.createElement('iframe');
        inner.sandbox = 'allow-scripts';
        inner.src = ${JSON.stringify('data:text/html,' + encodeURIComponent(interactiveGuide))};
        document.body.replaceChildren(inner);
      })()`,
    );
  } else {
    await editInlineResult(
      guest,
      until,
      'replace the placeholder with a live document',
      `(document.querySelector('[data-just-chat-result=inline] iframe').srcdoc = ${JSON.stringify(interactiveGuide)})`,
    );
  }
  // Wait for the new document's own size before evaluating it. The previous
  // WebFrameMain can disappear mid-evaluation during a srcdoc navigation.
  await until(
    async () =>
      (await evalBool(shell, `${surface}?.offsetHeight === 1100`)) &&
      Boolean(await liveWidgetFrame(guest, shell)),
    `${provider} shows the real document inline`,
  );
  const frame = await liveWidgetFrame(guest, shell);
  assert.ok(frame);
  await until(() => session.reply.status === 'complete', `${provider} confirms the widget reply`);
  assert.equal(session.sessionMessages[0]?.content, prompt);
  if (provider === CHATGPT_ID) {
    assert.deepEqual(await evalUnknown(guest, 'window.received'), [prompt]);
    await evalVoid(guest, 'delete window.fixtureUserText');
  }
  const token = frame.frameToken;
  assert.ok(
    await evalBool(
      frame,
      "typeof window.justChat === 'undefined' && typeof require === 'undefined' && origin === 'null'",
    ),
  );
  assert.ok(
    await evalBool(
      shell,
      `(() => {
    const host = ${slot}, marker = host.shadowRoot.querySelector('[data-live-frame]');
    window.testLayout = host.layoutPacket;
    return marker && marker.childNodes.length === 0 && !host.shadowRoot.querySelector('#side,canvas,script,iframe') &&
      host.shadowRoot.textContent.includes('Choose a starting screen') && Math.abs(marker.getBoundingClientRect().top - ${surface}.getBoundingClientRect().top) < 1;
  })()`,
    ),
    'the shell holds the surrounding answer and reserves only the preview height',
  );
  await clickLiveWidget(guest, shell, frame, "document.querySelector('#side')");
  await evalVoid(frame, 'window.animateGuide()');
  assert.ok(
    await evalBool(
      frame,
      `window.trustedPress && document.querySelector('#side').textContent === 'Right edge' &&
    document.querySelector('output').textContent === '25' &&
    document.querySelector('canvas').getContext('2d').getImageData(5,5,1,1).data[0] === 224 &&
    document.querySelector('canvas').getContext('2d').getImageData(199,85,1,1).data[2] === 216`,
    ),
    'the original listener and canvas respond to a trusted press',
  );
  assert.ok(
    await evalBool(shell, `window.testLayout === ${slot}.layoutPacket`),
    'animation and input of unchanged size do not publish another layout',
  );
  // The provider may still have the old viewport while the column is
  // resizing. Applying a waiting layout when the widths match must not
  // change the observed column inside its ResizeObserver callback.
  await evalVoid(
    shell,
    `(() => {
      const column = ${slot}.closest('.inline-result');
      ${surface}.parentElement.style.width = column.clientWidth + 'px';
      column.style.width = column.clientWidth - 80 + 'px';
    })()`,
  );
  await evalVoid(
    frame,
    `document.body.style.transition = 'min-height 250ms linear';
    document.body.style.minHeight = '1340px'`,
  );
  await until(
    () => evalBool(shell, 'window.testLayout.layout.liveFrameHeight === 1340'),
    'the provider reports the expanded height at its original width',
  );
  await evalVoid(
    shell,
    `${slot}.closest('.inline-result').style.removeProperty('width');
     ${surface}.parentElement.style.removeProperty('width')`,
  );
  await until(
    async () =>
      (await evalBool(shell, `${surface}?.offsetHeight === 1340`)) &&
      (await evalBool(
        frame,
        'innerHeight === 1340 && document.documentElement.scrollHeight === innerHeight',
      )),
    'the last step of an expanding control fits the reply',
  );
  assert.ok(
    await evalBool(shell, `window.testLayout === ${slot}.layoutPacket`),
    'changing the preview height does not resend the surrounding reply',
  );
  await evalVoid(frame, "document.body.style.removeProperty('transition')");
  await evalVoid(shell, 'delete window.testLayout');
  const previous = nativeTheme.themeSource;
  try {
    for (const mode of ['light', 'dark'] as const) {
      await dispatch('appearance', { mode });
      await until(
        () => evalBool(shell, `matchMedia('(prefers-color-scheme: ${mode})').matches`),
        `the shell switched to ${mode}`,
      );
      const palette = await evalString(
        shell,
        `(() => {
          const sample = document.createElement('span');
          sample.style.background = 'var(--field)';
          document.body.append(sample);
          const chat = getComputedStyle(document.querySelector('.chat-turn.assistant'));
          const button = getComputedStyle(document.querySelector('[data-mode=unified]'));
          const palette = [getComputedStyle(sample).backgroundColor, chat.color, chat.fontFamily, chat.webkitFontSmoothing, button.backgroundColor, button.color, button.borderRadius];
          sample.remove();
          return JSON.stringify(palette);
        })()`,
      );
      await until(
        () =>
          evalBool(
            frame,
            `(() => {
          const body = getComputedStyle(document.body), button = getComputedStyle(document.querySelector('#side'));
          const diagram = getComputedStyle(document.querySelector('b'));
          const band = getComputedStyle(document.querySelector('#band'));
          return diagram.color === 'rgb(255, 255, 255)' && diagram.backgroundColor === 'rgb(22, 71, 88)' &&
            band.color === 'rgb(255, 255, 255)' && band.backgroundColor === 'rgb(51, 30, 36)' &&
            JSON.stringify([body.backgroundColor, body.color, body.fontFamily, body.webkitFontSmoothing, button.backgroundColor, button.color, button.borderRadius]) === ${JSON.stringify(palette)} &&
            body.fontSize === '15px' &&
            document.querySelector('#side').textContent === 'Right edge';
        })()`,
          ),
        `${provider} applies the ${mode} transcript palette and preserves the selected control`,
      );
    }
  } finally {
    await dispatch('appearance', { mode: previous });
  }
  const checkNavigation = async (target = frame): Promise<void> => {
    let blocked: boolean | undefined;
    guest.once('will-frame-navigate', event => {
      blocked = event.frame?.frameTreeNodeId === target.frameTreeNodeId && event.defaultPrevented;
      event.preventDefault();
    });
    await evalVoid(target, "location.assign('https://other.example/leaving-the-preview')");
    await until(() => blocked !== undefined, 'the preview attempted navigation');
    assert.ok(blocked && !target.detached, 'only preview documents can appear inside a live slot');
  };
  await checkNavigation();
  await evalVoid(
    frame,
    `(() => {
      const child = document.createElement('iframe');
      child.hidden = true;
      child.srcdoc = '<iframe srcdoc="Nested drawing"></iframe>';
      document.body.append(child);
    })()`,
  );
  await until(() => frame.frames[0]?.frames[0]?.url === 'about:srcdoc', 'nested preview loads');
  const nested = frame.frames[0]?.frames[0];
  assert.ok(nested);
  await checkNavigation(nested);
  await evalVoid(frame, "document.querySelector('iframe').remove()");
  // The widget adds more content during each resize, before the next paint.
  await evalVoid(frame, "window.growing = [410,850,1440]; document.body.style.minHeight = '340px'");
  await until(
    async () =>
      (await evalBool(shell, `${surface}?.offsetHeight === 1440`)) &&
      (await evalBool(frame, 'window.growing === null')),
    `${provider} follows content changes made during a resize`,
  );
  assert.deepEqual(
    await evalUnknown(frame, 'window.sizeSteps'),
    [340, 410, 850, 1440].map(height => [height, height]),
    'each update fits without a second scrollbar',
  );
  await evalVoid(
    frame,
    `document.body.style.cssText = 'min-height:100vh;margin:8px';
    window.animateGuide()`,
  );
  await until(
    () => evalBool(frame, 'innerHeight === 1456'),
    'a viewport-height guide grows for its margins',
  );
  // A guide that kept growing with its own viewport would pass this height
  // during another round of frames.
  await evalVoid(
    frame,
    'window.framesDone = false; void window.animateGuide().then(() => { window.framesDone = true; })',
  );
  await until(
    () => evalBool(frame, 'window.framesDone === true'),
    'another round of animation frames',
  );
  assert.ok(
    await evalBool(frame, 'innerHeight === 1456'),
    'an animated viewport-height guide grows only once for its margins',
  );
  await evalVoid(frame, 'delete window.framesDone');
  await evalVoid(frame, "document.body.style.cssText = 'min-height:1440px;margin:0'");
  await until(() => evalBool(frame, 'innerHeight === 1440'), 'restore fixed height');
  await evalVoid(
    frame,
    `(async () => {
    document.body.style.minHeight = '0';
    for (const child of document.body.children) child.style.position = 'fixed';
    await new Promise(resolve => setTimeout(resolve, 350));
  })()`,
  );
  assert.ok(
    await evalBool(shell, `${surface}?.offsetHeight === 1440`),
    'fixed-position artwork keeps its viewport even with zero in-flow height',
  );
  // A last paragraph's bottom margin can extend beyond the body's box.
  // Alternating between the two extents makes the whole chat jump.
  await evalVoid(
    frame,
    `(() => {
    const tail = document.createElement('p');
    tail.style.cssText = 'height:232px;margin:0 0 48px';
    document.body.append(tail);
  })()`,
  );
  await until(() => evalBool(frame, 'innerHeight === 280'), 'include the collapsed bottom margin');
  assert.ok(
    await evalBool(
      frame,
      `new Promise(resolve => requestAnimationFrame(() => {
        const resized = () => resolve(false);
        window.addEventListener('resize', resized, {once:true});
        setTimeout(() => {
          window.removeEventListener('resize', resized);
          resolve(innerHeight === 280 && document.documentElement.scrollHeight === innerHeight);
        }, 400);
      }))`,
    ),
    'the settled margin causes no more resizes',
  );
  await evalVoid(
    frame,
    `(() => {
    document.body.lastElementChild.remove();
    for (const child of document.body.children) child.style.position = '';
    document.body.style.minHeight = '1440px';
  })()`,
  );
  await until(() => evalBool(frame, 'innerHeight === 1440'), 'restore the tall guide');
  for (const top of [360, 180, 0]) {
    await evalVoid(shell, `document.querySelector('.chat-scroll').scrollTop = ${String(top)}`);
    assert.ok(
      await evalBool(
        shell,
        `(() => {
      const box = ${surface}.getBoundingClientRect();
      const marker = ${slot}.shadowRoot.querySelector('[data-live-frame]').getBoundingClientRect();
      return Math.abs(box.top - marker.top) < 1 && Math.abs(box.bottom - marker.bottom) < 1 &&
        !document.elementFromPoint(box.x + 10, 10)?.matches('webview');
    })()`,
      ),
      'the widget moves with the transcript and stays below the toolbar',
    );
    assert.ok(await evalBool(frame, 'scrollY === 0'));
  }
  await evalVoid(shell, 'document.querySelector("#session-status").click()');
  await until(
    () => evalBool(shell, `!${surface} && document.querySelector('webview').inert`),
    'options park the preview',
  );
  await evalVoid(shell, 'document.querySelector("#session-status").click()');
  await until(
    () => evalBool(shell, `Boolean(${surface})`),
    'the preview returns after options close',
  );
  await evalVoid(shell, 'document.querySelector("[data-mode=original]").click()');
  await until(
    () =>
      session.panel === 'original' &&
      evalBool(
        frame,
        `!document.documentElement.hasAttribute('data-jc-frame') &&
        !document.querySelector('[data-jc-paper]') && getComputedStyle(document.body).backgroundColor === 'rgb(214, 241, 239)' &&
        getComputedStyle(document.body).fontFamily === 'serif'`,
      ),
    'the provider owns the unmodified frame in Original',
  );
  assert.ok(
    await evalBool(
      guest,
      "!document.querySelector('[data-jc-live-frame], [data-jc-has-live-frame]')",
    ),
  );
  assert.ok(await evalBool(frame, "document.querySelector('#side').textContent === 'Right edge'"));
  await evalVoid(frame, "document.querySelector('#side').click()");
  await evalVoid(shell, 'document.querySelector("[data-mode=unified]").click()');
  await until(
    async () =>
      session.panel === 'inline' && (await liveWidgetFrame(guest, shell))?.frameToken === token,
    'Unified returns to the same running document',
  );
  assert.ok(
    await evalBool(
      frame,
      "document.querySelector('#side').textContent === 'Left edge' && document.querySelector('output').textContent === '25'",
    ),
  );
  await clickLiveWidget(guest, shell, frame, "document.querySelector('#side')");
  assert.ok(await evalBool(frame, "document.querySelector('#side').textContent === 'Right edge'"));
  const firstKey = session.resultKey;
  await evalVoid(frame, "document.body.style.minHeight = '165px'");
  await until(() => evalBool(frame, 'innerHeight === 165'), 'make room for another preview');
  await evalVoid(
    guest,
    "window.holdReply = false; window.fixtureGenerateMs = 100; window.fixtureMessageId = 'second-guide'",
  );
  await evalVoid(
    shell,
    `window.parkEvents = 0;
     window.stopCountingParks = window.justChat.onParkProvider(() => { window.parkEvents++; }); void 0`,
  );
  // The main process still has a key from the previous snapshot, but the
  // provider has already removed its loading reply.
  const missingKey = firstKey + '-removed';
  session.liveKeys[3] = missingKey;
  await dispatch('panel', { id: session.record.id, mode: 'inline', key: missingKey });
  assert.equal(session.panel, 'inline', 'a missing placeholder keeps the earlier preview open');
  assert.equal(session.resultKey, '');
  assert.ok(!Object.values(session.liveKeys).includes(missingKey));
  assert.ok(await evalBool(frame, "document.documentElement.hasAttribute('data-jc-frame')"));
  await send('Show me another gesture');
  const earlier = "document.querySelector('.inline-result')";
  await until(
    () =>
      !session.generating &&
      session.panel === 'inline' &&
      session.resultKey !== firstKey &&
      evalBool(
        shell,
        `document.querySelector('#reply-state').textContent === 'Reply complete' &&
      Boolean(${surface}) && !${earlier}.querySelector(':scope > .chat-link')?.checkVisibility() &&
      document.querySelectorAll('.inline-result[data-projected]').length === 2`,
      ),
    'a projected follow-up keeps the first widget visible without a Show controls step',
  );
  await clickLiveWidget(guest, shell, frame, "document.querySelector('#side')");
  assert.ok(await evalBool(frame, "document.querySelector('#side').textContent === 'Left edge'"));
  const loadingKey = session.resultKey;
  const nextGuide = `<!doctype html><style>body{margin:0;min-height:110px}</style>
    <button id="next-guide" aria-pressed="false" onclick="if(event.isTrusted){this.textContent='Selected';this.setAttribute('aria-pressed','true')}">Choose</button>`;
  const finishGuide = (id: string) =>
    editInlineResult(
      guest,
      until,
      'replace the whole loading reply with a second running guide',
      `(() => {
    const source = document.querySelector('[data-just-chat-result=inline]');
    const answer = document.createElement(source.localName);
    answer.dataset.messageId = ${JSON.stringify(id)};
    answer.dataset.messageAuthorRole = 'assistant';
    answer.innerHTML = '<div class="markdown">Choose a starting screen. Select a gesture.</div>';
    const second = document.createElement('iframe');
    second.sandbox = 'allow-scripts';
    second.src = ${JSON.stringify('data:text/html,' + encodeURIComponent(nextGuide))};
    answer.append(second);
    source.replaceWith(answer);
  })()`,
    );
  const twoDocuments =
    "document.querySelectorAll('iframe[data-jc-live-frame]:popover-open').length === 2";
  await finishGuide('second-guide');
  await until(
    async () =>
      (await evalBool(guest, twoDocuments)) && Boolean(await liveWidgetFrame(guest, shell)),
    'both running documents are present',
  );
  assert.equal(session.resultKey, loadingKey, 'a replacement with the same ID stays selected');
  await finishGuide('finished-guide');
  await until(
    async () =>
      session.resultKey !== loadingKey &&
      session.resultKey !== firstKey &&
      (await evalBool(guest, twoDocuments)) &&
      Boolean(await liveWidgetFrame(guest, shell)),
    'a new turn ID gets its own binding while the first guide remains visible',
  );
  const secondKey = session.resultKey;
  assert.ok(!Object.values(session.liveKeys).includes(loadingKey));
  const second = await liveWidgetFrame(guest, shell);
  assert.ok(second && second !== frame);
  assert.equal(
    await evalNumber(shell, 'window.stopCountingParks(); window.parkEvents'),
    0,
    'switching or replacing replies must not hide an earlier preview',
  );
  await evalVoid(shell, 'delete window.stopCountingParks; delete window.parkEvents');
  const bothInPlace = async (): Promise<boolean> => {
    const positions = await evalString(
      guest,
      `JSON.stringify([...document.querySelectorAll('iframe[data-jc-live-frame]:popover-open')].map(f => {
      const {top, height} = f.getBoundingClientRect();
      return [top,height, document.elementFromPoint(10,top+10) === f];
    }))`,
    );
    return evalBool(
      shell,
      `(() => {
      const view = ${surface};
      const markers = Array.from(document.querySelectorAll('.inline-result .widget-content'), el =>
        el.shadowRoot.querySelector('[data-live-frame]'));
      if (!view || markers.length !== 2 || !markers.every(Boolean)) return false;
      const scroller = view.closest('.chat-scroll'), clip = scroller.getBoundingClientRect();
      const start = markers[0].getBoundingClientRect().top, end = markers[1].getBoundingClientRect().bottom;
      scroller.scrollTop += (start + end - clip.top - clip.bottom) / 2;
      const rect = view.getBoundingClientRect();
      const slots = markers.map(marker => marker.getBoundingClientRect());
      const gap = (slots[0].bottom + slots[1].top)/2;
      const frames = ${positions};
      return frames.length === 2 && slots.every((box,i) => {
        const [top,height,hit] = frames[i];
        return hit && Math.abs(rect.y + top - box.top) < 1 && height === box.height &&
          document.elementFromPoint(rect.x + 10,box.top + 10) === view;
      }) && document.elementFromPoint(rect.x + 10,gap) !== view;
    })()`,
    );
  };
  await until(bothInPlace, 'only the two preview areas receive input in the composed chat');
  // A disclosure between replies changes the gap without resizing either
  // widget. Check the guest before scrolling can trigger another measurement.
  const repositioned = await evalBool(
    shell,
    `(async () => {
      const paint = () => new Promise(resolve => requestAnimationFrame(resolve));
      const view = ${surface};
      await paint(); await paint();
      const initialHeight = view.offsetHeight;
      const details = document.createElement('details');
      details.className = 'chat-sources';
      details.innerHTML = '<summary>1 source</summary><ul><li>Gesture reference</li></ul>';
      document.querySelector('.chat-turn.assistant').append(details);
      details.querySelector('summary').click();
      await paint(); await paint(); await paint();
      return view.offsetHeight > initialHeight;
    })()`,
  );
  assert.ok(repositioned, 'expanding sources between previews updates the guest without a scroll');
  await until(bothInPlace, 'the expanded source list stays between the two live guides');
  await evalVoid(shell, "document.querySelector('.chat-turn.assistant .chat-sources').remove()");
  await until(bothInPlace, 'the guides return to their original positions');
  assert.ok(
    await evalBool(
      shell,
      `(() => {
        if (${UNEXPECTED_PROVIDER_SCRIPT}) return false;
        const surface = document.querySelector('.provider-surface');
        const clip = surface.style.clipPath;
        try {
          surface.style.clipPath = 'none';
          return ${UNEXPECTED_PROVIDER_SCRIPT};
        } finally {
          surface.style.clipPath = clip;
        }
      })()`,
    ),
    'the recording check distinguishes two previews from an exposed provider page',
  );
  await checkNavigation();
  await clickLiveWidget(guest, shell, second, "document.querySelector('#next-guide')");
  await clickLiveWidget(guest, shell, frame, "document.querySelector('#side')");
  assert.equal(session.resultKey, secondKey, 'clicking an earlier widget does not switch answers');
  // Only the active answer receives a new full layout when the column width
  // changes. The first guide must still be able to move the second down.
  const width = await evalNumber(frame, 'innerWidth');
  await evalVoid(
    shell,
    `for (const el of document.querySelectorAll('.inline-result')) {
    el.style.width = el.clientWidth - 80 + 'px';
  }`,
  );
  await until(
    async () => (await evalNumber(frame, 'innerWidth')) === width - 80 && (await bothInPlace()),
    'both guides fit the narrower column',
  );
  await evalVoid(frame, "document.body.style.minHeight = '209px'");
  await until(
    async () => (await evalBool(frame, 'innerHeight === 209')) && (await bothInPlace()),
    'the second preview follows a height change in the earlier one',
  );
  await evalVoid(
    shell,
    "for (const el of document.querySelectorAll('.inline-result')) el.style.removeProperty('width')",
  );
  await until(
    async () => (await evalNumber(frame, 'innerWidth')) === width && (await bothInPlace()),
    'both guides fit the original column',
  );
  const replacement = nextGuide
    .replace('next-guide', 'replacement-guide')
    .replace('110px', '160px');
  let earlierGuide = frame;
  for (const replaceAnswer of [false, true]) {
    await evalVoid(shell, "document.querySelector('[data-mode=original]').click()");
    await until(
      () =>
        session.panel === 'original' &&
        evalBool(guest, "!document.querySelector('iframe[data-jc-live-frame]')"),
      'remove both inline presentations in Original',
    );
    if (!replaceAnswer) {
      // The first layout can still describe Original's wider viewport.
      // Let the guest shrink to the chat column only after it sends that layout.
      await evalVoid(
        shell,
        `(() => {
          const guest = document.querySelector('.provider-surface');
          guest.style.width = '${String(width + 80)}px';
          const stop = window.justChat.onWidgetLayout(packet => {
            if (packet.key !== ${JSON.stringify(firstKey)} || typeof packet.layout !== 'string') return;
            stop();
            guest.style.removeProperty('width');
          });
        })()`,
      );
    }
    await evalVoid(shell, "document.querySelector('[data-mode=unified]').click()");
    await until(
      async () =>
        session.panel === 'inline' &&
        (await evalBool(guest, twoDocuments)) &&
        (await bothInPlace()),
      'both previews return to their own places in Unified',
    );
    if (!replaceAnswer) {
      assert.equal(frame.frameToken, token);
      await evalVoid(frame, "document.body.style.minHeight = '248px'");
      await until(
        async () => (await evalBool(frame, 'innerHeight === 248')) && (await bothInPlace()),
        'the first guide can still grow after returning from a wider viewport',
      );
      assert.ok(
        await evalBool(frame, "document.querySelector('#side').textContent === 'Right edge'"),
      );
    } else {
      assert.ok(
        await evalBool(
          earlierGuide,
          "document.querySelector('#replacement-guide').textContent === 'Selected'",
        ),
      );
    }
    assert.ok(
      await evalBool(second, "document.querySelector('#next-guide').textContent === 'Selected'"),
    );
    assert.equal(session.resultKey, secondKey, 'return to the latest reply after restoration');
    await evalVoid(
      second,
      `window.rebindings = 0;
     window.rebindObserver = new MutationObserver(() => { window.rebindings++; });
     window.rebindObserver.observe(document.documentElement,
       { attributes: true, attributeFilter: ['data-jc-frame'] });`,
    );
    const before = earlierGuide.frameToken;
    await evalVoid(
      guest,
      `(() => {
    const updated = document.createElement('iframe');
    updated.sandbox = 'allow-scripts';
    updated.title = 'Gesture guide';
    updated.srcdoc = ${JSON.stringify(replacement)};
    const previous = document.querySelector('iframe[data-jc-live-frame]');
    if (${String(replaceAnswer)}) {
      const source = previous.closest('[data-message-author-role=assistant],model-response');
      // Re-render the same reply, keeping the surrounding text unchanged.
      const answer = source.cloneNode(true);
      answer.dataset.messageId = 'refreshed-first-guide';
      answer.querySelector('iframe').replaceWith(updated);
      source.replaceWith(answer);
    } else previous.replaceWith(updated);
  })()`,
    );
    await until(
      async () =>
        session.resultKey === session.liveKeys[1] &&
        (session.resultKey !== firstKey) === replaceAnswer &&
        (await evalBool(guest, twoDocuments)) &&
        (await bothInPlace()),
      'a replacement for an earlier document is checked and restored without losing the other guide',
    );
    const updated = await liveWidgetFrame(guest, shell);
    assert.ok(updated && updated.frameToken !== before);
    earlierGuide = updated;
    await clickLiveWidget(guest, shell, updated, "document.querySelector('#replacement-guide')");
    assert.equal(
      await evalNumber(second, 'window.rebindObserver.disconnect(); window.rebindings'),
      0,
      'a resize in the earlier replacement does not restart the later preview',
    );
    for (const guide of [updated, second]) {
      assert.ok(
        await evalBool(guide, "document.querySelector('button').textContent === 'Selected'"),
      );
    }
  }
  await evalVoid(
    guest,
    `(() => {
      document.body.style.minHeight = '2400px';
      const selected = document.querySelector('[data-just-chat-result=inline]');
      const replacement = document.createElement(selected.localName);
      replacement.dataset.messageAuthorRole = 'assistant';
      replacement.dataset.messageId = selected.dataset.messageId;
      replacement.innerHTML = '<div class="markdown">Loading guide</div><iframe title="Guide" sandbox="allow-scripts" srcdoc="Loading"></iframe>';
      replacement.addEventListener('beforetoggle', () => {
        window.removedDuringOpen = true;
        replacement.remove();
      }, {once: true});
      selected.replaceWith(replacement);
    })()`,
  );
  await until(
    () =>
      session.panel === 'inline' &&
      !session.resultKey &&
      evalBool(
        guest,
        "window.removedDuringOpen && document.querySelectorAll('iframe[data-jc-live-frame]:popover-open').length === 1",
      ),
    'the selected answer can disappear while another verified preview stays open',
  );
  const background = await evalString(
    shell,
    "getComputedStyle(document.querySelector('.provider-surface')).backgroundColor",
  );
  assert.ok(
    await evalBool(
      guest,
      `getComputedStyle(document.documentElement).overflow === 'clip' &&
       getComputedStyle(document.body).overflow === 'clip' &&
       getComputedStyle(document.querySelector('iframe[data-jc-live-frame]:popover-open')).backgroundColor === ${JSON.stringify(background)}`,
    ),
    'a retained guide keeps the chat background and the tall provider page cannot scroll',
  );
  await evalVoid(second, "document.body.style.minHeight = '134px'");
  await until(
    () => evalBool(shell, `${surface}?.offsetHeight === 134`),
    'the remaining preview can resize without a selected answer',
  );
  await until(
    () =>
      evalBool(
        shell,
        `document.querySelectorAll('.inline-result').length === 1 && !${UNEXPECTED_PROVIDER_SCRIPT}`,
      ),
    'the removed preview leaves no blank space or unclaimed provider surface',
  );
  await clickLiveWidget(guest, shell, second, "document.querySelector('#next-guide')");
  await evalVoid(guest, 'hideIndicators()');
  await until(
    async () =>
      !session.verified &&
      !session.panel &&
      (await evalBool(guest, "!document.querySelector('iframe[data-jc-live-frame]')")) &&
      (await evalBool(shell, "!document.querySelector('webview[data-mounted=inline]')")),
    'losing verification closes every retained preview',
  );
  await evalVoid(guest, 'window.restoreIndicators()');
  await until(() => session.verified, 'verification restored after the preview check');
  if (provider !== CHATGPT_ID) return;
  await until(
    async () => session.panel === 'inline' && (await liveWidgetFrame(guest, shell)) === second,
    'the remaining preview returns after verification',
  );
  // Start loading a subframe in Original so the initial navigation check
  // runs before the preview is bound. The fixture holds the response until
  // the preview is back on screen.
  await evalVoid(shell, "document.querySelector('[data-mode=original]').click()");
  await until(
    () =>
      session.panel === 'original' &&
      evalBool(guest, "!document.querySelector('iframe[data-jc-live-frame]')"),
    'Original releases the preview before the nested navigation',
  );
  await evalVoid(
    second,
    `(() => {
      const child = document.createElement('iframe');
      child.hidden = true;
      child.srcdoc = '<p>Illustration</p>';
      document.body.append(child);
    })()`,
  );
  await until(() => second.frames[0]?.url === 'about:srcdoc', 'the original illustration loads');
  const illustration = second.frames[0];
  assert.ok(illustration);
  const delayed = 'https://other.example/late?slow-nav=1&hold';
  holdNavigations();
  let started = false;
  let closedOnCommit: boolean | undefined;
  guest.once('will-frame-navigate', event => {
    started = event.url === delayed && !event.defaultPrevented;
  });
  guest.once('did-frame-navigate', (_event, url) => {
    closedOnCommit = url === delayed && !session.panel;
  });
  await evalVoid(illustration, `location.assign(${JSON.stringify(delayed)})`);
  await until(() => started, 'the nested document starts loading in Original');
  await evalVoid(shell, "document.querySelector('[data-mode=unified]').click()");
  await until(
    async () => session.panel === 'inline' && (await liveWidgetFrame(guest, shell)) === second,
    'the preview is visible while the nested document is loading',
  );
  releaseNavigations();
  await until(() => closedOnCommit !== undefined, 'the nested navigation commits');
  assert.ok(closedOnCommit, 'an unrelated document closes the preview at commit time');
}
