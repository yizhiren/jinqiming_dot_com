import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  chunkText,
  fetchSiteFacts,
  readSiteFactsCache,
  recordsFromFeedXml,
  recordsFromHtmlPage,
  recordsFromSearchJson,
  startSiteFactSync,
  stripHtml,
  syncAllSiteFacts,
  writeSiteFactsCache,
} from '../src/siteFacts.js';

describe('stripHtml and chunkText', () => {
  it('removes script/style blocks, strips tags, and decodes entities', () => {
    const raw =
      '<style>.a{color:red}</style><script>alert(1)</script><h2>Hello &amp; &lt;World&gt;</h2><p>Line&nbsp;1</p>';
    expect(stripHtml(raw)).toBe('Hello & <World> Line 1');
  });

  it('splits long text into bounded chunks without dropping content', () => {
    const text = '第一段内容。'.repeat(25) + ' 第二段内容。'.repeat(25);
    const chunks = chunkText(text, 80, 3);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.length).toBeLessThanOrEqual(3);
    expect(chunks.every((c) => c.length <= 80)).toBe(true);
  });
});

describe('recordsFromSearchJson', () => {
  it('extracts fact records with absolute URLs, categories, and tags', () => {
    const items = [
      {
        title: 'Smart Pointers Deep Dive',
        url: '/2025/01/smart-ptr/',
        content: '<p>' + '详细分析智能指针的所有权转移与内存释放机制。'.repeat(5) + '</p>',
        categories: ['Systems'],
        tags: ['C++', 'Memory'],
      },
      {
        title: 'Empty Stub',
        url: '/stub/',
        content: '<p>hi</p>',
      },
      null,
      { title: '   ', content: 'no title' },
    ];

    const records = recordsFromSearchJson('https://blog.example.com', items, 10);
    expect(records.length).toBe(1);
    expect(records[0].type).toBe('fact');
    expect(records[0].topic).toBe('博客文章：Smart Pointers Deep Dive');
    expect(records[0].tags).toEqual(['Systems', 'C++', 'Memory']);
    expect(records[0].content).toContain('https://blog.example.com/2025/01/smart-ptr/');
    expect(records[0].content).toContain('所有权转移');
  });

  it('budgets chunks fairly across many articles so later articles are not starved', () => {
    const longBody = '<p>' + '这是一篇很长的技术博客文章正文内容。'.repeat(60) + '</p>';
    const items = Array.from({ length: 12 }, (_, i) => ({
      title: `Post ${i + 1}`,
      url: `/post-${i + 1}/`,
      content: longBody,
    }));

    const records = recordsFromSearchJson('https://blog.example.com', items, 12);
    expect(records.length).toBe(12);
    expect(records[11].topic).toContain('Post 12');
  });
});

describe('recordsFromFeedXml and recordsFromHtmlPage', () => {
  it('parses RSS XML items into fact records', () => {
    const xml = `<?xml version="1.0"?>
      <rss><channel>
        <item>
          <title><![CDATA[Distributed Lock Notes]]></title>
          <link>https://blog.example.com/locks</link>
          <description><![CDATA[<p>分布式锁的核心问题是租约续期与脑裂隔离机制分析，需要结合 fencing token 保证安全。</p>]]></description>
        </item>
      </channel></rss>`;

    const records = recordsFromFeedXml('https://blog.example.com', xml, 5);
    expect(records.length).toBe(1);
    expect(records[0].topic).toBe('博客文章：Distributed Lock Notes');
    expect(records[0].content).toContain('https://blog.example.com/locks');
    expect(records[0].content).toContain('fencing token');
  });

  it('extracts title and main body text from a plain HTML page', () => {
    const html = `<html><head><title>About Site</title></head>
      <body><nav>Menu</nav><main><p>这是一个记录分布式系统设计与架构实践的个人技术站点，涵盖并发模型和可观测性。</p></main></body></html>`;

    const records = recordsFromHtmlPage('https://site.example.com/', html);
    expect(records.length).toBe(1);
    expect(records[0].topic).toBe('站点内容：About Site');
    expect(records[0].content).toContain('分布式系统设计');
    expect(records[0].content).not.toContain('Menu');
  });
});

