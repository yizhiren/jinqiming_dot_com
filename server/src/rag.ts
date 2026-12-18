import fs from 'node:fs';
import path from 'node:path';
import { resolveDataFile, type AppConfig } from './config.js';
import { buildScopeGuardBlock } from './guardrail.js';
import type {
  DataSource,
  MemoryRecord,
  PersonaConfig,
  PersonaModeConfig,
  PersonaModeOption,
  RetrievedMemory,
} from './types.js';

interface IndexedMemory {
  record: MemoryRecord;
  tokens: Map<string, number>;
  length: number;
}

const CJK_REGEX = /[\u4e00-\u9fff]/;

function tokenizeCjk(part: string): string[] {
  const chars = Array.from(part);
  const tokens: string[] = [];
  for (let i = 0; i < chars.length; i++) {
    tokens.push(chars[i]);
    if (i + 1 < chars.length) tokens.push(chars[i] + chars[i + 1]);
    if (i + 2 < chars.length) tokens.push(chars[i] + chars[i + 1] + chars[i + 2]);
  }
  return tokens;
}

function tokenizeLatin(part: string): string[] {
  const tokens = [part];
  if (!part.includes('.')) return tokens;
  for (const sub of part.split('.')) {
    if (sub.length >= 2) tokens.push(sub);
  }
  return tokens;
}

export function tokenize(text: string): string[] {
  const normalized = text.toLowerCase().replace(/[^\u4e00-\u9fffa-z0-9.]+/g, ' ').trim();
  if (!normalized) return [];

  const tokens: string[] = [];
  for (const part of normalized.split(/\s+/)) {
    const chunk = CJK_REGEX.test(part) ? tokenizeCjk(part) : tokenizeLatin(part);
    tokens.push(...chunk);
  }
  return tokens;
}

function buildTokenFreq(text: string): { map: Map<string, number>; length: number } {
  const toks = tokenize(text);
  const map = new Map<string, number>();
  for (const tok of toks) {
    map.set(tok, (map.get(tok) || 0) + 1);
  }
  return { map, length: toks.length || 1 };
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  const denom = Math.sqrt(magA) * Math.sqrt(magB);
  return denom === 0 ? 0 : dot / denom;
}

function recordSearchText(r: MemoryRecord): string {
  return [r.topic, ...(r.tags || []), r.content || '', r.userPrompt || '', r.assistantReply || '']
    .filter(Boolean)
    .join(' ');
}

function recordPreview(r: MemoryRecord): string {
  const raw =
    r.type === 'fact'
      ? r.content || r.topic
      : `Q: ${r.userPrompt || ''} / A: ${r.assistantReply || ''}`;
  return raw.length > 96 ? `${raw.slice(0, 96)}…` : raw;
}

function parseJsonlRecords(filePath: string): MemoryRecord[] {
  if (!fs.existsSync(filePath)) return [];
  const records: MemoryRecord[] = [];
  for (const line of fs.readFileSync(filePath, 'utf-8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      records.push(JSON.parse(trimmed) as MemoryRecord);
    } catch {
      // Skip malformed line
    }
  }
  return records;
}

function loadEmbeddingMap(instanceDir: string): Record<string, number[]> {
  const embeddingsPath = path.join(instanceDir, 'embeddings.json');
  if (!fs.existsSync(embeddingsPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(embeddingsPath, 'utf-8')) as Record<string, number[]>;
  } catch {
    return {};
  }
}

function combineScores(lexical: number, vectorScore: number | null): number {
  const normalizedLex = lexical / (lexical + 4);
  if (vectorScore === null) return normalizedLex;
  return Math.max(0, vectorScore) * 0.68 + normalizedLex * 0.32;
}

function formatFacts(facts: MemoryRecord[]): string {
  if (facts.length === 0) return '- 暂无特定检索命中，请基于基础设定自然交流。';
  return facts.map((f) => `- [${f.topic}] ${f.content || ''}`).join('\n');
}

function formatStyles(styles: MemoryRecord[], name: string): string {
  if (styles.length === 0) return '保持自然简洁、真实松弛的口语节奏。';
  return styles
    .map((s, i) => `示例${i + 1}：\n对方：${s.userPrompt || ''}\n${name}：${s.assistantReply || ''}`)
    .join('\n\n');
}

function selectModeStyles<T extends { item: IndexedMemory }>(
  styleEntries: T[],
  modeId: string | undefined,
  maxStyles: number
): T[] {
  if (!modeId) return styleEntries.slice(0, maxStyles);
  const modeMatched = styleEntries.filter((s) => s.item.record.mode === modeId);
  if (modeMatched.length > 0) return modeMatched.slice(0, maxStyles);
  const shared = styleEntries.filter((s) => !s.item.record.mode);
  return (shared.length > 0 ? shared : styleEntries).slice(0, maxStyles);
}

