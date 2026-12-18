import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';

interface MessageContentProps {
  content: string;
  streaming?: boolean;
}

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // Matches: [label](url), `code`, **bold**, *italic*
  const pattern =
    /(\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*)/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    if (match[2] && match[3]) {
      nodes.push(
        <a
          key={`${keyPrefix}-a-${idx++}`}
          href={match[3]}
          target="_blank"
          rel="noopener noreferrer"
          className="underline decoration-dotted underline-offset-4 transition-opacity hover:opacity-80"
          style={{ color: 'var(--accent)' }}
        >
          {match[2]}
        </a>
      );
    } else if (match[4]) {
      nodes.push(
        <code
          key={`${keyPrefix}-c-${idx++}`}
          className="font-mono-geek rounded px-1.5 py-0.5 text-[0.86em]"
          style={{
            backgroundColor: 'var(--bg-code)',
            border: '1px solid var(--border-subtle)',
            color: 'var(--text-primary)',
          }}
        >
          {match[4]}
        </code>
      );
    } else if (match[5]) {
      nodes.push(
        <strong key={`${keyPrefix}-b-${idx++}`} className="font-semibold">
          {match[5]}
        </strong>
      );
    } else if (match[6]) {
      nodes.push(
        <em key={`${keyPrefix}-i-${idx++}`} className="italic">
          {match[6]}
        </em>
      );
    }

    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard failures in insecure contexts
    }
  };

  return (
    <div
      className="my-2.5 overflow-hidden rounded-lg"
      style={{
        backgroundColor: 'var(--bg-code)',
        border: '1px solid var(--border-subtle)',
      }}
    >
      <div
        className="flex items-center justify-between px-3 py-1.5 text-[11px]"
        style={{
          borderBottom: '1px solid var(--border-subtle)',
          color: 'var(--text-muted)',
        }}
      >
        <span className="font-mono-geek uppercase tracking-wider">{lang || 'code'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:opacity-100"
          style={{ color: copied ? 'var(--accent)' : 'var(--text-secondary)' }}
        >
          {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          <span className="font-mono-geek">{copied ? 'copied' : 'copy'}</span>
        </button>
      </div>
      <pre className="font-mono-geek m-0 overflow-x-auto p-3 text-[12.5px] leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export const MessageContent: React.FC<MessageContentProps> = ({ content, streaming }) => {
  // Split fenced code blocks first
  const segments: Array<{ kind: 'text' | 'code'; lang?: string; body: string }> = [];
  const fenceRegex = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = fenceRegex.exec(content)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ kind: 'text', body: content.slice(lastIndex, match.index) });
    }
    segments.push({ kind: 'code', lang: match[1] || '', body: match[2].replace(/\n$/, '') });
    lastIndex = fenceRegex.lastIndex;
  }

  if (lastIndex < content.length) {
    segments.push({ kind: 'text', body: content.slice(lastIndex) });
  }

  if (segments.length === 0 && streaming) {
    return (
      <span
        className="font-mono-geek animate-cursor inline-block align-baseline text-sm"
        style={{ color: 'var(--accent)' }}
      >
        ▍
      </span>
    );
  }

  return (
    <div className="space-y-2 text-[14.5px] leading-[1.72] break-words">
      {segments.map((seg, sIdx) => {
        if (seg.kind === 'code') {
          return <CodeBlock key={`code-${sIdx}`} lang={seg.lang || ''} code={seg.body} />;
        }

        const blocks = seg.body.split(/\n{2,}/);
        return blocks.map((block, bIdx) => {
          const trimmed = block.trim();
          if (!trimmed) return null;

          const lines = trimmed.split('\n');
          const isQuote = lines.every((l) => l.trim().startsWith('>'));
          if (isQuote) {
            const quoteText = lines.map((l) => l.replace(/^\s*>\s?/, '')).join('\n');
            return (
              <blockquote
                key={`q-${sIdx}-${bIdx}`}
                className="my-1.5 rounded-r-md py-1.5 pl-3 pr-2 text-[12.5px] leading-relaxed"
                style={{
                  borderLeft: '2px solid var(--accent-border)',
                  backgroundColor: 'var(--bg-elevated)',
                  color: 'var(--text-secondary)',
                }}
              >
                {renderInline(quoteText, `qt-${sIdx}-${bIdx}`)}
              </blockquote>
            );
          }

          const isUnorderedList = lines.every((l) => /^\s*[-*•]\s+/.test(l));
          if (isUnorderedList) {
            return (
              <ul key={`ul-${sIdx}-${bIdx}`} className="my-1 list-disc space-y-1 pl-5">
                {lines.map((l, lIdx) => (
                  <li key={lIdx}>
                    {renderInline(l.replace(/^\s*[-*•]\s+/, ''), `uli-${sIdx}-${bIdx}-${lIdx}`)}
                  </li>
                ))}
              </ul>
            );
          }

          const isOrderedList = lines.every((l) => /^\s*\d+\.\s+/.test(l));
          if (isOrderedList) {
            return (
              <ol key={`ol-${sIdx}-${bIdx}`} className="my-1 list-decimal space-y-1 pl-5">
                {lines.map((l, lIdx) => (
                  <li key={lIdx}>
                    {renderInline(l.replace(/^\s*\d+\.\s+/, ''), `oli-${sIdx}-${bIdx}-${lIdx}`)}
                  </li>
                ))}
              </ol>
            );
          }

          const isLastBlock = sIdx === segments.length - 1 && bIdx === blocks.length - 1;
          return (
            <p key={`p-${sIdx}-${bIdx}`} className="m-0 whitespace-pre-wrap">
              {renderInline(trimmed, `p-${sIdx}-${bIdx}`)}
              {streaming && isLastBlock && (
                <span
                  className="font-mono-geek animate-cursor ml-0.5 inline-block align-baseline"
                  style={{ color: 'var(--accent)' }}
                >
                  ▍
                </span>
              )}
            </p>
          );
        });
      })}
    </div>
  );
};
