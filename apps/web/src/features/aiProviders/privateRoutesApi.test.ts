import nacl from 'tweetnacl';
import { describe, expect, it, vi } from 'vitest';
import { apiClient } from '@/services/api/client';
import {
  isPublicBase,
  loadPrivateRoutes,
  routeSettings,
  savePrivateRoute,
  visionChoices,
} from './privateRoutesApi';

vi.mock('@/services/api/client', () => ({ apiClient: { get: vi.fn(), patch: vi.fn() } }));

describe('private routes', () => {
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
