import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { MemoryRecord, SiteSourceStatus } from './types.js';

const ENTITY_MAP: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
};

const FEED_CANDIDATE_PATHS = ['/rss.xml', '/atom.xml', '/feed.xml', '/index.xml'];
const MIN_CONTENT_CHARS = 30;
const CHUNK_CHAR_LIMIT = 720;
const MAX_CHUNKS_PER_ARTICLE = 3;
const MAX_FETCH_ATTEMPTS = 5;
const SENTENCE_BREAK_CHARS = '；。！？;\n';
const CLAUSE_BREAK_CHARS = '，、, ';

function decodeHtmlEntities(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/gi, (match) => {
    return ENTITY_MAP[match.toLowerCase()] ?? match;
  });
}

export function stripHtml(raw: string): string {
  const withoutBlocks = raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, ' ');
  const withoutTags = withoutBlocks.replace(/<[^>]+>/g, ' ');
  return decodeHtmlEntities(withoutTags).replace(/\s+/g, ' ').trim();
}

function findChunkSplit(text: string, start: number, hardEnd: number): number {
  if (hardEnd >= text.length) return text.length;
  const minEnd = start + Math.floor((hardEnd - start) * 0.55);
  for (const charset of [SENTENCE_BREAK_CHARS, CLAUSE_BREAK_CHARS]) {
    for (let pos = hardEnd; pos > minEnd; pos--) {
      if (charset.includes(text[pos - 1])) return pos;
    }
  }
  return hardEnd;
}

export function chunkText(text: string, maxChars: number, maxChunks: number): string[] {
  const clean = text.trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const chunks: string[] = [];
  let cursor = 0;
  while (cursor < clean.length && chunks.length < maxChunks) {
    const hardEnd = Math.min(cursor + maxChars, clean.length);
    const end = findChunkSplit(clean, cursor, hardEnd);
    chunks.push(clean.slice(cursor, end).trim());
    cursor = end;
  }
  return chunks.filter(Boolean);
}

function stableId(prefix: string, seed: string): string {
  return `${prefix}-${crypto.createHash('sha1').update(seed).digest('hex').slice(0, 12)}`;
}

function resolveArticleUrl(origin: string, rawUrl: string): string {
  try {
    return new URL(rawUrl, origin).toString();
  } catch {
    return origin;
  }
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
}

function appendArticleFacts(
  target: MemoryRecord[],
  maxRecords: number,
  maxChunks: number,
  params: { title: string; url: string; text: string; tags: string[]; prefix: string }
): void {
  if (params.text.length < MIN_CONTENT_CHARS || target.length >= maxRecords) return;
  const chunks = chunkText(params.text, CHUNK_CHAR_LIMIT, maxChunks);
  for (let idx = 0; idx < chunks.length && target.length < maxRecords; idx++) {
    const partLabel = chunks.length > 1 ? `（第${idx + 1}部分）` : '';
    target.push({
      id: stableId('site-fact', `${params.url}#${params.title}#${idx}`),
      type: 'fact',
      topic: `${params.prefix}${params.title}${partLabel}`,
      tags: params.tags.slice(0, 8),
      content: `《${params.title}》（${params.url}）：${chunks[idx]}`,
    });
  }
}

function chunksBudget(articleCount: number, maxRecords: number): number {
  if (articleCount <= 0) return 1;
  return Math.max(1, Math.min(MAX_CHUNKS_PER_ARTICLE, Math.floor(maxRecords / articleCount)));
}

interface ParsedArticle {
  title: string;
  url: string;
  text: string;
  tags: string[];
}

function buildRecordsFromArticles(
  articles: ParsedArticle[],
  maxRecords: number,
  prefix: string
): MemoryRecord[] {
  const perArticle = chunksBudget(articles.length, maxRecords);
  const records: MemoryRecord[] = [];
  for (const article of articles) {
    if (records.length >= maxRecords) break;
    appendArticleFacts(records, maxRecords, perArticle, { ...article, prefix });
  }
  return records;
}

