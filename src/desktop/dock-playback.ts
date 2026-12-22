import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { DockIcon } from '../shared/ipc.ts';

export type DockUpdate = (fps: number, ...art: [] | [Buffer, boolean, boolean]) => void;

type Landscape = Exclude<DockIcon, { scene: 'photo' }>;

export function dockArtwork(root: string, { style, scene, theme }: Omit<Landscape, 'motion'>) {
  return path.join(root, 'assets/dock', style, `${scene}-${theme}.webp`);
}

interface DockApp {
  readonly isPackaged: boolean;
  once(event: 'will-quit', run: () => void): void;
}

interface DockPower {
  on(event: 'lock-screen' | 'unlock-screen' | 'suspend' | 'resume', run: () => void): void;
}

export function dockPlayback(
  root: string,
  app: DockApp,
  powerMonitor: DockPower,
  draw: DockUpdate,
) {
  let motion = false;
  let replying = false;
  let locked = false;
  let suspended = false;
  let rate = 0;

  function speed(animate: boolean): number {
    if (!animate || locked || suspended) return 0;
    return replying ? 12 : 6;
  }

  function playback() {
    const next = speed(motion);
    if (rate === next) return;
    draw(next);
    rate = next;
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
          icon.scene === 'photo' ? Buffer.from(icon.pixels) : readFileSync(dockArtwork(root, icon));
        const next = speed(icon.motion);
        draw(next, image, icon.scene === 'photo', app.isPackaged);
        // A failed decode leaves the previous scene and its timer installed.
        motion = icon.motion;
        rate = next;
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
