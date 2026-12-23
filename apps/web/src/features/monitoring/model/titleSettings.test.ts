import { describe, expect, it, vi } from 'vitest';
import { apiClient } from '@/services/api/client';
import {
  conversationTitleSettingsApi,
  UnsupportedTitleSettings,
  type TitleSettings,
} from '@/services/api/conversationTitleSettings';
import { changeTarget, isListed, validatePolicy } from './titleSettings';

vi.mock('@/services/api/client', () => ({
  apiClient: { get: vi.fn(), put: vi.fn(), post: vi.fn() },
}));

const current: TitleSettings = {
  enabled: true,
  primary: { provider: 'codex', model: 'gpt-6-luna' },
  fallback: { provider: 'gemini', model: 'model-b' },
  fallback_enabled: true,
  interval_minutes: 30,
  providers: [
    { id: 'codex', label: 'Codex', models: ['gpt-6-luna'] },
    { id: 'gemini', label: 'Gemini', models: ['model-b'] },
    { id: 'openai:example', label: 'Example', models: ['model-c'] },
  ],
};

describe('conversation title settings', () => {
  it.each([30, 1440])('allows interval %i', (interval_minutes) => {
    expect(validatePolicy({ ...current, interval_minutes }, current.providers)).toBeNull();
  });
  it.each([29, 1441, 30.5, NaN])('rejects interval %s', (interval_minutes) => {
    expect(validatePolicy({ ...current, interval_minutes }, current.providers)).toBe(
      'intervalError'
    );
  });
  it('requires a complete, distinct backup when configured', () => {
    expect(validatePolicy({ ...current, fallback: current.primary }, current.providers)).toBe(
      'duplicate'
    );
    const next = changeTarget(current, 'fallback', { provider: 'gemini', model: '' });
    expect(validatePolicy(next, current.providers)).toBe('incomplete');
  });
  it('clears consent on either route change, including a model-only change', () => {
    expect(
      changeTarget(current, 'primary', { ...current.primary, model: 'new' }).fallback_enabled
    ).toBe(false);
    expect(
      changeTarget(current, 'fallback', { provider: 'openai:example', model: 'model-c' })
        .fallback_enabled
    ).toBe(false);
    expect(changeTarget(current, 'primary', current.primary)).toBe(current);
  });
  it('keeps a backup usable when the primary expires, but does not accept an unavailable backup', () => {
    const onlyBackup = current.providers.slice(1);
    expect(isListed(onlyBackup, current.primary)).toBe(false);
    expect(isListed(onlyBackup, current.fallback)).toBe(true);
    expect(validatePolicy(current, onlyBackup)).toBeNull();
    expect(validatePolicy(current, [])).toBe('unavailable');
    expect(validatePolicy({ ...current, fallback_enabled: false }, [])).toBeNull();
  });
  it('recognizes a legacy gateway and handles an omitted backup', async () => {
    vi.mocked(apiClient.get)
      .mockResolvedValueOnce('<html></html>')
      .mockResolvedValueOnce({
        ...current,
        fallback: undefined,
        fallback_enabled: false,
      });
    await expect(conversationTitleSettingsApi.get()).rejects.toBeInstanceOf(
      UnsupportedTitleSettings
    );
    await expect(conversationTitleSettingsApi.get()).resolves.toMatchObject({
      fallback: null,
      fallback_enabled: false,
    });
  });
  it('clears the backup and only sends editable fields', async () => {
    const policy = changeTarget(current, 'fallback', { provider: '', model: '' });
    expect(policy.fallback).toBeNull();
    vi.mocked(apiClient.put).mockResolvedValueOnce(policy);
    await conversationTitleSettingsApi.save(policy);
    expect(apiClient.put).toHaveBeenCalledWith('/conversation-title-settings', {
      enabled: true,
      primary: current.primary,
      fallback: null,
      fallback_enabled: false,
      interval_minutes: 30,
    });
  });
  it('tests only the chosen provider and model, never a user message or provider secret', async () => {
    const supplied = { ...current.primary, key: 'do-not-send', message: 'do-not-send' };
    vi.mocked(apiClient.post)
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ error: 'private' });
    await expect(conversationTitleSettingsApi.test(supplied)).resolves.toBe(true);
    expect(apiClient.post).toHaveBeenCalledWith(
      '/conversation-title-settings/test',
      current.primary,
      { signal: undefined }
    );
    await expect(conversationTitleSettingsApi.test(current.primary)).resolves.toBe(false);
  });
});
