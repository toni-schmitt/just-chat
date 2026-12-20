import assert from 'node:assert/strict';
import type { WebContents } from 'electron';
import { z } from 'zod';
import { clickLiveWidget } from './claude-sailfish.ts';
import { evalBool, evalSchema, evalString, evalVoid } from './eval-helpers.ts';
import { captureGuideImages } from './guide-images.ts';
import {
  editInlineResult,
  liveWidgetFrame,
  readInlineResult,
  type UntilFn,
} from './inline-result.ts';

const diagramRenderSchema = z.object({ width: z.number(), png: z.string() });

// Force the provider to replace a streaming response with a fresh DOM node,
// leaving several compositor frames between removal and reattachment.
export async function checkWidgetHandoff(
  guest: WebContents,
  shell: WebContents,
  until: UntilFn,
  imageOutput: string,
): Promise<void> {
  await editInlineResult(
    guest,
    until,
    'gesture controls replace the inline result',
    `(() => {
      const root = document.querySelector('[data-just-chat-result=inline]');
      const card = document.createElement('section');
      card.innerHTML = '<h3>Gesture controls</h3><input id="quick-events" type="checkbox"><label for="quick-events">Quick Events</label>';
      root.replaceChildren(card);
    })()`,
  );
  const surface =
    "document.querySelector('.inline-result[data-live][data-projected]')?.querySelector('.widget-content')";
  await until(
    () => evalBool(shell, `Boolean(${surface}?.shadowRoot.querySelector('label'))`),
    'projected controls on the chat surface',
  );
  await evalVoid(
    shell,
    `window.testCard = ${surface}; testCard.shadowRoot.querySelector('label').click()`,
  );
  await until(
    () => evalBool(guest, "document.querySelector('#quick-events').checked"),
    'clicking the label toggles the real control',
  );
  await editInlineResult(
    guest,
    until,
    'the inline result is replaced with a fresh node',
    `(() => {
      const old = document.querySelector('[data-just-chat-result=inline]');
      const replacement = old.cloneNode(true);
      replacement.removeAttribute('popover'); replacement.removeAttribute('data-just-chat-result');
      old.replaceWith(replacement);
    })()`,
  );
  await until(
    async () =>
      (await evalBool(
        guest,
        "Boolean(document.querySelector('[data-just-chat-result=inline] #quick-events'))",
      )) && (await evalBool(shell, `Boolean(${surface})`)),
    'replacement answer mounted',
  );
  assert.ok(
    await evalBool(
      shell,
      `testCard === ${surface} && testCard.checkVisibility() && testCard.shadowRoot.querySelector('input').checked`,
    ),
  );
  await editInlineResult(
    guest,
    until,
    'shadow preview is added to the inline result',
    `(() => {
      const parent = document.createElement('div'), root = parent.attachShadow({ mode: 'open' });
      root.innerHTML = '<button>Preview</button><p>Diagram</p>';
      root.querySelector('button').onclick = () => setTimeout(() => root.querySelector('p').textContent = 'Source code', 220);
      document.querySelector('[data-just-chat-result=inline]').append(parent);
    })()`,
  );
  await until(
    () => evalBool(shell, "testCard.shadowRoot.querySelector('button')?.textContent === 'Preview'"),
    'shadow preview appears',
  );
  await evalVoid(shell, "testCard.shadowRoot.querySelector('button').click()");
  await until(
    () => evalBool(shell, "testCard.shadowRoot.querySelector('p')?.textContent === 'Source code'"),
    'async shadow preview updates locally',
  );

  // Display the same small SVG larger than its intrinsic viewport, as a
  // provider would on a Retina screen. Compare the actual projected pixels
  // to the browser's rendering at that size, then resize the existing image.
  const diagram =
    '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="100" viewBox="0 0 80 100"><rect width="80" height="100" fill="white"/><rect x="15.25" y="8" width="48" height="84" rx="6" fill="#abc" stroke="#123" stroke-width="0.45"/><text x="20" y="30" font-size="5.5">Top edge</text></svg>';
  await editInlineResult(
    guest,
    until,
    'diagram is added to the inline result',
    `(() => {
      const image = new Image(); image.id = 'phone-resolution';
      image.src = ${JSON.stringify('data:image/svg+xml,' + encodeURIComponent(diagram))};
      document.querySelector('[data-just-chat-result=inline]').append(image);
    })()`,
  );

  for (const [width, density] of [
    [240, 1],
    [360, 2],
  ] as const) {
    for (const contents of [guest, shell]) {
      contents.debugger.attach();
      await contents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
        width: 0,
        height: 0,
        deviceScaleFactor: density,
        mobile: false,
      });
    }
    try {
      await evalVoid(
        guest,
        `document.querySelector('#phone-resolution').style.width = '${String(width)}px'`,
      );
      const original = await evalSchema(
        guest,
        `(async () => {
          const image = document.querySelector('#phone-resolution'); await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(${String(width)} * devicePixelRatio);
          canvas.height = Math.round(canvas.width * 1.25);
          canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
          return { width: canvas.width, png: canvas.toDataURL() };
        })()`,
        diagramRenderSchema,
      );
      await until(
        () =>
          evalBool(
            shell,
            `testCard.shadowRoot.querySelector('#phone-resolution')?.naturalWidth === ${String(original.width)}`,
          ),
        'display-resolution diagram',
      );
      const pixels = await evalString(
        shell,
        "testCard.shadowRoot.querySelector('#phone-resolution').src",
      );
      assert.equal(
        pixels === original.png,
        true,
        'the unified diagram matches direct browser rendering after resize',
      );
      assert.equal(original.width, width * density);
      if (density === 2) {
        // The rendered pixels can arrive before the source webview has
        // resized to fit them. Capture only once the full diagram fits.
        await until(
          () =>
            evalBool(
              guest,
              `(() => {
                const image = document.querySelector('[data-just-chat-result=inline] #phone-resolution');
                const box = image?.getBoundingClientRect();
                return Boolean(box && box.width === ${String(width)} && box.height === ${String(width * 1.25)} &&
                  box.top >= 0 && box.left >= 0 && box.bottom <= innerHeight && box.right <= innerWidth);
              })()`,
            ),
          'the source viewport fits the full display-resolution diagram',
        );
        const imageCheck = await captureGuideImages(guest, shell, imageOutput, until);
        assert.ok(
          imageCheck.source.rect &&
            imageCheck.local.rect &&
            imageCheck.source.images?.length &&
            imageCheck.local.images?.length,
          `both image samples saved: ${JSON.stringify(imageCheck)}`,
        );
      }
    } finally {
      for (const contents of [guest, shell]) {
        await contents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
        contents.debugger.detach();
      }
    }
  }

  // A photo gallery can arrive after the phone and its controls already work.
  // Use dense image data so even one uncompressed photo exceeds the IPC limit.
  await evalVoid(
    shell,
    `window.lostGuide = false;
    window.handoffWatch = new MutationObserver(records => {
      if (!testCard.isConnected || records.some(r => r.attributeName === 'data-projected' && r.oldValue === '')) window.lostGuide = true;
    });
    handoffWatch.observe(testCard.parentElement, { childList: true, attributes: true, attributeOldValue: true, attributeFilter: ['data-projected'] })`,
  );
  const bytes = await readInlineResult(
    guest,
    until,
    'late photos are added to the inline result',
    `(() => {
      const root = document.querySelector('[data-just-chat-result=inline]');
      const canvas = document.createElement('canvas'); canvas.width = 960; canvas.height = 800;
      const ctx = canvas.getContext('2d'), pixels = ctx.createImageData(960, 800);
      let seed = 1;
      for (let i = 0; i < pixels.data.length; i += 4) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        pixels.data.set([seed >>> 24, (seed >>> 16) & 255, (seed >>> 8) & 255, 255], i);
      }
      ctx.putImageData(pixels, 0, 0);
      const src = canvas.toDataURL();
      for (const label of ['Reference phone', 'Reference gestures']) {
        const photo = new Image(); photo.alt = label; photo.style.width = '240px'; photo.src = src; root.append(photo);
      }
      root.append(Object.assign(document.createElement('p'), { textContent: 'End of gesture guide' }));
      return src.length;
    })()`,
    z.number(),
  );
  assert.ok(bytes > 1600000);
  await until(
    () =>
      evalBool(
        shell,
        `testCard.shadowRoot.querySelectorAll('img[alt^=Reference]').length === 2 &&
        [...testCard.shadowRoot.querySelectorAll('img[alt^=Reference]')].every(img => img.naturalWidth > 0) &&
        testCard.shadowRoot.textContent.includes('End of gesture guide') && !testCard.parentElement.hasAttribute('data-partial')`,
      ),
    'both late photos and final paragraph appear in the unified guide',
  );
  await editInlineResult(
    guest,
    until,
    'protected photo is added to the inline result',
    `(async () => {
      const img = new Image(); img.alt = 'External reference photo'; img.width = 100; img.height = 100;
      img.src = 'https://pictures.example/fixture-reference.png';
      document.querySelector('[data-just-chat-result=inline]').append(img);
      await img.decode();
    })()`,
  );
  await until(
    () =>
      evalBool(
        shell,
        `testCard.parentElement.hasAttribute('data-partial') && testCard.shadowRoot.textContent.includes('External reference photo') &&
        testCard.closest('article').querySelector('.partial-original').checkVisibility()`,
      ),
    'a protected photo keeps its description and original accessible',
  );
  await evalVoid(shell, "testCard.shadowRoot.querySelector('label').click()");
  await until(
    () => evalBool(guest, "!document.querySelector('#quick-events').checked"),
    'guide controls still reach the provider after the photos load',
  );
  await evalVoid(guest, 'document.querySelector(\'img[alt="External reference photo"]\').remove()');
  await until(
    () => evalBool(shell, "!testCard.parentElement.hasAttribute('data-partial')"),
    'full projection recovers when the inaccessible image is removed',
  );
  assert.ok(
    await evalBool(shell, `(handoffWatch.disconnect(), !lostGuide && testCard === ${surface})`),
    'the streaming guide stayed mounted through finalization',
  );

  const finishDocument = `<button id="finish">Finish guide</button><script>
    document.querySelector('#finish').onclick = () => {
      document.body.replaceChildren();
      setTimeout(() => {
        const button = document.createElement('button'); button.textContent = 'Change screen';
        button.onclick = () => button.textContent = 'Locked';
        const phone = new Image(); phone.alt = 'Final phone'; phone.width = 240;
        phone.src = ${JSON.stringify('data:image/svg+xml,' + encodeURIComponent(diagram))};
        const photo = new Image(); photo.alt = 'Phone reference'; photo.src = 'https://pictures.example/fixture-reference.png';
        document.body.append(button, phone, photo, 'Final gesture table');
      }, 180);
    };
  </script>`;

  const modes: readonly (boolean | 'nested')[] = [false, true, 'nested'];
  for (const sandboxed of modes) {
    await editInlineResult(
      guest,
      until,
      `embedded gesture replaces the inline result (sandbox=${String(sandboxed)})`,
      `(() => {
        const root = document.querySelector('[data-just-chat-result=inline]');
        const f = document.createElement('iframe');
        if (${JSON.stringify(sandboxed)}) f.setAttribute('sandbox', 'allow-scripts');
        const contents = '<style>body{background:#111;color:#fff}button{background:#eee;color:#111}</style><button onclick="this.textContent=123">Switch gesture</button><p>Swipe down for the Top Menu</p>';
        const kind = ${JSON.stringify(sandboxed)};
        const html = kind === 'nested' ? '<iframe sandbox="allow-scripts" src="data:text/html,' + encodeURIComponent(contents + ${JSON.stringify(finishDocument)}) + '"></iframe>' : contents;
        if (kind) f.src = URL.createObjectURL(new Blob([html], { type: 'text/html' })); else f.srcdoc = html;
        root.replaceChildren(f);
      })()`,
    );
    if (!sandboxed) {
      await until(
        () =>
          evalBool(
            shell,
            "testCard.shadowRoot.querySelector('button')?.textContent === 'Switch gesture'",
          ),
        'the same-origin guide renders inside the unified card',
      );
      assert.ok(
        await evalBool(
          shell,
          "Boolean(document.querySelector('.provider-surface[data-layout-source]'))",
        ),
      );
      await evalVoid(shell, "testCard.shadowRoot.querySelector('button').click()");
      await until(
        () => evalBool(shell, "testCard.shadowRoot.querySelector('button')?.textContent === '123'"),
        'the filtered same-origin guide responds',
      );
      continue;
    }
    await until(
      async () => {
        const frame = await liveWidgetFrame(guest, shell);
        return Boolean(
          frame &&
          (await evalBool(
            frame,
            "document.querySelector('button')?.textContent === 'Switch gesture'",
          )),
        );
      },
      `the sandboxed guide renders in place (${String(sandboxed)})`,
    );
    const frame = await liveWidgetFrame(guest, shell);
    assert.ok(frame);
    await clickLiveWidget(guest, shell, frame, "document.querySelector('button')");
    await until(
      () => evalBool(frame, "document.querySelector('button')?.textContent === '123'"),
      'embedded gesture responds to trusted input',
    );
    if (sandboxed === 'nested') {
      await clickLiveWidget(guest, shell, frame, "document.querySelector('#finish')");
      await until(
        () =>
          evalBool(
            frame,
            `document.body.innerText.includes('Final gesture table') &&
          document.querySelector('img[alt="Phone reference"]')?.naturalWidth > 0 &&
          document.querySelector('img[alt="Final phone"]')?.src.startsWith('data:image/svg+xml,') &&
          document.querySelector('img[alt="Final phone"]').getBoundingClientRect().width === 240`,
          ),
        'the same live document shows the new table, sharp diagram and original protected photo',
      );
      await clickLiveWidget(guest, shell, frame, "document.querySelector('button')");
      await until(
        () => evalBool(frame, "document.querySelector('button').textContent === 'Locked'"),
        'the new final control responds after the document was briefly empty',
      );
    }
  }

  for (const action of ['home', 'privacy', 'return']) {
    await evalVoid(
      shell,
      `document.querySelector('[data-action="${action}"]:not([hidden])').click()`,
    );
    const inChat = action === 'return';
    await until(
      () =>
        evalBool(
          shell,
          `testCard.checkVisibility({ visibilityProperty: true, opacityProperty: true }) === ${String(inChat)}`,
        ),
      `the projected card follows conversation visibility on ${action}`,
    );
  }

  await editInlineResult(
    guest,
    until,
    'tall visualizations replace the inline result',
    `(() => {
      const root = document.querySelector('[data-just-chat-result=inline]');
      const text = document.createElement('p'); text.className = 'markdown'; text.textContent = 'Gesture guide';
      root.replaceChildren(text);
      for (const title of ['Gesture map', 'Banner timeline']) {
        const frame = document.createElement('iframe'); frame.title = title;
        frame.style.height = '1100px'; frame.srcdoc = '<canvas width="90" height="50"></canvas>'; root.append(frame);
      }
    })()`,
  );
  await until(
    () =>
      evalBool(
        shell,
        `(() => {
          const slot = document.querySelector('.inline-result[data-live]');
          return Boolean(slot?.innerText.includes('Banner timeline') && slot.innerText.includes('Gesture map') &&
            !slot.hasAttribute('data-projected') && slot.clientHeight < 400 &&
            !document.querySelector('webview').checkVisibility({ opacityProperty: true }));
        })()`,
      ),
    'unavailable visualizations preserve both titles without a blank browser-sized gap',
  );
}
