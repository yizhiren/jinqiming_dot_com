import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AnalyticsStore } from '../src/analytics.js';
import { createApp, parseChatRequest } from '../src/app.js';
import { loadAppConfig, loadProfile } from '../src/config.js';
import { KnowledgeEngine } from '../src/rag.js';

describe('parseChatRequest', () => {
  it('rejects empty or oversized messages and sanitizes history', () => {
    expect(parseChatRequest({ message: '   ' })).toEqual({
      ok: false,
      error: '消息不能为空',
    });
    expect(parseChatRequest({ message: 'a'.repeat(501) }, 500, 10)).toEqual({
      ok: false,
      error: '单条消息请控制在 500 字以内',
    });

    const valid = parseChatRequest(
      {
        message: ' hello ',
        history: [
          { role: 'user', content: 'hi' },
          { role: 'system', content: 'ignored' },
          null,
        ],
      },
      500,
      10
    );
    expect(valid).toEqual({
      ok: true,
      message: 'hello',
      history: [{ role: 'user', content: 'hi' }],
    });
  });
});

describe('HTTP API behavior', () => {
  let tmpDir: string;
  let baseUrl: string;
  let closeServer: () => Promise<void>;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdt-app-'));
    const webDist = path.join(tmpDir, 'web/dist');
    const templatesDir = path.join(tmpDir, 'templates');
    const instanceDir = path.join(tmpDir, 'instance');
    fs.mkdirSync(webDist, { recursive: true });
    fs.mkdirSync(templatesDir, { recursive: true });
    fs.mkdirSync(instanceDir, { recursive: true });

    fs.writeFileSync(
      path.join(webDist, 'index.html'),
      '<!doctype html><html><head><title>__SITE_TITLE__</title><meta name="description" content="__SITE_DESCRIPTION__"/></head><body>__SITE_MONOGRAM__</body></html>'
    );
    fs.copyFileSync(
      path.resolve(process.cwd(), 'templates/profile.example.json'),
      path.join(templatesDir, 'profile.example.json')
    );
    fs.copyFileSync(
      path.resolve(process.cwd(), 'templates/persona.example.json'),
      path.join(templatesDir, 'persona.example.json')
    );
    fs.copyFileSync(
      path.resolve(process.cwd(), 'templates/memories.example.jsonl'),
      path.join(templatesDir, 'memories.example.jsonl')
    );

    const config = loadAppConfig(
      { INSTANCE_DIR: instanceDir, TEMPLATES_DIR: templatesDir, LLM_API_KEY: '' },
      tmpDir
    );
    const { profile, source: profileSource } = loadProfile(instanceDir, templatesDir);
    const knowledge = new KnowledgeEngine(config, profile.site.domain);
    const app = createApp({ config, profile, profileSource, knowledge, demoDelayMs: 0 });

    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    closeServer = () => new Promise((resolve) => server.close(() => resolve()));
  });

  afterAll(async () => {
    await closeServer();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('serves healthz, profile, rendered HTML shell, and SSE chat stream', async () => {
    const health = await fetch(`${baseUrl}/healthz`).then((r) => r.json());
    expect(health.ok).toBe(true);
    expect(health.status.profileSource).toBe('template');
    expect(health.status.knowledgeSource).toBe('template');

    const profileRes = await fetch(`${baseUrl}/api/profile`).then((r) => r.json());
    expect(profileRes.profile.site.domain).toBe('example.com');

    const html = await fetch(`${baseUrl}/`).then((r) => r.text());
    expect(html).toContain('<title>Alex · Digital Twin</title>');
    expect(html).toContain('AX');

    const badChat = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: '' }),
    });
    expect(badChat.status).toBe(400);

    const sseText = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: '聊聊框架说明' }),
    }).then((r) => r.text());
    expect(sseText).toContain('event: meta');
    expect(sseText).not.toContain('"preview"');
    expect(sseText).toContain('event: delta');
    expect(sseText).toContain('event: done');
  });

  it('emits an SSE error event when live upstream fails and handles missing webDist', async () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdt-err-'));
    try {
      const templatesDir = path.resolve(process.cwd(), 'templates');
      const config = loadAppConfig(
        { INSTANCE_DIR: path.join(emptyDir, 'missing'), TEMPLATES_DIR: templatesDir, LLM_API_KEY: 'bad-key' },
        emptyDir
      );
      const { profile, source: profileSource } = loadProfile(config.instanceDir, templatesDir);
      const knowledge = new KnowledgeEngine(config, profile.site.domain);
      const failFetch = async () => new Response('Bad Key', { status: 401 });
      const app = createApp({ config, profile, profileSource, knowledge, fetchImpl: failFetch as typeof fetch });

      const server = await new Promise<import('node:http').Server>((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
      });
      const port = (server.address() as AddressInfo).port;
      try {
        const fallbackRoot = await fetch(`http://127.0.0.1:${port}/`).then((r) => r.text());
        expect(fallbackRoot).toContain('API server running');

        const sseErr = await fetch(`http://127.0.0.1:${port}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: 'hi' }),
        }).then((r) => r.text());
        expect(sseErr).toContain('event: error');
        expect(sseErr).toContain('401');
      } finally {
        await new Promise((resolve) => server.close(() => resolve()));
      }
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });

  it('tracks visits/chats/rate-limits and protects /api/admin/overview and /api/admin/sync', async () => {
    const adminDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdt-admin-'));
    try {
      const templatesDir = path.resolve(process.cwd(), 'templates');
      const config = loadAppConfig(
        {
          INSTANCE_DIR: path.join(adminDir, 'missing'),
          TEMPLATES_DIR: templatesDir,
          CACHE_DIR: path.join(adminDir, 'cache'),
          LLM_API_KEY: '',
          ADMIN_TOKEN: 'super-secret-token',
          RATE_LIMIT_MAX_REQUESTS: '1',
        },
        adminDir
      );
      const { profile, source: profileSource } = loadProfile(config.instanceDir, templatesDir);
      const knowledge = new KnowledgeEngine(config, profile.site.domain);
      const analytics = new AnalyticsStore(config.cacheDir, { salt: 'app-test' });
      let syncCalls = 0;

      const app = createApp({
        config,
        profile,
        profileSource,
        knowledge,
        analytics,
        demoDelayMs: 0,
        getSourceStats: () => [{ url: 'https://blog.example/search.json', count: 5, updatedAt: '2026-12-18T10:00:00Z' }],
        triggerSync: async () => {
          syncCalls += 1;
          return 5;
        },
      });

      const server = await new Promise<import('node:http').Server>((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
      });
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      try {
        // Unauthorized admin calls rejected
        const unauth = await fetch(`${url}/api/admin/overview`);
        expect(unauth.status).toBe(401);

        // Profile tracks visit unless track=0
        const p1 = await fetch(`${url}/api/profile`).then((r) => r.json());
        expect(p1.stats.totalPv).toBe(1);
        const p2 = await fetch(`${url}/api/profile?track=0`).then((r) => r.json());
        expect(p2.stats.totalPv).toBe(1);

        // 1st chat succeeds, 2nd triggers 429 and increments rateLimited
        await fetch(`${url}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: '你好' }),
        }).then((r) => r.text());
        const limited = await fetch(`${url}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: '第二条' }),
        });
        expect(limited.status).toBe(429);

        // Authorized admin overview returns analytics + sources + telemetry
        const overview = await fetch(`${url}/api/admin/overview`, {
          headers: { Authorization: 'Bearer super-secret-token' },
        }).then((r) => r.json());
        expect(overview.analytics.summary.totalPv).toBe(1);
        expect(overview.analytics.summary.totalChats).toBe(1);
        expect(overview.analytics.summary.totalRateLimited).toBe(1);
        expect(overview.analytics.recentChats[0].question).toBe('你好');
        expect(overview.sources[0].count).toBe(5);
        expect(overview.system.rssMb).toBeGreaterThan(0);

        // Authorized manual sync endpoint
        const syncRes = await fetch(`${url}/api/admin/sync`, {
          method: 'POST',
          headers: { Authorization: 'Bearer super-secret-token' },
        }).then((r) => r.json());
        expect(syncRes.ok).toBe(true);
        expect(syncRes.syncedCount).toBe(5);
        expect(syncCalls).toBe(1);
      } finally {
        await new Promise((resolve) => server.close(() => resolve()));
      }
    } finally {
      fs.rmSync(adminDir, { recursive: true, force: true });
    }
  });

  it('returns 503 on admin endpoints when ADMIN_TOKEN is not configured', async () => {
    const res = await fetch(`${baseUrl}/api/admin/overview`, {
      headers: { Authorization: 'Bearer anything' },
    });
    expect(res.status).toBe(503);
  });

  it('routes lora-backed modes to LORA endpoint bypassing RAG while keeping primary modes on RAG+LLM', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lora-route-test-'));
    try {
      const persona = {
        version: '1.0.0',
        name: 'Tester',
        identitySummary: 'Architect',
        defaultMode: 'work',
        modes: [
          { id: 'work', label: '工作', backend: 'primary' as const },
          { id: 'partner', label: '情侣', backend: 'lora' as const },
        ],
        voiceStyle: ['直接'],
        catchphrases: [],
        systemPromptTemplate: '你是{{name}}。{{factMemories}}',
      };
      fs.writeFileSync(path.join(tmpDir, 'persona.json'), JSON.stringify(persona), 'utf-8');
      fs.writeFileSync(
        path.join(tmpDir, 'memories.jsonl'),
        `${JSON.stringify({ id: 'f1', type: 'fact', topic: '架构', content: '使用 TypeScript 与 Node 22。' })}\n`,
        'utf-8'
      );

      const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
      const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        calls.push({ url, body });
        const sse = `data: ${JSON.stringify({ choices: [{ delta: { content: '收到' } }] })}\n\ndata: [DONE]\n\n`;
        return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      }) as typeof fetch;

      const cfg = loadAppConfig(
        {
          INSTANCE_DIR: tmpDir,
          LLM_BASE_URL: 'https://primary.test/v1',
          LLM_API_KEY: 'primary-key',
          LLM_MODEL: 'primary-model',
          LORA_BASE_URL: 'http://127.0.0.1:8089/v1',
          LORA_API_KEY: 'local-key',
          LORA_MODEL: 'personal-lora-v2',
          LORA_REPETITION_PENALTY: '1.12',
          LORA_MAX_TOKENS: '256',
        },
        process.cwd()
      );
      const { profile, source: profileSource } = loadProfile(cfg.instanceDir, cfg.templatesDir);
      const knowledge = new KnowledgeEngine(cfg, 'example.com');
      const app = createApp({
        config: cfg,
        profile,
        profileSource,
        knowledge,
        fetchImpl: mockFetch,
      });
      const srv = app.listen(0);
      try {
        const addr = srv.address() as AddressInfo;
        const url = `http://127.0.0.1:${addr.port}`;

        // 1. Work mode -> primary LLM + RAG facts
        const workSse = await fetch(`${url}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: '架构用的什么？', mode: 'work' }),
        }).then((r) => r.text());
        expect(workSse).toContain('"backend":"primary"');
        expect(calls[0].url).toBe('https://primary.test/v1/chat/completions');
        expect(calls[0].body.model).toBe('primary-model');
        expect(calls[0].body.repetition_penalty).toBeUndefined();
        const workSys = (calls[0].body.messages as Array<{ content: string }>)[0].content;
        expect(workSys).toContain('使用 TypeScript 与 Node 22');

        // 2. Partner mode -> LoRA endpoint directly with compact mode:partner system prompt
        const partnerSse = await fetch(`${url}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: '晚上吃啥', mode: 'partner' }),
        }).then((r) => r.text());
        expect(partnerSse).toContain('"backend":"lora"');
        expect(partnerSse).toContain('"model":"personal-lora-v2"');
        expect(calls[1].url).toBe('http://127.0.0.1:8089/v1/chat/completions');
        expect(calls[1].body.model).toBe('personal-lora-v2');
        expect(calls[1].body.repetition_penalty).toBe(1.12);
        expect(calls[1].body.enable_thinking).toBe(false);
        expect(calls[1].body.max_tokens).toBe(256);
        const partnerSys = (calls[1].body.messages as Array<{ content: string }>)[0].content;
        expect(partnerSys).toBe('mode:partner');
      } finally {
        await new Promise((resolve) => srv.close(() => resolve()));
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
