import assert from 'node:assert/strict';
import { type WebContents } from 'electron';
import { dockIconSchema, dockPhotoSize, IPC_CHANNELS, type DockIcon } from '../src/shared/ipc.ts';
import { evalBool, evalString, evalVoid } from './eval-helpers.ts';
import { type UntilFn } from './inline-result.ts';

async function reloadPage(shell: WebContents): Promise<void> {
  const loaded = new Promise<void>(resolve => {
    shell.once('did-finish-load', () => {
      resolve();
    });
  });
  shell.reload();
  await loaded;
}

export async function checkWelcomeWhileDecoding(shell: WebContents, until: UntilFn): Promise<void> {
  // A hidden window can load the file but never get the frame needed by decode().
  shell.debugger.attach();
  try {
    await shell.debugger.sendCommand('Page.enable');
    await shell.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', {
      source: `{
        const decode = Image.prototype.decode;
        Image.prototype.decode = function () {
          if (!this.src.includes('/assets/stillwater/')) return decode.call(this);
          Image.prototype.decode = decode;
          return new Promise(resolve => {
            window.finishScene = () => resolve(decode.call(this));
          });
        };
      }`,
    });
    await reloadPage(shell);
    await until(
      () =>
        evalBool(
          shell,
          `typeof window.finishScene === 'function' && !document.getElementById('launch') &&
          document.querySelector('[data-action=setup-start]')?.checkVisibility()`,
        ),
      'a pending background decode cannot block setup',
    );
    await evalVoid(shell, 'window.finishScene(); delete window.finishScene');
  } finally {
    shell.debugger.detach();
  }
}

interface DockSelection {
  icon: DockIcon | undefined;
}

export async function checkLandscapes(shell: WebContents, until: UntilFn): Promise<void> {
  // The hidden run leaves the system Dock alone. Observe the actual selection
  // sent by the shell through the sandboxed preload, including after reloads.
  const dock: DockSelection = { icon: undefined };
  const receive = (_event: unknown, payload: unknown) => {
    dock.icon = dockIconSchema.safeParse(payload).data;
  };
  shell.ipc.on(IPC_CHANNELS.appDockIcon, receive);
  try {
    await checkBackgrounds(shell, until, dock);
  } finally {
    shell.ipc.removeListener(IPC_CHANNELS.appDockIcon, receive);
  }
}

