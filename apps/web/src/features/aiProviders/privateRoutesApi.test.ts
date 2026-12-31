import nacl from 'tweetnacl';
import { describe, expect, it, vi } from 'vitest';
import { apiClient } from '@/services/api/client';
import {
  canKeepVisionKey,
  isPublicBase,
  loadPrivateRoutes,
  routeSettings,
  savePrivateRoute,
  testVision,
  testText,
  retainedVision,
  usesNative,
  textTestError,
  visionChoices,
  visionTestError,
} from './privateRoutesApi';

vi.mock('@/services/api/client', () => ({ apiClient: { get: vi.fn(), patch: vi.fn() } }));

describe('private routes', () => {
  it('uses only safe sample failure codes, including old gateway responses', () => {
    expect(visionTestError({ status: 400 })).toBe('vision_invalid');
    expect(visionTestError({ status: 409 })).toBe('stale');
    expect(visionTestError({ code: 'ECONNABORTED' })).toBe('vision_timeout');
    for (const error of ['vision_auth', 'vision_response', 'vision_destination', 'vision_proxy']) {
      expect(visionTestError({ status: 502, data: { error } })).toBe(error);
    }
    for (const error of ['vision_unavailable', 'api-key-private', 'not supported']) {
      expect(visionTestError({ status: 502, data: { error } })).toBe('vision_failed');
    }
  });
  it('uses the advertised vision list and only falls back for legacy responses', () => {
    expect(visionChoices()).toEqual(['gpt-6.2-sol', 'gpt-6.1-sol']);
    expect(visionChoices([])).toEqual([]);
    expect(
      visionChoices(['gpt-6-luna', 'gpt-6-luna', 'gpt-image-2', 'unknown', 'p/gpt-6-sol'])
    ).toEqual(['gpt-6-luna']);
  });
  it('keeps compression local to a supported route and strips it from copies', () => {
    const old = { ...routeSettings(), id: 'legacy', alias: 'test-model' };
    expect(routeSettings(old)).not.toHaveProperty('compaction_mode');
    for (const compaction_mode of ['standard', 'structured', 'structured_recent'] as const) {
      const route = { ...old, compaction_mode };
      expect(routeSettings(route).compaction_mode).toBe(compaction_mode);
      expect(routeSettings(route, true)).toEqual({ ...routeSettings(), disabled: true });
    }
  });

  it('limits endpoint syntax before sending the patch', () => {
    expect(isPublicBase('https://api.example.com:443/v1/chat-v2_3/test.1/~user/')).toBe(true);
    for (const invalid of [
      'http://api.example.com',
      'https://127.0.0.1',
      'https://[::1]',
      'https://0x7f000001',
      'https://internal',
      'https://api.home',
      'https://test.lan',
      'https://x.onion',
      'https://x.arpa',
      'https://api.example.com@evil.example',
      'https://api.example.com:8080',
      'https://api.example.com/v1?key=secret',
      'https://api.example.com/#fragment',
      'https://api.example.com/./x',
      'https://api.example.com/x/../y',
      'https://api.example.com/%2e',
      'https://api.example.com/v1//models',
    ])
      expect(isPublicBase(invalid), invalid).toBe(false);
  });

  it('preserves advertised settings without copying backup consent or secret fields', () => {
    const legacy = { ...routeSettings(), id: 'legacy', vision_model: 'gpt-6-luna' };
    expect(routeSettings(legacy)).not.toHaveProperty('vision_source');
    expect(routeSettings(legacy, false, true)).toMatchObject({
      vision_source: 'codex',
      vision_model: legacy.vision_model,
      vision_mode: 'auto',
      backup_route_id: '',
      use_backup: false,
    });
    const saved = {
      ...legacy,
      vision_source: 'custom-anthropic',
      vision_model: 'example-1',
      vision_mode: 'detail' as const,
      vision_base_url: 'https://vision.example/v1',
      vision_key_set: true,
      vision_api_key: 'must-not-copy',
      backup_route_id: 'other',
      use_backup: true,
    };
    const edited = routeSettings(saved);
    expect(edited).toMatchObject({
      vision_mode: 'detail',
      backup_route_id: 'other',
      use_backup: true,
    });
    const copy = routeSettings(saved, true);
    expect(copy).toMatchObject({ backup_route_id: '', use_backup: false, disabled: true });
    expect(copy).not.toHaveProperty('vision_key_set');
    expect(copy).not.toHaveProperty('vision_api_key');
    expect(canKeepVisionKey(undefined, copy)).toBe(false);
    expect(canKeepVisionKey(saved, edited)).toBe(true);
    expect(canKeepVisionKey({ ...saved, vision_key_set: false }, edited)).toBe(false);
    expect(canKeepVisionKey(saved, { ...edited, vision_source: 'custom-openai' })).toBe(false);
    expect(canKeepVisionKey(saved, { ...edited, vision_base_url: 'https://new.example/v1' })).toBe(
      false
    );
  });

  it('scopes direct vision to the selected managed channel and drops it on copies', async () => {
    const route = {
      ...routeSettings(),
      id: 'legacy',
      vision_source: 'channel:fixture',
      vision_model: 'test',
      vision_direct: true,
    };
    const info = {
      configured: true,
      key_public: 'mock',
      revision: 'v1',
      vision_sources: [
        {
          id: 'channel:fixture',
          label: 'fixture',
          models: [],
          direct_available: true,
          egress_missing: true,
        },
      ],
      routes: [route],
    };
    const fields = routeSettings(route);
    expect(fields.vision_direct).toBe(true);
    expect(routeSettings(route, true).vision_direct).toBeUndefined();
    expect(routeSettings({ ...route, vision_source: 'claude' }).vision_direct).toBeUndefined();
    const mock = vi.mocked(apiClient.patch);
    for (const source of ['channel:fixture', 'codex', 'claude', 'custom-openai']) {
      mock.mockResolvedValueOnce({ model: 'test', text: 'red, blue', elapsed_ms: 10 });
      await testVision(info, route.id, { ...fields, vision_source: source });
      const body = mock.mock.calls[mock.mock.calls.length - 1][1] as {
        settings: { vision_direct?: boolean };
      };
      expect(body.settings.vision_direct).toBe(source === 'channel:fixture' ? true : undefined);
      expect(body).not.toHaveProperty('vision_key_box');
    }
    mock.mockResolvedValueOnce(info);
    await savePrivateRoute(info, {
      action: 'update',
      id: route.id,
      settings: { ...fields, vision_direct: false },
    });
    expect(mock.mock.calls[mock.mock.calls.length - 1][1]).toHaveProperty(
      'settings.vision_direct',
      false
    );
  });

  it('seals the independent vision key for each action and sends no chat fields in probes', async () => {
    const keys = nacl.box.keyPair();
    const info = {
      configured: true,
      key_public: btoa(String.fromCharCode(...keys.publicKey)),
      revision: 'revision-2',
      vision_sources: [{ id: 'custom-openai', label: 'OpenAI', models: [] }],
      routes: [],
    };
    const vision = {
      vision_source: 'custom-openai',
      vision_mode: 'quick' as const,
      vision_base_url: 'https://image.example/v1',
      vision_model: 'sample-model',
    };
    const settings = { ...routeSettings(), base_url: 'https://text.example/v1', ...vision };
    const result = { model: 'sample-model', elapsed_ms: 100, text: 'sample' };
    const key = 'test-image-credential';
    const mock = vi.mocked(apiClient.patch);
    for (const action of ['create', 'update', 'test_vision'] as const) {
      const id = action === 'create' ? '' : 'demo';
      if (action === 'test_vision') {
        mock.mockResolvedValueOnce(result);
        await expect(testVision(info, id, settings, key)).resolves.toEqual(result);
      } else {
        mock.mockResolvedValueOnce(info);
        await savePrivateRoute(info, { action, id, settings }, 'test-chat-credential', key);
      }
      const [endpoint, body] = mock.mock.calls[mock.mock.calls.length - 1];
      expect(endpoint).toBe('/config/private-routes');
      expect(JSON.stringify(body)).not.toContain(key);
      expect(JSON.stringify(body)).not.toContain('test-chat-credential');
      if (action === 'test_vision') {
        expect(body).toEqual({
          revision: info.revision,
          action,
          id,
          settings: vision,
          vision_key_box: expect.any(String),
        });
      } else {
        expect(body).toHaveProperty('key_box');
      }
      const data = Uint8Array.from(atob((body as { vision_key_box: string }).vision_key_box), (v) =>
        v.charCodeAt(0)
      );
      const plain = nacl.box.open(
        data.slice(56),
        data.slice(32, 56),
        data.slice(0, 32),
        keys.secretKey
      );
      expect(new TextDecoder().decode(plain!)).toBe(
        [
          info.revision,
          action,
          id,
          'vision',
          vision.vision_source,
          vision.vision_base_url,
          key,
        ].join('\n')
      );
    }
    mock.mockResolvedValueOnce(result);
    await testVision(info, 'demo', settings);
    expect(mock.mock.calls[mock.mock.calls.length - 1][1]).not.toHaveProperty('vision_key_box');
    await expect(testVision({ ...info, vision_sources: undefined }, '', settings)).rejects.toThrow(
      'unavailable'
    );
  });

  it('binds each sealed key to revision, operation, route ID and target URL', async () => {
    const keys = nacl.box.keyPair();
    const info = {
      configured: true,
      key_public: btoa(String.fromCharCode(...keys.publicKey)),
      revision: 'version',
      routes: [],
    };
    const mock = vi.mocked(apiClient.patch);
    mock.mockResolvedValue(info);
    const settings = { ...routeSettings(), base_url: 'https://api.example.com/v1' };
    for (const action of ['create', 'update'] as const) {
      const id = action === 'create' ? '' : 'initial';
      const key = 'synthetic-replacement';
      await savePrivateRoute(info, { action, id, settings }, key);
      const [url, body] = mock.mock.calls[mock.mock.calls.length - 1];
      expect(url).toBe('/config/private-routes');
      expect(JSON.stringify(body)).not.toContain(key);
      const data = Uint8Array.from(atob((body as { key_box: string }).key_box), (v) =>
        v.charCodeAt(0)
      );
      const plain = nacl.box.open(
        data.slice(56),
        data.slice(32, 56),
        data.slice(0, 32),
        keys.secretKey
      );
      expect(plain).not.toBeNull();
      expect(new TextDecoder().decode(plain!)).toBe(
        [info.revision, action, id, settings.base_url, key].join('\n')
      );
    }
    await savePrivateRoute(info, { action: 'delete', id: 'test' });
    expect(mock).toHaveBeenLastCalledWith('/config/private-routes', {
      revision: 'version',
      action: 'delete',
      id: 'test',
    });
  });

  it('only uses a legacy backend for read-only display and never retries permission errors', async () => {
    const mock = vi.mocked(apiClient.get);
    mock.mockRejectedValueOnce({ status: 403 });
    await expect(loadPrivateRoutes()).rejects.toMatchObject({ status: 403 });
    expect(mock).toHaveBeenCalledTimes(1);
    mock.mockRejectedValueOnce({ status: 404 }).mockResolvedValueOnce({
      configured: true,
      settings: routeSettings(),
      base_url: 'https://host.example',
    });
    const legacy = await loadPrivateRoutes();
    expect(legacy.legacyOnly).toBe(true);
    await expect(savePrivateRoute(legacy, { action: 'delete', id: 'legacy' })).rejects.toThrow(
      'Read-only'
    );
  });
});

