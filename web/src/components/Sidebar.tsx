import React from 'react';
import {
  ArrowUpRight,
  BookOpen,
  Cpu,
  Database,
  Github,
  Globe,
  Sparkles,
  Terminal,
} from 'lucide-react';
import type { ProfileConfig, ProfileLink, RuntimeStatus } from '../types';

interface SidebarProps {
  profile: ProfileConfig;
  runtime: RuntimeStatus | null;
}

function LinkIcon({ icon }: { icon: ProfileLink['icon'] }) {
  switch (icon) {
    case 'book':
      return <BookOpen className="h-4 w-4" />;
    case 'github':
      return <Github className="h-4 w-4" />;
    case 'sparkles':
      return <Sparkles className="h-4 w-4" />;
    case 'terminal':
      return <Terminal className="h-4 w-4" />;
    default:
      return <Globe className="h-4 w-4" />;
  }
}

export const Sidebar: React.FC<SidebarProps> = ({ profile, runtime }) => {
  return (
    <aside className="flex flex-col gap-4 lg:w-[300px] lg:shrink-0">
      {/* Identity Card */}
      <section
        className="rounded-xl p-5"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-3.5">
          <div
            className="font-mono-geek relative flex h-12 w-12 shrink-0 items-center justify-center rounded-xl text-base font-bold tracking-tight"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              border: '1px solid var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            {profile.identity.monogram}
            <span
              className="absolute -right-0.5 -bottom-0.5 h-3 w-3 rounded-full"
              style={{
                backgroundColor: 'var(--accent)',
                border: '2px solid var(--bg-surface)',
              }}
            />
          </div>
          <div className="min-w-0">
            <div className="flex items-baseline gap-2">
              <h1 className="m-0 text-lg font-semibold tracking-tight">
                {profile.identity.name}
              </h1>
              <span
                className="font-mono-geek text-xs"
                style={{ color: 'var(--text-muted)' }}
              >
                @{profile.identity.handle}
              </span>
            </div>
            <p
              className="font-mono-geek m-0 mt-0.5 text-[11px]"
              style={{ color: 'var(--accent)' }}
            >
              {profile.identity.statusText}
            </p>
          </div>
        </div>

        {/* Role chips */}
        <div className="mt-4 flex flex-wrap gap-1.5">
          {profile.identity.roles.map((role) => (
            <span
              key={role}
              className="font-mono-geek rounded-md px-2 py-0.5 text-[11.5px]"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              {role}
            </span>
          ))}
        </div>

        <p
          className="mt-3.5 mb-0 text-[13px] leading-relaxed"
          style={{ color: 'var(--text-secondary)' }}
        >
          {profile.identity.bio}
        </p>
      </section>

      {/* External Links */}
      <section
        className="rounded-xl p-4"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-subtle)',
        }}
      >
        <div className="mb-2.5 flex items-center justify-between px-1">
          <span
            className="font-mono-geek text-[11px] uppercase tracking-widest"
            style={{ color: 'var(--text-muted)' }}
          >
            // endpoints
          </span>
          <span
            className="font-mono-geek text-[10.5px]"
            style={{ color: 'var(--text-muted)' }}
          >
            {profile.links.length} links
          </span>
        </div>

        <div className="flex flex-col gap-1.5">
          {profile.links.map((link) => (
            <a
              key={link.id}
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              className="group flex items-start gap-3 rounded-lg p-2.5 transition-all"
              style={{
                border: '1px solid transparent',
                color: 'var(--text-primary)',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.backgroundColor = 'var(--bg-elevated)';
                e.currentTarget.style.borderColor = 'var(--border-subtle)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = 'transparent';
                e.currentTarget.style.borderColor = 'transparent';
              }}
            >
              <span
                className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  border: '1px solid var(--border-subtle)',
                  color: link.status === 'building' ? 'var(--amber)' : 'var(--text-secondary)',
                }}
              >
                <LinkIcon icon={link.icon} />
              </span>

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-[13.5px] font-medium">{link.label}</span>
                  {link.badge && (
                    <span
                      className="font-mono-geek inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px]"
                      style={{
                        backgroundColor: 'var(--amber-dim)',
                        border: '1px solid var(--amber-border)',
                        color: 'var(--amber)',
                      }}
                    >
                      <span
                        className="animate-soft-pulse h-1 w-1 rounded-full"
                        style={{ backgroundColor: 'var(--amber)' }}
                      />
                      {link.badge}
                    </span>
                  )}
                </div>
                <div
                  className="mt-0.5 truncate text-[12px]"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {link.description}
                </div>
                <div
                  className="font-mono-geek mt-1 text-[11px]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {link.shortLabel}
                </div>
              </div>

              <ArrowUpRight
                className="mt-1 h-4 w-4 shrink-0 opacity-40 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-100"
                style={{ color: 'var(--text-secondary)' }}
              />
            </a>
          ))}
        </div>
      </section>

      {/* Geek Runtime Telemetry */}
      <section
        className="hidden rounded-xl p-4 lg:block"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-subtle)',
        }}
      >
        <div className="mb-2.5 flex items-center justify-between">
          <span
            className="font-mono-geek text-[11px] uppercase tracking-widest"
            style={{ color: 'var(--text-muted)' }}
          >
            // runtime
          </span>
          <span
            className="font-mono-geek text-[10.5px]"
            style={{
              color: runtime?.mode === 'live' ? 'var(--accent)' : 'var(--amber)',
            }}
          >
            {runtime?.mode === 'live' ? 'LIVE_API' : 'DEMO_MODE'}
          </span>
        </div>

        <div className="font-mono-geek space-y-2 text-[11.5px]">
          <div className="flex items-center justify-between gap-2">
            <span
              className="inline-flex shrink-0 items-center gap-1.5"
              style={{ color: 'var(--text-muted)' }}
            >
              <Cpu className="h-3.5 w-3.5" />
              模型
            </span>
            <span className="truncate" style={{ color: 'var(--text-secondary)' }}>
              {runtime?.model || 'deepseek-v4.1-flash'}
            </span>
          </div>
          <div
            className="flex items-center justify-between gap-2"
            title={
              runtime
                ? `共 ${runtime.memoryCounts.total} 条知识（本地 ${
                    runtime.memoryCounts.total - runtime.memoryCounts.siteFacts
                  } 条 + 外部同步 ${runtime.memoryCounts.siteFacts} 条），${
                    runtime.memoryCounts.embedded > 0 ? '语义向量 + 词法混合检索' : '词法检索'
                  }`
                : undefined
            }
          >
            <span
              className="inline-flex shrink-0 items-center gap-1.5"
              style={{ color: 'var(--text-muted)' }}
            >
              <Database className="h-3.5 w-3.5" />
              知识库
            </span>
            <span className="whitespace-nowrap" style={{ color: 'var(--text-secondary)' }}>
              {runtime
                ? `${runtime.memoryCounts.total} 条 · ${
                    runtime.memoryCounts.embedded > 0 ? '混合检索' : '词法检索'
                  }`
                : '加载中…'}
            </span>
          </div>
        </div>
      </section>
    </aside>
  );
};