function buildModeHeader(mode: PersonaModeConfig | null): string {
  if (!mode) return '';
  const desc = mode.description ? `（${mode.description}）` : '';
  const phrases =
    mode.catchphrases && mode.catchphrases.length > 0
      ? `\n该模式常用口癖参考：${mode.catchphrases.join('、')}`
      : '';
  return `\n\n【当前对话模式】${mode.label}模式${desc}，请严格按此模式的语气与亲疏分寸回复。${phrases}`;
}

export class KnowledgeEngine {
  private readonly config: AppConfig;
  private readonly domain: string;
  private readonly fetchImpl: typeof fetch;
  private persona!: PersonaConfig;
  private baseRecords: MemoryRecord[] = [];
  private externalFacts: MemoryRecord[] = [];
  private instanceEmbeddings: Record<string, number[]> = {};
  private cachedEmbeddings: Record<string, number[]> = {};
  private indexed: IndexedMemory[] = [];
  private df = new Map<string, number>();
  private avgDocLen = 1;
  private knowledgeSource: DataSource = 'template';
  private embeddedCount = 0;

  constructor(config: AppConfig, domain: string, fetchImpl: typeof fetch = fetch) {
    this.config = config;
    this.domain = domain;
    this.fetchImpl = fetchImpl;
    this.reload();
  }

  public reload(): void {
    const personaFile = resolveDataFile(
      this.config.instanceDir,
      this.config.templatesDir,
      'persona.json',
      'persona.example.json'
    );
    this.persona = JSON.parse(fs.readFileSync(personaFile.path, 'utf-8')) as PersonaConfig;

    const memoriesFile = resolveDataFile(
      this.config.instanceDir,
      this.config.templatesDir,
      'memories.jsonl',
      'memories.example.jsonl'
    );
    this.knowledgeSource = memoriesFile.source;

    this.baseRecords = parseJsonlRecords(memoriesFile.path);
    this.instanceEmbeddings =
      memoriesFile.source === 'instance' ? loadEmbeddingMap(this.config.instanceDir) : {};
    this.refreshIndex();
  }

  private refreshIndex(): void {
    const mergedEmbeddings = { ...this.cachedEmbeddings, ...this.instanceEmbeddings };
    this.rebuildIndex([...this.baseRecords, ...this.externalFacts], mergedEmbeddings);
  }

  public getRecords(): MemoryRecord[] {
    return [...this.baseRecords, ...this.externalFacts];
  }

  public setExternalFacts(facts: MemoryRecord[]): void {
    this.externalFacts = facts;
    this.refreshIndex();
  }

  public setCachedEmbeddings(embeddings: Record<string, number[]>): void {
    this.cachedEmbeddings = embeddings;
    this.refreshIndex();
  }

  private rebuildIndex(records: MemoryRecord[], embeddingMap: Record<string, number[]>): void {
    this.df.clear();
    this.indexed = [];
    this.embeddedCount = 0;

    let totalLen = 0;
    for (const rec of records) {
      const emb = rec.embedding ?? embeddingMap[rec.id];
      const record = emb ? { ...rec, embedding: emb } : rec;
      if (record.embedding && record.embedding.length > 0) this.embeddedCount += 1;

      const { map, length } = buildTokenFreq(recordSearchText(record));
      totalLen += length;
      for (const tok of map.keys()) {
        this.df.set(tok, (this.df.get(tok) || 0) + 1);
      }
      this.indexed.push({ record, tokens: map, length });
    }
    this.avgDocLen = this.indexed.length > 0 ? totalLen / this.indexed.length : 1;
  }

  public getStats() {
    const facts = this.indexed.filter((i) => i.record.type === 'fact').length;
    const styles = this.indexed.filter((i) => i.record.type === 'style').length;
    return {
      personaVersion: this.persona.version,
      knowledgeSource: this.knowledgeSource,
      memoryCounts: {
        total: this.indexed.length,
        facts,
        styles,
        embedded: this.embeddedCount,
        siteFacts: this.externalFacts.length,
      },
    };
  }

