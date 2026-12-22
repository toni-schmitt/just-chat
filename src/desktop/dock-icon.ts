import { statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { app, powerMonitor } from 'electron';
import { dockLandscapeSchema } from '../shared/ipc.ts';
import { dockArtwork, dockPlayback, type DockUpdate } from './dock-playback.ts';

function isUpdate(value: unknown): value is DockUpdate {
  return typeof value === 'function';
}

function loadDock(root: string): DockUpdate {
  const directory = app.isPackaged ? process.resourcesPath : path.join(root, 'dist/macos');
  const update: unknown = createRequire(import.meta.url)(path.join(directory, 'JustChatDock.node'));
  if (!isUpdate(update)) throw new TypeError('Invalid Dock module');
  return update;
}

// Load the native module without installing a tile or changing the saved icon.
export function checkDockPackage(root: string) {
  const plugins = app.isPackaged
    ? path.join(process.resourcesPath, '../PlugIns')
    : path.join(root, 'dist/macos');
  const contents = path.join(plugins, 'JustChatDockTile.docktileplugin/Contents');
  const files: string[] = [];
  const { shape } = dockLandscapeSchema;
  for (const style of shape.style.options) {
    for (const scene of shape.scene.options) {
      for (const theme of shape.theme.options) {
        files.push(dockArtwork(root, { style, scene, theme }));
      }
    }
  }
  for (const file of [
    path.join(contents, 'Info.plist'),
    path.join(contents, 'MacOS/JustChatDockTile'),
    ...files,
  ]) {
    const stat = statSync(file);
    if (!stat.isFile() || !stat.size) throw new Error(`Invalid Dock resource: ${file}`);
  }
  return { draw: loadDock(root), files };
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
