import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Cpu,
  Database,
  Eye,
  EyeOff,
  Lock,
  LogOut,
  MessageSquare,
  Moon,
  RefreshCw,
  Search,
  ShieldAlert,
  Sun,
  Terminal,
  Users,
} from 'lucide-react';
import type { AdminOverviewData, DailyTrendPoint, ProfileConfig } from '../types';

const TOKEN_STORAGE_KEY = 'digital_twin_admin_token';

type TrendMetric = 'pv' | 'uv' | 'chats' | 'rateLimited';

interface AdminPageProps {
  profile: ProfileConfig;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
}

function formatUptime(sec: number): string {
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m ${sec % 60}s`;
}

function formatTime(iso: string | null): string {
  if (!iso) return '未同步';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

const METRIC_LABELS: Record<TrendMetric, string> = {
  pv: 'PV 访问',
  uv: 'UV 访客',
  chats: '对话数',
  rateLimited: '限流拦截',
};

function MetricBarChart({
  trend,
  metric,
  onMetricChange,
}: {
  trend: DailyTrendPoint[];
  metric: TrendMetric;
  onMetricChange: (m: TrendMetric) => void;
}) {
  const maxVal = Math.max(1, ...trend.map((p) => p[metric]));

  return (
    <section
      className="rounded-xl p-5"
      style={{
        backgroundColor: 'var(--bg-surface)',
        border: '1px solid var(--border-subtle)',
      }}
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <span
          className="font-mono-geek text-[11px] uppercase tracking-widest"
          style={{ color: 'var(--text-muted)' }}
        >
          // trend_7d
        </span>
        <div className="flex flex-wrap gap-1">
          {(Object.keys(METRIC_LABELS) as TrendMetric[]).map((key) => {
            const active = metric === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => onMetricChange(key)}
                className="font-mono-geek cursor-pointer rounded-md px-2 py-1 text-[11px] transition-colors"
                style={{
                  backgroundColor: active ? 'var(--accent-dim)' : 'var(--bg-elevated)',
                  border: `1px solid ${active ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                  color: active ? 'var(--accent)' : 'var(--text-secondary)',
                }}
              >
                {METRIC_LABELS[key]}
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-2.5">
        {trend.map((point) => {
          const val = point[metric];
          const pct = val > 0 ? Math.max(6, Math.round((val / maxVal) * 100)) : 0;
          return (
            <div key={point.date} className="font-mono-geek flex items-center gap-3 text-[11.5px]">
              <span className="w-20 shrink-0" style={{ color: 'var(--text-muted)' }}>
                {point.date.slice(5)}
              </span>
              <div
                className="h-5 flex-1 overflow-hidden rounded"
                style={{ backgroundColor: 'var(--bg-elevated)' }}
              >
                <div
                  className="h-full rounded transition-all duration-300"
                  style={{
                    width: `${pct}%`,
                    backgroundColor: metric === 'rateLimited' ? 'var(--amber)' : 'var(--accent)',
                  }}
                />
              </div>
              <span className="w-10 shrink-0 text-right" style={{ color: 'var(--text-primary)' }}>
                {val}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export const AdminPage: React.FC<AdminPageProps> = ({ profile, theme, onToggleTheme }) => {
  const [token, setToken] = useState<string>(
    () => sessionStorage.getItem(TOKEN_STORAGE_KEY) || ''
  );
  const [tokenInput, setTokenInput] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [data, setData] = useState<AdminOverviewData | null>(null);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncBanner, setSyncBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [metric, setMetric] = useState<TrendMetric>('pv');
  const [queryFilter, setQueryFilter] = useState('');

  const fetchOverview = useCallback(async (authToken: string) => {
    if (!authToken) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/overview', {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (res.status === 401) {
          sessionStorage.removeItem(TOKEN_STORAGE_KEY);
          setToken('');
          setData(null);
        }
        throw new Error(body.error || `鉴权失败 (${res.status})`);
      }
      const json = (await res.json()) as AdminOverviewData;
      sessionStorage.setItem(TOKEN_STORAGE_KEY, authToken);
      setToken(authToken);
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载后台数据失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (token) void fetchOverview(token);
  }, [fetchOverview, token]);

  const handleLogin = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = tokenInput.trim();
    if (!trimmed) return;
    void fetchOverview(trimmed);
  };

  const handleLogout = () => {
    sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    setToken('');
    setTokenInput('');
    setData(null);
    setSyncBanner(null);
  };

  const handleTriggerSync = async () => {
    if (!token || syncing) return;
    setSyncing(true);
    setSyncBanner(null);
    setError(null);
    try {
      const res = await fetch('/api/admin/sync', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `同步失败 (${res.status})`);
      }
      const result = (await res.json()) as { syncedCount: number };
      setSyncBanner(`同步完成：当前已加载 ${result.syncedCount} 条外部知识并刷新向量索引`);
      await fetchOverview(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : '手动同步失败');
    } finally {
      setSyncing(false);
    }
  };

  const filteredChats = useMemo(() => {
    const list = data?.analytics?.recentChats ?? [];
    const q = queryFilter.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (item) =>
        item.question.toLowerCase().includes(q) ||
        item.visitorId.toLowerCase().includes(q) ||
        item.topTopics.some((t) => t.toLowerCase().includes(q))
    );
  }, [data, queryFilter]);

  if (!data) {
    return (
      <div className="bg-dot-grid flex min-h-screen flex-col items-center justify-center px-4">
        <div
          className="w-full max-w-md rounded-2xl p-6"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span
                className="flex h-8 w-8 items-center justify-center rounded-lg"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  border: '1px solid var(--border-strong)',
                  color: 'var(--accent)',
                }}
              >
                <Lock className="h-4 w-4" />
              </span>
              <div>
                <h1 className="font-mono-geek m-0 text-sm font-semibold">
                  ~/admin/{profile.identity.handle}
                </h1>
                <p className="m-0 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                  {profile.site.domain} · 后台数据控制台
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onToggleTheme}
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
              aria-label="切换主题"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>

          <form onSubmit={handleLogin} className="space-y-3">
            <label
              className="font-mono-geek block text-[11.5px]"
              style={{ color: 'var(--text-secondary)' }}
            >
              ADMIN_TOKEN
            </label>
            <div className="relative">
              <input
                type={showToken ? 'text' : 'password'}
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="输入 .env 中配置的 ADMIN_TOKEN"
                autoFocus
                className="font-mono-geek w-full rounded-lg py-2.5 pr-10 pl-3 text-[13px] outline-none"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  border: '1px solid var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
              />
              <button
                type="button"
                onClick={() => setShowToken((v) => !v)}
                className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
                aria-label="切换口令可见性"
              >
                {showToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>

            {error && (
              <div
                className="rounded-lg px-3 py-2 text-[12px]"
                style={{
                  backgroundColor: 'var(--amber-dim)',
                  border: '1px solid var(--amber-border)',
                  color: 'var(--amber)',
                }}
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading || !tokenInput.trim()}
              className="font-mono-geek w-full cursor-pointer rounded-lg py-2.5 text-[13px] font-medium transition-opacity disabled:opacity-50"
              style={{
                backgroundColor: 'var(--accent)',
                color: '#06120c',
              }}
            >
              {loading ? '正在验证…' : '解锁控制台'}
            </button>
          </form>

          <div className="mt-4 text-center">
            <a
              href="/"
              className="font-mono-geek inline-flex items-center gap-1.5 text-[12px]"
              style={{ color: 'var(--text-muted)' }}
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              返回主页
            </a>
          </div>
        </div>
      </div>
    );
  }

  const summary = data.analytics?.summary;
  const quotaPct = summary
    ? Math.min(100, Math.round((summary.todayChats / Math.max(1, summary.dailyGlobalMax)) * 100))
    : 0;

  return (
    <div className="bg-dot-grid flex min-h-screen flex-col">
      <header
        className="sticky top-0 z-30 backdrop-blur-md"
        style={{
          borderBottom: '1px solid var(--border-subtle)',
          backgroundColor: 'color-mix(in srgb, var(--bg-canvas) 84%, transparent)',
        }}
      >
        <div className="mx-auto flex h-13 max-w-6xl items-center justify-between px-4 sm:px-6">
          <div className="flex items-center gap-3">
            <a
              href="/"
              className="inline-flex items-center gap-1.5 text-[12.5px]"
              style={{ color: 'var(--text-secondary)' }}
            >
              <ArrowLeft className="h-4 w-4" />
              主页
            </a>
            <span style={{ color: 'var(--border-strong)' }}>/</span>
            <span className="font-mono-geek inline-flex items-center gap-1.5 text-[13px] font-semibold">
              <Terminal className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
              admin · {profile.site.domain}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void fetchOverview(token)}
              disabled={loading}
              className="font-mono-geek inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px]"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </button>
            <button
              type="button"
              onClick={onToggleTheme}
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
              aria-label="切换主题"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="font-mono-geek inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1.5 text-[12px]"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-muted)',
              }}
            >
              <LogOut className="h-3.5 w-3.5" />
              退出
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 py-5 sm:px-6">
        {error && (
          <div
            className="rounded-xl px-4 py-3 text-[13px]"
            style={{
              backgroundColor: 'var(--amber-dim)',
              border: '1px solid var(--amber-border)',
              color: 'var(--amber)',
            }}
          >
            {error}
          </div>
        )}
        {syncBanner && (
          <div
            className="rounded-xl px-4 py-3 text-[13px]"
            style={{
              backgroundColor: 'var(--accent-dim)',
              border: '1px solid var(--accent-border)',
              color: 'var(--accent)',
            }}
          >
            {syncBanner}
          </div>
        )}

        {/* KPI Cards */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div
            className="rounded-xl p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <div
              className="font-mono-geek flex items-center justify-between text-[11px]"
              style={{ color: 'var(--text-muted)' }}
            >
              <span>PAGE VIEWS</span>
              <Eye className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
            </div>
            <div className="font-mono-geek mt-2 text-2xl font-bold">{summary?.totalPv ?? 0}</div>
            <div className="font-mono-geek mt-1 text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
              今日 +{summary?.todayPv ?? 0}
            </div>
          </div>

          <div
            className="rounded-xl p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <div
              className="font-mono-geek flex items-center justify-between text-[11px]"
              style={{ color: 'var(--text-muted)' }}
            >
              <span>UNIQUE VISITORS</span>
              <Users className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
            </div>
            <div className="font-mono-geek mt-2 text-2xl font-bold">{summary?.totalUv ?? 0}</div>
            <div className="font-mono-geek mt-1 text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
              今日 +{summary?.todayUv ?? 0}
            </div>
          </div>

          <div
            className="rounded-xl p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <div
              className="font-mono-geek flex items-center justify-between text-[11px]"
              style={{ color: 'var(--text-muted)' }}
            >
              <span>TOTAL CHATS</span>
              <MessageSquare className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
            </div>
            <div className="font-mono-geek mt-2 text-2xl font-bold">{summary?.totalChats ?? 0}</div>
            <div className="font-mono-geek mt-1 text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
              今日 +{summary?.todayChats ?? 0}
            </div>
          </div>

          <div
            className="rounded-xl p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <div
              className="font-mono-geek flex items-center justify-between text-[11px]"
              style={{ color: 'var(--text-muted)' }}
            >
              <span>DAILY QUOTA</span>
              <ShieldAlert
                className="h-3.5 w-3.5"
                style={{ color: quotaPct >= 80 ? 'var(--amber)' : 'var(--accent)' }}
              />
            </div>
            <div className="font-mono-geek mt-2 text-2xl font-bold">
              {summary?.todayChats ?? 0}
              <span className="text-sm font-normal" style={{ color: 'var(--text-muted)' }}>
                /{summary?.dailyGlobalMax ?? 500}
              </span>
            </div>
            <div
              className="mt-2 h-1.5 overflow-hidden rounded-full"
              style={{ backgroundColor: 'var(--bg-elevated)' }}
            >
              <div
                className="h-full rounded-full"
                style={{
                  width: `${quotaPct}%`,
                  backgroundColor: quotaPct >= 80 ? 'var(--amber)' : 'var(--accent)',
                }}
              />
            </div>
          </div>
        </div>

        {/* 7-day trend + Runtime Telemetry */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <MetricBarChart
            trend={data.analytics?.trend7d ?? []}
            metric={metric}
            onMetricChange={setMetric}
          />

          <section
            className="rounded-xl p-5"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <div className="mb-4 flex items-center justify-between">
              <span
                className="font-mono-geek text-[11px] uppercase tracking-widest"
                style={{ color: 'var(--text-muted)' }}
              >
                // runtime_telemetry
              </span>
              <span
                className="font-mono-geek rounded px-2 py-0.5 text-[11px]"
                style={{
                  backgroundColor: 'var(--accent-dim)',
                  color: 'var(--accent)',
                }}
              >
                {data.runtime.mode === 'live' ? 'LIVE_API' : 'DEMO_MODE'}
              </span>
            </div>

            <div className="font-mono-geek space-y-2.5 text-[12px]">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                  <Cpu className="h-3.5 w-3.5" /> 对话模型
                </span>
                <span>{data.runtime.model}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                  <Database className="h-3.5 w-3.5" /> 向量模型与覆盖
                </span>
                <span>
                  {data.system.embeddingModel} ({data.runtime.memoryCounts.embedded}/
                  {data.runtime.memoryCounts.total})
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                  <Activity className="h-3.5 w-3.5" /> 进程内存 (RSS / Heap)
                </span>
                <span>
                  {data.system.rssMb} MiB / {data.system.heapUsedMb} MiB
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span style={{ color: 'var(--text-muted)' }}>运行时长</span>
                <span>{formatUptime(data.system.uptimeSec)}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span style={{ color: 'var(--text-muted)' }}>限流拦截 (累计 / 今日)</span>
                <span style={{ color: (summary?.todayRateLimited ?? 0) > 0 ? 'var(--amber)' : 'inherit' }}>
                  {summary?.totalRateLimited ?? 0} / {summary?.todayRateLimited ?? 0}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span style={{ color: 'var(--text-muted)' }}>限流阈值</span>
                <span>
                  {data.system.rateLimit.maxRequests}/min · IP {data.system.rateLimit.dailyIpMax}/day
                </span>
              </div>
            </div>
          </section>
        </div>

        {/* External Knowledge Sources */}
        <section
          className="rounded-xl p-5"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <span
                className="font-mono-geek text-[11px] uppercase tracking-widest"
                style={{ color: 'var(--text-muted)' }}
              >
                // knowledge_sources
              </span>
              <span className="font-mono-geek ml-3 text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
                本地 {data.runtime.memoryCounts.total - data.runtime.memoryCounts.siteFacts} 条 · 外部{' '}
                {data.runtime.memoryCounts.siteFacts} 条
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleTriggerSync()}
              disabled={syncing}
              className="font-mono-geek inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px] font-medium disabled:opacity-50"
              style={{
                backgroundColor: 'var(--accent-dim)',
                border: '1px solid var(--accent-border)',
                color: 'var(--accent)',
              }}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? '正在同步…' : '立即刷新同步'}
            </button>
          </div>

          {data.sources.length === 0 ? (
            <p className="m-0 text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
              暂未配置外部知识源（FACT_SITE_URLS）。
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="font-mono-geek w-full border-collapse text-left text-[12px]">
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-muted)' }}>
                    <th className="py-2 pr-4 font-normal">源地址</th>
                    <th className="py-2 pr-4 font-normal">已索引条数</th>
                    <th className="py-2 font-normal">最近更新时间</th>
                  </tr>
                </thead>
                <tbody>
                  {data.sources.map((src) => (
                    <tr key={src.url} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                      <td className="py-2.5 pr-4 break-all">{src.url}</td>
                      <td className="py-2.5 pr-4">
                        <span
                          className="rounded px-2 py-0.5 text-[11px]"
                          style={{
                            backgroundColor: src.count > 0 ? 'var(--accent-dim)' : 'var(--amber-dim)',
                            color: src.count > 0 ? 'var(--accent)' : 'var(--amber)',
                          }}
                        >
                          {src.count} facts
                        </span>
                      </td>
                      <td className="py-2.5" style={{ color: 'var(--text-secondary)' }}>
                        {formatTime(src.updatedAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Recent Visitor Questions */}
        <section
          className="rounded-xl p-5"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <span
              className="font-mono-geek text-[11px] uppercase tracking-widest"
              style={{ color: 'var(--text-muted)' }}
            >
              // recent_queries ({filteredChats.length})
            </span>
            <div className="relative w-full sm:w-64">
              <Search
                className="absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2"
                style={{ color: 'var(--text-muted)' }}
              />
              <input
                type="text"
                value={queryFilter}
                onChange={(e) => setQueryFilter(e.target.value)}
                placeholder="筛选提问、访客或命中主题…"
                className="font-mono-geek w-full rounded-md py-1.5 pr-3 pl-8 text-[12px] outline-none"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  border: '1px solid var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>
          </div>

          {filteredChats.length === 0 ? (
            <p className="m-0 text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
              暂无符合条件的访客提问记录。
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[12.5px]">
                <thead>
                  <tr
                    className="font-mono-geek text-[11px]"
                    style={{ borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-muted)' }}
                  >
                    <th className="py-2 pr-3 font-normal">时间</th>
                    <th className="py-2 pr-3 font-normal">访客</th>
                    <th className="py-2 pr-4 font-normal">提问内容</th>
                    <th className="py-2 pr-4 font-normal">命中记忆</th>
                    <th className="py-2 pr-3 font-normal">耗时</th>
                    <th className="py-2 font-normal">状态</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredChats.map((entry) => (
                    <tr
                      key={entry.id}
                      style={{ borderBottom: '1px solid var(--border-subtle)' }}
                    >
                      <td
                        className="font-mono-geek py-2.5 pr-3 whitespace-nowrap text-[11px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {formatTime(entry.timestamp)}
                      </td>
                      <td
                        className="font-mono-geek py-2.5 pr-3 text-[11px]"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        {entry.visitorId.slice(0, 6)}
                      </td>
                      <td className="max-w-sm py-2.5 pr-4 break-words">
                        {entry.mode && (
                          <span
                            className="font-mono-geek mr-1.5 rounded px-1.5 py-0.5 text-[10.5px]"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              border: '1px solid var(--border-subtle)',
                              color: 'var(--text-secondary)',
                            }}
                          >
                            {entry.mode}
                          </span>
                        )}
                        {entry.question}
                      </td>
                      <td className="max-w-xs py-2.5 pr-4 text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
                        <span className="font-mono-geek mr-1.5" style={{ color: 'var(--accent)' }}>
                          [{entry.hitCount}]
                        </span>
                        {entry.topTopics.join(' · ') || '—'}
                      </td>
                      <td
                        className="font-mono-geek py-2.5 pr-3 whitespace-nowrap text-[11px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {entry.retrievalMs}ms / {(entry.totalMs / 1000).toFixed(1)}s
                      </td>
                      <td className="font-mono-geek py-2.5 text-[11px]">
                        <span
                          className="rounded px-1.5 py-0.5"
                          style={{
                            backgroundColor:
                              entry.status === 'ok' ? 'var(--accent-dim)' : 'var(--amber-dim)',
                            color: entry.status === 'ok' ? 'var(--accent)' : 'var(--amber)',
                          }}
                        >
                          {entry.status.toUpperCase()}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  );
};
