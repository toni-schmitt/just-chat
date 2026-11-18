import { packager } from '@electron/packager';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = require('electron/package.json').version;
const iconFile = { darwin: 'icon.icns', win32: 'icon.ico' }[process.platform] || 'icon.png';
const bundledFiles = /^\/(?:package\.json$|(?:assets|desktop|renderer|\.generated)(?:$|\/))/;
const output = await packager({
  dir: source, name: 'Just Chat', appBundleId: 'local.justchat.desktop',
  electronVersion: version, download: { cacheRoot: process.env.electron_config_cache || path.join(source, '.local', 'electron-cache') },
  platform: process.platform, arch: process.arch,
  icon: path.join(source, 'assets', iconFile),
  out: path.join(source, 'release'), tmpdir: path.join(source, '.local', 'package-tmp'), overwrite: true,
  ignore: file => Boolean(file) && !bundledFiles.test(file),
});
console.log(output.join('\n'));
