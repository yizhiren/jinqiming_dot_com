import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadAppConfig, loadProfile, resolveDataFile } from '../src/config.js';

function makeTempWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdt-config-'));
  const instanceDir = path.join(dir, 'instance');
  const templatesDir = path.join(dir, 'templates');
  fs.mkdirSync(instanceDir, { recursive: true });
  fs.mkdirSync(templatesDir, { recursive: true });
  return { dir, instanceDir, templatesDir };
}

describe('resolveDataFile', () => {
  it('prefers the private instance file when present', () => {
    const { dir, instanceDir, templatesDir } = makeTempWorkspace();
    try {
      const tpl = path.join(templatesDir, 'profile.example.json');
      const inst = path.join(instanceDir, 'profile.json');
      fs.writeFileSync(tpl, '{"from":"template"}');
      fs.writeFileSync(inst, '{"from":"instance"}');

      const resolved = resolveDataFile(instanceDir, templatesDir, 'profile.json', 'profile.example.json');
      expect(resolved).toEqual({ path: inst, source: 'instance' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('falls back to template file when instance file is absent', () => {
    const { dir, instanceDir, templatesDir } = makeTempWorkspace();
    try {
      const tpl = path.join(templatesDir, 'profile.example.json');
      fs.writeFileSync(tpl, '{"from":"template"}');

      const resolved = resolveDataFile(instanceDir, templatesDir, 'profile.json', 'profile.example.json');
      expect(resolved).toEqual({ path: tpl, source: 'template' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('loadProfile', () => {
  it('loads profile from instance and preserves custom chat copy', () => {
    const { dir, instanceDir, templatesDir } = makeTempWorkspace();
    try {
      fs.writeFileSync(
        path.join(instanceDir, 'profile.json'),
        JSON.stringify({
          site: { domain: 'demo.test', title: 'Ada · demo.test', subtitle: 'Builder' },
          identity: {
            name: 'Ada',
            handle: 'ada',
            monogram: 'AD',
            roles: ['Engineer'],
            bio: 'Hello world',
            location: 'Remote',
            statusText: 'online',
          },
          chat: {
            welcomeHeading: 'Hi, I am Ada.',
            welcomeIntro: 'Ask me anything.',
            inputPlaceholder: 'Type here…',
          },
          links: [],
          starterPrompts: [],
        })
      );

      const loaded = loadProfile(instanceDir, templatesDir);
      expect(loaded.source).toBe('instance');
      expect(loaded.profile.site.domain).toBe('demo.test');
      expect(loaded.profile.site.description).toBe('Ada · demo.test — Builder');
      expect(loaded.profile.chat).toEqual({
        welcomeHeading: 'Hi, I am Ada.',
        welcomeIntro: 'Ask me anything.',
        inputPlaceholder: 'Type here…',
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fills default chat copy and empty link arrays when omitted in template', () => {
    const { dir, instanceDir, templatesDir } = makeTempWorkspace();
    try {
      fs.writeFileSync(
        path.join(templatesDir, 'profile.example.json'),
        JSON.stringify({
          site: {
            domain: 'example.org',
            title: 'Sam',
            description: 'Custom desc',
            subtitle: 'Maker',
          },
          identity: {
            name: 'Sam',
            handle: 'sam',
            monogram: 'SM',
            roles: ['Maker'],
            bio: 'Bio text',
            location: 'Earth',
            statusText: 'online',
          },
        })
      );

      const loaded = loadProfile(instanceDir, templatesDir);
      expect(loaded.source).toBe('template');
      expect(loaded.profile.site.description).toBe('Custom desc');
      expect(loaded.profile.chat.welcomeHeading).toContain('Sam');
      expect(loaded.profile.chat.welcomeIntro).toBe('Bio text');
      expect(loaded.profile.chat.inputPlaceholder).toContain('Sam');
      expect(loaded.profile.links).toEqual([]);
      expect(loaded.profile.starterPrompts).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('loadAppConfig', () => {
  it('parses valid environment overrides and trims trailing slashes', () => {
    const cfg = loadAppConfig({
      PORT: '1',
      HOST: '127.0.0.1',
      NODE_ENV: 'production',
      INSTANCE_DIR: './custom-instance',
      TEMPLATES_DIR: './custom-templates',
      LLM_PROVIDER_NAME: 'CustomProvider',
      LLM_BASE_URL: 'https://api.example.com/v1///',
      LLM_MODEL: 'my-model',
      LLM_API_KEY: '  secret-key  ',
      EMBEDDING_MODEL: 'custom-embed',
      LLM_TEMPERATURE: '0.5',
      LLM_MAX_TOKENS: '512',
      LLM_TIMEOUT_MS: '15000',
      RATE_LIMIT_WINDOW_MS: '30000',
      RATE_LIMIT_MAX_REQUESTS: '10',
      RATE_LIMIT_DAILY_IP_MAX: '50',
      RATE_LIMIT_DAILY_GLOBAL_MAX: '400',
      CHAT_MAX_MESSAGE_CHARS: '300',
      CHAT_MAX_HISTORY_MESSAGES: '4',
      FACT_SITE_URLS: ' https://a.example.com , https://b.example.com/ ',
      FACT_SITE_MAX_RECORDS: '40',
      FACT_SITE_REFRESH_HOURS: '6',
    });

    expect(cfg.port).toBe(1);
    expect(cfg.host).toBe('127.0.0.1');
    expect(cfg.nodeEnv).toBe('production');
    expect(cfg.llm.providerName).toBe('CustomProvider');
    expect(cfg.llm.baseUrl).toBe('https://api.example.com/v1');
    expect(cfg.llm.model).toBe('my-model');
    expect(cfg.llm.apiKey).toBe('secret-key');
    expect(cfg.embedding.apiKey).toBe('secret-key');
    expect(cfg.embedding.model).toBe('custom-embed');
    expect(cfg.embedding.baseUrl).toBe('https://api.example.com/v1');
    expect(cfg.llm.temperature).toBe(0.5);
    expect(cfg.llm.maxTokens).toBe(512);
    expect(cfg.rateLimit).toEqual({
      windowMs: 30000,
      maxRequests: 10,
      dailyIpMax: 50,
      dailyGlobalMax: 400,
    });
    expect(cfg.chat).toEqual({
      maxMessageChars: 300,
      maxHistoryMessages: 4,
    });
    expect(cfg.factSites).toEqual({
      urls: ['https://a.example.com', 'https://b.example.com'],
      maxRecords: 40,
      refreshHours: 6,
    });
  });

  it('uses safe defaults for missing or invalid numbers', () => {
    const cfg = loadAppConfig({
      PORT: '-5',
      LLM_TEMPERATURE: 'not-a-number',
      LLM_MAX_TOKENS: '0',
      FACT_SITE_REFRESH_HOURS: '0',
    });
    const invalidRefresh = loadAppConfig({ FACT_SITE_REFRESH_HOURS: '-3' });
    expect(invalidRefresh.factSites.refreshHours).toBe(12);

    expect(cfg.port).toBe(8088);
    expect(cfg.nodeEnv).toBe('development');
    expect(cfg.llm.providerName).toBe('OpenAI Compatible');
    expect(cfg.llm.model).toBe('deepseek-v4.1-flash-1017');
    expect(cfg.embedding.model).toBe('text-embedding-v4');
    expect(cfg.llm.temperature).toBe(0.72);
    expect(cfg.llm.maxTokens).toBe(2048);
    expect(cfg.llm.apiKey).toBe('');
    expect(cfg.chat).toEqual({ maxMessageChars: 500, maxHistoryMessages: 10 });
    expect(cfg.rateLimit).toEqual({
      windowMs: 60000,
      maxRequests: 12,
      dailyIpMax: 60,
      dailyGlobalMax: 500,
    });
    expect(cfg.factSites).toEqual({
      urls: [],
      maxRecords: 400,
      refreshHours: 0,
    });
  });
});
