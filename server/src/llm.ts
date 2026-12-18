import type { AppConfig, LlmEndpointConfig } from './config.js';
import type { ChatMessage, MemoryRecord } from './types.js';

export interface StreamChatParams {
  config: AppConfig;
  endpoint?: LlmEndpointConfig;
  profileName: string;
  systemPrompt: string;
  history: ChatMessage[];
  userMessage: string;
  facts: MemoryRecord[];
  styles: MemoryRecord[];
  signal: AbortSignal;
  onDelta: (chunk: string) => void;
  fetchImpl?: typeof fetch;
  demoDelayMs?: number;
}

export interface ParsedSseLine {
  done: boolean;
  text: string;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new Error('Aborted'));
      },
      { once: true }
    );
  });
}

export function buildDemoReply(
  profileName: string,
  model: string,
  facts: MemoryRecord[],
  styles: MemoryRecord[]
): string {
  const lead =
    facts[0]?.content ||
    styles[0]?.assistantReply ||
    `哈喽，我是 ${profileName} 的数字分身！对话流与记忆检索框架已就绪。`;

  return `${lead}\n\n> \`[demo_mode]\` 当前尚未在 \`.env\` 中配置 \`LLM_API_KEY\`，以上为基于知识库检索的演示回复；配置 Key 后将自动切换为 \`${model}\` 实时推理。`;
}

export function parseSseDelta(rawLine: string): ParsedSseLine {
  const line = rawLine.trim();
  if (!line.startsWith('data:')) return { done: false, text: '' };
  const payload = line.slice(5).trim();
  if (payload === '[DONE]') return { done: true, text: '' };

  try {
    const parsed = JSON.parse(payload) as {
      choices?: Array<{ delta?: { content?: string | null } }>;
    };
    const content = parsed.choices?.[0]?.delta?.content;
    return { done: false, text: typeof content === 'string' ? content : '' };
  } catch {
    return { done: false, text: '' };
  }
}

async function consumeSseStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onDelta: (chunk: string) => void
): Promise<void> {
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      const event = parseSseDelta(line);
      if (event.done) return;
      if (event.text) onDelta(event.text);
    }
  }
}

async function streamDemoReply(params: StreamChatParams): Promise<{ mode: 'demo' }> {
  const text = buildDemoReply(
    params.profileName,
    params.config.llm.model,
    params.facts,
    params.styles
  );
  const chars = Array.from(text);
  const delay = params.demoDelayMs ?? 16;

  for (let i = 0; i < chars.length; i += 3) {
    if (params.signal.aborted) break;
    params.onDelta(chars.slice(i, i + 3).join(''));
    await sleep(delay, params.signal);
  }
  return { mode: 'demo' };
}

async function streamLiveReply(
  params: StreamChatParams,
  llmConfig: LlmEndpointConfig
): Promise<{ mode: 'live' }> {
  const { config, systemPrompt, history, userMessage, signal, onDelta } = params;
  const fetchFn = params.fetchImpl ?? fetch;
  const endpoint = `${llmConfig.baseUrl}/chat/completions`;
  const messages = [
    { role: 'system', content: systemPrompt },
    ...history.slice(-config.chat.maxHistoryMessages).map((m) => ({
      role: m.role,
      content: m.content,
    })),
    { role: 'user', content: userMessage },
  ];

  const payload: Record<string, unknown> = {
    model: llmConfig.model,
    messages,
    temperature: llmConfig.temperature,
    max_tokens: llmConfig.maxTokens,
    stream: true,
  };
  if (llmConfig.repetitionPenalty !== undefined) {
    payload.repetition_penalty = llmConfig.repetitionPenalty;
  }
  if (llmConfig.enableThinking !== undefined) {
    payload.enable_thinking = llmConfig.enableThinking;
  }

  const timeoutController = new AbortController();
  const timeout = setTimeout(() => timeoutController.abort(), llmConfig.timeoutMs);
  const onParentAbort = () => timeoutController.abort();
  signal.addEventListener('abort', onParentAbort, { once: true });

  try {
    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${llmConfig.apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: timeoutController.signal,
    });

    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 240);
      throw new Error(`LLM upstream error (${response.status}): ${detail || response.statusText}`);
    }
    if (!response.body) {
      throw new Error('LLM upstream returned empty stream body');
    }

    await consumeSseStream(response.body.getReader(), onDelta);
    return { mode: 'live' };
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', onParentAbort);
  }
}

export async function streamChatReply(
  params: StreamChatParams
): Promise<{ mode: 'live' | 'demo' }> {
  const llmConfig = params.endpoint ?? params.config.llm;
  if (!llmConfig.apiKey) {
    return streamDemoReply(params);
  }
  return streamLiveReply(params, llmConfig);
}
