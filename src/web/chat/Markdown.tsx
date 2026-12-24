import type { Element, Root } from 'hast';
import type { Root as MarkdownRoot } from 'mdast';
import { type ComponentProps, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import { SKIP, visit } from 'unist-util-visit';
import { hasMath, prepareMath } from '../lib/math.ts';
import { CodeBlock } from './CodeBlock.tsx';

type Plugins = NonNullable<ComponentProps<typeof ReactMarkdown>['remarkPlugins']>;

/** Models like to write <br> inside tables. Everything else that looks like HTML is shown as plain text. */
function lineBreaks() {
  return (tree: MarkdownRoot) => {
    visit(tree, 'html', (node, index, parent) => {
      if (!parent || index === undefined || !/^<br\s*\/?>$/i.test(node.value)) return;
      parent.children[index] = { type: 'break' };
    });
  };
}

/** Pictures from other websites would tell those sites that you are reading, so they are shown as links. */
function picturesAsLinks() {
  return (tree: Root) => {
    visit(tree, 'element', (node, index, parent) => {
      if (node.tagName !== 'img' || !parent || index === undefined) return;
      const { src, alt } = node.properties;
      const link: Element = {
        type: 'element',
        tagName: 'a',
        properties: { href: src },
        children: [{ type: 'text', value: `🖼 ${alt || 'Picture'}` }],
      };
      parent.children[index] = link;
      return SKIP;
    });
  };
}

const safeUrl = (url: string): string => (/^(?:https?:|mailto:|tel:)/i.test(url.trim()) ? url : '');

const components: Components = {
  a: ({ href, children }) =>
    href ? (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    ) : (
      <>{children}</>
    ),
  pre: ({ node, children }) => {
    const code = node?.children[0];
    if (code?.type !== 'element' || code.tagName !== 'code') return <pre>{children}</pre>;
    const language = /language-(\S+)/.exec(String(code.properties['className'] ?? ''))?.[1] ?? '';
    const text = code.children.map((child) => (child.type === 'text' ? child.value : '')).join('');
    return <CodeBlock language={language} code={text.replace(/\n$/, '')} />;
  },
  table: ({ children }) => (
    <div className="table-scroll" role="group" aria-label="Table" tabIndex={0}>
      <table>{children}</table>
    </div>
  ),
  input: ({ checked }) => <input type="checkbox" checked={checked ?? false} readOnly tabIndex={-1} aria-label={checked ? 'Done' : 'To do'} />,
};

const BASE: Plugins = [remarkGfm, remarkBreaks, lineBreaks];
const rehypeBase: Plugins = [picturesAsLinks];

interface MathPlugins {
  remark: Plugins;
  rehype: Plugins;
}

let mathPlugins: MathPlugins | null = null;
let mathLoading: Promise<MathPlugins> | null = null;

/** The formula code is large, so it's only loaded for messages that need it. */
function useMathPlugins(needed: boolean): MathPlugins | null {
  const [plugins, setPlugins] = useState(mathPlugins);
  useEffect(() => {
    if (!needed || plugins) return;
    let active = true;
    mathLoading ??= import('./math-plugins.ts').then(({ remarkMath, rehypeKatex }) => {
      mathPlugins = {
        remark: [...BASE, [remarkMath, { singleDollarTextMath: false }]],
        rehype: [...rehypeBase, [rehypeKatex, { throwOnError: false, errorColor: 'currentColor', trust: false }]],
      };
      return mathPlugins;
    });
    mathLoading.then(
      (loaded) => active && setPlugins(loaded),
      () => (mathLoading = null),
    );
    return () => {
      active = false;
    };
  }, [needed, plugins]);
  return needed ? plugins : null;
}

const Rendered = memo(function Rendered({ text }: { text: string }) {
  const math = useMemo(() => (hasMath(text) ? prepareMath(text) : null), [text]);
  const plugins = useMathPlugins(math !== null);
  return (
    <ReactMarkdown
      remarkPlugins={plugins?.remark ?? BASE}
      rehypePlugins={plugins?.rehype ?? rehypeBase}
      components={components}
      urlTransform={safeUrl}
    >
      {plugins && math !== null ? math : text}
    </ReactMarkdown>
  );
});

/**
 * While a reply is being written, new text can arrive faster than a phone can draw it. This measures how long
 * drawing takes, and leaves enough time in between for scrolling and typing.
 */
function useCalmText(text: string, live: boolean): string {
  const [shown, setShown] = useState(text);
  const latest = useRef(text);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const startedAt = useRef(0);
  const cost = useRef(0);
  latest.current = text;

  useEffect(() => {
    if (!live || timer.current !== undefined || latest.current === shown) return;
    timer.current = setTimeout(
      () => {
        timer.current = undefined;
        startedAt.current = performance.now();
        setShown(latest.current);
      },
      Math.min(800, Math.max(40, cost.current * 4)),
    );
  }, [text, live, shown]);
  useLayoutEffect(() => {
    if (startedAt.current) cost.current = performance.now() - startedAt.current;
    startedAt.current = 0;
  }, [shown]);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      timer.current = undefined;
    },
    [],
  );
  // A reply that is written again starts with new text.
  return live && text.startsWith(shown) ? shown : text;
}

export function MarkdownText({ text, live }: { text: string; live: boolean }) {
  return (
    <div className="md" dir="auto">
      <Rendered text={useCalmText(text, live)} />
    </div>
  );
}
