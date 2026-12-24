import type { HLJSApi } from 'highlight.js';
import { Check, Copy } from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { copyText } from '../lib/device.ts';
import { toast } from '../lib/overlays.ts';

let highlighter: HLJSApi | null = null;
let loading: Promise<HLJSApi> | null = null;

/** Colours for code are loaded the first time there is code to show. */
function useHighlighter(): HLJSApi | null {
  const [api, setApi] = useState(highlighter);
  useEffect(() => {
    if (api) return;
    let active = true;
    loading ??= import('highlight.js/lib/common').then((module) => (highlighter = module.default));
    loading.then(
      (loaded) => active && setApi(() => loaded),
      () => (loading = null),
    );
    return () => {
      active = false;
    };
  }, [api]);
  return api;
}

const MAX_COLOURED = 40_000;

export const CodeBlock = memo(function CodeBlock({ language, code }: { language: string; code: string }) {
  const api = useHighlighter();
  const html = useMemo(() => {
    if (!api || !language || code.length > MAX_COLOURED || !api.getLanguage(language)) return null;
    // highlight.js escapes the code itself, so nothing in it can turn into real HTML.
    return api.highlight(code, { language, ignoreIllegals: true }).value;
  }, [api, language, code]);
  return (
    <div className="code" dir="ltr">
      <div className="code-head">
        <span>{language || 'text'}</span>
        <CopyButton text={code} />
      </div>
      <pre tabIndex={0}>{html === null ? <code>{code}</code> : <code dangerouslySetInnerHTML={{ __html: html }} />}</pre>
    </div>
  );
});

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const Icon = done ? Check : Copy;
  return (
    <button
      type="button"
      onClick={async () => {
        if (!(await copyText(text))) return toast('This browser didn’t allow copying.');
        setDone(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setDone(false), 2000);
      }}
    >
      <Icon size={14} aria-hidden /> {done ? 'Copied' : 'Copy'}
    </button>
  );
}
