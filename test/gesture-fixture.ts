import assert from 'node:assert/strict';
import path from 'node:path';
import { nativeImage } from 'electron';
import type { SmokeContext } from '../src/desktop/test-hooks.ts';
import { CHATGPT_ID } from '../src/shared/ids.ts';
import { evalBool, evalString, evalVoid } from './eval-helpers.ts';
import {
  checkEarlierGesture,
  checkGesture,
  checkGestureContrast,
  checkGestureScroll,
  gestureReplyIssue,
} from './gesture-check.ts';
import { editInlineResult, liveWidgetFrame, type UntilFn } from './inline-result.ts';

export async function checkGestureFixture(context: SmokeContext, until: UntilFn): Promise<void> {
  const { current, state, dispatch, shellContents: shell } = context;
  await dispatch('new', { provider: CHATGPT_ID });
  const session = current();
  assert.ok(session);
  await until(() => session.verified && session.composerReady, 'gesture fixture ready');
  const guest = session.contents;
  await evalVoid(guest, 'window.holdReply = true');
  await dispatch('send', { id: session.record.id, text: 'Show a phone gesture guide.' });
  await until(() => session.generating && session.panel === 'inline', 'streaming gesture guide');
  assert.match(gestureReplyIssue(state().current), /still working/);
  const guide = `
    <style>
      button { font: 600 16px serif; border-radius: 100px; padding: 8px 12px }
      button[aria-pressed=true] { background: #1f1f1f; color: white }
      p { font-family: monospace }
    </style>
    <button aria-pressed="true">Left edge</button>
    <button aria-pressed="false" style="width:260px;text-align:left"><span>Right edge</span></button>
    <div style="height:1300px">Phone</div>
    <p role="status">Left edge selected</p><p>Practice</p>
    <script>
      const [left, right] = document.querySelectorAll("button");
      left.onclick = () => {
        left.setAttribute("aria-pressed", "true");
        right.setAttribute("aria-pressed", "false");
        document.querySelector("p").textContent = "Left edge selected";
      };
      right.onclick = () => {
        left.setAttribute("aria-pressed", "false");
        right.setAttribute("aria-pressed", "true");
        if (window.clicked) document.querySelector("p").textContent = "Right edge selected";
        window.clicked = true;
      };
    </script>`;
  await editInlineResult(
    guest,
    until,
    'finish the reply before its controls load',
    `(() => {
    window.finishReply();
    const frame = document.querySelector('[data-just-chat-result] iframe');
    frame.srcdoc = '<p>Loading guide</p>';
    window.showGuide = () => {
      frame.style.height = '1450px';
      frame.srcdoc = ${JSON.stringify(guide)};
    };
  })()`,
  );
  await until(() => !gestureReplyIssue(state().current), 'finished reply with a live result');
  await assert.rejects(checkGesture(context, 600), /did not finish loading both gesture controls/);
  await evalVoid(guest, 'setTimeout(window.showGuide, 250)');
  // The first click changes only aria-pressed. The visible status must change too.
  await assert.rejects(checkGesture(context, 10000), /did not change the gesture status/);
  assert.ok(
    await evalBool(
      guest,
      `document.querySelector('[data-just-chat-result] iframe')?.contentWindow.clicked`,
    ),
  );
  await editInlineResult(
    guest,
    until,
    'reset the choice for the working guide',
    `(() => {
    const [left, right] = document.querySelector('[data-just-chat-result] iframe').contentDocument.querySelectorAll('button');
    left.setAttribute('aria-pressed', 'true');
    right.setAttribute('aria-pressed', 'false');
  })()`,
  );
  const highlighted = (side: 'Left' | 'Right') =>
    evalBool(
      shell,
      `(() => {
    const root = document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot;
    const active = root?.querySelector('button[aria-pressed=true]');
    const other = root?.querySelector('button[aria-pressed=false]');
    return active?.innerText === '${side} edge' && other &&
      getComputedStyle(active).backgroundColor !== getComputedStyle(other).backgroundColor;
  })()`,
    );
  await until(() => highlighted('Left'), 'Left edge starts highlighted');
  await evalVoid(
    shell,
    `window.addEventListener('click', event => {
    if (event.isTrusted && event.composedPath().some(el => el.classList?.contains('widget-content'))) window.gestureClicked = true;
  }, { capture: true, once: true })`,
  );
  const folder = path.join(context.developmentRoot, 'tooling', 'verification');
  const output = {
    label: path.join(folder, 'fixture-gesture-label.png'),
    context: path.join(folder, 'fixture-gesture-context.png'),
  };
  await checkGesture(context, 10000, output);
  const controlStyles = (root: string): string => `JSON.stringify(
    [...${root}.querySelectorAll('button[aria-pressed]')].map(button => {
      const style = getComputedStyle(button);
      return [button.getAttribute('aria-pressed'), style.backgroundColor, style.color,
        style.borderColor, style.borderRadius, style.fontSize, style.fontFamily, style.fontWeight,
        getComputedStyle(button.parentElement.querySelector('[role=status]')).fontFamily];
    }))`;
  const chatStyles = await evalString(
    shell,
    controlStyles("document.querySelector('.inline-result[data-live] .widget-content').shadowRoot"),
  );
  const label = nativeImage.createFromPath(output.label).getSize();
  const group = nativeImage.createFromPath(output.context).getSize();
  assert.ok(label.width > 0 && label.height > 0);
  assert.ok(
    group.width > 260 && group.height > label.height * 2 && group.height < 160,
    `Only the controls and distant status are saved: ${JSON.stringify({ label, group })}`,
  );
  assert.ok(await highlighted('Right'), 'Right edge stays highlighted after scrolling');
  assert.ok(await evalBool(shell, 'window.gestureClicked'), 'trusted click on the projection');
  assert.ok(
    await evalBool(
      shell,
      `document.querySelector('.inline-result[data-live] .widget-content').offsetHeight > document.querySelector('.chat-scroll').clientHeight`,
    ),
  );
  const left =
    "document.querySelector('[data-just-chat-result] iframe').contentDocument.querySelector('button')";
  const separated = `(() => {
    const buttons = document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot?.querySelectorAll('button[aria-pressed]');
    if (buttons?.length !== 2) return null;
    return buttons[0].getBoundingClientRect().top - buttons[1].getBoundingClientRect().top > document.querySelector('.chat-scroll').clientHeight;
  })()`;
  await editInlineResult(
    guest,
    until,
    'separate the buttons',
    `${left}.style.cssText = 'position:relative;top:1200px'`,
  );
  await until(() => evalBool(shell, separated), 'buttons are more than a viewport apart');
  const split = { ...output, context: path.join(folder, 'fixture-gesture-separated.png') };
  await checkGestureContrast(shell, split);
  const separate = nativeImage.createFromPath(split.context).getSize();
  assert.ok(
    separate.height > group.height && separate.height < 200,
    'distant buttons have separate rows',
  );
  await editInlineResult(guest, until, 'restore adjacent buttons', `${left}.style.cssText = ''`);
  await until(() => evalBool(shell, `${separated} === false`), 'both buttons are together again');
  await assert.rejects(
    checkGesture(context, 10000),
    /Initial control sample: .*"selected":true.*"initial":false/,
  );
  await evalVoid(
    shell,
    `window.cover = document.body.appendChild(document.createElement('div'));
    cover.style.cssText = 'position:fixed;inset:0;z-index:2147483647'`,
  );
  await assert.rejects(
    checkGesture(context, 600),
    /present but could not be clicked or read.*"hit":false/,
  );
  await evalVoid(
    shell,
    `window.vanishing = document.querySelector('.inline-result[data-live] .widget-content').shadowRoot.querySelector('button:nth-of-type(2)');
    vanishing.scrollIntoView = () => { vanishing.style.display = 'none'; }; void 0`,
  );
  await assert.rejects(
    checkGesture(context, 1000),
    /controls disappeared. Last seen: .*"hit":false/,
  );
  await evalVoid(
    shell,
    `vanishing.style.removeProperty('display'); delete vanishing.scrollIntoView;
    delete window.vanishing; cover.remove(); delete window.cover`,
  );
  await evalVoid(
    shell,
    `window.gestureHost = document.querySelector('.inline-result[data-live] .widget-content');
    gestureHost.style.transform = 'translateY(12px)'`,
  );
  await assert.rejects(checkGestureScroll(shell), /lost its place/);
  await evalVoid(
    shell,
    `gestureHost.style.transform = '';
    window.gestureLabel = gestureHost.shadowRoot.querySelector('button:nth-of-type(2) span');
    gestureLabel.style.setProperty('color', getComputedStyle(gestureLabel.parentElement).backgroundColor, 'important')`,
  );
  await assert.rejects(checkGestureContrast(shell), /low contrast/);
  await evalVoid(
    shell,
    `gestureLabel.style.removeProperty('color'); gestureLabel.style.opacity = '0'`,
  );
  await assert.rejects(checkGestureContrast(shell), /blends into/);
  // A projected ::before can paint a light selection behind a transparent label.
  await evalVoid(
    shell,
    `(() => {
    const button = gestureLabel.parentElement;
    button.parentElement.style.setProperty('background-color', '#111', 'important');
    button.style.setProperty('background-color', 'transparent', 'important');
    button.style.position = 'relative';
    const fill = document.createElement('span');
    fill.style.cssText = 'position:absolute;inset:0;background:rgb(237,237,237);pointer-events:none';
    button.prepend(fill);
    gestureLabel.style.cssText = 'position:relative;background:transparent;color:rgb(13,13,13)!important';
  })()`,
  );
  await checkGestureContrast(shell);
  await evalVoid(shell, `gestureLabel.style.setProperty('color', '#aaa', 'important')`);
  await assert.rejects(
    checkGestureContrast(shell),
    /low contrast: .*"bg":\[237,237,237\].*"fg":\[170,170,170\]/,
  );
  await evalVoid(
    shell,
    `(() => {
    const button = gestureLabel.parentElement;
    button.style.isolation = 'isolate';
    button.style.setProperty('color', '#0d0d0d', 'important');
    button.firstElementChild.style.zIndex = '-1';
    gestureLabel.replaceWith('Right edge');
  })()`,
  );
  await checkGestureContrast(shell);
  await evalVoid(
    shell,
    'delete window.gestureLabel; delete window.gestureHost; delete window.gestureClicked',
  );

  // The same guide in an opaque sandbox must be clickable and readable in
  // the composed window, including the status far below the selected label.
  await editInlineResult(
    guest,
    until,
    'replace the projected guide with a sandbox',
    `(() => {
    const frame = document.createElement('iframe');
    frame.sandbox = 'allow-scripts';
    frame.srcdoc = '<script>window.clicked=true</script>' + ${JSON.stringify(guide)};
    document.querySelector('[data-just-chat-result] iframe').replaceWith(frame);
  })()`,
  );
  await until(
    () => evalBool(shell, "Boolean(document.querySelector('.provider-surface[data-live-frame]'))"),
    'sandboxed gesture guide',
  );
  const first = await checkGesture(context, 10000, {
    label: path.join(folder, 'live-frame-gesture-label.png'),
    context: path.join(folder, 'live-frame-gesture-context.png'),
  });
  const live = await liveWidgetFrame(guest, shell);
  assert.ok(live);
  assert.equal(
    await evalString(live, controlStyles('document')),
    chatStyles,
    'the same controls use Unified Chat styles in a running guide and a filtered one',
  );
  await evalVoid(guest, 'window.holdReply = true');
  await dispatch('send', { id: session.record.id, text: 'Add a separate tablet gesture guide.' });
  await until(
    () => session.generating && session.panel === 'inline' && session.resultKey !== first.key,
    'the second guide is in its own reply',
  );
  // Both replies have the same about:srcdoc URL. The click must address
  // the correct frame even when Chromium lists the other target first.
  const phone = '<script>window.clicked=true</script>' + guide;
  const tablet = phone.replace('Phone', 'Tablet');
  await editInlineResult(
    guest,
    until,
    'finish the second guide',
    `(() => {
    const frame = document.createElement('iframe');
    frame.sandbox = 'allow-scripts';
    frame.srcdoc = ${JSON.stringify(tablet)};
    document.querySelector('[data-just-chat-result=inline] iframe').replaceWith(frame);
    window.finishReply();
  })()`,
  );
  await until(
    async () => !session.generating && Boolean(await liveWidgetFrame(guest, shell)),
    'the second guide is ready',
  );
  const second = await checkGesture(context, 10000, {
    label: path.join(folder, 'second-gesture-label.png'),
    context: path.join(folder, 'second-gesture-context.png'),
  });
  await checkEarlierGesture(guest, shell, first, second);

  // Gemini can include both guides in the follow-up. Both have identically
  // named buttons. Only the phone has a status when the controls appear.
  const delayedTablet =
    tablet +
    `<script>
    const arrow = name => {
      const icon = document.createElement('span');
      icon.setAttribute('aria-hidden', 'true');
      icon.style.cssText = "font: 20px/1 'Material Symbols Outlined', sans-serif; display: inline-block; width: 1em";
      icon.textContent = name;
      return icon;
    };
    left.prepend(arrow('west'));
    right.append(arrow('east'));
    for (const button of [left, right]) {
      button.style.cssText = 'display:inline-flex;align-items:center;gap:6px';
    }
    const statusLine = document.querySelector('[role=status]');
    statusLine.nextElementSibling.textContent = 'Practice heading west';
    statusLine.textContent = '';
    setTimeout(() => { statusLine.textContent = 'Left edge selected'; }, 1000);
  </script>`;
  await editInlineResult(
    guest,
    until,
    'repeat the phone guide beside the tablet',
    `(() => {
    const tablet = document.querySelector('[data-just-chat-result=inline] iframe');
    const phone = document.createElement('iframe');
    phone.sandbox = 'allow-scripts';
    phone.srcdoc = ${JSON.stringify(phone)};
    const newTablet = phone.cloneNode();
    newTablet.srcdoc = ${JSON.stringify(delayedTablet)};
    tablet.replaceWith(phone, newTablet);
  })()`,
  );
  const embeds =
    "document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot?.querySelectorAll('[data-embedded-widget]')";
  await until(() => evalBool(shell, `${embeds}?.length === 2`), 'both guides in the follow-up');
  await checkGesture(context, 10000, {
    label: path.join(folder, 'repeated-gesture-label.png'),
    context: path.join(folder, 'repeated-gesture-context.png'),
  });
  assert.equal(
    await evalString(shell, controlStyles(`${embeds}[1]`)),
    chatStyles,
    'a repeated guide uses the same typography and controls as the original',
  );
  assert.ok(
    await evalBool(
      shell,
      `(() => {
      const guide = ${embeds}[1];
      const icons = [...guide.querySelectorAll('button span[aria-hidden=true]')];
      return icons.length === 2 && icons.every((el, i) => {
        if (el.scrollWidth > el.clientWidth + 1) return false;
        if (!el.hasAttribute('data-icon-glyph')) return el.innerText === ['←', '→'][i];
        const icon = getComputedStyle(el);
        return icon.maskImage !== 'none' && icon.backgroundColor === getComputedStyle(el.closest('button')).color;
      }) && guide.querySelector('p + p')?.innerText === 'Practice heading west';
    })()`,
    ),
    'arrows fit beside their labels, loaded icons match the label color and ordinary directions remain text',
  );
  assert.ok(
    await evalBool(
      shell,
      `(() => {
    const [phone,tablet] = ${embeds};
    return phone.querySelector('p')?.innerText === 'Left edge selected' && tablet.querySelector('p')?.innerText === 'Right edge selected';
  })()`,
    ),
    'only the intended guide changed',
  );
}
