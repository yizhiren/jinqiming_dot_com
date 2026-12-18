import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Eye,
  MessageSquare,
  Moon,
  RotateCcw,
  Search,
  Sun,
} from 'lucide-react';
import type { ProfileConfig } from '../types';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  profile: ProfileConfig;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onToggleMemoryTrace: () => void;
  onClearChat: () => void;
  onAskPrompt: (prompt: string) => void;
}

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  hint: string;
  icon: React.ReactNode;
  run: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  profile,
  theme,
  onToggleTheme,
  onToggleMemoryTrace,
  onClearChat,
  onAskPrompt,
}) => {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const items = useMemo<PaletteItem[]>(() => {
    const linkItems: PaletteItem[] = profile.links.map((link) => ({
      id: `link-${link.id}`,
      group: '外链导航',
      label: link.label + (link.badge ? ` (${link.badge})` : ''),
      hint: link.shortLabel,
      icon: <ArrowUpRight className="h-4 w-4" />,
      run: () => window.open(link.url, '_blank', 'noopener,noreferrer'),
    }));

    const promptItems: PaletteItem[] = profile.starterPrompts.map((p, idx) => ({
      id: `prompt-${idx}`,
      group: '快速提问',
      label: p.label,
      hint: 'ask',
      icon: <MessageSquare className="h-4 w-4" />,
      run: () => onAskPrompt(p.prompt),
    }));

    const actionItems: PaletteItem[] = [
      {
        id: 'action-clear',
        group: '操作',
        label: '清空当前对话',
        hint: '/clear',
        icon: <RotateCcw className="h-4 w-4" />,
        run: onClearChat,
      },
      {
        id: 'action-trace',
        group: '操作',
        label: '切换记忆溯源显示',
        hint: 'trace',
        icon: <Eye className="h-4 w-4" />,
        run: onToggleMemoryTrace,
      },
      {
        id: 'action-theme',
        group: '操作',
        label: theme === 'dark' ? '切换为浅色主题' : '切换为深色主题',
        hint: '/theme',
        icon: theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />,
        run: onToggleTheme,
      },
    ];

    return [...linkItems, ...promptItems, ...actionItems];
  }, [profile, theme, onAskPrompt, onClearChat, onToggleMemoryTrace, onToggleTheme]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.hint.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q)
    );
  }, [items, query]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  useEffect(() => {
    if (activeIndex >= filtered.length) {
      setActiveIndex(0);
    }
  }, [filtered.length, activeIndex]);

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => (filtered.length > 0 ? (i + 1) % filtered.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) =>
        filtered.length > 0 ? (i - 1 + filtered.length) % filtered.length : 0
      );
    } else if (e.key === 'Enter' && filtered[activeIndex]) {
      e.preventDefault();
      filtered[activeIndex].run();
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[14vh]"
      style={{ backgroundColor: 'rgba(0, 0, 0, 0.58)', backdropFilter: 'blur(4px)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-xl"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-strong)',
          boxShadow: 'var(--shadow-soft)',
        }}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div
          className="flex items-center gap-2.5 px-4 py-3"
          style={{ borderBottom: '1px solid var(--border-subtle)' }}
        >
          <Search className="h-4 w-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索链接、命令或快速提问…"
            className="flex-1 border-0 bg-transparent text-sm outline-none"
            style={{ color: 'var(--text-primary)' }}
          />
          <kbd
            className="font-mono-geek rounded px-1.5 py-0.5 text-[10px]"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-muted)',
            }}
          >
            ESC
          </kbd>
        </div>

        <div className="max-h-[340px] overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div
              className="font-mono-geek py-8 text-center text-xs"
              style={{ color: 'var(--text-muted)' }}
            >
              没有匹配的命令
            </div>
          ) : (
            filtered.map((item, idx) => {
              const active = idx === activeIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => {
                    item.run();
                    onClose();
                  }}
                  className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors cursor-pointer"
                  style={{
                    backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                    color: 'var(--text-primary)',
                  }}
                >
                  <span style={{ color: active ? 'var(--accent)' : 'var(--text-muted)' }}>
                    {item.icon}
                  </span>
                  <span className="flex-1 truncate">{item.label}</span>
                  <span
                    className="font-mono-geek text-[11px]"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {item.hint}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
