import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  CornerDownLeft,
  Eye,
  EyeOff,
  RotateCcw,
  Sparkles,
  Square,
} from 'lucide-react';
import type { PersonaModeOption, ProfileConfig, RuntimeStatus, UIMessage } from '../types';
import { MessageContent } from './MessageContent';

interface ChatStageProps {
  profile: ProfileConfig;
  runtime: RuntimeStatus | null;
  modes: PersonaModeOption[];
  activeMode: string;
  onSelectMode: (modeId: string) => void;
  messages: UIMessage[];
  isStreaming: boolean;
  showMemoryTrace: boolean;
  onToggleMemoryTrace: () => void;
  onSendMessage: (text: string) => void;
  onStopStreaming: () => void;
  onClearChat: () => void;
}

function MemoryTracePill({
  meta,
}: {
  meta: NonNullable<UIMessage['meta']>;
}) {
  const [open, setOpen] = useState(false);

  if (!meta.memories || meta.memories.length === 0) return null;

  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="font-mono-geek inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] transition-colors cursor-pointer"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          border: '1px solid var(--border-subtle)',
          color: 'var(--text-muted)',
        }}
      >
        {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        <span>
          memory_hit[{meta.memories.length}] · {meta.retrievalMs}ms
        </span>
      </button>

      {open && (
        <div
          className="mt-1.5 space-y-1.5 rounded-lg p-2.5 text-[12px]"
          style={{
            backgroundColor: 'var(--bg-code)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          {meta.memories.map((mem) => (
            <div key={mem.id} className="flex flex-col gap-0.5">
              <div className="font-mono-geek flex items-center gap-2 text-[11px]">
                <span
                  className="rounded px-1 py-0.5 uppercase"
                  style={{
                    backgroundColor:
                      mem.type === 'fact' ? 'var(--accent-dim)' : 'var(--amber-dim)',
                    color: mem.type === 'fact' ? 'var(--accent)' : 'var(--amber)',
                  }}
                >
                  {mem.type}
                </span>
                <span style={{ color: 'var(--text-primary)' }}>{mem.topic}</span>
                <span className="ml-auto" style={{ color: 'var(--text-muted)' }}>
                  score {mem.score.toFixed(2)}
                </span>
              </div>
              <p
                className="m-0 text-[11.5px] leading-snug"
                style={{ color: 'var(--text-secondary)' }}
              >
                {mem.preview}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export const ChatStage: React.FC<ChatStageProps> = ({
  profile,
  runtime,
  modes,
  activeMode,
  onSelectMode,
  messages,
  isStreaming,
  showMemoryTrace,
  onToggleMemoryTrace,
  onSendMessage,
  onStopStreaming,
  onClearChat,
}) => {
  const [input, setInput] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages]);

  const resizeTextarea = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 150)}px`;
  };

  const handleSubmit = () => {
    const trimmed = input.trim();
    if (!trimmed || isStreaming) return;
    setInput('');
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
    onSendMessage(trimmed);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleSubmit();
    }
  };

  return (
    <main
      className="flex min-h-[620px] flex-1 flex-col overflow-hidden rounded-xl lg:h-[calc(100vh-5.5rem)]"
      style={{
        backgroundColor: 'var(--bg-surface)',
        border: '1px solid var(--border-subtle)',
        boxShadow: 'var(--shadow-soft)',
      }}
    >
      {/* Chat Workspace Header */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-5"
        style={{ borderBottom: '1px solid var(--border-subtle)' }}
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <span
            className="font-mono-geek text-[12.5px] font-medium"
            style={{ color: 'var(--text-primary)' }}
          >
            ~/chat/{profile.identity.handle}
          </span>

          {modes.length > 1 && (
            <div
              className="inline-flex items-center gap-0.5 rounded-lg p-0.5"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                border: '1px solid var(--border-subtle)',
              }}
              role="tablist"
              aria-label="对话人格模式"
            >
              {modes.map((m) => {
                const selected = m.id === activeMode;
                return (
                  <button
                    key={m.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    disabled={isStreaming}
                    onClick={() => onSelectMode(m.id)}
                    title={m.description || `${m.label}模式`}
                    className="font-mono-geek cursor-pointer rounded-md px-2 py-0.5 text-[11px] transition-colors disabled:opacity-50"
                    style={{
                      backgroundColor: selected ? 'var(--accent-dim)' : 'transparent',
                      border: `1px solid ${selected ? 'var(--accent-border)' : 'transparent'}`,
                      color: selected ? 'var(--accent)' : 'var(--text-muted)',
                    }}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleMemoryTrace}
            className="font-mono-geek inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] transition-colors cursor-pointer"
            style={{
              backgroundColor: showMemoryTrace ? 'var(--accent-dim)' : 'transparent',
              border: `1px solid ${showMemoryTrace ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
              color: showMemoryTrace ? 'var(--accent)' : 'var(--text-muted)',
            }}
            title="显示或隐藏每次回复命中的记忆片段"
          >
            {showMemoryTrace ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            <span className="hidden sm:inline">记忆溯源</span>
          </button>

          {messages.length > 0 && (
            <button
              type="button"
              onClick={onClearChat}
              disabled={isStreaming}
              className="font-mono-geek inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] transition-colors cursor-pointer disabled:opacity-40"
              style={{
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
              title="清空当前对话 (/clear)"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">重置</span>
            </button>
          )}
        </div>
      </div>

      {/* Messages / Zero-State Area */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-5 sm:px-6">
        {messages.length === 0 ? (
          <div className="mx-auto flex h-full max-w-2xl flex-col justify-center py-6">
            <div
              className="font-mono-geek mb-3 inline-flex w-fit items-center gap-2 rounded-full px-3 py-1 text-[11.5px]"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              <Sparkles className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
              <span>
                $ ./talk --to {profile.identity.handle}
                {activeMode ? ` --mode ${activeMode}` : ''}
              </span>
            </div>

            <h2 className="m-0 text-2xl font-semibold tracking-tight sm:text-[28px]">
              {profile.chat.welcomeHeading}
            </h2>

            <p
              className="mt-3 mb-0 max-w-xl text-[14.5px] leading-relaxed"
              style={{ color: 'var(--text-secondary)' }}
            >
              {profile.chat.welcomeIntro}
            </p>

            {/* Starter Prompts Grid */}
            <div className="mt-7 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {profile.starterPrompts.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => onSendMessage(item.prompt)}
                  className="group flex flex-col justify-between rounded-xl p-3.5 text-left transition-all cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)',
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.borderColor = 'var(--accent-border)';
                    e.currentTarget.style.backgroundColor = 'var(--bg-hover)';
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.borderColor = 'var(--border-subtle)';
                    e.currentTarget.style.backgroundColor = 'var(--bg-elevated)';
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="text-[13px] font-medium"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {item.label}
                    </span>
                    <ArrowRight
                      className="h-3.5 w-3.5 shrink-0 opacity-40 transition-transform group-hover:translate-x-0.5 group-hover:opacity-100"
                      style={{ color: 'var(--accent)' }}
                    />
                  </div>
                  <span
                    className="mt-1.5 line-clamp-2 text-[12px] leading-relaxed"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {item.prompt}
                  </span>
                </button>
              ))}
            </div>

            <div
              className="font-mono-geek mt-6 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]"
              style={{ color: 'var(--text-muted)' }}
            >
              <span>快捷命令：</span>
              {profile.links
                .filter((l) => Boolean(l.command))
                .map((l) => (
                  <span key={l.id}>{l.command}</span>
                ))}
              <span>/clear</span>
              <span>⌘K</span>
            </div>
          </div>
        ) : (
          <div className="mx-auto flex max-w-3xl flex-col gap-5">
            {messages.map((msg) => {
              const isUser = msg.role === 'user';
              return (
                <div
                  key={msg.id}
                  className={`flex gap-3 ${isUser ? 'justify-end' : 'justify-start'}`}
                >
                  {!isUser && (
                    <div
                      className="font-mono-geek mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[11px] font-bold"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        border: '1px solid var(--border-strong)',
                        color: 'var(--accent)',
                      }}
                    >
                      {profile.identity.monogram}
                    </div>
                  )}

                  <div className={`min-w-0 ${isUser ? 'max-w-[82%]' : 'max-w-[88%] flex-1'}`}>
                    <div
                      className={`mb-1 flex items-center gap-2 text-[11px] ${
                        isUser ? 'justify-end' : 'justify-start'
                      }`}
                    >
                      <span
                        className="font-mono-geek"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {isUser ? 'you' : profile.identity.name}
                      </span>
                    </div>

                    <div
                      className="rounded-xl px-4 py-3"
                      style={
                        isUser
                          ? {
                              backgroundColor: 'var(--bg-elevated)',
                              border: '1px solid var(--border-strong)',
                              color: 'var(--text-primary)',
                            }
                          : {
                              backgroundColor: msg.error
                                ? 'var(--amber-dim)'
                                : 'transparent',
                              border: msg.error
                                ? '1px solid var(--amber-border)'
                                : '1px solid var(--border-subtle)',
                              color: 'var(--text-primary)',
                            }
                      }
                    >
                      <MessageContent content={msg.content} streaming={msg.streaming} />
                    </div>

                    {!isUser && showMemoryTrace && msg.meta && (
                      <MemoryTracePill meta={msg.meta} />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Input Composer */}
      <div
        className="p-3 sm:p-4"
        style={{ borderTop: '1px solid var(--border-subtle)' }}
      >
        <div
          className="mx-auto flex max-w-3xl items-end gap-2 rounded-xl px-3.5 py-2.5 transition-colors"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            border: '1px solid var(--border-strong)',
          }}
        >
          <span
            className="font-mono-geek mb-1.5 hidden select-none text-sm sm:inline"
            style={{ color: 'var(--accent)' }}
          >
            &gt;
          </span>

          <textarea
            ref={textareaRef}
            rows={1}
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              resizeTextarea();
            }}
            onKeyDown={handleKeyDown}
            placeholder={profile.chat.inputPlaceholder}
            className="max-h-[150px] flex-1 resize-none border-0 bg-transparent py-1 text-[14px] leading-relaxed outline-none"
            style={{ color: 'var(--text-primary)' }}
          />

          {isStreaming ? (
            <button
              type="button"
              onClick={onStopStreaming}
              className="font-mono-geek inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-opacity cursor-pointer hover:opacity-90"
              style={{
                backgroundColor: 'var(--amber-dim)',
                border: '1px solid var(--amber-border)',
                color: 'var(--amber)',
              }}
            >
              <Square className="h-3 w-3 fill-current" />
              <span>停止</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleSubmit}
              disabled={!input.trim()}
              className="font-mono-geek inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-35"
              style={{
                backgroundColor: 'var(--accent)',
                color: '#05140e',
              }}
            >
              <span>发送</span>
              <CornerDownLeft className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div
          className="font-mono-geek mx-auto mt-2 flex max-w-3xl items-center justify-between px-1 text-[10.5px]"
          style={{ color: 'var(--text-muted)' }}
        >
          <span>Enter 发送 · Shift+Enter 换行</span>
          {runtime?.mode === 'demo' && <span>Demo Mode · 等待接入 API Key</span>}
        </div>
      </div>
    </main>
  );
};
