import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  /** Sets the password without the first-run screen, for servers you can't open a terminal on. */
  password: string | null;
  /** The address people use, when the app sits behind a domain name or a proxy. */
  publicUrl: string | null;
  /** Secret that protects saved API keys. Without it a key file is made in the data folder. */
  secret: string | null;
}

/** Reads a simple KEY=value file. Real environment variables win over it. */
function readEnvFile(path: string): Record<string, string> {
  let content: string;
  try {
    content = readFileSync(path, 'utf8');
  } catch {
    return {};
  }
  const values: Record<string, string> = {};
  for (const line of content.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match || line.trimStart().startsWith('#')) continue;
    let value = match[2]!;
    const quoted = /^(["'])(.*)\1$/.exec(value);
    if (quoted) value = quoted[2]!;
    else value = value.replace(/\s+#.*$/, '');
    values[match[1]!] = value;
  }
  return values;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): Config {
  const file = readEnvFile(resolve(cwd, '.env'));
  // The Claude SDK reads its own variables, so those have to reach the real environment.
  for (const [name, value] of Object.entries(file)) {
    if (name.startsWith('ANTHROPIC_') && !env[name] && value) env[name] = value;
  }
  const read = (name: string): string | null => (env[name] ?? file[name] ?? '').trim() || null;

  const port = Number(read('PORT') ?? 4242);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`PORT must be a number between 1 and 65535, not "${read('PORT')}".`);
  }
  const publicUrl = read('PUBLIC_URL');
  if (publicUrl && !/^https?:\/\/[^/\s]+/i.test(publicUrl)) {
    throw new Error(`PUBLIC_URL must start with http:// or https://, not "${publicUrl}".`);
  }
  return {
    port,
    host: read('HOST') ?? '0.0.0.0',
    dataDir: resolve(cwd, read('DATA_DIR') ?? 'data'),
    password: read('APP_PASSWORD'),
    publicUrl: publicUrl ? publicUrl.replace(/\/+$/, '') : null,
    secret: read('APP_SECRET'),
  };
}
