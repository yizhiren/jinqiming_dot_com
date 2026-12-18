import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  chunkText,
  createSiteFactSyncer,
  fetchSiteFacts,
  readSiteFactsCache,
  recordsFromFeedXml,
  recordsFromGithubRepos,
  recordsFromHtmlPage,
  recordsFromLlmsTxt,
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

  it('splits long text at sentence or word boundaries without slicing identifiers mid-word', () => {
    const text =
      'auth-client（JavaScript）：a lightweight login helper；AsyncThreadManager（C++）：thread pool manager；tiny-promise（JavaScript）：promise impl。';
    const chunks = chunkText(text, 55, 4);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.length <= 55)).toBe(true);
    expect(chunks.some((c) => c.includes('AsyncThreadManager'))).toBe(true);
    expect(chunks.some((c) => c.endsWith('AsyncT'))).toBe(false);

    // Falls back cleanly on unbroken tokens with no separators
    const unbroken = 'a'.repeat(90);
    expect(chunkText(unbroken, 40, 3)).toEqual(['a'.repeat(40), 'a'.repeat(40), 'a'.repeat(10)]);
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

describe('recordsFromLlmsTxt', () => {
  it('splits markdown sections, skips preamble/short stubs, and keeps exact 30-char boundary', () => {
    const exactBoundary = '123456789012345678901234567890';
    const md = `这是一段出现在首个标题之前的超长前言介绍，应该因为没有标题而被跳过。

# Product Overview
这是一个面向创作者的 AI 影片工作流产品，提供从剧本拆解到成片渲染的完整能力。

## Too Short
太短了

## Boundary Section
${exactBoundary}`;

    const records = recordsFromLlmsTxt('http://app.example.com:8089', md, 10);
    expect(records.length).toBe(2);
    expect(records[0].id).not.toBe(records[1].id);
    expect(records[0].topic).toBe('站点知识：Product Overview');
    expect(records[0].content).toContain('http://app.example.com:8089');
    expect(records[1].topic).toBe('站点知识：Boundary Section');
    expect(records[1].content).toContain(exactBoundary);
  });
});

