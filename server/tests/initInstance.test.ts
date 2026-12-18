import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildEnvContent,
  buildInstancePersona,
  buildInstanceProfile,
  buildSeedMemories,
  parseCsvList,
  writeInstanceScaffold,
  type InitAnswers,
} from '../src/initInstance.js';

const FULL_ANSWERS: InitAnswers = {
  domain: 'ada.dev',
  name: 'Ada',
  handle: 'ada',
  monogram: 'AD',
  roles: ['Architect', 'Maker'],
  bio: 'Building clean systems and creative tools.',
  blogUrl: 'https://blog.ada.dev',
  githubUrl: 'https://github.com/ada',
  projectLabel: 'AI Studio',
  projectUrl: 'https://studio.ada.dev',
  llmBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  llmModel: 'deepseek-v4.1-flash-1017',
  llmApiKey: 'test-key-123',
  factSiteUrls: ['https://blog.ada.dev', 'https://notes.ada.dev'],
};

describe('parseCsvList', () => {
  it('splits English or Chinese commas and removes empty items', () => {
    expect(parseCsvList('A, B，C , ,')).toEqual(['A', 'B', 'C']);
    expect(parseCsvList('   ')).toEqual([]);
  });
});

describe('instance scaffold builders', () => {
  it('builds a valid profile with links, commands, and starter prompts', () => {
    const profile = buildInstanceProfile(FULL_ANSWERS);
    expect(profile.site.domain).toBe('ada.dev');
    expect(profile.site.title).toBe('Ada · ada.dev');
    expect(profile.identity.monogram).toBe('AD');
    expect(profile.links.map((l) => l.id)).toEqual(['blog', 'github', 'project']);
    expect(profile.links[0].shortLabel).toBe('blog.ada.dev');
    expect(profile.links[1].shortLabel).toBe('github.com/ada');
    expect(profile.links[2].label).toBe('AI Studio');
    expect(profile.site.subtitle).toBe('Architect / Maker');
    expect(profile.starterPrompts.length).toBeGreaterThanOrEqual(2);
  });

  it('omits optional links and applies default subtitle when roles or URLs are blank', () => {
    const profile = buildInstanceProfile({
      ...FULL_ANSWERS,
      roles: [],
      blogUrl: '',
      githubUrl: '',
      projectUrl: '',
    });
    expect(profile.links).toEqual([]);
    expect(profile.site.subtitle).toBe('Builder');

    const noRoleMemories = buildSeedMemories({ ...FULL_ANSWERS, roles: [] });
    expect(noRoleMemories[0].content).toBe('我叫Ada。Building clean systems and creative tools.');

    const oneRoleMemories = buildSeedMemories({ ...FULL_ANSWERS, roles: ['Solo'] });
    expect(oneRoleMemories[0].content).toContain('我叫Ada（Solo）');
  });

  it('builds persona, starter JSONL memories, and .env content cleanly', () => {
    const persona = buildInstancePersona(FULL_ANSWERS);
    expect(persona.name).toBe('Ada');
    expect(persona.identitySummary).toContain('Architect / Maker');
    expect(persona.systemPromptTemplate).toContain('{{domain}}');

    const memories = buildSeedMemories(FULL_ANSWERS);
    expect(memories.length).toBeGreaterThanOrEqual(2);
    expect(memories.some((m) => m.type === 'fact')).toBe(true);
    expect(memories.some((m) => m.type === 'style')).toBe(true);

    const envText = buildEnvContent(FULL_ANSWERS);
    expect(envText).toContain('LLM_API_KEY=test-key-123');
    expect(envText).toContain('EMBEDDING_MODEL=text-embedding-v4');
    expect(envText).toContain('FACT_SITE_URLS=https://blog.ada.dev,https://notes.ada.dev');
    expect(envText).toContain('FACT_SITE_MAX_RECORDS=400');
  });
});

describe('writeInstanceScaffold', () => {
  it('writes instance/ files and .env, and preserves existing files unless overwrite is true', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdt-init-'));
    try {
      const first = writeInstanceScaffold(tmpDir, FULL_ANSWERS, false);
      expect(first.written).toEqual([
        'instance/profile.json',
        'instance/persona.json',
        'instance/memories.jsonl',
        '.env',
      ]);
      expect(first.skipped).toEqual([]);

      const profileOnDisk = JSON.parse(
        fs.readFileSync(path.join(tmpDir, 'instance/profile.json'), 'utf-8')
      );
      expect(profileOnDisk.site.domain).toBe('ada.dev');

      // Second run without overwrite skips all existing files safely
      const second = writeInstanceScaffold(
        tmpDir,
        { ...FULL_ANSWERS, domain: 'other.dev' },
        false
      );
      expect(second.written).toEqual([]);
      expect(second.skipped.length).toBe(4);

      // Overwrite=true updates files cleanly
      const third = writeInstanceScaffold(
        tmpDir,
        { ...FULL_ANSWERS, domain: 'updated.dev' },
        true
      );
      expect(third.written.length).toBe(4);
      const updatedProfile = JSON.parse(
        fs.readFileSync(path.join(tmpDir, 'instance/profile.json'), 'utf-8')
      );
      expect(updatedProfile.site.domain).toBe('updated.dev');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
