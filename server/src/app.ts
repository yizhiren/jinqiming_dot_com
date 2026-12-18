import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import type { AppConfig } from './config.js';
import { evaluateGuardrail } from './guardrail.js';
import { renderIndexHtml } from './html.js';
import { streamChatReply } from './llm.js';
import type { KnowledgeEngine } from './rag.js';
import { createRateLimiter } from './rateLimit.js';
import type { ChatMessage, DataSource, ProfileConfig, RuntimeStatus } from './types.js';

export interface AppDeps {
  config: AppConfig;
  profile: ProfileConfig;
  profileSource: DataSource;
  knowledge: KnowledgeEngine;
  fetchImpl?: typeof fetch;
  demoDelayMs?: number;
}

export type ChatParseResult =
  | { ok: true; message: string; history: ChatMessage[] }
  | { ok: false; error: string };

function isChatMessage(item: unknown): item is ChatMessage {
  if (typeof item !== 'object' || item === null) return false;
  const candidate = item as Record<string, unknown>;
  const validRole = candidate.role === 'user' || candidate.role === 'assistant';
  return validRole && typeof candidate.content === 'string';
}

function sanitizeHistory(raw: unknown, maxMessages: number, maxChars: number): ChatMessage[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(isChatMessage)
    .slice(-maxMessages)
    .map((m) => ({ role: m.role, content: m.content.slice(0, maxChars) }));
}

export function parseChatRequest(
  body: unknown,
  maxMessageChars = 500,
  maxHistoryMessages = 6
): ChatParseResult {
  const record = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const message = typeof record.message === 'string' ? record.message.trim() : '';
  if (!message) return { ok: false, error: '消息不能为空' };
  if (message.length > maxMessageChars) {
    return { ok: false, error: `单条消息请控制在 ${maxMessageChars} 字以内` };
  }
  return {
    ok: true,
    message,
    history: sanitizeHistory(record.history, maxHistoryMessages, maxMessageChars * 2),
  };
}

function buildRuntimeStatus(deps: AppDeps): RuntimeStatus {
  const stats = deps.knowledge.getStats();
  return {
    mode: deps.config.llm.apiKey ? 'live' : 'demo',
    providerName: deps.config.llm.providerName,
    model: deps.config.llm.model,
    personaVersion: stats.personaVersion,
    profileSource: deps.profileSource,
    knowledgeSource: stats.knowledgeSource,
    memoryCounts: stats.memoryCounts,
  };
}

function initSseHeaders(res: Response): void {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
}

function writeSseEvent(res: Response, event: string, data: unknown): void {
  if (res.writableEnded) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

async function runChatStream(
  res: Response,
  deps: AppDeps,
  message: string,
  history: ChatMessage[],
  signal: AbortSignal
): Promise<void> {
  const { facts, styles, hits, retrievalMs } = await deps.knowledge.retrieve(message);
  const systemPrompt = deps.knowledge.buildSystemPrompt(facts, styles);

  writeSseEvent(res, 'meta', {
    mode: deps.config.llm.apiKey ? 'live' : 'demo',
    model: deps.config.llm.model,
    retrievalMs,
    memories: hits,
  });

  await streamChatReply({
    config: deps.config,
    profileName: deps.profile.identity.name,
    systemPrompt,
    history,
    userMessage: message,
    facts,
    styles,
    signal,
    onDelta: (chunk) => writeSseEvent(res, 'delta', { text: chunk }),
    fetchImpl: deps.fetchImpl,
    demoDelayMs: deps.demoDelayMs,
  });

  writeSseEvent(res, 'done', { ok: true });
}

function toErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : '对话生成失败，请稍后重试';
}

function bindAbortOnClose(res: Response, controller: AbortController): void {
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });
}

function sendGuardedReply(res: Response, deps: AppDeps, reason: string, reply: string): void {
  writeSseEvent(res, 'meta', {
    mode: deps.config.llm.apiKey ? 'live' : 'demo',
    model: deps.config.llm.model,
    retrievalMs: 0,
    guarded: true,
    reason,
    memories: [],
  });
  writeSseEvent(res, 'delta', { text: reply });
  writeSseEvent(res, 'done', { ok: true });
}

async function handleChatStream(req: Request, res: Response, deps: AppDeps): Promise<void> {
  const parsed = parseChatRequest(
    req.body,
    deps.config.chat.maxMessageChars,
    deps.config.chat.maxHistoryMessages
  );
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error });
    return;
  }

  initSseHeaders(res);
  const decision = evaluateGuardrail(parsed.message, deps.profile.identity.name);
  if (!decision.allowed) {
    sendGuardedReply(res, deps, decision.reason, decision.reply);
    if (!res.writableEnded) res.end();
    return;
  }

  const controller = new AbortController();
  bindAbortOnClose(res, controller);

  try {
    await runChatStream(res, deps, parsed.message, parsed.history, controller.signal);
  } catch (err) {
    if (!controller.signal.aborted) {
      writeSseEvent(res, 'error', { message: toErrorMessage(err) });
    }
  } finally {
    if (!res.writableEnded) res.end();
  }
}

function mountStaticFrontend(app: express.Express, deps: AppDeps): void {
  const indexPath = path.join(deps.config.webDistDir, 'index.html');
  if (!fs.existsSync(indexPath)) {
    app.get('/', (_req, res) => {
      res.status(200).send('API server running. Run `npm run build:web` to serve the frontend.');
    });
    return;
  }

  const renderedHtml = renderIndexHtml(fs.readFileSync(indexPath, 'utf-8'), deps.profile);
  app.use(express.static(deps.config.webDistDir, { maxAge: '7d', index: false }));
  app.get('*', (_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(renderedHtml);
  });
}

export function createApp(deps: AppDeps): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  app.get('/healthz', (_req, res) => {
    res.json({
      ok: true,
      service: 'personal-digital-twin',
      status: buildRuntimeStatus(deps),
      uptimeSec: Math.round(process.uptime()),
    });
  });

  app.get('/api/profile', (_req, res) => {
    res.json({
      profile: deps.profile,
      runtime: buildRuntimeStatus(deps),
    });
  });

  const limiter = createRateLimiter(deps.config.rateLimit);
  app.post('/api/chat', limiter, (req, res) => {
    void handleChatStream(req, res, deps);
  });

  mountStaticFrontend(app, deps);
  return app;
}