describe('fetchSiteFacts and syncAllSiteFacts', () => {
  it('prefers /facts.json on non-80 ports, keeps distinct ids, and supports wrapped payloads', async () => {
    const wrapped = {
      facts: [
        {
          title: 'App Capabilities',
          url: '/features',
          tags: ['AIGC'],
          content: '支持从故事章节拆解剧本、角色三视图管理、关键帧审阅与视频合成交付。',
        },
        {
          title: 'Deployment Status',
          content: '当前处于持续建设阶段，支持通过独立测试端口对外提供公开产品事实目录。',
        },
        {
          title: 'Workflow Highlights',
          content: '全流程支持人工审核节点、模型路由切换以及可复现的分镜版本回溯能力。',
        },
      ],
    };
    const mockFetch = async (input: RequestInfo | URL) => {
      if (String(input) === 'http://app.example.com:8089/facts.json') {
        return new Response(JSON.stringify(wrapped), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('Not Found', { status: 404 });
    };

    const records = await fetchSiteFacts(
      'http://app.example.com:8089',
      10,
      mockFetch as typeof fetch,
      0
    );
    expect(records.length).toBe(3);
    expect(new Set(records.map((r) => r.id)).size).toBe(3);
    expect(records[0].topic).toBe('站点知识：App Capabilities');
    expect(records[0].content).toContain('http://app.example.com:8089/features');
  });

  it('supports { items } JSON wrappers and falls back cleanly on invalid JSON', async () => {
    const mockFetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://items.example/facts.json') {
        return new Response(
          JSON.stringify({
            items: [
              {
                title: 'Wrapped Item',
                content: '通过 items 数组字段导出的站点公开知识摘要，用于验证多格式兼容能力。',
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url === 'https://badjson.example/facts.json') {
        return new Response('{not-valid-json', { status: 200 });
      }
      if (url === 'https://badjson.example/llms.txt') {
        return new Response(
          '# Fallback Section\n当 facts.json 格式损坏时自动降级到 llms.txt 解析公开站点事实。',
          { status: 200 }
        );
      }
      if (url === 'https://nulljson.example/facts.json') {
        return new Response('null', { status: 200 });
      }
      if (url === 'https://strjson.example/facts.json') {
        return new Response('"not-an-object"', { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    };

    const itemsRecords = await fetchSiteFacts('https://items.example', 5, mockFetch as typeof fetch, 0);
    expect(itemsRecords.length).toBe(1);
    expect(itemsRecords[0].topic).toBe('站点知识：Wrapped Item');

    const fallbackRecords = await fetchSiteFacts(
      'https://badjson.example',
      5,
      mockFetch as typeof fetch,
      0
    );
    expect(fallbackRecords.length).toBe(1);
    expect(fallbackRecords[0].topic).toBe('站点知识：Fallback Section');

    expect(await fetchSiteFacts('https://nulljson.example', 5, mockFetch as typeof fetch, 0)).toEqual([]);
    expect(await fetchSiteFacts('https://strjson.example', 5, mockFetch as typeof fetch, 0)).toEqual([]);
  });

  it('fetches explicit endpoint URLs directly without probing fallback paths', async () => {
    const requested: string[] = [];
    const mockFetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      requested.push(url);
      if (url === 'https://direct.example/search.json') {
        return new Response(
          JSON.stringify([
            {
              title: 'Direct Search Post',
              url: '/posts/direct/',
              content: '<p>当配置了明确的 search.json 路径时直接拉取，不浪费多余探测请求也不误降级到首页。</p>',
            },
          ]),
          { status: 200 }
        );
      }
      if (url === 'http://app.example:8088/facts.json') {
        return new Response(
          JSON.stringify([
            {
              title: 'Direct App Fact',
              url: '/',
              content: '当配置了明确的 facts.json 路径时直接解析为站点知识条目并保持端口不变。',
            },
          ]),
          { status: 200 }
        );
      }
      if (url === 'https://docs.example/llms.txt') {
        return new Response(
          '# Direct Docs\n直接配置的 llms.txt 地址无需再尝试 facts.json 或 HTML 兜底解析。',
          { status: 200 }
        );
      }
      if (url === 'https://feed.example/atom.xml') {
        return new Response(
          '<feed><entry><title>Direct Atom</title><link href="/a1"/><summary>直接配置 Atom XML 订阅地址并提取完整文章摘要用于知识库检索。</summary></entry></feed>',
          { status: 200 }
        );
      }
      return new Response('Not Found', { status: 404 });
    };

    const searchRecs = await fetchSiteFacts('https://direct.example/search.json', 5, mockFetch as typeof fetch, 0);
    const appRecs = await fetchSiteFacts('http://app.example:8088/facts.json', 5, mockFetch as typeof fetch, 0);
    const llmsRecs = await fetchSiteFacts('https://docs.example/llms.txt', 5, mockFetch as typeof fetch, 0);
    const feedRecs = await fetchSiteFacts('https://feed.example/atom.xml', 5, mockFetch as typeof fetch, 0);

    expect(requested).toEqual([
      'https://direct.example/search.json',
      'http://app.example:8088/facts.json',
      'https://docs.example/llms.txt',
      'https://feed.example/atom.xml',
    ]);
    expect(searchRecs[0].topic).toBe('博客文章：Direct Search Post');
    expect(appRecs[0].topic).toBe('站点知识：Direct App Fact');
    expect(llmsRecs[0].topic).toBe('站点知识：Direct Docs');
    expect(feedRecs[0].topic).toBe('博客文章：Direct Atom');
  });

  it('auto-discovers GitHub user repos from profile or API URLs and separates originals from forks', async () => {
    const requested: string[] = [];
    const reposPayload = [
      {
        name: 'cool-engine',
        full_name: 'demo-user/cool-engine',
        html_url: 'https://github.com/demo-user/cool-engine',
        description: 'High-performance zero-copy runtime engine.',
        language: 'Rust',
        stargazers_count: 42,
        fork: false,
        topics: ['rust', 'systems'],
      },
      {
        name: 'minimal-tool',
        full_name: 'demo-user/minimal-tool',
        html_url: 'https://github.com/demo-user/minimal-tool',
        description: null,
        language: 'TypeScript',
        stargazers_count: 0,
        fork: false,
        topics: [],
      },
      {
        name: 'upstream-lib',
        full_name: 'demo-user/upstream-lib',
        html_url: 'https://github.com/demo-user/upstream-lib',
        description: 'Forked library for study',
        language: 'C++',
        stargazers_count: 0,
        fork: true,
        topics: [],
      },
    ];
    const mockFetch = async (input: RequestInfo | URL) => {
      requested.push(String(input));
      return new Response(JSON.stringify(reposPayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const fromProfile = await fetchSiteFacts(
      'https://github.com/demo-user',
      20,
      mockFetch as typeof fetch,
      0
    );
    expect(requested).toEqual(['https://api.github.com/users/demo-user/repos?sort=updated&per_page=100']);
    expect(fromProfile.some((r) => r.topic.includes('GitHub 原创仓库总览'))).toBe(true);
    expect(fromProfile.some((r) => r.topic.includes('GitHub Fork 仓库列表'))).toBe(true);
    expect(fromProfile.some((r) => r.topic === 'GitHub 仓库：cool-engine')).toBe(true);
    expect(fromProfile.some((r) => r.topic === 'GitHub 仓库：minimal-tool')).toBe(true);
    expect(fromProfile.some((r) => r.topic === 'GitHub 仓库：upstream-lib')).toBe(false);
    expect(new Set(fromProfile.map((r) => r.id)).size).toBe(fromProfile.length);

    const fromApi = await fetchSiteFacts(
      'https://api.github.com/users/demo-user/repos',
      20,
      mockFetch as typeof fetch,
      0
    );
    expect(fromApi.length).toBe(fromProfile.length);

    expect(recordsFromGithubRepos('empty-user', [null, { name: '' }], 10)).toEqual([]);
  });

  it('falls back to /llms.txt before /search.json when /facts.json is absent', async () => {
    const llms = '# Demo App\n这是一个基于代理工作流的开源自动化工具，支持本地部署与插件扩展。';
    const mockFetch = async (input: RequestInfo | URL) => {
      if (String(input) === 'https://demo.example/llms.txt') {
        return new Response(llms, { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    };

    const records = await fetchSiteFacts('https://demo.example', 10, mockFetch as typeof fetch, 0);
    expect(records.length).toBe(1);
    expect(records[0].topic).toContain('Demo App');
  });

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

  it('preserves cached facts for a transiently failing source when another source succeeds', async () => {
    vi.useFakeTimers();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdt-multisrc-'));
    try {
      let round = 0;
      const mockFetch = async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === 'https://blog.example/search.json') {
          if (round === 0) {
            return new Response(
              JSON.stringify([
                {
                  title: 'Cached Blog Post',
                  url: '/p1/',
                  content: '<p>第一轮同步成功的博客文章正文内容，即使下一轮短暂超时也应该从缓存保留。</p>',
                },
              ]),
              { status: 200 }
            );
          }
          throw new Error('ETIMEDOUT');
        }
        if (url === 'http://app.example:8088/facts.json') {
          return new Response(
            JSON.stringify([
              {
                title: round === 0 ? 'App Fact V1' : 'App Fact V2',
                url: '/',
                content: '第二源应用持续在线且在第二轮更新了最新版本的产品事实知识内容。',
              },
            ]),
            { status: 200 }
          );
        }
        return new Response('Not Found', { status: 404 });
      };

      const snapshots: string[][] = [];
      const stop = startSiteFactSync({
        urls: ['https://blog.example/search.json', 'http://app.example:8088/facts.json'],
        maxRecords: 20,
        refreshHours: 1,
        cacheDir: tmpDir,
        retryDelayMs: 0,
        fetchImpl: mockFetch as typeof fetch,
        onSynced: (facts) => snapshots.push(facts.map((f) => f.topic)),
      });

      await vi.advanceTimersByTimeAsync(0);
      expect(snapshots[snapshots.length - 1]).toEqual([
        '博客文章：Cached Blog Post',
        '站点知识：App Fact V1',
      ]);

      round = 1;
      await vi.advanceTimersByTimeAsync(3600 * 1000);
      expect(snapshots[snapshots.length - 1]).toEqual([
        '博客文章：Cached Blog Post',
        '站点知识：App Fact V2',
      ]);

      // Adding a third source still reuses existing per-URL caches immediately
      const reused = readSiteFactsCache(tmpDir, [
        'https://blog.example/search.json',
        'http://app.example:8088/facts.json',
        'https://new.example/facts.json',
      ]);
      expect(reused.map((f) => f.topic)).toEqual([
        '博客文章：Cached Blog Post',
        '站点知识：App Fact V2',
      ]);
      stop();
    } finally {
      vi.useRealTimers();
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

      const emptySyncer = createSiteFactSyncer({ urls: [], maxRecords: 5, refreshHours: 0, onSynced: () => {} });
      expect(await emptySyncer.syncNow()).toEqual([]);
      expect(emptySyncer.getSourceStats()).toEqual([]);
      emptySyncer.stop();

      const liveSyncer = createSiteFactSyncer({
        urls: ['https://sync.example'],
        maxRecords: 5,
        refreshHours: 0,
        fetchImpl: mockFetch as typeof fetch,
        onSynced: () => {},
      });
      const syncedNow = await liveSyncer.syncNow();
      expect(syncedNow.length).toBe(1);
      expect(liveSyncer.getSourceStats()[0]).toMatchObject({ url: 'https://sync.example', count: 1 });
      liveSyncer.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
