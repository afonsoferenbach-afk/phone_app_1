// Starts the app: checks that everything is in place, builds it when something changed, then runs it.
// Written in plain, old-fashioned JavaScript so that even an outdated Node can run it and say what is wrong.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const stamp = join(root, 'dist', 'built.txt');

function fail(message) {
  console.error('\n  ' + message.split('\n').join('\n  ') + '\n');
  process.exit(1);
}

const version = process.versions.node.split('.').map(Number);
if (version[0] < 22 || (version[0] === 22 && version[1] < 13)) {
  fail(
    'This app needs Node.js 22.13 or newer. You have ' + process.versions.node + '.\n' +
      'Download the LTS version from https://nodejs.org, install it, and run "npm install" again.',
  );
}
if (!existsSync(join(root, 'node_modules', 'vite'))) {
  fail('One step is missing. Run this first, then start again:\n\n  npm install');
}

/** Newest change among everything that goes into the build. */
function newest(path) {
  const info = statSync(path);
  if (!info.isDirectory()) return info.mtimeMs;
  return readdirSync(path).reduce((latest, name) => Math.max(latest, newest(join(path, name))), info.mtimeMs);
}

function sourceStamp() {
  const parts = ['src', 'public', 'package.json', 'package-lock.json', 'vite.config.ts', 'vite.server.config.ts'];
  return String(Math.max(...parts.map((part) => join(root, part)).filter(existsSync).map(newest)));
}

const current = sourceStamp();
const built = existsSync(stamp) ? readFileSync(stamp, 'utf8') : '';
if (built !== current || !existsSync(join(root, 'dist', 'server', 'index.js'))) {
  console.log('\n  Preparing the app. This takes a few seconds the first time…');
  for (const config of ['vite.config.ts', 'vite.server.config.ts']) {
    const result = spawnSync(
      process.execPath,
      [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--logLevel', 'warn', '--config', config],
      { cwd: root, stdio: 'inherit' },
    );
    if (result.status !== 0) fail('The app could not be prepared. The message above says why.');
  }
  writeFileSync(stamp, current);
}

const server = spawn(
  process.execPath,
  ['--disable-warning=ExperimentalWarning', join(root, 'dist', 'server', 'index.js'), ...process.argv.slice(2)],
  { cwd: root, stdio: 'inherit' },
);
// Ctrl+C reaches the server by itself. This process only has to wait for it to finish.
process.on('SIGINT', () => {});
process.on('SIGTERM', () => server.kill('SIGTERM'));
server.on('exit', (code) => process.exit(code === null ? 1 : code));
