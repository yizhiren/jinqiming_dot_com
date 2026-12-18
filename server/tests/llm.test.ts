import { describe, expect, it } from 'vitest';
import { loadAppConfig } from '../src/config.js';
import { buildDemoReply, parseSseDelta, streamChatReply } from '../src/llm.js';

describe('parseSseDelta', () => {
  it('extracts delta content, detects DONE, and ignores noise lines', () => {
    expect(parseSseDelta('data: {"choices":[{"delta":{"content":"你好"}}]}')).toEqual({
      done: false,
      text: '你好',
    });
    expect(parseSseDelta('data: [DONE]')).toEqual({ done: true, text: '' });
    expect(parseSseDelta(': keepalive')).toEqual({ done: false, text: '' });
    expect(parseSseDelta('data: {broken json')).toEqual({ done: false, text: '' });
  });
});

describe('buildDemoReply', () => {
  it('uses retrieved fact or style generically without hardcoded personal strings', () => {
    const fromFact = buildDemoReply('Ada', 'my-model', [
      { id: '1', type: 'fact', topic: 'Bio', content: 'Ada builds compilers.' },
    ], []);
    expect(fromFact).toContain('Ada builds compilers.');
    expect(fromFact).toContain('my-model');

    const fromFallback = buildDemoReply('Ada', 'my-model', [], []);
    expect(fromFallback).toContain('Ada');
    expect(fromFallback).toContain('[demo_mode]');
  });
});

describe('streamChatReply', () => {
  it('streams demo mode output when LLM_API_KEY is empty', async () => {
    const config = loadAppConfig({ LLM_API_KEY: '', LLM_MODEL: 'demo-model' });
    const chunks: string[] = [];

    const result = await streamChatReply({
      config,
      profileName: 'Ada',
      systemPrompt: 'sys',
      history: [],
      userMessage: 'hi',
      facts: [{ id: 'f1', type: 'fact', topic: 't', content: 'Fact reply' }],
      styles: [],
      signal: new AbortController().signal,
      onDelta: (c) => chunks.push(c),
      demoDelayMs: 0,
    });

    expect(result.mode).toBe('demo');
    expect(chunks.join('')).toContain('Fact reply');
  });

  it('streams live OpenAI-compatible SSE responses when API key is configured', async () => {
    const config = loadAppConfig({
      LLM_API_KEY: 'live-key',
      LLM_BASE_URL: 'https://llm.example/v1',
      LLM_MODEL: 'deepseek-test',
    });

    const encoder = new TextEncoder();
    const ssePayload = [
      'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"world"}}]}\n\n',
      'data: [DONE]\n\n',
    ];

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of ssePayload) {
          controller.enqueue(encoder.encode(chunk));
        }
        controller.close();
      },
    });

    const mockFetch = async () =>
      new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });

    const chunks: string[] = [];
    const result = await streamChatReply({
      config,
      profileName: 'Ada',
      systemPrompt: 'sys',
      history: [{ role: 'user', content: 'prev' }],
      userMessage: 'now',
      facts: [],
      styles: [],
      signal: new AbortController().signal,
      onDelta: (c) => chunks.push(c),
      fetchImpl: mockFetch as typeof fetch,
    });

    expect(result.mode).toBe('live');
    expect(chunks.join('')).toBe('Hello world');
  });

  it('throws a clear error when upstream returns HTTP error', async () => {
    const config = loadAppConfig({ LLM_API_KEY: 'live-key' });
    const mockFetch = async () => new Response('Unauthorized', { status: 401 });

    await expect(
      streamChatReply({
        config,
        profileName: 'Ada',
        systemPrompt: 'sys',
        history: [],
        userMessage: 'hi',
        facts: [],
        styles: [],
        signal: new AbortController().signal,
        onDelta: () => {},
        fetchImpl: mockFetch as typeof fetch,
      })
    ).rejects.toThrow('LLM upstream error (401)');
  });
});
