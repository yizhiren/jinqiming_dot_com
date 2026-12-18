import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  embeddingInputText,
  readEmbeddingCache,
  syncRecordEmbeddings,
  writeEmbeddingCache,
} from '../src/embeddings.js';
import type { MemoryRecord } from '../src/types.js';

const RECORDS: MemoryRecord[] = [
  {
    id: 'r1',
    type: 'fact',
    topic: '零拷贝',
    tags: ['IPC'],
    content: 'iceoryx2 使用共享内存实现零拷贝通信。',
  },
  {
    id: 'r2',
    type: 'style',
    topic: '打招呼',
    userPrompt: '你好',
    assistantReply: '哈喽，欢迎！',
  },
];

describe('embeddingInputText and cache persistence', () => {
  it('builds normalized input text starting at char 0 for fact and style records', () => {
    const factText = embeddingInputText(RECORDS[0]);
    expect(factText.startsWith('零拷贝')).toBe(true);
    expect(factText).toContain('iceoryx2');
    expect(embeddingInputText(RECORDS[1])).toContain('你好');
    expect(embeddingInputText(RECORDS[1])).toContain('哈喽');
  });

  it('persists cache, ignores invalid structures, and invalidates when model changes', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdt-emb-'));
    try {
      const entries = { r1: { hash: 'abc', vector: [0.5] } };
      writeEmbeddingCache(dir, 'text-embedding-v4', entries);

      expect(readEmbeddingCache(dir, 'text-embedding-v4')).toEqual(entries);
      expect(readEmbeddingCache(dir, 'text-embedding-v3')).toEqual({});

      fs.writeFileSync(
        path.join(dir, 'embeddings.json'),
        JSON.stringify({ model: 'text-embedding-v4', entries: null })
      );
      expect(readEmbeddingCache(dir, 'text-embedding-v4')).toEqual({});
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('syncRecordEmbeddings', () => {
  it('embeds missing records in batches, caches them, and skips unchanged records on rerun', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdt-emb-sync-'));
    try {
      const calls: string[][] = [];
      const mockFetch = async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { model: string; input: string[] };
        expect(body.model).toBe('text-embedding-v4');
        calls.push(body.input);
        return new Response(
          JSON.stringify({
            data: body.input.map((_t, idx) => ({ index: idx, embedding: [idx + 1, 0.5] })),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      };

      const first = await syncRecordEmbeddings({
        records: RECORDS,
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        model: 'text-embedding-v4',
        apiKey: 'test-key',
        cacheDir: dir,
        batchSize: 1,
        fetchImpl: mockFetch as typeof fetch,
      });

      expect(calls.length).toBe(2);
      expect(Object.keys(first).sort()).toEqual(['r1', 'r2']);
      expect(first.r1).toEqual([1, 0.5]);

      // Second run with identical records must reuse disk cache with 0 API calls
      const second = await syncRecordEmbeddings({
        records: RECORDS,
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        model: 'text-embedding-v4',
        apiKey: 'test-key',
        cacheDir: dir,
        batchSize: 1,
        fetchImpl: mockFetch as typeof fetch,
      });

      expect(calls.length).toBe(2);
      expect(second).toEqual(first);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('re-embeds only records whose content changed and gracefully handles API failures', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdt-emb-diff-'));
    try {
      let apiCalls = 0;
      const mockFetch = async (_url: RequestInfo | URL, init?: RequestInit) => {
        apiCalls += 1;
        const body = JSON.parse(String(init?.body)) as { input: string[] };
        return new Response(
          JSON.stringify({
            data: body.input.map(() => ({ embedding: [0.2, 0.8] })),
          }),
          { status: 200 }
        );
      };

      await syncRecordEmbeddings({
        records: RECORDS,
        baseUrl: 'https://api.example/v1',
        model: 'text-embedding-v4',
        apiKey: 'key',
        cacheDir: dir,
        fetchImpl: mockFetch as typeof fetch,
      });
      expect(apiCalls).toBe(1);

      const updated: MemoryRecord[] = [
        { ...RECORDS[0], content: '更新后的内容：零拷贝共享内存队列。' },
        RECORDS[1],
      ];
      await syncRecordEmbeddings({
        records: updated,
        baseUrl: 'https://api.example/v1',
        model: 'text-embedding-v4',
        apiKey: 'key',
        cacheDir: dir,
        fetchImpl: mockFetch as typeof fetch,
      });
      expect(apiCalls).toBe(2);

      // Missing API key with pending records must NOT call fetch
      let unexpectedCall = false;
      const noKey = await syncRecordEmbeddings({
        records: [...updated, { id: 'r-unsynced', type: 'fact', topic: 't', content: 'unsynced' }],
        baseUrl: 'https://api.example/v1',
        model: 'text-embedding-v4',
        apiKey: '',
        cacheDir: dir,
        fetchImpl: (async () => {
          unexpectedCall = true;
          return new Response('{}', { status: 200 });
        }) as typeof fetch,
      });
      expect(unexpectedCall).toBe(false);
      expect(Object.keys(noKey).sort()).toEqual(['r1', 'r2']);

      // Empty cached vector is treated as missing and re-fetched; empty API vector does not overwrite cache
      writeEmbeddingCache(dir, 'text-embedding-v4', { r1: { hash: 'old', vector: [] } });
      const beforeMtime = fs.statSync(path.join(dir, 'embeddings.json')).mtimeMs;
      const emptyApi = await syncRecordEmbeddings({
        records: [RECORDS[0]],
        baseUrl: 'https://api.example/v1',
        model: 'text-embedding-v4',
        apiKey: 'key',
        cacheDir: dir,
        fetchImpl: (async () =>
          new Response(JSON.stringify({ data: [{}] }), { status: 200 })) as typeof fetch,
      });
      expect(emptyApi).toEqual({});
      expect(fs.statSync(path.join(dir, 'embeddings.json')).mtimeMs).toBe(beforeMtime);

      // Mismatched batch response length or 500 error preserves existing valid 1-dim cached vector
      writeEmbeddingCache(dir, 'text-embedding-v4', {
        r1: { hash: 'stale', vector: [0.9] },
      });
      const onMismatch = await syncRecordEmbeddings({
        records: updated,
        baseUrl: 'https://api.example/v1',
        model: 'text-embedding-v4',
        apiKey: 'key',
        cacheDir: dir,
        fetchImpl: (async () =>
          new Response(JSON.stringify({ data: [{ embedding: [0.1] }] }), { status: 200 })) as typeof fetch,
      });
      expect(onMismatch).toEqual({});

      const onError = await syncRecordEmbeddings({
        records: [...updated, { id: 'r3', type: 'fact', topic: 'new', content: 'brand new text' }],
        baseUrl: 'https://api.example/v1',
        model: 'text-embedding-v4',
        apiKey: 'key',
        cacheDir: dir,
        fetchImpl: (async () => new Response('Server Error', { status: 500 })) as typeof fetch,
      });
      expect(onError).toEqual({});
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
