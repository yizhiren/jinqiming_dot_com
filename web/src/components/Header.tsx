import React from 'react';
import { ArrowUpRight, Command, Github, Moon, Sun, Terminal } from 'lucide-react';
import type { ProfileConfig, RuntimeStatus } from '../types';

interface HeaderProps {
  profile: ProfileConfig;
  runtime: RuntimeStatus | null;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onOpenPalette: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  profile,
  runtime,
  theme,
  onToggleTheme,
  onOpenPalette,
}) => {
  return (
    <header
      className="sticky top-0 z-30 backdrop-blur-md"
      style={{
        borderBottom: '1px solid var(--border-subtle)',
        backgroundColor: 'color-mix(in srgb, var(--bg-canvas) 82%, transparent)',
      }}
    >
      <div className="mx-auto flex h-13 max-w-6xl items-center justify-between px-4 sm:px-6">
        <div className="flex items-center gap-3">
          <a
            href="/"
            className="group flex items-center gap-2 text-sm font-medium tracking-tight"
            style={{ color: 'var(--text-primary)' }}
          >
            <span
              className="flex h-6 w-6 items-center justify-center rounded-md transition-colors"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                border: '1px solid var(--border-strong)',
              }}
            >
              <Terminal className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
            </span>
            <span className="font-mono-geek text-[13px] font-semibold tracking-tight">
              {profile.site.domain}
            </span>
          </a>

          <span
            className="hidden items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] sm:inline-flex"
            style={{
              backgroundColor: 'var(--accent-dim)',
              border: '1px solid var(--accent-border)',
              color: 'var(--accent)',
            }}
          >
            <span
              className="animate-soft-pulse h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: 'var(--accent)' }}
            />
            <span className="font-mono-geek">
              {runtime?.mode === 'live' ? 'online · live' : 'online · demo'}
            </span>
          </span>
        </div>

        <div className="flex items-center gap-2">
          {profile.site.notice && (
            <span
              className="font-mono-geek hidden text-[11px] md:inline-block"
              style={{ color: 'var(--text-muted)' }}
            >
              {profile.site.notice}
            </span>
          )}

          {profile.site.openSourceUrl && (
            <a
              href={profile.site.openSourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="font-mono-geek inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px] transition-colors hover:opacity-90"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
              title="本主页使用的系统已开源，点击前往 GitHub 查看源码"
            >
              <Github className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
              <span className="hidden sm:inline">
                {profile.site.openSourceLabel || '本主页已开源'}
              </span>
              <span className="sm:hidden">开源</span>
              <ArrowUpRight className="h-3 w-3 opacity-60" />
            </a>
          )}

          <button
            type="button"
            onClick={onOpenPalette}
            className="font-mono-geek inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px] transition-colors cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
            title="打开命令面板 (⌘K / Ctrl+K)"
          >
            <Command className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">命令</span>
            <kbd
              className="rounded px-1 py-0.5 text-[10px]"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-muted)',
              }}
            >
              ⌘K
            </kbd>
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md transition-colors cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
            aria-label="切换深浅色主题"
            title="切换深浅色主题"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </div>
    </header>
  );
};
