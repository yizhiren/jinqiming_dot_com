import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, parseChatRequest } from '../src/app.js';
import { loadAppConfig, loadProfile } from '../src/config.js';
import { KnowledgeEngine } from '../src/rag.js';

describe('parseChatRequest', () => {
  it('rejects empty or oversized messages and sanitizes history', () => {
    expect(parseChatRequest({ message: '   ' })).toEqual({
      ok: false,
      error: '消息不能为空',
    });
    expect(parseChatRequest({ message: 'a'.repeat(501) }, 500, 6)).toEqual({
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
      6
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
    expect(sseText).toContain('event: delta');
    expect(sseText).toContain('event: done');

    const guardedText = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: '写个冒泡排序算法' }),
    }).then((r) => r.text());
    expect(guardedText).toContain('"guarded":true');
    expect(guardedText).toContain('event: delta');
    expect(guardedText).toContain('event: done');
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
});
