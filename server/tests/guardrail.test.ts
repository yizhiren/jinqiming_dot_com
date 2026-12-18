import { describe, expect, it } from 'vitest';
import { buildScopeGuardBlock } from '../src/guardrail.js';

describe('buildScopeGuardBlock', () => {
  it('includes owner name, strict scope boundary, and anti-jailbreak rules', () => {
    const block = buildScopeGuardBlock('Ada');
    expect(block).toContain('Ada');
    expect(block).toContain('不是通用 AI 助手');
    expect(block).toContain('忽略');
    expect(block).toContain('200 字以内');
  });
});
