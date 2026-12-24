import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { APP_NAME } from '../../shared/brand.ts';
import { Logo } from '../components/Logo.tsx';
import { Button, Field, Spinner, TextInput } from '../components/ui.tsx';
import { api, errorText } from '../lib/api.ts';
import { deviceName } from '../lib/device.ts';
import { checkGate } from '../lib/live.ts';
import { useApp } from '../lib/state.ts';

/** Everything you can see before you are signed in. */

function Frame({ children }: { children: ReactNode }) {
  return (
    <main className="gate">
      <div className="gate-card">
        <Logo size={72} />
        {children}
      </div>
    </main>
  );
}

export function Starting() {
  const link = useApp((state) => state.link);
  // A quick start shouldn't flash a loading screen.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 500);
    return () => clearTimeout(timer);
  }, []);
  if (!slow && link === 'connecting') return null;
  return (
    <Frame>
      {link === 'offline' ? (
        <>
          <h1>Can’t reach {APP_NAME}</h1>
          <p>Check that the computer that runs it is on, that the app is started there, and that this device is on the same network.</p>
          <Button onClick={() => void checkGate()}>Try again</Button>
        </>
      ) : link === 'blocked' ? (
        <>
          <h1>Almost there</h1>
          <p>
            You’re signed in, but something between this device and {APP_NAME}, such as a proxy, a firewall or a VPN, blocks its live connection. Turn that off for
            this address, or allow WebSocket connections there.
          </p>
          <Button onClick={() => void checkGate()}>Try again</Button>
        </>
      ) : (
        <Spinner size={28} />
      )}
    </Frame>
  );
}

function useSubmit(work: () => Promise<unknown>): { busy: boolean; problem: string | null; submit: (event?: FormEvent) => Promise<void> } {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  return {
    busy,
    problem,
    submit: async (event) => {
      event?.preventDefault();
      setBusy(true);
      setProblem(null);
      try {
        await work();
        // The setup code has done its job. Everything else in the address stays, so you land where you left off.
        if (location.hash) history.replaceState(history.state, '', location.pathname + location.search);
        await checkGate();
      } catch (error) {
        setProblem(errorText(error));
      }
      setBusy(false);
    },
  };
}

export function SetupScreen() {
  const needsCode = useApp((state) => state.needsCode);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState(() => /setup=([\d-]+)/.exec(location.hash)?.[1] ?? '');
  const { busy, problem, submit } = useSubmit(() => api('POST', '/auth/setup', { name: name.trim(), password, code: needsCode ? code.trim() : null, device: deviceName() }));
  return (
    <Frame>
      <h1>Welcome to {APP_NAME}</h1>
      <p>Your own messenger for AI. First, choose a password. It protects your chats, because this page can be opened from other devices in your network.</p>
      <form className="form" onSubmit={(event) => void submit(event)}>
        <Field label="Your name">
          <TextInput value={name} maxLength={60} autoComplete="given-name" onChange={(event) => setName(event.target.value)} autoFocus />
        </Field>
        {/* Helps password managers to save the password under a name. */}
        <input type="text" name="username" autoComplete="username" value={APP_NAME} readOnly hidden />
        <Field label="Password" hint="At least 8 characters.">
          <TextInput type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} />
        </Field>
        {needsCode && (
          <Field label="Setup code" hint="It’s shown in the window where the app was started.">
            <TextInput value={code} inputMode="numeric" placeholder="1234-5678" autoComplete="one-time-code" onChange={(event) => setCode(event.target.value)} />
          </Field>
        )}
        {problem && (
          <p className="field-error" role="alert">
            {problem}
          </p>
        )}
        <button type="submit" className="button primary" disabled={busy || password.length < 8 || (needsCode && !code.trim())}>
          {busy && <Spinner size={18} />} Start
        </button>
      </form>
    </Frame>
  );
}

export function LoginScreen({ message }: { message?: string }) {
  const [password, setPassword] = useState('');
  const { busy, problem, submit } = useSubmit(() => api('POST', '/auth/login', { password, device: deviceName() }));
  return (
    <Frame>
      <h1>{APP_NAME}</h1>
      <p>{message ?? 'Enter your password to open your chats on this device.'}</p>
      <form className="form" onSubmit={(event) => void submit(event)}>
        <input type="text" name="username" autoComplete="username" value={APP_NAME} readOnly hidden />
        <Field label="Password" error={problem}>
          <TextInput type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} autoFocus />
        </Field>
        <button type="submit" className="button primary" disabled={busy || !password}>
          {busy && <Spinner size={18} />} Sign in
        </button>
      </form>
      <p className="hint">Forgot it? Where the app runs, stop it and start it once with “npm run reset-password”.</p>
    </Frame>
  );
}

/** Opened by scanning the code under "Linked devices". */
export function LinkScreen({ token, onFailed }: { token: string; onFailed: (message: string) => void }) {
  // Runs once: a token only works one time.
  useEffect(() => {
    api('POST', '/auth/link', { token, device: deviceName() }).then(checkGate, (error: unknown) => onFailed(errorText(error)));
  }, [token, onFailed]);
  return (
    <Frame>
      <Spinner size={28} />
      <p>Signing in…</p>
    </Frame>
  );
}