it('chooses native only for an advertised primary and seals a disposable text probe', async () => {
  const keys = nacl.box.keyPair();
  const target = { base_url: 'https://api.example.org/v1', upstream_model: 'ds' };
  const info = {
    configured: true,
    routes: [],
    revision: 'rev',
    key_public: btoa(String.fromCharCode(...keys.publicKey)),
    native_targets: [target],
    text_probe: true,
  };
  const fields = { ...routeSettings(), ...target, image_mode: 'auto' as const };
  expect(usesNative(info, fields)).toBe(true);
  expect(usesNative(info, { ...fields, use_backup: true })).toBe(false);
  expect(usesNative(info, { ...fields, base_url: 'https://other.example' })).toBe(false);
  expect(usesNative(info, { ...fields, image_mode: 'separate' })).toBe(false);
  const api = vi.mocked(apiClient.patch);
  api.mockResolvedValueOnce({ ok: true, elapsed_ms: 210 });
  expect(await testText(info, 'legacy', fields, 'mock-credential')).toBe(210);
  const body = api.mock.calls[api.mock.calls.length - 1]?.[1] as { key_box: string };
  expect(body).toEqual({
    revision: 'rev',
    id: 'legacy',
    action: 'test_text',
    settings: target,
    key_box: expect.any(String),
  });
  expect(JSON.stringify(body)).not.toContain('mock-credential');
  const pack = Uint8Array.from(atob(body.key_box), (v) => v.charCodeAt(0));
  const opened = nacl.box.open(
    pack.slice(56),
    pack.slice(32, 56),
    pack.slice(0, 32),
    keys.secretKey
  );
  expect(new TextDecoder().decode(opened!)).toBe(
    ['rev', 'test_text', 'legacy', target.base_url, 'mock-credential'].join('\n')
  );
  expect(textTestError({ status: 409 })).toBe('stale');
  expect(textTestError({ data: { error: 'sensitive' } })).toBe('text_failed');
});

it('does not submit unsaved custom vision fields when the editor hides them', () => {
  const draft = {
    ...routeSettings(),
    vision_model: 'temporary',
    vision_source: 'custom-openai',
    vision_base_url: 'https://example.org/v1',
  };
  expect({ ...draft, ...retainedVision() }).toMatchObject({
    vision_model: 'off',
    vision_source: 'codex',
    vision_base_url: '',
  });
  const saved = {
    ...routeSettings(),
    vision_model: 'old',
    vision_source: 'channel:lab',
    vision_direct: true,
  };
  expect({ ...draft, ...retainedVision(saved) }).toMatchObject({
    vision_model: 'old',
    vision_source: 'channel:lab',
    vision_base_url: '',
    vision_direct: true,
  });
});
