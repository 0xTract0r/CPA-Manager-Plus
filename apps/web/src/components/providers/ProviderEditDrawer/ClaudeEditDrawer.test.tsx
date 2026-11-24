import type { ReactElement, ReactNode } from 'react';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderKeyConfig } from '@/types';

const mocks = vi.hoisted(() => ({
  t: (key: string) => key,
  config: { claudeApiKeys: [] as ProviderKeyConfig[] },
  fetchConfig: vi.fn(),
  updateConfigValue: vi.fn(),
  clearCache: vi.fn(),
  showNotification: vi.fn(),
  onSaved: vi.fn(),
  onClose: vi.fn(),
  updateClaudeConfig: vi.fn(),
  createClaudeConfig: vi.fn(),
  readBack: vi.fn(),
  apiCallRequest: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mocks.t }),
}));

vi.mock('@/components/ui/Drawer', () => ({
  Drawer: ({
    children,
    footer,
    title,
  }: {
    children?: ReactNode;
    footer?: ReactNode;
    title?: ReactNode;
  }) => (
    <div>
      <div data-drawer-title>{title}</div>
      {children}
      <div data-drawer-footer>{footer}</div>
    </div>
  ),
}));

vi.mock('@/components/ui/Modal', () => ({
  Modal: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

vi.mock('@/stores', () => ({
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
}));

vi.mock('@/services/api', async () => {
  return {
    providersApi: {
      updateClaudeConfig: mocks.updateClaudeConfig,
      createClaudeConfig: mocks.createClaudeConfig,
    },
    readBackClaudeConfigAfterSave: mocks.readBack,
    modelsApi: {
      getModels: vi.fn().mockResolvedValue([]),
      buildClaudeModelsEndpoint: vi.fn(() => ''),
    },
    apiCallApi: {
      request: mocks.apiCallRequest,
    },
    getApiCallErrorMessage: () => '',
  };
});

import { ClaudeEditDrawer } from './ClaudeEditDrawer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};

const renderDrawer = async () => {
  let renderer: ReactTestRenderer | undefined;
  await act(async () => {
    renderer = create(
      createElement(ClaudeEditDrawer, {
        open: true,
        editIndex: 0,
        disabled: false,
        onClose: mocks.onClose,
        onSaved: mocks.onSaved,
      }) as ReactElement
    );
  });
  await flush();
  return renderer!;
};

const save = async (renderer: ReactTestRenderer) => {
  const saveButton = renderer.root.find(
    (node) => node.props?.onClick && node.props?.children === 'common.save'
  );
  await act(async () => {
    await saveButton.props.onClick();
  });
};

const notifications = (type: string) =>
  mocks.showNotification.mock.calls.filter((call) => call[1] === type);

describe('ClaudeEditDrawer ordinary provider editing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.config = {
      claudeApiKeys: [{ apiKey: 'key', baseUrl: 'https://api.anthropic.com' }],
    };
    mocks.fetchConfig.mockResolvedValue(mocks.config.claudeApiKeys);
    mocks.updateClaudeConfig.mockResolvedValue(undefined);
  });

  it('passes the current provider proxy to the Claude connectivity probe', async () => {
    mocks.config = {
      claudeApiKeys: [
        {
          apiKey: 'key',
          baseUrl: 'https://gateway.example.com',
          proxyUrl: 'socks5://provider-proxy.example:1080',
          models: [{ name: 'claude-test', alias: 'claude-test' }],
        },
      ],
    };
    mocks.fetchConfig.mockResolvedValue(mocks.config.claudeApiKeys);
    mocks.apiCallRequest.mockResolvedValue({
      statusCode: 200,
      hasStatusCode: true,
      header: {},
      bodyText: '{}',
      body: {},
    });

    const renderer = await renderDrawer();
    const testButton = renderer.root.find(
      (node) =>
        node.props?.onClick && node.props?.children === 'ai_providers.claude_test_action'
    );

    await act(async () => {
      await testButton.props.onClick();
    });
    await flush();

    expect(mocks.apiCallRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        authIndex: undefined,
        proxyUrl: 'socks5://provider-proxy.example:1080',
        url: 'https://gateway.example.com/v1/messages',
        header: expect.objectContaining({ Authorization: 'Bearer key' }),
      }),
      { timeout: 30_000 }
    );
  });

  it('offers no identity simulation control and commits a normal edit', async () => {
    mocks.config.claudeApiKeys[0].fingerprintProfile = 'claude-code-cli';
    mocks.readBack.mockResolvedValue({ claudeApiKeys: mocks.config.claudeApiKeys });
    const renderer = await renderDrawer();
    expect(renderer.root.findAll(
      (node) => node.props.ariaLabel === 'ai_providers.claude_request_fingerprint_label'
    )).toHaveLength(0);
    await save(renderer);
    const [, payload] = mocks.updateClaudeConfig.mock.calls[0];
    expect(payload).not.toHaveProperty('fingerprintProfile');
    expect(notifications('success')).toHaveLength(1);
    expect(mocks.onSaved).toHaveBeenCalledOnce();
    expect(mocks.onClose).toHaveBeenCalledOnce();
  });
});