describe('fetchSiteFacts and syncAllSiteFacts', () => {
  it('prefers /search.json when available', async () => {
    const payload = [
      {
        title: 'Architecture Note',
        url: '/posts/arch/',
        content: '<p>系统架构分层的关键在于把易变的外部依赖隔离在边界之外，保持核心领域纯净。</p>',
        tags: ['Architecture'],
      },
    ];
    const mockFetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://blog.example.com/search.json') {
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('Not Found', { status: 404 });
    };

    const records = await fetchSiteFacts('https://blog.example.com/', 10, mockFetch as typeof fetch);
    expect(records.length).toBe(1);
    expect(records[0].content).toContain('https://blog.example.com/posts/arch/');
  });

  it('falls back to RSS feed and then HTML when search.json is unavailable', async () => {
    const rssXml = `<rss><channel><item><title>RSS Post</title><link>https://a.example/p1</link><description>通过 RSS 同步的完整技术文章摘要，用来验证自动降级解析能力。</description></item></channel></rss>`;
    const htmlDoc = `<html><head><title>Plain Page</title></head><body><article>这是一篇纯静态 HTML 页面内容，用来验证最终网页抓取兜底逻辑。</article></body></html>`;

    const mockFetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://a.example/rss.xml') {
        return new Response(rssXml, { status: 200 });
      }
      if (url === 'https://b.example') {
        return new Response(htmlDoc, { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    };

    const records = await syncAllSiteFacts(
      ['https://a.example', 'https://b.example'],
      10,
      mockFetch as typeof fetch
    );
    expect(records.length).toBe(2);
    expect(records.some((r) => r.topic.includes('RSS Post'))).toBe(true);
    expect(records.some((r) => r.topic.includes('Plain Page'))).toBe(true);
  });

  it('retries transient network errors before succeeding', async () => {
    let attempts = 0;
    const flakyFetch = async (input: RequestInfo | URL) => {
      if (String(input) !== 'https://flaky.example/search.json') {
        return new Response('Not Found', { status: 404 });
      }
      attempts += 1;
      if (attempts === 1) throw new Error('ETIMEDOUT');
      return new Response(
        JSON.stringify([
          {
            title: 'Recovered Post',
            url: '/recovered/',
            content: '<p>验证首次网络超时后自动重试机制依然能够完整抓取并索引到外部技术博客文章正文内容。</p>',
          },
        ]),
        { status: 200 }
      );
    };

    const records = await fetchSiteFacts('https://flaky.example', 5, flakyFetch as typeof fetch, 0);
    expect(attempts).toBe(2);
    expect(records.length).toBe(1);
    expect(records[0].topic).toContain('Recovered Post');
  });

  it('persists and restores cached site facts on startup when remote is unreachable', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdt-cache-'));
    try {
      const sample = [
        {
          id: 'site-fact-cached',
          type: 'fact' as const,
          topic: '博客文章：缓存测试',
          content: '即使远程站点短暂超时，也能从本地缓存立即恢复事实记忆。',
        },
      ];
      writeSiteFactsCache(tmpDir, ['https://cached.example'], sample);
      expect(readSiteFactsCache(tmpDir, ['https://cached.example'])).toEqual(sample);
      expect(readSiteFactsCache(tmpDir, ['https://other.example'])).toEqual([]);

      const loaded: number[] = [];
      const stop = startSiteFactSync({
        urls: ['https://cached.example'],
        maxRecords: 5,
        refreshHours: 0,
        cacheDir: tmpDir,
        retryDelayMs: 0,
        fetchImpl: (async () => {
          throw new Error('ETIMEDOUT');
        }) as typeof fetch,
        onSynced: (facts) => loaded.push(facts.length),
      });
      stop();
      expect(loaded).toEqual([1]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('handles unreachable sites gracefully without throwing', async () => {
    const failFetch = async () => {
      throw new Error('ECONNREFUSED');
    };
    const records = await syncAllSiteFacts(['https://down.example'], 10, failFetch as typeof fetch, 0);
    expect(records).toEqual([]);
  });

  it('triggers background sync on startup and respects refresh timer', async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const mockFetch = async () => {
        calls += 1;
        return new Response(
          JSON.stringify([
            {
              title: 'Live Sync Post',
              url: '/sync/',
              content: '<p>定时同步测试文章正文，确认启动和定时刷新都能触发外部事实更新。</p>',
            },
          ]),
          { status: 200 }
        );
      };

      const synced: number[] = [];
      const stop = startSiteFactSync({
        urls: ['https://sync.example'],
        maxRecords: 5,
        refreshHours: 1,
        fetchImpl: mockFetch as typeof fetch,
        onSynced: (facts) => synced.push(facts.length),
      });

      await vi.advanceTimersByTimeAsync(0);
      expect(synced).toEqual([1]);

      await vi.advanceTimersByTimeAsync(3600 * 1000);
      expect(calls).toBeGreaterThanOrEqual(2);
      stop();

      const noop = startSiteFactSync({ urls: [], maxRecords: 5, refreshHours: 0, onSynced: () => {} });
      noop();
    } finally {
      vi.useRealTimers();
    }
  });
});
