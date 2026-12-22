import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { app, powerMonitor } from 'electron';
import type { DockIcon } from '../shared/ipc.ts';

type Update = (fps: number, ...art: [] | [Buffer, boolean, boolean]) => void;

function isUpdate(value: unknown): value is Update {
  return typeof value === 'function';
}

export function createDockIcon(root: string) {
  const directory = app.isPackaged ? process.resourcesPath : path.join(root, 'dist/macos');
  let update: unknown;
  try {
    update = createRequire(import.meta.url)(path.join(directory, 'JustChatDock.node'));
  } catch (error) {
    // The bundled Lake icon is usable even if macOS refuses the native code.
    console.warn('Could not load Dock animation', error);
    return;
  }
  if (!isUpdate(update)) return;
  const draw = update;
  let motion = false;
  let replying = false;
  let locked = false;
  let suspended = false;
  let rate = 0;

  function speed(): number {
    if (!motion || locked || suspended) return 0;
    return replying ? 12 : 6;
  }

  function playback() {
    const next = speed();
    if (rate === next) return;
    rate = next;
    draw(rate);
  }

  powerMonitor.on('lock-screen', () => {
    locked = true;
    playback();
  });
  powerMonitor.on('unlock-screen', () => {
    locked = false;
    playback();
  });
  powerMonitor.on('suspend', () => {
    suspended = true;
    playback();
  });
  powerMonitor.on('resume', () => {
    suspended = false;
    playback();
  });
  app.once('will-quit', () => {
    motion = false;
    playback();
  });

  return {
    select(icon: DockIcon) {
      // Only a selection change reads an asset. Install the still before the
      // next event so a quick change followed by Quit keeps the last choice.
      try {
        const image =
          icon.scene === 'photo'
            ? Buffer.from(icon.pixels)
            : readFileSync(
                path.join(root, 'assets/dock', icon.style, `${icon.scene}-${icon.theme}.webp`),
              );
        motion = icon.motion;
        rate = speed();
        draw(rate, image, icon.scene === 'photo', app.isPackaged);
      } catch (error) {
        console.warn('Could not update Dock artwork', error);
      }
    },
    setReplying(active: boolean) {
      if (replying === active) return;
      replying = active;
      playback();
    },
  };
}
