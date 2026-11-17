import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
const files = ['desktop', 'renderer', 'scripts', 'test'].flatMap(directory => readdirSync(directory).filter(file => /\.(?:js|cjs)$/.test(file)).map(file => path.join(directory, file)));
for (const file of files) {
  if (file.endsWith('.template.cjs')) continue;
  const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  if (result.status) process.exit(result.status);
}
console.log(`Syntax checked ${files.length} source files.`);
