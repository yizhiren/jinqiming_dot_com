import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AdminPage } from './components/AdminPage';
import { ChatStage } from './components/ChatStage';
import { CommandPalette } from './components/CommandPalette';
import { Footer } from './components/Footer';
import { Header } from './components/Header';
import { Sidebar } from './components/Sidebar';
import type {
  PersonaModeOption,
  ProfileConfig,
  PublicSiteStats,
  RuntimeStatus,
  UIMessage,
} from './types';

const DEFAULT_PROFILE: ProfileConfig = {
  site: {
    domain: 'example.com',
    title: 'Digital Twin',
    description: 'Personal homepage and AI digital twin',
    subtitle: 'Digital Twin',
  },
  identity: {
    name: 'Host',
    handle: 'twin',
    monogram: 'DT',
    roles: [],
    bio: '',
    location: '',
    statusText: 'online · digital_twin',
  },
  chat: {
    welcomeHeading: '你好，欢迎来到我的数字分身。',
    welcomeIntro: '正在加载个人配置…',
    inputPlaceholder: '输入消息，或使用 /clear…',
  },
  links: [],
  starterPrompts: [],
};

function uid(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function App() {
  const isAdminRoute = window.location.pathname.replace(/\/+$/, '') === '/admin';
  const [profile, setProfile] = useState<ProfileConfig>(DEFAULT_PROFILE);
  const [runtime, setRuntime] = useState<RuntimeStatus | null>(null);
  const [siteStats, setSiteStats] = useState<PublicSiteStats | null>(null);
  const [modes, setModes] = useState<PersonaModeOption[]>([]);
  const [activeMode, setActiveMode] = useState<string>('');
  const [messages, setMessages] = useState<UIMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [showMemoryTrace, setShowMemoryTrace] = useState(true);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const saved = localStorage.getItem('digital_twin_theme');
    return saved === 'light' ? 'light' : 'dark';
  });

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('digital_twin_theme', theme);
  }, [theme]);

  useEffect(() => {
    const endpoint = isAdminRoute ? '/api/profile?track=0' : '/api/profile';
    fetch(endpoint)
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            profile?: ProfileConfig;
            runtime?: RuntimeStatus;
            stats?: PublicSiteStats | null;
            modes?: PersonaModeOption[];
            defaultMode?: string;
          } | null
        ) => {
          if (data?.profile) {
            setProfile(data.profile);
            document.title = isAdminRoute
              ? `Admin · ${data.profile.site.domain}`
              : data.profile.site.title;
          }
          if (data?.runtime) {
            setRuntime(data.runtime);
          }
          if (data?.stats) {
            setSiteStats(data.stats);
          }
          if (Array.isArray(data?.modes) && data.modes.length > 0) {
            setModes(data.modes);
            setActiveMode((prev) => prev || data.defaultMode || data.modes![0].id);
          }
        }
      )
      .catch(() => {
        // Keep fallback profile
      });
  }, [isAdminRoute]);

  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, []);

  const handleToggleTheme = useCallback(() => {
    setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
  }, []);

  const handleClearChat = useCallback(() => {
    abortRef.current?.abort();
    setIsStreaming(false);
    setMessages([]);
  }, []);

  const handleStopStreaming = useCallback(() => {
    abortRef.current?.abort();
    setIsStreaming(false);
    setMessages((prev) => prev.map((m) => (m.streaming ? { ...m, streaming: false } : m)));
  }, []);

  const handleSendMessage = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || isStreaming) return;

      // Local geek slash commands
      const lower = text.toLowerCase();
      if (lower === '/clear' || lower === '/reset') {
        handleClearChat();
        return;
      }
      if (lower === '/theme') {
        handleToggleTheme();
        return;
      }
      const matchedLink = profile.links.find(
        (l) => l.command && l.command.toLowerCase() === lower
      );
      if (matchedLink) {
        window.open(matchedLink.url, '_blank', 'noopener,noreferrer');
        setMessages((prev) => [
          ...prev,
          { id: uid(), role: 'user', content: text, createdAt: Date.now() },
          {
            id: uid(),
            role: 'assistant',
            content: `已为你打开 **${matchedLink.label}**：[${matchedLink.shortLabel}](${matchedLink.url})${
              matchedLink.badge ? `（${matchedLink.badge}）` : ''
            }`,
            createdAt: Date.now(),
          },
        ]);
        return;
      }

      const historyPayload = messages
        .filter((m) => !m.error && m.content.trim().length > 0)
        .slice(-10)
        .map((m) => ({ role: m.role, content: m.content }));

      const userMsg: UIMessage = {
        id: uid(),
        role: 'user',
        content: text,
        createdAt: Date.now(),
      };
      const assistantId = uid();
      const assistantMsg: UIMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        createdAt: Date.now(),
        streaming: true,
      };

      setMessages((prev) => [...prev, userMsg, assistantMsg]);
      setIsStreaming(true);

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const response = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: text,
            history: historyPayload,
            ...(activeMode ? { mode: activeMode } : {}),
          }),
          signal: controller.signal,
        });

        if (!response.ok) {
          let errMsg = `请求失败 (${response.status})`;
          try {
            const errJson = (await response.json()) as { error?: string };
            if (errJson.error) errMsg = errJson.error;
          } catch {
            // ignore
          }
          throw new Error(errMsg);
        }

        const reader = response.body?.getReader();
        if (!reader) throw new Error('浏览器不支持流式读取');

        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        let currentEvent = 'message';

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';

          for (const rawLine of lines) {
            const line = rawLine.trimEnd();
            if (!line) {
              currentEvent = 'message';
              continue;
            }
            if (line.startsWith('event:')) {
              currentEvent = line.slice(6).trim();
              continue;
            }
            if (line.startsWith('data:')) {
              const payloadStr = line.slice(5).trim();
              if (!payloadStr) continue;
              try {
                const payload = JSON.parse(payloadStr) as Record<string, unknown>;
                if (currentEvent === 'meta') {
                  setMessages((prev) =>
                    prev.map((m) =>
                      m.id === assistantId
                        ? { ...m, meta: payload as unknown as UIMessage['meta'] }
                        : m
                    )
                  );
                } else if (currentEvent === 'delta' && typeof payload.text === 'string') {
                  const chunk = payload.text;
                  setMessages((prev) =>
                    prev.map((m) =>
                      m.id === assistantId ? { ...m, content: m.content + chunk } : m
                    )
                  );
                } else if (currentEvent === 'error' && typeof payload.message === 'string') {
                  throw new Error(payload.message);
                } else if (currentEvent === 'done') {
                  setSiteStats((prev) =>
                    prev ? { ...prev, totalChats: prev.totalChats + 1 } : prev
                  );
                }
              } catch (parseErr) {
                if (currentEvent === 'error') throw parseErr;
              }
            }
          }
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          const message = err instanceof Error ? err.message : '连接中断，请重试';
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    content: m.content || `⚠️ ${message}`,
                    error: !m.content,
                    streaming: false,
                  }
                : m
            )
          );
        }
      } finally {
        setIsStreaming(false);
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId ? { ...m, streaming: false } : m))
        );
      }
    },
    [activeMode, handleClearChat, handleToggleTheme, isStreaming, messages, profile.links]
  );

  if (isAdminRoute) {
    return (
      <AdminPage profile={profile} theme={theme} onToggleTheme={handleToggleTheme} />
    );
  }

  return (
    <div className="bg-dot-grid flex min-h-screen flex-col">
      <Header
        profile={profile}
        runtime={runtime}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        onOpenPalette={() => setPaletteOpen(true)}
      />

      <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 py-5 sm:px-6 lg:flex-row lg:items-start">
        <Sidebar profile={profile} runtime={runtime} />

        <ChatStage
          profile={profile}
          runtime={runtime}
          modes={modes}
          activeMode={activeMode}
          onSelectMode={setActiveMode}
          messages={messages}
          isStreaming={isStreaming}
          showMemoryTrace={showMemoryTrace}
          onToggleMemoryTrace={() => setShowMemoryTrace((v) => !v)}
          onSendMessage={handleSendMessage}
          onStopStreaming={handleStopStreaming}
          onClearChat={handleClearChat}
        />
      </div>

      <Footer profile={profile} stats={siteStats} />

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        profile={profile}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        onToggleMemoryTrace={() => setShowMemoryTrace((v) => !v)}
        onClearChat={handleClearChat}
        onAskPrompt={handleSendMessage}
      />
    </div>
  );
}

export default App;
