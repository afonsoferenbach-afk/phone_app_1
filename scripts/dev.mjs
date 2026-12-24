// For working on the code: restarts the server and refreshes the page on every change.
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const vite = join(root, 'node_modules', 'vite', 'bin', 'vite.js');
const run = (args) => spawn(process.execPath, args, { cwd: root, stdio: 'inherit' });

const processes = [
  run(['--disable-warning=ExperimentalWarning', '--watch', '--watch-preserve-output', 'src/server/index.ts']),
  run([vite, '--config', 'vite.config.ts']),
];
const stop = () => processes.forEach((child) => child.kill());
for (const child of processes) child.on('exit', stop);
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
