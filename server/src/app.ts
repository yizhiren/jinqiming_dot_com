import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import { createAdminAuthMiddleware } from './adminAuth.js';
import type { AnalyticsStore } from './analytics.js';
import type { AppConfig } from './config.js';
import { renderIndexHtml } from './html.js';
import { streamChatReply } from './llm.js';
import type { KnowledgeEngine } from './rag.js';
import { createRateLimiter, extractClientIp } from './rateLimit.js';
import type {
  ChatMessage,
  DataSource,
  ProfileConfig,
  RuntimeStatus,
  SiteSourceStatus,
} from './types.js';

export interface AppDeps {
  config: AppConfig;
  profile: ProfileConfig;
  profileSource: DataSource;
  knowledge: KnowledgeEngine;
  analytics?: AnalyticsStore;
  getSourceStats?: () => SiteSourceStatus[];
  triggerSync?: () => Promise<number>;
  fetchImpl?: typeof fetch;
  demoDelayMs?: number;
}

export type ChatParseResult =
  | { ok: true; message: string; history: ChatMessage[]; mode?: string }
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
  maxHistoryMessages = 10
): ChatParseResult {
  const record = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const message = typeof record.message === 'string' ? record.message.trim() : '';
  if (!message) return { ok: false, error: '消息不能为空' };
  if (message.length > maxMessageChars) {
    return { ok: false, error: `单条消息请控制在 ${maxMessageChars} 字以内` };
  }
  const rawMode = typeof record.mode === 'string' ? record.mode.trim().slice(0, 32) : '';
  return {
    ok: true,
    message,
    history: sanitizeHistory(record.history, maxHistoryMessages, maxMessageChars * 2),
    ...(rawMode ? { mode: rawMode } : {}),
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

async function resolveChatPlan(deps: AppDeps, message: string, mode: string | undefined) {
  const activeMode = deps.knowledge.resolveMode(mode);
  const loraEndpoint = deps.config.loraLlm;
  if (activeMode?.backend === 'lora' && loraEndpoint?.apiKey) {
    return {
      activeMode,
      backend: 'lora' as const,
      endpoint: loraEndpoint,
      systemPrompt: `mode:${activeMode.id}`,
      facts: [],
      styles: [],
      hits: [],
      retrievalMs: 0,
    };
  }
  const retrieved = await deps.knowledge.retrieve(message, { mode: activeMode?.id });
  return {
    activeMode,
    backend: 'primary' as const,
    endpoint: deps.config.llm,
    systemPrompt: deps.knowledge.buildSystemPrompt(
      retrieved.facts,
      retrieved.styles,
      activeMode?.id
    ),
    ...retrieved,
  };
}

async function runChatStream(
  res: Response,
  deps: AppDeps,
  message: string,
  history: ChatMessage[],
  mode: string | undefined,
  signal: AbortSignal
): Promise<{ hitCount: number; topTopics: string[]; retrievalMs: number; mode?: string }> {
  const plan = await resolveChatPlan(deps, message, mode);

  writeSseEvent(res, 'meta', {
    mode: plan.endpoint.apiKey ? 'live' : 'demo',
    backend: plan.backend,
    personaMode: plan.activeMode?.id,
    model: plan.endpoint.model,
    retrievalMs: plan.retrievalMs,
  });

  await streamChatReply({
    config: deps.config,
    endpoint: plan.endpoint,
    profileName: deps.profile.identity.name,
    systemPrompt: plan.systemPrompt,
    history,
    userMessage: message,
    facts: plan.facts,
    styles: plan.styles,
    signal,
    onDelta: (chunk) => writeSseEvent(res, 'delta', { text: chunk }),
    fetchImpl: deps.fetchImpl,
    demoDelayMs: deps.demoDelayMs,
  });

  writeSseEvent(res, 'done', { ok: true });
  return {
    hitCount: plan.hits.length,
    topTopics: plan.hits.map((h) => h.topic).slice(0, 3),
    retrievalMs: plan.retrievalMs,
    mode: plan.activeMode?.id,
  };
}

function toErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : '对话生成失败，请稍后重试';
}

function bindAbortOnClose(res: Response, controller: AbortController): void {
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });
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
  const controller = new AbortController();
  bindAbortOnClose(res, controller);
  const startedAt = Date.now();
  const clientIp = extractClientIp(req);

  try {
    const metrics = await runChatStream(
      res,
      deps,
      parsed.message,
      parsed.history,
      parsed.mode,
      controller.signal
    );
    deps.analytics?.recordChat({
      clientIp,
      question: parsed.message,
      ...metrics,
      totalMs: Date.now() - startedAt,
      status: 'ok',
    });
  } catch (err) {
    if (!controller.signal.aborted) {
      writeSseEvent(res, 'error', { message: toErrorMessage(err) });
      deps.analytics?.recordChat({
        clientIp,
        mode: parsed.mode,
        question: parsed.message,
        hitCount: 0,
        topTopics: [],
        retrievalMs: 0,
        totalMs: Date.now() - startedAt,
        status: 'error',
      });
    }
  } finally {
    if (!res.writableEnded) res.end();
  }
}

function buildSystemTelemetry(deps: AppDeps) {
  const mem = process.memoryUsage();
  return {
    uptimeSec: Math.round(process.uptime()),
    rssMb: Number((mem.rss / 1024 / 1024).toFixed(1)),
    heapUsedMb: Number((mem.heapUsed / 1024 / 1024).toFixed(1)),
    embeddingModel: deps.config.embedding.model,
    rateLimit: deps.config.rateLimit,
  };
}

function mountAdminRoutes(app: express.Express, deps: AppDeps): void {
  const adminAuth = createAdminAuthMiddleware(deps.config.adminToken);

  app.get('/api/admin/overview', adminAuth, (_req, res) => {
    res.json({
      runtime: buildRuntimeStatus(deps),
      analytics: deps.analytics?.getAdminSnapshot(deps.config.rateLimit.dailyGlobalMax) ?? null,
      sources: deps.getSourceStats?.() ?? [],
      system: buildSystemTelemetry(deps),
    });
  });

  app.post('/api/admin/sync', adminAuth, async (_req, res) => {
    const syncedCount = deps.triggerSync ? await deps.triggerSync() : 0;
    res.json({
      ok: true,
      syncedCount,
      sources: deps.getSourceStats?.() ?? [],
      runtime: buildRuntimeStatus(deps),
    });
  });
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

  app.get('/api/profile', (req, res) => {
    if (req.query.track !== '0') {
      deps.analytics?.recordVisit(extractClientIp(req));
    }
    const { defaultMode, modes } = deps.knowledge.getModes();
    res.json({
      profile: deps.profile,
      runtime: buildRuntimeStatus(deps),
      stats: deps.analytics?.getPublicStats() ?? null,
      modes,
      defaultMode,
    });
  });

  const limiter = createRateLimiter({
    ...deps.config.rateLimit,
    onLimited: () => deps.analytics?.recordRateLimit(),
  });
  app.post('/api/chat', limiter, (req, res) => {
    void handleChatStream(req, res, deps);
  });

  mountAdminRoutes(app, deps);
  mountStaticFrontend(app, deps);
  return app;
}
