import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { MemoryRecord } from './types.js';

export interface CachedVectorEntry {
  hash: string;
  vector: number[];
}

interface EmbeddingCacheFile {
  model: string;
  updatedAt: string;
  entries: Record<string, CachedVectorEntry>;
}

export interface SyncEmbeddingsParams {
  records: MemoryRecord[];
  baseUrl: string;
  model: string;
  apiKey: string;
  cacheDir: string;
  batchSize?: number;
  fetchImpl?: typeof fetch;
}

const DEFAULT_BATCH_SIZE = 10;
const MAX_INPUT_CHARS = 1000;

export function embeddingInputText(record: MemoryRecord): string {
  const parts = [
    record.topic,
    ...(record.tags || []),
    record.content || '',
    record.userPrompt || '',
    record.assistantReply || '',
  ];
  return parts.filter(Boolean).join(' ').slice(0, MAX_INPUT_CHARS);
}

function contentHash(text: string): string {
  return crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);
}

function cachePath(cacheDir: string): string {
  return path.join(cacheDir, 'embeddings.json');
}

export function readEmbeddingCache(
  cacheDir: string,
  model: string
): Record<string, CachedVectorEntry> {
  const filePath = cachePath(cacheDir);
  if (!fs.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as EmbeddingCacheFile;
    if (parsed.model !== model || typeof parsed.entries !== 'object' || !parsed.entries) {
      return {};
    }
    return parsed.entries;
  } catch {
    return {};
  }
}

export function writeEmbeddingCache(
  cacheDir: string,
  model: string,
  entries: Record<string, CachedVectorEntry>
): void {
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    const payload: EmbeddingCacheFile = {
      model,
      updatedAt: new Date().toISOString(),
      entries,
    };
    fs.writeFileSync(cachePath(cacheDir), JSON.stringify(payload), 'utf-8');
  } catch {
    // Ignore non-writable cache directory gracefully
  }
}

async function fetchBatchEmbeddings(
  baseUrl: string,
  model: string,
  apiKey: string,
  inputs: string[],
  fetchImpl: typeof fetch
): Promise<number[][] | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetchImpl(`${baseUrl}/embeddings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model, input: inputs }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: Array<{ embedding?: number[] }> };
    if (!Array.isArray(body.data) || body.data.length !== inputs.length) return null;
    return body.data.map((item) => item.embedding || []);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface PendingItem {
  id: string;
  hash: string;
  text: string;
}

function splitCachedAndPending(
  records: MemoryRecord[],
  cached: Record<string, CachedVectorEntry>
): { retained: Record<string, CachedVectorEntry>; pending: PendingItem[] } {
  const retained: Record<string, CachedVectorEntry> = {};
  const pending: PendingItem[] = [];

  for (const record of records) {
    const text = embeddingInputText(record);
    const hash = contentHash(text);
    const existing = cached[record.id];
    if (existing && existing.hash === hash && existing.vector.length > 0) {
      retained[record.id] = existing;
    } else {
      pending.push({ id: record.id, hash, text });
    }
  }
  return { retained, pending };
}

function toVectorMap(entries: Record<string, CachedVectorEntry>): Record<string, number[]> {
  const vectors: Record<string, number[]> = {};
  for (const [id, entry] of Object.entries(entries)) {
    vectors[id] = entry.vector;
  }
  return vectors;
}

function mergeBatchVectors(
  retained: Record<string, CachedVectorEntry>,
  slice: PendingItem[],
  vectors: number[][]
): boolean {
  let updated = false;
  for (let j = 0; j < slice.length; j++) {
    if (vectors[j].length === 0) continue;
    retained[slice[j].id] = { hash: slice[j].hash, vector: vectors[j] };
    updated = true;
  }
  return updated;
}

export async function syncRecordEmbeddings(
  params: SyncEmbeddingsParams
): Promise<Record<string, number[]>> {
  const cached = readEmbeddingCache(params.cacheDir, params.model);
  const { retained, pending } = splitCachedAndPending(params.records, cached);

  if (pending.length === 0 || !params.apiKey) {
    return toVectorMap(retained);
  }

  const batchSize = Math.max(1, params.batchSize || DEFAULT_BATCH_SIZE);
  const fetchFn = params.fetchImpl || fetch;
  let updated = false;

  for (let i = 0; i < pending.length; i += batchSize) {
    const slice = pending.slice(i, i + batchSize);
    const vectors = await fetchBatchEmbeddings(
      params.baseUrl,
      params.model,
      params.apiKey,
      slice.map((item) => item.text),
      fetchFn
    );
    if (!vectors) break;
    if (mergeBatchVectors(retained, slice, vectors)) updated = true;
  }

  if (updated) {
    writeEmbeddingCache(params.cacheDir, params.model, retained);
  }
  return toVectorMap(retained);
}