function parseSearchItem(origin: string, item: unknown): ParsedArticle | null {
  if (typeof item !== 'object' || item === null) return null;
  const rec = item as Record<string, unknown>;
  const title = typeof rec.title === 'string' ? rec.title.trim() : '';
  if (!title) return null;
  const rawContent = typeof rec.content === 'string' ? rec.content : '';
  const rawUrl = typeof rec.url === 'string' ? rec.url : '/';
  return {
    title,
    url: resolveArticleUrl(origin, rawUrl),
    text: stripHtml(rawContent),
    tags: [...toStringArray(rec.categories), ...toStringArray(rec.tags)],
  };
}

export function recordsFromSearchJson(
  origin: string,
  items: unknown[],
  maxRecords: number,
  prefix = '博客文章：'
): MemoryRecord[] {
  const articles = items
    .map((item) => parseSearchItem(origin, item))
    .filter((a): a is ParsedArticle => a !== null && a.text.length >= MIN_CONTENT_CHARS);
  return buildRecordsFromArticles(articles, maxRecords, prefix);
}

function extractXmlTag(block: string, tag: string): string {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const match = re.exec(block);
  if (!match) return '';
  return match[1].replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/, '$1').trim();
}

function extractAtomLink(block: string): string {
  const hrefMatch = /<link\b[^>]*href=["']([^"']+)["']/i.exec(block);
  return hrefMatch ? hrefMatch[1].trim() : extractXmlTag(block, 'link');
}

function extractFeedBody(block: string): string {
  for (const tag of ['content:encoded', 'content', 'description', 'summary']) {
    const value = extractXmlTag(block, tag);
    if (value) return value;
  }
  return '';
}

function parseFeedBlock(origin: string, block: string): ParsedArticle | null {
  const title = stripHtml(extractXmlTag(block, 'title'));
  if (!title) return null;
  const link = extractAtomLink(block) || origin;
  return {
    title,
    url: resolveArticleUrl(origin, link),
    text: stripHtml(extractFeedBody(block)),
    tags: [],
  };
}

export function recordsFromFeedXml(
  origin: string,
  xml: string,
  maxRecords: number
): MemoryRecord[] {
  const blocks = xml.match(/<(item|entry)\b[\s\S]*?<\/\1>/gi) ?? [];
  const articles = blocks
    .map((block) => parseFeedBlock(origin, block))
    .filter((a): a is ParsedArticle => a !== null && a.text.length >= MIN_CONTENT_CHARS);
  return buildRecordsFromArticles(articles, maxRecords, '博客文章：');
}

export function recordsFromHtmlPage(url: string, html: string): MemoryRecord[] {
  const title = stripHtml(extractXmlTag(html, 'title')) || url;
  const focused =
    extractXmlTag(html, 'article') ||
    extractXmlTag(html, 'main') ||
    extractXmlTag(html, 'body') ||
    html;

  const records: MemoryRecord[] = [];
  appendArticleFacts(records, MAX_CHUNKS_PER_ARTICLE, MAX_CHUNKS_PER_ARTICLE, {
    title,
    url,
    text: stripHtml(focused),
    tags: [],
    prefix: '站点内容：',
  });
  return records;
}

