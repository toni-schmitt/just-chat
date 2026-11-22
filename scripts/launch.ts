import { spawn } from 'node:child_process';
import electron from 'electron';

const electronPath: unknown = electron;
if (typeof electronPath !== 'string') {
  throw new Error('Could not resolve Electron executable path.');
}

const environment: NodeJS.ProcessEnv = { ...process.env };
// Editors built on Electron sometimes export this to their terminals.
delete environment['ELECTRON_RUN_AS_NODE'];

const child = spawn(electronPath, ['.', ...process.argv.slice(2)], {
  env: environment,
  stdio: 'inherit',
});
child.on('error', error => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on('exit', code => {
  process.exitCode = code ?? 1;
});
