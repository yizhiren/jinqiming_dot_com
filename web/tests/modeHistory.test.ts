import { describe, expect, it } from 'vitest';
import {
  buildModeHistoryPayload,
  clearModeMessages,
  getModeMessages,
  resolveModeKey,
  updateModeMessages,
} from '../src/modeHistory.js';
import type { UIMessage } from '../src/types.js';

function msg(id: string, role: 'user' | 'assistant', content: string, error = false): UIMessage {
  return { id, role, content, createdAt: 1000, error };
}

describe('modeHistory', () => {
  it('isolates messages per mode so switching preserves and restores each mode thread', () => {
    let store: Record<string, UIMessage[]> = {};

    store = updateModeMessages(store, 'work', (prev) => [
      ...prev,
      msg('1', 'user', '聊聊画匠架构'),
      msg('2', 'assistant', '画匠用自主 Agent 驱动。'),
    ]);
    store = updateModeMessages(store, 'partner', (prev) => [
      ...prev,
      msg('3', 'user', '晚上吃啥'),
      msg('4', 'assistant', '随便哦'),
    ]);

    expect(getModeMessages(store, 'work').map((m) => m.id)).toEqual(['1', '2']);
    expect(getModeMessages(store, 'partner').map((m) => m.id)).toEqual(['3', '4']);
    expect(getModeMessages(store, 'friend')).toEqual([]);

    // Clearing one mode leaves all other modes intact
    store = clearModeMessages(store, 'partner');
    expect(getModeMessages(store, 'partner')).toEqual([]);
    expect(getModeMessages(store, 'work').map((m) => m.id)).toEqual(['1', '2']);
  });

  it('builds sanitized history payload only from the target mode and resolves fallback key', () => {
    expect(resolveModeKey('')).toBe('default');
    expect(resolveModeKey('friend')).toBe('friend');

    const store = updateModeMessages({}, 'work', () => [
      msg('1', 'user', 'hi'),
      msg('2', 'assistant', '   '),
      msg('3', 'assistant', 'error msg', true),
      msg('4', 'assistant', '正常回复'),
    ]);
    expect(buildModeHistoryPayload(store, 'work')).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: '正常回复' },
    ]);
  });
});
