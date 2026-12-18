import React from 'react';
import { Eye, MessageSquare, ShieldCheck, Users } from 'lucide-react';
import type { ProfileConfig, PublicSiteStats } from '../types';

interface FooterProps {
  profile: ProfileConfig;
  stats: PublicSiteStats | null;
}

export const Footer: React.FC<FooterProps> = ({ profile, stats }) => {
  const footer = profile.site.footer;
  const year = new Date().getFullYear();
  const copyright = footer?.copyright || `© ${year} ${profile.site.domain}`;
  const showStats = footer?.showStats !== false && stats !== null;
  const icp = footer?.icp?.trim();
  const icpUrl = footer?.icpUrl?.trim() || 'https://beian.miit.gov.cn/';
  const police = footer?.police?.trim();
  const policeUrl = footer?.policeUrl?.trim() || 'https://beian.mps.gov.cn/';

  return (
    <footer
      className="mt-auto"
      style={{
        borderTop: '1px solid var(--border-subtle)',
        backgroundColor: 'color-mix(in srgb, var(--bg-canvas) 88%, transparent)',
      }}
    >
      <div className="font-mono-geek mx-auto flex max-w-6xl flex-col items-center justify-between gap-2.5 px-4 py-3.5 text-[11.5px] sm:flex-row sm:px-6">
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
          <span style={{ color: 'var(--text-muted)' }}>{copyright}</span>
          {icp && (
            <>
              <span style={{ color: 'var(--border-strong)' }}>·</span>
              <a
                href={icpUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="transition-colors hover:underline"
                style={{ color: 'var(--text-muted)' }}
              >
                {icp}
              </a>
            </>
          )}
          {police && (
            <>
              <span style={{ color: 'var(--border-strong)' }}>·</span>
              <a
                href={policeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 transition-colors hover:underline"
                style={{ color: 'var(--text-muted)' }}
              >
                <ShieldCheck className="h-3 w-3" />
                {police}
              </a>
            </>
          )}
        </div>

        {showStats && stats && (
          <div
            className="flex flex-wrap items-center justify-center gap-3 text-[11px]"
            style={{ color: 'var(--text-muted)' }}
          >
            <span className="inline-flex items-center gap-1" title={`今日访问 ${stats.todayPv}`}>
              <Eye className="h-3 w-3" style={{ color: 'var(--accent)' }} />
              <span>{stats.totalPv} views</span>
            </span>
            <span className="inline-flex items-center gap-1" title={`今日访客 ${stats.todayUv}`}>
              <Users className="h-3 w-3" style={{ color: 'var(--accent)' }} />
              <span>{stats.totalUv} visitors</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <MessageSquare className="h-3 w-3" style={{ color: 'var(--accent)' }} />
              <span>{stats.totalChats} chats</span>
            </span>
          </div>
        )}
      </div>
    </footer>
  );
};