async function checkBackgrounds(shell: WebContents, until: UntilFn, dock: DockSelection) {
  const checkDock = async (
    scene: 'lake' | 'meadow' | 'coast',
    theme: string,
    motion: boolean,
    style = 'painting',
  ) => {
    if (process.platform !== 'darwin') return;
    await until(
      () =>
        dock.icon?.scene === scene &&
        dock.icon.style === style &&
        dock.icon.theme === theme &&
        dock.icon.motion === motion,
      `Dock follows ${style} ${scene} at ${theme} with ${motion ? 'motion' : 'a still'}`,
    );
  };
  async function checkPhoto() {
    if (process.platform !== 'darwin') return;
    await until(() => dock.icon?.scene === 'photo', 'Dock receives the cropped photo');
    const icon = dock.icon;
    assert.ok(icon?.scene === 'photo');
    // Both sides of the square must come from the green center, even after
    // the original panorama has been resized and encoded as lossy WebP.
    for (const x of [dockPhotoSize / 8, (dockPhotoSize * 7) / 8]) {
      const offset = (dockPhotoSize ** 2 / 2 + x) * 4;
      const [red = 255, green = 0, blue = 255, alpha] = icon.pixels.subarray(offset, offset + 4);
      assert.ok(red < 50 && green > 200 && blue < 50 && alpha === 255, 'centered Dock photo');
    }
  }
  async function reload() {
    dock.icon = undefined;
    await reloadPage(shell);
    await until(() => visible('.scene-options'), 'background settings after reload');
  }
  const click = (selector: string) =>
    evalVoid(shell, `document.querySelector('${selector}').click()`);
  const visible = (selector: string) =>
    evalBool(shell, `document.querySelector('${selector}')?.checkVisibility()`);
  const setStrength = (value: number) =>
    evalVoid(
      shell,
      `{
        const range = document.querySelector('#chat-strength');
        range.valueAsNumber = ${String(value)};
        range.dispatchEvent(new Event('input', { bubbles: true }));
        range.dispatchEvent(new Event('change', { bubbles: true }));
      }`,
    );
  await click('.scene-switch');
  await until(() => visible('.photo-upload'), 'background settings');
  // An existing profile predates both the style and the motion preference.
  await evalVoid(
    shell,
    `localStorage.setItem('stillwater.appearance',
    JSON.stringify({scene:'meadow',strength:65,large:true}))`,
  );
  await reload();
  assert.ok(
    await evalBool(
      shell,
      `document.body.matches('[data-scene=meadow][data-style=normal].large-chat')
    && document.querySelector('#chat-strength').value === '65'
    && !document.querySelector('.painting')`,
    ),
  );
  assert.ok(
    await evalBool(
      shell,
      `(() => {
        const range = document.querySelector('#chat-strength');
        const label = range.labels[0];
        const output = document.querySelector('.strength output');
        label?.click();
        return document.activeElement === range && label?.textContent.trim() === 'Background in chats'
          && output.htmlFor.contains(range.id) && output.value === '65%';
      })()`,
    ),
    'the background label names and focuses the slider, with a separate percentage',
  );
  await click('#large-text');
  const media = (theme: string, motion = 'no-preference') =>
    shell.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: [
        { name: 'prefers-color-scheme', value: theme },
        { name: 'prefers-reduced-motion', value: motion },
      ],
    });
  async function checkAlternate(scene: string, light: string, style: 'normal' | 'painting') {
    const other = light === 'dusk' ? 'sunrise' : 'dusk';
    const asset =
      style === 'painting' ? `painting/${scene}-${other}.png` : `${scene}-${other}.webp`;
    assert.ok(
      await evalBool(
        shell,
        `(() => {
          const preload = getComputedStyle(document.body, '::after');
          return preload.backgroundImage.includes('/stillwater/${asset}') &&
            preload.width === '0px' && preload.height === '0px';
        })()`,
      ),
      `${style} ${scene} keeps ${other} ready without painting a second layer`,
    );
  }
  const painting = async (scene: string, light: string) => {
    await until(
      () =>
        evalBool(
          shell,
          `
    document.body.matches('[data-scene=${scene}][data-style=painting]') &&
    document.querySelectorAll('canvas.painting').length===1 &&
    document.querySelector('.painting').dataset.theme==='${light}' &&
    getComputedStyle(document.querySelector('.painting')).pointerEvents === 'none' &&
    getComputedStyle(document.querySelector('.painting')).visibility === 'visible' &&
    getComputedStyle(document.querySelector('button[data-scene=${scene}] span')).backgroundImage.includes('/cards/painting/${scene}-${light}.webp')
  `,
        ),
      `${scene} painting and thumbnail at ${light}`,
    );
    await checkAlternate(scene, light, 'painting');
    // The compositor can present a worker frame after the acknowledgement.
    // Check the open sky in the actual canvas before comparing frames.
    await until(async () => Boolean(await sample()), `${scene} presented at ${light}`);
  };
  const stillPainting = async (scene: string, light: string) => {
    await until(
      () =>
        evalBool(
          shell,
          `(() => {
        const art = getComputedStyle(document.body).backgroundImage;
        const card = document.querySelector('button[data-scene=${scene}][aria-pressed=true] span');
        return document.body.matches('[data-scene=${scene}][data-style=painting]') &&
          !document.querySelector('.painting') &&
          art.includes('/painting/${scene}-${light}.png') &&
          art.includes('/painting/rest/${scene}-${light}.webp') &&
          getComputedStyle(card).backgroundImage.includes('/cards/painting/${scene}-${light}.webp');
      })()`,
        ),
      `${scene} retains its full-size first frame at ${light} without an animation canvas`,
    );
    await checkAlternate(scene, light, 'painting');
  };
  const sample = () =>
    evalString(
      shell,
      `(() => {
        const canvas = document.querySelector('.painting');
        const sample = document.createElement('canvas');
        sample.width = 144;
        sample.height = 96;
        const ctx = sample.getContext('2d');
        ctx.drawImage(canvas, 0, 0, 144, 96);
        const [red, , , alpha] = ctx.getImageData(72, 10, 1, 1).data;
        if (!alpha || (red > 145) !== (canvas.dataset.theme === 'sunrise')) return '';
        return sample.toDataURL();
      })()`,
    );
  shell.debugger.attach();
  try {
    for (const [mode, light] of [
      ['dark', 'dusk'],
      ['light', 'sunrise'],
    ] as const) {
      await media(mode);
      for (const scene of ['lake', 'meadow', 'coast'] as const) {
        await click(`button[data-scene=${scene}]`);
        await until(
          () =>
            evalBool(
              shell,
              `(() => {
          const style = getComputedStyle(document.body);
          const card = document.querySelector('button[data-scene=${scene}][aria-pressed=true] span');
          const image = '/stillwater/${scene}-${light}.webp';
          return card && getComputedStyle(card).backgroundImage.includes('/stillwater/cards/${scene}-${light}.webp')
            && style.backgroundImage.includes(image) && style.backgroundSize.endsWith('cover')
            && !document.querySelector('.painting');
        })()`,
            ),
          `Normal ${scene} and thumbnail at ${light} use a single static landscape`,
        );
        await checkAlternate(scene, light, 'normal');
        await checkDock(scene, light, true, 'normal');
      }
    }
    // Cover a newly selected scene before its first animation frame. A
    // paused worker would still pay for both bitmaps and the simulation.
    await evalVoid(
      shell,
      `{
        const WorkerClass = window.Worker;
        window.startedPaintings = 0;
        window.Worker = class extends WorkerClass {
          constructor(...args) {
            super(...args);
            window.startedPaintings++;
          }
        };
        window.restoreWorker = () => {
          window.Worker = WorkerClass;
          delete window.startedPaintings;
          delete window.restoreWorker;
        };
        document.querySelector('input[name=landscape-style][value=painting]').click();
        document.querySelector('#history-toggle').click();
      }`,
    );
    try {
      await until(
        () => evalBool(shell, "document.body.classList.contains('history-open')"),
        'History opens before the painting starts',
      );
      await stillPainting('coast', 'sunrise');
      assert.ok(await evalBool(shell, 'window.startedPaintings === 0'));
      await click('#history-toggle');
      await painting('coast', 'sunrise');
      await click('#history-toggle');
      await until(
        () => evalBool(shell, "document.body.classList.contains('history-open')"),
        'History covers the moving painting',
      );
      await click('#history-toggle');
      await until(
        () => evalBool(shell, "!document.body.classList.contains('history-open')"),
        'back to the same painting',
      );
      assert.ok(await evalBool(shell, 'window.startedPaintings === 1'));
    } finally {
      await evalVoid(shell, 'window.restoreWorker()');
    }
    for (const scene of ['coast', 'lake', 'meadow']) {
      if (scene !== 'coast') await click(`button[data-scene=${scene}]`);
      await painting(scene, 'sunrise');
      const start = await sample();
      await until(async () => (await sample()) !== start, `${scene} is moving`);
      await evalVoid(shell, "window.dispatchEvent(new Event('blur'))");
      await media('dark');
      await painting(scene, 'dusk');
      const paused = await sample();
      await new Promise(resolve => setTimeout(resolve, 240));
      assert.ok(paused && (await sample()) === paused, `${scene} stays still while inactive`);
      await evalVoid(shell, "window.dispatchEvent(new Event('focus'))");
      await until(async () => (await sample()) !== paused, `${scene} resumes on focus`);
      await media('light');
      await painting(scene, 'sunrise');
    }
    await setStrength(0);
    // A frame drawn just before the pause can still arrive, so one late
    // frame only restarts the wait. A painting that keeps moving never holds
    // still for three samples.
    let hidden = '';
    await until(async () => {
      const first = await sample();
      await new Promise(resolve => setTimeout(resolve, 240));
      const second = await sample();
      await new Promise(resolve => setTimeout(resolve, 240));
      hidden = await sample();
      return Boolean(hidden) && first === second && second === hidden;
    }, 'no moving frames behind a fully opaque chat');
    await setStrength(65);
    // One changed frame could be that late one. Two show that it moves again.
    let moved = '';
    await until(async () => {
      const now = await sample();
      if (!now || now === hidden || now === moved) return false;
      if (moved) return true;
      moved = now;
      return false;
    }, 'visible painting resumes moving');
    await media('light', 'reduce');
    await until(
      () =>
        evalBool(shell, `document.querySelector('#painting-motion:disabled:not(:checked)')!==null`),
      'system reduced motion',
    );
    await stillPainting('meadow', 'sunrise');
    await checkDock('meadow', 'sunrise', false);
    await media('dark', 'reduce');
    await stillPainting('meadow', 'dusk');
    await checkDock('meadow', 'dusk', false);
    await media('dark');
    await until(
      () => evalBool(shell, `document.querySelector('#painting-motion:enabled:checked')!==null`),
      'restored motion preference',
    );
    await painting('meadow', 'dusk');
    await checkDock('meadow', 'dusk', true);
    const resumed = await sample();
    await until(async () => (await sample()) !== resumed, 'resumed motion');
    await click('#painting-motion');
    await checkDock('meadow', 'dusk', false);
    await reload();
    await stillPainting('meadow', 'dusk');
    await checkDock('meadow', 'dusk', false);
    assert.ok(
      await evalBool(
        shell,
        `document.querySelector('#painting-motion:enabled:not(:checked)')!==null`,
      ),
    );
    await click('input[name=landscape-style][value=normal]');
    await until(
      () =>
        evalBool(
          shell,
          `document.body.matches('[data-scene=meadow][data-style=normal]') && !document.querySelector('.painting')`,
        ),
      'Normal replaces the painting with the photo',
    );
    await click('input[name=landscape-style][value=painting]');
    await click('button[data-scene=lake]');
    await click('button[data-scene=coast]');
    await stillPainting('coast', 'dusk');
    await click('#painting-motion');
    await painting('coast', 'dusk');
    await checkDock('coast', 'dusk', true);
  } finally {
    shell.debugger.detach();
  }
  await click('#large-text');
  await setStrength(55);
  const importPhoto = () =>
    evalVoid(
      shell,
      `(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 3000;
      canvas.height = 300;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ff0000';
      ctx.fillRect(0, 0, 3000, 300);
      ctx.fillStyle = '#00ff00';
      ctx.fillRect(1350, 0, 300, 300);
      const source = await new Promise(resolve => canvas.toBlob(resolve));
      const files = new DataTransfer();
      files.items.add(new File([source], 'landscape.png', { type: 'image/png' }));
      const input = document.querySelector('#photo-file');
      input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`,
    );
  await importPhoto();
  await until(() => visible('.photo-remove'), 'imported the local photo');
  assert.ok(!(await visible('.painting')));
  await checkPhoto();
  await reload();
  await until(() => visible('.photo-remove'), 'photo settings after reload');
  await checkPhoto();
  assert.ok(
    await evalBool(
      shell,
      `(async () => {
        const photo = document.querySelector('body > .local-photo');
        const tile = document.querySelector('button[data-scene=photo] .local-photo');
        await Promise.all([photo.decode(), tile.decode()]);
        return photo.naturalWidth === 2048 && photo.src === localStorage.getItem('stillwater.photo') &&
          photo.src === tile.src && photo.checkVisibility() && tile.checkVisibility() &&
          getComputedStyle(photo).objectFit === 'cover' && !document.body.style.getPropertyValue('--photo') &&
          getComputedStyle(document.body, '::after').backgroundImage === 'none' &&
          document.body.classList.contains('large-chat') && !document.querySelector('.painting') &&
          document.querySelector('#large-text').checked &&
          document.querySelector('#chat-strength').value === '55';
      })()`,
    ),
    'restored the resized photo, chat strength and text size',
  );
  // Remove the old photo during the replacement's final asynchronous read.
  await evalVoid(
    shell,
    `(() => {
      const read = FileReader.prototype.readAsDataURL;
      FileReader.prototype.readAsDataURL = function (file) {
        FileReader.prototype.readAsDataURL = read;
        this.addEventListener('loadend', () => { window.replacementFinished = true; });
        read.call(this, file);
        document.querySelector('.photo-remove').click();
      };
    })()`,
  );
  await importPhoto();
  await until(
    () => evalBool(shell, 'window.replacementFinished'),
    'finished reading the replacement photo',
  );
  await evalVoid(shell, 'delete window.replacementFinished');
  assert.ok(
    await evalBool(
      shell,
      "document.body.dataset.scene === 'lake' && !localStorage.getItem('stillwater.photo') && !document.querySelector('.local-photo')",
    ),
    'a pending replacement cannot restore a removed photo',
  );
  shell.debugger.attach();
  try {
    // Removing a photo restores the painting even when the host disables motion.
    await media('light', 'reduce');
    await stillPainting('lake', 'sunrise');
    await checkDock('lake', 'sunrise', false);
    await media('light');
    await painting('lake', 'sunrise');
    await click('input[name=landscape-style][value=normal]');
    await click('#large-text');
    await setStrength(70);
    await click('[data-action=done]');
    await until(() => visible('.launcher-list'), 'back to cards after editing appearance');
    for (const [mode, image, target] of [
      ['dark', 'dusk', 'Sunrise'],
      ['light', 'sunrise', 'Dusk'],
    ] as const) {
      await media(mode);
      await checkDock('lake', image, true, 'normal');
      await until(
        () =>
          evalBool(
            shell,
            `getComputedStyle(document.body).backgroundImage.includes('/lake-${image}.webp') &&
              document.querySelector('[data-action=theme]').innerText.trim() === '${target}'`,
          ),
        `the ${image} landscape offers a switch to ${target}`,
      );
    }
  } finally {
    shell.debugger.detach();
  }
}
