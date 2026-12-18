import fs from 'node:fs';
import path from 'node:path';
import type { DataSource, ProfileChatConfig, ProfileConfig } from './types.js';

export interface LlmEndpointConfig {
  providerName: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  temperature: number;
  maxTokens: number;
  timeoutMs: number;
  repetitionPenalty?: number;
  enableThinking?: boolean;
}

export interface AppConfig {
  port: number;
  host: string;
  nodeEnv: string;
  rootDir: string;
  webDistDir: string;
  instanceDir: string;
  templatesDir: string;
  cacheDir: string;
  llm: LlmEndpointConfig;
  loraLlm: LlmEndpointConfig | null;
  embedding: {
    baseUrl: string;
    model: string;
    apiKey: string;
  };
  rateLimit: {
    windowMs: number;
    maxRequests: number;
    dailyIpMax: number;
    dailyGlobalMax: number;
  };
  chat: {
    maxMessageChars: number;
    maxHistoryMessages: number;
  };
  factSites: {
    urls: string[];
    maxRecords: number;
    refreshHours: number;
  };
  adminToken: string;
}

export interface ResolvedFile {
  path: string;
  source: DataSource;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseNumber(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

function parseNonNegativeInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function parseUrlList(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((item) => trimTrailingSlash(item.trim()))
    .filter((item) => item.startsWith('http://') || item.startsWith('https://'));
}

function loadFactSitesConfig(env: NodeJS.ProcessEnv): AppConfig['factSites'] {
  return {
    urls: parseUrlList(env.FACT_SITE_URLS),
    maxRecords: parsePositiveInt(env.FACT_SITE_MAX_RECORDS, 400),
    refreshHours: parseNonNegativeInt(env.FACT_SITE_REFRESH_HOURS, 12),
  };
}

function loadLlmConfig(env: NodeJS.ProcessEnv): AppConfig['llm'] {
  const baseUrl = trimTrailingSlash(
    env.LLM_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1'
  );
  return {
    providerName: env.LLM_PROVIDER_NAME || 'OpenAI Compatible',
    baseUrl,
    model: env.LLM_MODEL || 'deepseek-v4.1-flash-1017',
    apiKey: (env.LLM_API_KEY || '').trim(),
    temperature: parseNumber(env.LLM_TEMPERATURE, 0.72),
    maxTokens: parsePositiveInt(env.LLM_MAX_TOKENS, 2048),
    timeoutMs: parsePositiveInt(env.LLM_TIMEOUT_MS, 60000),
  };
}

function loadLoraLlmConfig(
  env: NodeJS.ProcessEnv,
  primary: LlmEndpointConfig
): LlmEndpointConfig | null {
  const model = (env.LORA_MODEL || '').trim();
  if (!model) return null;
  return {
    providerName: env.LORA_PROVIDER_NAME || 'Personal LoRA',
    baseUrl: trimTrailingSlash(env.LORA_BASE_URL || primary.baseUrl),
    model,
    apiKey: (env.LORA_API_KEY || primary.apiKey).trim(),
    temperature: parseNumber(env.LORA_TEMPERATURE, 0.6),
    maxTokens: parsePositiveInt(env.LORA_MAX_TOKENS, 256),
    timeoutMs: parsePositiveInt(env.LORA_TIMEOUT_MS, primary.timeoutMs),
    repetitionPenalty: parseNumber(env.LORA_REPETITION_PENALTY, 1.12),
    enableThinking: (env.LORA_ENABLE_THINKING || 'false').trim().toLowerCase() === 'true',
  };
}

function loadEmbeddingConfig(
  env: NodeJS.ProcessEnv,
  llm: AppConfig['llm']
): AppConfig['embedding'] {
  return {
    baseUrl: trimTrailingSlash(env.EMBEDDING_BASE_URL || llm.baseUrl),
    model: env.EMBEDDING_MODEL || 'text-embedding-v4',
    apiKey: (env.EMBEDDING_API_KEY || llm.apiKey).trim(),
  };
}

export function loadAppConfig(
  env: NodeJS.ProcessEnv = process.env,
  rootDir: string = process.cwd()
): AppConfig {
  const llm = loadLlmConfig(env);
  return {
    port: parsePositiveInt(env.PORT, 8088),
    host: env.HOST || '0.0.0.0',
    nodeEnv: env.NODE_ENV || 'development',
    rootDir,
    webDistDir: path.resolve(rootDir, 'web/dist'),
    instanceDir: path.resolve(rootDir, env.INSTANCE_DIR || './instance'),
    templatesDir: path.resolve(rootDir, env.TEMPLATES_DIR || './templates'),
    cacheDir: path.resolve(rootDir, env.CACHE_DIR || './cache'),
    llm,
    loraLlm: loadLoraLlmConfig(env, llm),
    embedding: loadEmbeddingConfig(env, llm),
    rateLimit: {
      windowMs: parsePositiveInt(env.RATE_LIMIT_WINDOW_MS, 60000),
      maxRequests: parsePositiveInt(env.RATE_LIMIT_MAX_REQUESTS, 12),
      dailyIpMax: parsePositiveInt(env.RATE_LIMIT_DAILY_IP_MAX, 60),
      dailyGlobalMax: parsePositiveInt(env.RATE_LIMIT_DAILY_GLOBAL_MAX, 500),
    },
    chat: {
      maxMessageChars: parsePositiveInt(env.CHAT_MAX_MESSAGE_CHARS, 500),
      maxHistoryMessages: parsePositiveInt(env.CHAT_MAX_HISTORY_MESSAGES, 10),
    },
    factSites: loadFactSitesConfig(env),
    adminToken: (env.ADMIN_TOKEN || '').trim(),
  };
}

export function resolveDataFile(
  instanceDir: string,
  templatesDir: string,
  instanceName: string,
  templateName: string
): ResolvedFile {
  const instancePath = path.join(instanceDir, instanceName);
  if (fs.existsSync(instancePath)) {
    return { path: instancePath, source: 'instance' };
  }
  return {
    path: path.join(templatesDir, templateName),
    source: 'template',
  };
}

function defaultChatConfig(name: string, bio: string): ProfileChatConfig {
  return {
    welcomeHeading: `你好，我是${name}的数字分身。`,
    welcomeIntro: bio,
    inputPlaceholder: `向${name}提问，或输入 /clear…`,
  };
}

function normalizeChatConfig(
  rawChat: Partial<ProfileChatConfig> | undefined,
  name: string,
  bio: string
): ProfileChatConfig {
  const fallback = defaultChatConfig(name, bio);
  return {
    welcomeHeading: rawChat?.welcomeHeading || fallback.welcomeHeading,
    welcomeIntro: rawChat?.welcomeIntro || fallback.welcomeIntro,
    inputPlaceholder: rawChat?.inputPlaceholder || fallback.inputPlaceholder,
  };
}

function normalizeProfile(raw: Partial<ProfileConfig> & {
  site: ProfileConfig['site'];
  identity: ProfileConfig['identity'];
}): ProfileConfig {
  const description =
    raw.site.description || `${raw.site.title} — ${raw.site.subtitle}`;

  return {
    site: { ...raw.site, description },
    identity: raw.identity,
    chat: normalizeChatConfig(raw.chat, raw.identity.name, raw.identity.bio),
    links: raw.links || [],
    starterPrompts: raw.starterPrompts || [],
  };
}

export function loadProfile(
  instanceDir: string,
  templatesDir: string
): { profile: ProfileConfig; source: DataSource } {
  const resolved = resolveDataFile(
    instanceDir,
    templatesDir,
    'profile.json',
    'profile.example.json'
  );
  const raw = JSON.parse(fs.readFileSync(resolved.path, 'utf-8'));
  return {
    profile: normalizeProfile(raw),
    source: resolved.source,
  };
}
