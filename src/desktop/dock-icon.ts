import { createRequire } from 'node:module';
import path from 'node:path';
import { app, powerMonitor } from 'electron';
import { dockPlayback, type DockUpdate } from './dock-playback.ts';

function isUpdate(value: unknown): value is DockUpdate {
  return typeof value === 'function';
}

function loadDock(root: string): DockUpdate {
  const directory = app.isPackaged ? process.resourcesPath : path.join(root, 'dist/macos');
  const update: unknown = createRequire(import.meta.url)(path.join(directory, 'JustChatDock.node'));
  if (!isUpdate(update)) throw new TypeError('Invalid Dock module');
  return update;
}

export function createDockIcon(root: string) {
  try {
    return dockPlayback(root, app, powerMonitor, loadDock(root));
  } catch (error) {
    // The bundled Lake icon is usable even if macOS refuses the native code.
    console.warn('Could not load Dock animation', error);
    return;
  }
}
