import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { renderUnicodeCompact } from 'uqr';
import { APP_NAME } from '../shared/brand.ts';
import { Auth, MIN_PASSWORD } from './auth.ts';
import { type Config, loadConfig } from './config.ts';
import { Database } from './db.ts';
import { lanAddresses } from './network.ts';
import { type RunningServer, startServer } from './server.ts';

async function main(): Promise<void> {
  const config = loadConfig();
  if (process.argv.includes('--reset-password')) return resetPassword(config);

  const here = dirname(fileURLToPath(import.meta.url));
  const running = await startServer(config, join(here, '../web'));
  printWelcome(config, running);

  const stop = (): void => {
    // A second Ctrl+C, or anything that hangs, ends it at once.
    process.once('SIGINT', () => process.exit(1));
    setTimeout(() => process.exit(1), 5000).unref();
    void running.close().then(() => process.exit(0));
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

function printWelcome(config: Config, { port, auth }: RunningServer): void {
  const onlyHere = config.host === 'localhost' || config.host.startsWith('127.');
  const phone = config.publicUrl ?? (onlyHere ? null : lanAddresses().map((ip) => `http://${ip}:${port}`)[0]);
  const lines = ['', `  ${APP_NAME} is running.`, '', `  On this computer:       http://localhost:${port}`];
  if (phone) lines.push(`  On your phone or iPad:  ${phone}`);
  if (!auth.isSetUp) {
    lines.push('', `  Setup code: ${auth.setupCode}   (only needed when you set up from another device)`);
  }
  if (phone && process.stdout.isTTY) {
    const link = auth.isSetUp ? phone : `${phone}/#setup=${auth.setupCode}`;
    lines.push('', '  Or scan this with the camera of your phone or iPad:', '');
    lines.push(...renderUnicodeCompact(link, { border: 2 }).split('\n').map((line) => `  ${line}`));
  }
  if (phone && !config.publicUrl) lines.push('', '  Your phone has to be on the same Wi-Fi as this computer.');
  lines.push('', '  Keep this window open. Press Ctrl+C to stop.', '');
  console.log(lines.join('\n'));
}

async function resetPassword(config: Config): Promise<void> {
  if (config.password) {
    console.log('The password comes from APP_PASSWORD. Change it there and start the app again.');
    return;
  }
  const db = new Database(config.dataDir);
  try {
    const password = await askHidden(`New password (at least ${MIN_PASSWORD} characters): `);
    if (password.length < MIN_PASSWORD) {
      console.log('That is too short. Nothing was changed.');
      process.exitCode = 1;
      return;
    }
    if (password !== (await askHidden('The same password again: '))) {
      console.log('Those two are different. Nothing was changed.');
      process.exitCode = 1;
      return;
    }
    await new Auth(db).resetPassword(password);
    console.log(`\nYour password is changed, and every device is signed out. Start ${APP_NAME} with: npm start`);
  } finally {
    db.close();
  }
}

/** Asks a question in the terminal without showing what is typed. */
function askHidden(question: string): Promise<string> {
  let muted = false;
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (!muted) process.stdout.write(chunk);
      done();
    },
  });
  const reader = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY });
  return new Promise((resolve) => {
    reader.question(question, (answer) => {
      reader.close();
      process.stdout.write('\n');
      resolve(answer);
    });
    muted = true;
  });
}

main().catch((error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(
      `\n  Port ${error.message.match(/:(\d+)$/)?.[1] ?? ''} is already in use. ${APP_NAME} may already be running in another window.\n` +
        '  To use another port, start it like this:  PORT=5000 npm start\n' +
        '  (Windows PowerShell:  $env:PORT=5000; npm start)\n',
    );
  } else if (error.code === 'EACCES' && error.message.includes('listen')) {
    console.error('\n  This port needs administrator rights. Pick one above 1024, for example PORT=4242.\n');
  } else {
    console.error(`\n  ${APP_NAME} could not start: ${error.message}\n`);
    if (!error.code) console.error(error.stack);
  }
  process.exit(1);
});