function delayMs(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

async function fetchOnce(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<{ status: number; text: string | null; retryable: boolean }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': 'personal-digital-twin-fact-sync/1.0' },
      signal: controller.signal,
    });
    if (!res.ok) return { status: res.status, text: null, retryable: res.status >= 500 };
    return { status: res.status, text: await res.text(), retryable: false };
  } catch {
    return { status: 0, text: null, retryable: true };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTextWithTimeout(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs = 45000,
  retryDelayMs = 1200
): Promise<string | null> {
  for (let attempt = 0; attempt < MAX_FETCH_ATTEMPTS; attempt++) {
    const result = await fetchOnce(url, fetchImpl, timeoutMs);
    if (result.text !== null) return result.text;
    if (!result.retryable || attempt === MAX_FETCH_ATTEMPTS - 1) return null;
    await delayMs(retryDelayMs);
  }
  return null;
}

function extractJsonItemArray(parsed: unknown): unknown[] {
  if (Array.isArray(parsed)) return parsed;
  if (typeof parsed !== 'object' || parsed === null) return [];
  const rec = parsed as Record<string, unknown>;
  if (Array.isArray(rec.facts)) return rec.facts;
  if (Array.isArray(rec.items)) return rec.items;
  return [];
}

function parseLlmsSections(origin: string, md: string): ParsedArticle[] {
  const sections: ParsedArticle[] = [];
  let title = '';
  let lines: string[] = [];

  const flush = () => {
    const text = lines.join(' ').replace(/\s+/g, ' ').trim();
    if (title && text.length >= MIN_CONTENT_CHARS) {
      sections.push({ title, url: origin, text, tags: [] });
    }
    lines = [];
  };

  for (const rawLine of md.split(/\r?\n/)) {
    const heading = /^#{1,3}\s+(.+)$/.exec(rawLine.trim());
    if (heading) {
      flush();
      title = heading[1].trim();
    } else if (rawLine.trim()) {
      lines.push(rawLine.trim());
    }
  }
  flush();
  return sections;
}

export function recordsFromLlmsTxt(
  origin: string,
  md: string,
  maxRecords: number
): MemoryRecord[] {
  return buildRecordsFromArticles(parseLlmsSections(origin, md), maxRecords, '站点知识：');
}

async function tryJsonIndex(
  origin: string,
  jsonPath: string,
  prefix: string,
  maxRecords: number,
  fetchImpl: typeof fetch,
  retryDelayMs: number
): Promise<MemoryRecord[]> {
  const raw = await fetchTextWithTimeout(`${origin}${jsonPath}`, fetchImpl, 45000, retryDelayMs);
  if (!raw) return [];
  try {
    const items = extractJsonItemArray(JSON.parse(raw));
    return recordsFromSearchJson(origin, items, maxRecords, prefix);
  } catch {
    return [];
  }
}

async function tryLlmsTxt(
  origin: string,
  llmsPath: string,
  maxRecords: number,
  fetchImpl: typeof fetch,
  retryDelayMs: number
): Promise<MemoryRecord[]> {
  const md = await fetchTextWithTimeout(`${origin}${llmsPath}`, fetchImpl, 45000, retryDelayMs);
  return md ? recordsFromLlmsTxt(origin, md, maxRecords) : [];
}

async function tryFeedXmlPath(
  origin: string,
  feedPath: string,
  maxRecords: number,
  fetchImpl: typeof fetch,
  retryDelayMs: number
): Promise<MemoryRecord[]> {
  const xml = await fetchTextWithTimeout(`${origin}${feedPath}`, fetchImpl, 45000, retryDelayMs);
  return xml ? recordsFromFeedXml(origin, xml, maxRecords) : [];
}

async function tryFeedXml(
  origin: string,
  maxRecords: number,
  fetchImpl: typeof fetch,
  retryDelayMs: number
): Promise<MemoryRecord[]> {
  for (const feedPath of FEED_CANDIDATE_PATHS) {
    const records = await tryFeedXmlPath(origin, feedPath, maxRecords, fetchImpl, retryDelayMs);
    if (records.length > 0) return records;
  }
  return [];
}

type DirectKind = 'facts-json' | 'search-json' | 'llms-txt' | 'feed-xml';

function detectDirectKind(pathname: string): DirectKind | null {
  const lower = pathname.toLowerCase();
  if (lower.endsWith('/facts.json')) return 'facts-json';
  if (lower.endsWith('.json')) return 'search-json';
  if (lower.endsWith('.txt') || lower.endsWith('.md')) return 'llms-txt';
  if (lower.endsWith('.xml')) return 'feed-xml';
  return null;
}

async function fetchDirectEndpoint(
  parsed: URL,
  kind: DirectKind,
  maxRecords: number,
  fetchImpl: typeof fetch,
  retryDelayMs: number
): Promise<MemoryRecord[]> {
  const pathWithQuery = `${parsed.pathname}${parsed.search}`;
  if (kind === 'facts-json') {
    return tryJsonIndex(parsed.origin, pathWithQuery, '站点知识：', maxRecords, fetchImpl, retryDelayMs);
  }
  if (kind === 'search-json') {
    return tryJsonIndex(parsed.origin, pathWithQuery, '博客文章：', maxRecords, fetchImpl, retryDelayMs);
  }
  if (kind === 'llms-txt') {
    return tryLlmsTxt(parsed.origin, pathWithQuery, maxRecords, fetchImpl, retryDelayMs);
  }
  return tryFeedXmlPath(parsed.origin, pathWithQuery, maxRecords, fetchImpl, retryDelayMs);
}

function optString(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

interface ParsedGithubRepo {
  name: string;
  fullName: string;
  url: string;
  description: string;
  language: string;
  stars: number;
  fork: boolean;
  topics: string[];
}

function parseGithubRepo(item: unknown): ParsedGithubRepo | null {
  if (typeof item !== 'object' || item === null) return null;
  const rec = item as Record<string, unknown>;
  const name = optString(rec.name);
  if (!name) return null;
  const fullName = optString(rec.full_name, name);
  return {
    name,
    fullName,
    url: optString(rec.html_url, `https://github.com/${fullName}`),
    description: optString(rec.description),
    language: optString(rec.language),
    stars: typeof rec.stargazers_count === 'number' ? rec.stargazers_count : 0,
    fork: rec.fork === true,
    topics: toStringArray(rec.topics),
  };
}

function formatRepoLine(repo: ParsedGithubRepo): string {
  const meta = [repo.language || '未标注语言', repo.stars > 0 ? `★${repo.stars}` : '']
    .filter(Boolean)
    .join('，');
  const desc = repo.description ? `：${repo.description}` : '';
  return `${repo.name}（${meta}）${desc}`;
}

function formatRepoDetail(repo: ParsedGithubRepo): string {
  const parts = [
    `GitHub 原创开源仓库 ${repo.fullName}（${repo.url}）`,
    repo.language ? `主要开发语言为 ${repo.language}` : '未标注主语言',
    repo.stars > 0 ? `获得 ${repo.stars} 个 Star` : '',
    repo.description ? `仓库简介：${repo.description}` : '仓库暂未填写单独简介',
    repo.topics.length > 0 ? `相关主题标签：${repo.topics.join('、')}` : '',
  ];
  return `${parts.filter(Boolean).join('；')}。`;
}

export function recordsFromGithubRepos(
  username: string,
  items: unknown[],
  maxRecords: number
): MemoryRecord[] {
  const repos = items.map(parseGithubRepo).filter((r): r is ParsedGithubRepo => r !== null);
  if (repos.length === 0) return [];
  const originals = repos.filter((r) => !r.fork);
  const forks = repos.filter((r) => r.fork);
  const profileUrl = `https://github.com/${username}`;
  const articles: ParsedArticle[] = [];

  if (originals.length > 0) {
    articles.push({
      title: `GitHub 原创仓库总览（${username}）`,
      url: profileUrl,
      text: `我的 GitHub 账号 ${username}（${profileUrl}）共有 ${originals.length} 个公开原创仓库，按最近更新排序包括：${originals.map(formatRepoLine).join('；')}。`,
      tags: ['GitHub', username, '开源仓库', '代码仓库'],
    });
  }
  if (forks.length > 0) {
    articles.push({
      title: `GitHub Fork 仓库列表（${username}）`,
      url: profileUrl,
      text: `我的 GitHub 账号 ${username}（${profileUrl}）还 Fork 收藏了 ${forks.length} 个开源项目（非原创，仅学习或镜像参考）：${forks.map(formatRepoLine).join('；')}。`,
      tags: ['GitHub', username, 'Fork', '开源项目'],
    });
  }
  for (const repo of originals) {
    const repoTags = ['GitHub', username, repo.name, repo.language, ...repo.topics].filter(Boolean);
    articles.push({
      title: `GitHub 仓库：${repo.name}`,
      url: repo.url,
      text: formatRepoDetail(repo),
      tags: repoTags,
    });
  }
  return buildRecordsFromArticles(articles, maxRecords, '');
}

function extractGithubReposTarget(parsed: URL): { username: string; apiUrl: string } | null {
  const host = parsed.hostname.toLowerCase();
  const profileMatch = /^\/([^/]+)\/?$/.exec(parsed.pathname);
  if ((host === 'github.com' || host === 'www.github.com') && profileMatch) {
    const username = profileMatch[1];
    return {
      username,
      apiUrl: `https://api.github.com/users/${username}/repos?sort=updated&per_page=100`,
    };
  }
  const apiMatch = /^\/users\/([^/]+)\/repos\/?$/.exec(parsed.pathname);
  if (host === 'api.github.com' && apiMatch) {
    const query = parsed.search || '?sort=updated&per_page=100';
    return { username: apiMatch[1], apiUrl: `${parsed.origin}${parsed.pathname}${query}` };
  }
  return null;
}

async function tryGithubRepos(
  username: string,
  apiUrl: string,
  maxRecords: number,
  fetchImpl: typeof fetch,
  retryDelayMs: number
): Promise<MemoryRecord[]> {
  const raw = await fetchTextWithTimeout(apiUrl, fetchImpl, 45000, retryDelayMs);
  if (!raw) return [];
  try {
    const items = extractJsonItemArray(JSON.parse(raw));
    return recordsFromGithubRepos(username, items, maxRecords);
  } catch {
    return [];
  }
}

async function discoverSiteFacts(
  siteUrl: string,
  origin: string,
  maxRecords: number,
  fetchImpl: typeof fetch,
  retryDelayMs: number
): Promise<MemoryRecord[]> {
  const fromFacts = await tryJsonIndex(
    origin,
    '/facts.json',
    '站点知识：',
    maxRecords,
    fetchImpl,
    retryDelayMs
  );
  if (fromFacts.length > 0) return fromFacts;

  const fromLlms = await tryLlmsTxt(origin, '/llms.txt', maxRecords, fetchImpl, retryDelayMs);
  if (fromLlms.length > 0) return fromLlms;

  const fromSearch = await tryJsonIndex(
    origin,
    '/search.json',
    '博客文章：',
    maxRecords,
    fetchImpl,
    retryDelayMs
  );
  if (fromSearch.length > 0) return fromSearch;

  const fromFeed = await tryFeedXml(origin, maxRecords, fetchImpl, retryDelayMs);
  if (fromFeed.length > 0) return fromFeed;

  const html = await fetchTextWithTimeout(siteUrl, fetchImpl, 45000, retryDelayMs);
  return html ? recordsFromHtmlPage(siteUrl, html).slice(0, maxRecords) : [];
}

export async function fetchSiteFacts(
  siteUrl: string,
  maxRecords: number,
  fetchImpl: typeof fetch = fetch,
  retryDelayMs = 1200
): Promise<MemoryRecord[]> {
  const parsed = new URL(siteUrl);
  const githubTarget = extractGithubReposTarget(parsed);
  if (githubTarget) {
    return tryGithubRepos(
      githubTarget.username,
      githubTarget.apiUrl,
      maxRecords,
      fetchImpl,
      retryDelayMs
    );
  }

  const directKind = detectDirectKind(parsed.pathname);
  if (directKind) {
    return fetchDirectEndpoint(parsed, directKind, maxRecords, fetchImpl, retryDelayMs);
  }

  return discoverSiteFacts(siteUrl, parsed.origin, maxRecords, fetchImpl, retryDelayMs);
}

function flattenByUrl(
  urls: string[],
  byUrl: Record<string, MemoryRecord[]>,
  maxRecords: number
): MemoryRecord[] {
  const collected: MemoryRecord[] = [];
  for (const url of urls) {
    const items = byUrl[url];
    if (Array.isArray(items)) collected.push(...items);
  }
  return collected.slice(0, maxRecords);
}

async function syncSiteFactsByUrl(
  urls: string[],
  maxRecords: number,
  previousByUrl: Record<string, MemoryRecord[]>,
  fetchImpl: typeof fetch,
  retryDelayMs: number
): Promise<{ byUrl: Record<string, MemoryRecord[]>; records: MemoryRecord[] }> {
  if (urls.length === 0 || maxRecords <= 0) return { byUrl: {}, records: [] };
  const perSiteLimit = Math.max(1, Math.ceil(maxRecords / urls.length));
  const merged: Record<string, MemoryRecord[]> = {};

  for (const url of urls) {
    const fresh = await fetchSiteFacts(url, perSiteLimit, fetchImpl, retryDelayMs);
    if (fresh.length > 0) {
      merged[url] = fresh;
    } else if (previousByUrl[url]?.length) {
      merged[url] = previousByUrl[url].slice(0, perSiteLimit);
    }
  }
  return { byUrl: merged, records: flattenByUrl(urls, merged, maxRecords) };
}

export async function syncAllSiteFacts(
  urls: string[],
  maxRecords: number,
  fetchImpl: typeof fetch = fetch,
  retryDelayMs = 1200
): Promise<MemoryRecord[]> {
  const result = await syncSiteFactsByUrl(urls, maxRecords, {}, fetchImpl, retryDelayMs);
  return result.records;
}

interface SiteFactsCachePayload {
  urlsKey: string;
  updatedAt: string;
  records: MemoryRecord[];
  byUrl?: Record<string, MemoryRecord[]>;
}

function cacheFilePath(cacheDir: string): string {
  return path.join(cacheDir, 'site-facts.json');
}

function urlsFingerprint(urls: string[]): string {
  return [...urls].sort().join(',');
}

function readSiteFactsCachePayload(cacheDir: string): SiteFactsCachePayload | null {
  const filePath = cacheFilePath(cacheDir);
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as SiteFactsCachePayload;
  } catch {
    return null;
  }
}

function readSiteFactsByUrl(cacheDir: string): Record<string, MemoryRecord[]> {
  const parsed = readSiteFactsCachePayload(cacheDir);
  if (!parsed || typeof parsed.byUrl !== 'object' || parsed.byUrl === null) return {};
  return parsed.byUrl;
}

export function readSiteFactsCache(cacheDir: string, urls: string[]): MemoryRecord[] {
  const parsed = readSiteFactsCachePayload(cacheDir);
  if (!parsed) return [];
  if (parsed.byUrl && typeof parsed.byUrl === 'object') {
    const merged = flattenByUrl(urls, parsed.byUrl, Number.MAX_SAFE_INTEGER);
    if (merged.length > 0) return merged;
  }
  if (parsed.urlsKey !== urlsFingerprint(urls) || !Array.isArray(parsed.records)) return [];
  return parsed.records;
}

export function writeSiteFactsCache(
  cacheDir: string,
  urls: string[],
  records: MemoryRecord[],
  byUrl?: Record<string, MemoryRecord[]>
): void {
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    const payload: SiteFactsCachePayload = {
      urlsKey: urlsFingerprint(urls),
      updatedAt: new Date().toISOString(),
      records,
      ...(byUrl ? { byUrl } : {}),
    };
    fs.writeFileSync(cacheFilePath(cacheDir), JSON.stringify(payload), 'utf-8');
  } catch {
    // Ignore non-writable cache directory gracefully
  }
}