  private async fetchQueryEmbedding(query: string): Promise<number[] | null> {
    if (this.embeddedCount === 0 || !this.config.embedding.apiKey) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const res = await this.fetchImpl(`${this.config.embedding.baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.config.embedding.apiKey}`,
        },
        body: JSON.stringify({ model: this.config.embedding.model, input: query.slice(0, 512) }),
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const json = (await res.json()) as { data?: Array<{ embedding?: number[] }> };
      return json.data?.[0]?.embedding ?? null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private scoreLexical(queryTokens: string[], item: IndexedMemory): number {
    const N = Math.max(this.indexed.length, 1);
    const k1 = 1.4;
    const b = 0.7;
    let score = 0;

    for (const tok of queryTokens) {
      const tf = item.tokens.get(tok);
      if (!tf) continue;
      const df = this.df.get(tok) || 1;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      const weight = tok.length >= 2 ? 1.5 : 0.6;
      const denom = tf + k1 * (1 - b + (b * item.length) / this.avgDocLen);
      score += idf * ((tf * (k1 + 1)) / denom) * weight;
    }
    return score;
  }

  private scoreItem(
    queryTokens: string[],
    queryEmbedding: number[] | null,
    item: IndexedMemory
  ): number {
    const lexical = this.scoreLexical(queryTokens, item);
    const vectorScore =
      queryEmbedding && item.record.embedding
        ? cosineSimilarity(queryEmbedding, item.record.embedding)
        : null;
    return combineScores(lexical, vectorScore);
  }

  public getModes(): { defaultMode: string; modes: PersonaModeOption[] } {
    const rawModes = Array.isArray(this.persona.modes) ? this.persona.modes : [];
    const modes: PersonaModeOption[] = rawModes.map((m) => ({
      id: m.id,
      label: m.label,
      ...(m.description ? { description: m.description } : {}),
    }));
    const defaultMode =
      this.persona.defaultMode && modes.some((m) => m.id === this.persona.defaultMode)
        ? this.persona.defaultMode
        : (modes[0]?.id ?? '');
    return { defaultMode, modes };
  }

  public resolveMode(requested?: string): PersonaModeConfig | null {
    const rawModes = Array.isArray(this.persona.modes) ? this.persona.modes : [];
    if (rawModes.length === 0) return null;
    if (requested) {
      const exact = rawModes.find((m) => m.id === requested);
      if (exact) return exact;
    }
    return rawModes.find((m) => m.id === this.persona.defaultMode) ?? rawModes[0];
  }

  public async retrieve(
    query: string,
    options?: { maxFacts?: number; maxStyles?: number; mode?: string }
  ): Promise<{
    facts: MemoryRecord[];
    styles: MemoryRecord[];
    hits: RetrievedMemory[];
    retrievalMs: number;
  }> {
    const started = performance.now();
    const queryTokens = tokenize(query);
    const queryEmbedding = await this.fetchQueryEmbedding(query);
    const resolvedMode = this.resolveMode(options?.mode);

    const scored = this.indexed
      .map((item) => ({ item, score: this.scoreItem(queryTokens, queryEmbedding, item) }))
      .sort((a, b) => b.score - a.score);

    const facts = scored.filter((s) => s.item.record.type === 'fact').slice(0, options?.maxFacts ?? 4);
    const allStyles = scored.filter((s) => s.item.record.type === 'style');
    const styles = selectModeStyles(allStyles, resolvedMode?.id, options?.maxStyles ?? 3);

    const hits: RetrievedMemory[] = [...facts, ...styles]
      .filter((entry) => entry.score > 0.04)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map((entry) => ({
        id: entry.item.record.id,
        type: entry.item.record.type,
        topic: entry.item.record.topic,
        score: Number(entry.score.toFixed(3)),
        preview: recordPreview(entry.item.record),
      }));

    return {
      facts: facts.map((f) => f.item.record),
      styles: styles.map((s) => s.item.record),
      hits,
      retrievalMs: Math.max(1, Math.round(performance.now() - started)),
    };
  }

  public buildSystemPrompt(
    facts: MemoryRecord[],
    styles: MemoryRecord[],
    modeId?: string
  ): string {
    const p = this.persona;
    const activeMode = this.resolveMode(modeId);
    const combinedStyle = [...p.voiceStyle, ...(activeMode?.voiceStyle ?? [])];
    const voiceStyleBullets = combinedStyle.map((line, i) => `${i + 1}. ${line}`).join('\n');
    const basePrompt = p.systemPromptTemplate
      .replaceAll('{{name}}', p.name)
      .replaceAll('{{domain}}', this.domain)
      .replaceAll('{{identitySummary}}', p.identitySummary)
      .replaceAll('{{voiceStyleBullets}}', voiceStyleBullets)
      .replaceAll('{{factMemories}}', formatFacts(facts))
      .replaceAll('{{styleExamples}}', formatStyles(styles, p.name));
    return `${basePrompt}${buildModeHeader(activeMode)}\n\n${buildScopeGuardBlock(p.name)}`;
  }
}
