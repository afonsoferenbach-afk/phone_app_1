import { useCallback, useState } from 'react';
import { Overlays } from './components/Overlays.tsx';
import { useApp } from './lib/state.ts';
import { LinkScreen, LoginScreen, SetupScreen, Starting } from './panels/Gate.tsx';
import { Shell } from './Shell.tsx';

/** The secret part of a link from "Linked devices". It must not stay in the address or the history. */
function takeLinkToken(): string | null {
  if (location.pathname !== '/link') return null;
  const token = location.hash.slice(1);
  history.replaceState(null, '', '/');
  return token || null;
}

export function App() {
  return (
    <>
      <Screen />
      <Overlays />
    </>
  );
}

function Screen() {
  const phase = useApp((state) => state.phase);
  const [token, setToken] = useState(takeLinkToken);
  const [problem, setProblem] = useState<string>();
  const linkFailed = useCallback((message: string) => {
    setToken(null);
    setProblem(message);
  }, []);
  if (phase === 'ready') return <Shell />;
  if (phase === 'loading') return <Starting />;
  if (phase === 'setup') return <SetupScreen />;
  if (token) return <LinkScreen token={token} onFailed={linkFailed} />;
  return <LoginScreen message={problem} />;
}