export interface SiteSyncOptions {
  urls: string[];
  maxRecords: number;
  refreshHours: number;
  cacheDir?: string;
  retryDelayMs?: number;
  onSynced: (facts: MemoryRecord[]) => void;
  fetchImpl?: typeof fetch;
}

export interface SiteFactSyncer {
  stop: () => void;
  syncNow: () => Promise<MemoryRecord[]>;
  getSourceStats: () => SiteSourceStatus[];
}

function restoreInitialCache(options: SiteSyncOptions): {
  byUrl: Record<string, MemoryRecord[]>;
  updatedAt: string | null;
} {
  if (!options.cacheDir) return { byUrl: {}, updatedAt: null };
  const payload = readSiteFactsCachePayload(options.cacheDir);
  const cached = readSiteFactsCache(options.cacheDir, options.urls);
  if (cached.length > 0) options.onSynced(cached);
  return {
    byUrl: readSiteFactsByUrl(options.cacheDir),
    updatedAt: payload?.updatedAt ?? null,
  };
}

function buildSourceStats(
  urls: string[],
  byUrl: Record<string, MemoryRecord[]>,
  updatedByUrl: Record<string, string | null>
): SiteSourceStatus[] {
  return urls.map((url) => ({
    url,
    count: byUrl[url]?.length ?? 0,
    updatedAt: updatedByUrl[url] ?? null,
  }));
}

