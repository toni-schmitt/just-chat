import { execFile } from 'node:child_process';
import { copyFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const compile = promisify(execFile);
export const dockPlugIn = 'JustChatDockTile.docktileplugin';

// Node-API is ABI-stable. Only headers from the local Node installation are
// needed, even for the Intel release built by an Apple silicon runner.
export async function buildDock(root: string) {
  const requested = process.env['JUST_CHAT_ARCH']?.trim();
  const arch = requested?.length ? requested : process.arch;
  const arches = arch === 'universal' ? ['arm64', 'x86_64'] : [arch === 'x64' ? 'x86_64' : arch];
  const src = path.join(root, 'src/desktop/macos');
  const out = path.join(root, 'dist/macos');
  const plugin = path.join(out, dockPlugIn, 'Contents');
  await mkdir(path.join(plugin, 'MacOS'), { recursive: true });
  const flags = [
    ...arches.flatMap(name => ['-arch', name]),
    '-mmacosx-version-min=13.0',
    '-O2',
    '-Wall',
    '-fobjc-arc',
    '-bundle',
    '-framework',
    'AppKit',
    '-framework',
    'CoreGraphics',
    '-framework',
    'ImageIO',
  ];
  await Promise.all([
    compile('clang', [
      ...flags,
      '-I',
      path.resolve(path.dirname(process.execPath), '../include/node'),
      '-undefined',
      'dynamic_lookup',
      path.join(src, 'Dock.m'),
      path.join(src, 'DockArt.m'),
      '-o',
      path.join(out, 'JustChatDock.node'),
    ]),
    compile('clang', [
      ...flags,
      path.join(src, 'DockPlugIn.m'),
      '-o',
      path.join(plugin, 'MacOS', 'JustChatDockTile'),
    ]),
    copyFile(path.join(root, 'packaging/DockTile.plist'), path.join(plugin, 'Info.plist')),
  ]);
}
