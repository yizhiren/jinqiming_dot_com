import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadAppConfig } from '../src/config.js';
import { KnowledgeEngine, cosineSimilarity, tokenize } from '../src/rag.js';

function createFixtureDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdt-rag-'));
  const instanceDir = path.join(dir, 'instance');
  const templatesDir = path.join(dir, 'templates');
  fs.mkdirSync(instanceDir, { recursive: true });
  fs.mkdirSync(templatesDir, { recursive: true });

  fs.writeFileSync(
    path.join(templatesDir, 'persona.example.json'),
    JSON.stringify({
      version: '1.0-tpl',
      name: 'Alex',
      identitySummary: 'Template Alex',
      voiceStyle: ['Keep it concise.'],
      catchphrases: [],
      systemPromptTemplate:
        'Name={{name}} Domain={{domain}} Summary={{identitySummary}}\n{{voiceStyleBullets}}\n{{factMemories}}\n{{styleExamples}}',
    })
  );

  fs.writeFileSync(
    path.join(templatesDir, 'memories.example.jsonl'),
    [
      JSON.stringify({
        id: 'tpl-1',
        type: 'fact',
        topic: '架构设计',
        tags: ['系统', '架构'],
        content: '系统架构核心是划清边界与确定性兜底。',
      }),
      JSON.stringify({
        id: 'tpl-2',
        type: 'style',
        topic: '打招呼',
        tags: ['你好'],
        userPrompt: '你好呀',
        assistantReply: '哈喽，欢迎来聊！',
      }),
      'not-valid-json',
    ].join('\n')
  );

  return { dir, instanceDir, templatesDir };
}

describe('tokenize and cosineSimilarity', () => {
  it('tokenizes both CJK n-grams and dotted Latin terms', () => {
    const tokens = tokenize('架构师 api.test.io');
    expect(tokens).toContain('架构');
    expect(tokens).toContain('架构师');
    expect(tokens).toContain('api.test.io');
    expect(tokens).toContain('test');
    expect(tokenize('   ')).toEqual([]);
  });

  it('computes cosine similarity and handles edge vectors', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
    expect(cosineSimilarity([1], [1, 2])).toBe(0);
  });
});

describe('KnowledgeEngine', () => {
  it('falls back to templates when instance files do not exist and injects domain', async () => {
    const { dir, instanceDir, templatesDir } = createFixtureDir();
    try {
      const config = loadAppConfig({ INSTANCE_DIR: instanceDir, TEMPLATES_DIR: templatesDir });
      const engine = new KnowledgeEngine(config, 'demo.example.com');

      expect(engine.getStats()).toEqual({
        personaVersion: '1.0-tpl',
        knowledgeSource: 'template',
        memoryCounts: { total: 2, facts: 1, styles: 1, embedded: 0, siteFacts: 0 },
      });

      engine.setExternalFacts([
        {
          id: 'site-1',
          type: 'fact',
          topic: '博客文章：内存管理',
          tags: ['C++'],
          content: '智能指针通过 RAII 自动管理资源生命周期。',
        },
      ]);
      expect(engine.getStats().memoryCounts).toEqual({
        total: 3,
        facts: 2,
        styles: 1,
        embedded: 0,
        siteFacts: 1,
      });

      const siteResult = await engine.retrieve('RAII 智能指针');
      expect(siteResult.facts[0]?.id).toBe('site-1');

      expect(engine.getRecords().length).toBe(3);
      engine.setCachedEmbeddings({ 'site-1': [0, 1], 'tpl-1': [1, 0] });
      expect(engine.getStats().memoryCounts.embedded).toBe(2);

      const result = await engine.retrieve('聊聊系统架构');
      expect(result.facts[0]?.id).toBe('tpl-1');
      expect(result.hits.length).toBeGreaterThan(0);

      const prompt = engine.buildSystemPrompt(result.facts, result.styles);
      expect(prompt).toContain('Name=Alex');
      expect(prompt).toContain('Domain=demo.example.com');
      expect(prompt).toContain('系统架构核心是划清边界');
      expect(prompt).toContain('哈喽，欢迎来聊！');
      expect(prompt).toContain('绝对职责边界');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loads private instance files exclusively without mixing template memories', async () => {
    const { dir, instanceDir, templatesDir } = createFixtureDir();
    try {
      fs.writeFileSync(
        path.join(instanceDir, 'persona.json'),
        JSON.stringify({
          version: '2.0-priv',
          name: 'Lin',
          identitySummary: 'Private Lin',
          voiceStyle: ['Direct tone.'],
          catchphrases: [],
          systemPromptTemplate: 'Owner={{name}}@{{domain}}\n{{factMemories}}\n{{styleExamples}}',
        })
      );
      fs.writeFileSync(
        path.join(instanceDir, 'memories.jsonl'),
        [
          JSON.stringify({
            id: 'p-1',
            type: 'fact',
            topic: '咖啡',
            content: '每天早上喝一杯冰美式。',
          }),
          JSON.stringify({
            id: 'p-2',
            type: 'fact',
            topic: '跑步',
            content: '周末常去公园跑五公里。',
          }),
        ].join('\n')
      );
      fs.writeFileSync(
        path.join(instanceDir, 'embeddings.json'),
        JSON.stringify({
          'p-1': [1, 0],
          'p-2': [0, 1],
        })
      );

      const config = loadAppConfig({
        INSTANCE_DIR: instanceDir,
        TEMPLATES_DIR: templatesDir,
        LLM_API_KEY: 'test-key',
      });

      const mockFetch = async () =>
        new Response(JSON.stringify({ data: [{ embedding: [0, 1] }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });

      const engine = new KnowledgeEngine(config, 'lin.example', mockFetch as typeof fetch);
      expect(engine.getStats()).toEqual({
        personaVersion: '2.0-priv',
        knowledgeSource: 'instance',
        memoryCounts: { total: 2, facts: 2, styles: 0, embedded: 2, siteFacts: 0 },
      });

      const result = await engine.retrieve('运动习惯');
      expect(result.facts[0]?.id).toBe('p-2');

      const prompt = engine.buildSystemPrompt([], []);
      expect(prompt).toContain('Owner=Lin@lin.example');
      expect(prompt).toContain('暂无特定检索命中');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
