import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packager } from '@electron/packager';
import { z } from 'zod';

function envOrDefault(name: string, fallback: string): string {
  const value = process.env[name];
  if (!value?.trim()) return fallback;
  return value;
}

const require = createRequire(import.meta.url);
const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electronPkgPath = require.resolve('electron/package.json');
const electronPkgSchema = z.object({ version: z.string() });
const version = electronPkgSchema.parse(
  JSON.parse(await readFile(electronPkgPath, 'utf8')),
).version;

const iconByPlatform: Readonly<Record<string, string>> = {
  darwin: 'icon.icns',
  win32: 'icon.ico',
};
const iconFile = iconByPlatform[process.platform] ?? 'icon.png';

const bundledFiles =
  /^\/(?:package\.json$|assets(?:$|\/)|dist(?:$|\/(?:desktop|preload|renderer)(?:$|\/)|\/test(?:$|\/(?:private-providers\.js|sailfish-gesture-guide\.md)$)))/;

const packagerPlatformSchema = z.enum(['darwin', 'linux', 'win32', 'mas']);
const packagerArchSchema = z.enum(['ia32', 'x64', 'armv7l', 'arm64', 'universal']);
const targetPlatform = packagerPlatformSchema.parse(process.platform);
const targetArch = packagerArchSchema.parse(envOrDefault('JUST_CHAT_ARCH', process.arch));

const output = await packager({
  dir: source,
  name: 'Just Chat',
  appBundleId: 'io.github.toni-schmitt.just-chat',
  electronVersion: version,
  download: {
    cacheRoot: envOrDefault('electron_config_cache', path.join(source, '.local', 'electron-cache')),
  },
  platform: targetPlatform,
  arch: targetArch,
  icon: path.join(source, 'assets', iconFile),
  out: envOrDefault('JUST_CHAT_RELEASE_DIR', path.join(source, 'release')),
  tmpdir: path.join(source, '.local', 'package-tmp'),
  overwrite: true,
  ignore: file => Boolean(file) && !bundledFiles.test(file),
});

// Electron ships linker-signed only, without sealed resources, and packaging
// then rewrites its Info.plist and renames its executables. macOS reports such
// a bundle as damaged once it is downloaded, so it is re-signed ad hoc.
if (targetPlatform === 'darwin') {
  for (const directory of output) {
    const app = path.join(directory, 'Just Chat.app');
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
    execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
  }
}

console.log(output.join('\n'));
