import type { ReactElement } from 'react';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderKeyConfig } from '@/types';

const mocks = vi.hoisted(() => ({
  t: (key: string) => key,
  params: { index: '0' } as Record<string, string | undefined>,
  config: { claudeApiKeys: [] as ProviderKeyConfig[] },
  fetchConfig: vi.fn(),
  updateConfigValue: vi.fn(),
  clearCache: vi.fn(),
  showNotification: vi.fn(),
  allowNextNavigation: vi.fn(),
  navigate: vi.fn(),
  updateClaudeConfig: vi.fn(),
  createClaudeConfig: vi.fn(),
  readBack: vi.fn(),
  outletContext: { current: null as Record<string, unknown> | null },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mocks.t }),
}));

vi.mock('react-router-dom', () => ({
  Outlet: (props: { context?: unknown }) => {
    mocks.outletContext.current = (props.context ?? null) as Record<string, unknown> | null;
    return null;
  },
  useNavigate: () => mocks.navigate,
  useLocation: () => ({ state: null }),
  useParams: () => mocks.params,
}));

vi.mock('@/hooks/useUnsavedChangesGuard', () => ({
  useUnsavedChangesGuard: () => ({ allowNextNavigation: mocks.allowNextNavigation }),
}));

vi.mock('@/stores', async () => {
  const draftStore = await import('@/stores/useClaudeEditDraftStore');
  return {
    useAuthStore: (selector: (state: { connectionStatus: string }) => unknown) =>
      selector({ connectionStatus: 'connected' }),
    useConfigStore: (selector: (state: Record<string, unknown>) => unknown) =>
      selector({
        config: mocks.config,
        fetchConfig: mocks.fetchConfig,
        updateConfigValue: mocks.updateConfigValue,
        clearCache: mocks.clearCache,
        isCacheValid: () => true,
      }),
    useNotificationStore: () => ({ showNotification: mocks.showNotification }),
    useClaudeEditDraftStore: draftStore.useClaudeEditDraftStore,
  };
});

vi.mock('@/services/api', async () => {
  return {
    providersApi: {
      updateClaudeConfig: mocks.updateClaudeConfig,
      createClaudeConfig: mocks.createClaudeConfig,
    },
    readBackClaudeConfigAfterSave: mocks.readBack,
  };
});

import { AiProvidersClaudeEditLayout } from './AiProvidersClaudeEditLayout';
import { useClaudeEditDraftStore } from '@/stores/useClaudeEditDraftStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type EditorContext = {
  form: { fingerprintProfile?: string; apiKey?: string; baseUrl?: string };
  setForm: (action: (prev: Record<string, unknown>) => Record<string, unknown>) => void;
  handleSave: () => Promise<void>;
};

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};

const renderEditor = async () => {
  let renderer: ReactTestRenderer | undefined;
  await act(async () => {
    renderer = create(createElement(AiProvidersClaudeEditLayout) as ReactElement);
  });
  await flush();
  return renderer!;
};

const patchForm = async (patch: Record<string, unknown>) => {
  const context = mocks.outletContext.current as EditorContext | null;
  if (!context) throw new Error('editor context was not captured');
  await act(async () => {
    context.setForm((prev) => ({ ...prev, ...patch }));
  });
};

const save = async () => {
  const context = mocks.outletContext.current as EditorContext | null;
  if (!context) throw new Error('editor context was not captured');
  await act(async () => {
    await context.handleSave();
  });
};

const notifications = (type: string) =>
  mocks.showNotification.mock.calls.filter((call) => call[1] === type);

describe('AiProvidersClaudeEditLayout ordinary provider editing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useClaudeEditDraftStore.setState({ drafts: {}, refCounts: {} });
    mocks.params = { index: '0' };
    // /config fixture: persisted facts only — no runtime auth-index.
    mocks.config = {
      claudeApiKeys: [{ apiKey: 'key', baseUrl: 'https://api.anthropic.com', priority: 1 }],
    };
    mocks.fetchConfig.mockResolvedValue(mocks.config.claudeApiKeys);
    mocks.updateClaudeConfig.mockResolvedValue(undefined);
    mocks.createClaudeConfig.mockResolvedValue(undefined);
  });

  it('commits a regular edit and ignores identity settings in a restored form', async () => {
    mocks.readBack.mockResolvedValue({ claudeApiKeys: mocks.config.claudeApiKeys });
    await renderEditor();
    await patchForm({ apiKey: 'new-key', fingerprintProfile: 'claude-code-cli' });
    await save();
    expect(mocks.updateClaudeConfig).toHaveBeenCalledOnce();
    const [, payload] = mocks.updateClaudeConfig.mock.calls[0];
    expect(payload.apiKey).toBe('new-key');
    expect(payload).not.toHaveProperty('fingerprintProfile');
    expect(notifications('success')).toHaveLength(1);
    expect(mocks.allowNextNavigation).toHaveBeenCalledOnce();
  });

  it('reports a committed save when configuration read-back fails', async () => {
    mocks.readBack.mockRejectedValue(new Error('read-back unavailable'));
    await renderEditor();
    await patchForm({ baseUrl: 'https://fixture.example.invalid' });
    await save();
    expect(mocks.updateClaudeConfig).toHaveBeenCalledOnce();
    expect(notifications('warning')).toHaveLength(0);
    expect(notifications('success')).toHaveLength(1);
  });
});