function initUpdatedMap(
  urls: string[],
  byUrl: Record<string, MemoryRecord[]>,
  updatedAt: string | null
): Record<string, string | null> {
  const map: Record<string, string | null> = {};
  for (const url of urls) {
    map[url] = byUrl[url]?.length ? updatedAt : null;
  }
  return map;
}

function markUpdatedSources(
  urls: string[],
  byUrl: Record<string, MemoryRecord[]>,
  updatedByUrl: Record<string, string | null>
): void {
  const nowIso = new Date().toISOString();
  for (const url of urls) {
    if (byUrl[url]?.length) updatedByUrl[url] = nowIso;
  }
}

function schedulePeriodicSync(refreshHours: number, task: () => void): () => void {
  if (refreshHours <= 0) return () => {};
  const timer = setInterval(task, refreshHours * 3600 * 1000);
  timer.unref();
  return () => clearInterval(timer);
}

export function createSiteFactSyncer(options: SiteSyncOptions): SiteFactSyncer {
  if (options.urls.length === 0) {
    return { stop: () => {}, syncNow: async () => [], getSourceStats: () => [] };
  }

  const initial = restoreInitialCache(options);
  let cachedByUrl = initial.byUrl;
  const updatedByUrl = initUpdatedMap(options.urls, cachedByUrl, initial.updatedAt);
  const fetchImpl = options.fetchImpl ?? fetch;
  const retryDelayMs = options.retryDelayMs ?? 1200;
  let inflight: Promise<MemoryRecord[]> | null = null;

  const executeSync = async (): Promise<MemoryRecord[]> => {
    const result = await syncSiteFactsByUrl(
      options.urls,
      options.maxRecords,
      cachedByUrl,
      fetchImpl,
      retryDelayMs
    );
    if (result.records.length === 0) return [];
    cachedByUrl = result.byUrl;
    markUpdatedSources(options.urls, result.byUrl, updatedByUrl);
    if (options.cacheDir) {
      writeSiteFactsCache(options.cacheDir, options.urls, result.records, result.byUrl);
    }
    options.onSynced(result.records);
    return result.records;
  };

  const syncNow = (): Promise<MemoryRecord[]> => {
    inflight ??= executeSync().finally(() => {
      inflight = null;
    });
    return inflight;
  };

  void syncNow();
  const stop = schedulePeriodicSync(options.refreshHours, () => void syncNow());

  return {
    stop,
    syncNow,
    getSourceStats: () => buildSourceStats(options.urls, cachedByUrl, updatedByUrl),
  };
}

export function startSiteFactSync(options: SiteSyncOptions): () => void {
  return createSiteFactSyncer(options).stop;
}
