import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { buildDock } from './dock.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const srcRenderer = path.join(root, 'src', 'renderer');
const distRenderer = path.join(dist, 'renderer');
const distPreload = path.join(dist, 'preload');
const distDesktop = path.join(dist, 'desktop');
const distTest = path.join(dist, 'test');

await rm(dist, { recursive: true, force: true });
await Promise.all([
  mkdir(distDesktop, { recursive: true }),
  mkdir(distPreload, { recursive: true }),
  mkdir(distRenderer, { recursive: true }),
  mkdir(distTest, { recursive: true }),
]);

const themeCSS = await readFile(path.join(srcRenderer, 'theme.css'), 'utf8');
const resultThemeCSS = await readFile(path.join(srcRenderer, 'result-theme.css'), 'utf8');
const frameStyles = themeCSS.replace(':root', 'html[data-jc-frame]') + resultThemeCSS;

async function buildIIFE(
  entryPoint: string,
  globalName: string,
  define: Record<string, string> = {},
): Promise<string> {
  const result = await esbuild.build({
    entryPoints: [entryPoint],
    bundle: true,
    write: false,
    minify: true,
    platform: 'browser',
    format: 'iife',
    target: 'chrome130',
    globalName,
    define,
  });
  const output = result.outputFiles[0];
  if (!output) throw new Error(`No esbuild output produced for ${entryPoint}`);
  return output.text;
}

const [widgetFrameCode, widgetSizeCode, widgetRelayCode, accountControlCode] = await Promise.all([
  buildIIFE(path.join(root, 'src', 'preload', 'widget-frame-runtime.ts'), '__jcFrameRuntime', {
    __JC_FRAME_STYLES__: JSON.stringify(frameStyles),
  }),
  buildIIFE(path.join(root, 'src', 'preload', 'widget-size-runtime.ts'), '__jcSizeRuntime', {
    __JC_FRAME_STYLES__: JSON.stringify(frameStyles),
  }),
  buildIIFE(path.join(root, 'src', 'preload', 'widget-relay-runtime.ts'), '__jcRelayRuntime'),
  buildIIFE(path.join(root, 'src', 'preload', 'account-control-check.ts'), '__jcAccountControl'),
  esbuild.build({
    entryPoints: [path.join(root, 'src', 'desktop', 'main.ts')],
    outfile: path.join(distDesktop, 'main.js'),
    bundle: true,
    minify: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['electron', '../test/electron-smoke.js', '../test/private-providers.js'],
  }),
  esbuild.build({
    entryPoints: [path.join(root, 'src', 'preload', 'preload.ts')],
    outfile: path.join(distPreload, 'preload.cjs'),
    bundle: true,
    minify: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
  }),
  esbuild.build({
    entryPoints: [path.join(root, 'src', 'preload', 'provider-preload.ts')],
    outfile: path.join(distPreload, 'provider-preload.cjs'),
    bundle: true,
    minify: true,
    // The guest first attaches at about:blank. Defer the full adapter and
    // schema initialization until a real provider document is loaded.
    banner: { js: '"use strict"; if (process.isMainFrame && location.protocol === "https:") {' },
    footer: { js: '}' },
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    define: { __JC_FRAME_STYLES__: JSON.stringify(frameStyles) },
  }),
  esbuild.build({
    entryPoints: [
      path.join(srcRenderer, 'app.ts'),
      path.join(srcRenderer, 'history.ts'),
      path.join(srcRenderer, 'painting/worker.ts'),
    ],
    outdir: distRenderer,
    bundle: true,
    minify: true,
    platform: 'browser',
    format: 'esm',
    target: 'chrome130',
  }),
  esbuild.build({
    entryPoints: [
      path.join(root, 'test', 'electron-smoke.ts'),
      path.join(root, 'test', 'private-providers.ts'),
    ],
    outdir: distTest,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['electron'],
  }),
  process.platform === 'darwin' ? buildDock(root) : undefined,
]);

await Promise.all([
  writeFile(
    path.join(distPreload, 'widget-frame.js'),
    `(token => {\n${widgetFrameCode}\nreturn __jcFrameRuntime.installFrameLayout(token);\n})`,
  ),
  writeFile(
    path.join(distPreload, 'widget-size.js'),
    `((token, maximum, canRelay) => {\n${widgetSizeCode}\nreturn __jcSizeRuntime.observeWidgetSize(token, maximum, canRelay);\n})`,
  ),
  writeFile(
    path.join(distPreload, 'widget-relay.js'),
    `((token, live) => {\n${widgetRelayCode}\nreturn __jcRelayRuntime.installRelay(token, live);\n})`,
  ),
  writeFile(
    path.join(distPreload, 'account-control.js'),
    `(() => {\n${accountControlCode}\nreturn __jcAccountControl.hasAccountControl();\n})()`,
  ),
  copyFile(
    path.join(root, 'test', 'sailfish-gesture-guide.md'),
    path.join(distTest, 'sailfish-gesture-guide.md'),
  ),
]);

const rendererAssets = (await readdir(srcRenderer)).filter(file => /\.(?:html|css)$/.test(file));
await Promise.all(
  rendererAssets.map(file => copyFile(path.join(srcRenderer, file), path.join(distRenderer, file))),
);
