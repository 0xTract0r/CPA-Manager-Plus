import { act } from 'react';
import { create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthFileItem, CodexQuotaState } from '@/types';
import { AuthFileQuotaSection } from './AuthFileQuotaSection';

const { mocks } = vi.hoisted(() => {
  const quotaStoreState: Record<string, unknown> = {
    codexQuota: {},
    claudeQuota: {},
  };

  quotaStoreState.setCodexQuota = vi.fn((updater: unknown) => {
    const current = quotaStoreState.codexQuota as Record<string, unknown>;
    quotaStoreState.codexQuota =
      typeof updater === 'function' ? (updater as (prev: typeof current) => typeof current)(current) : updater;
  });

  quotaStoreState.setClaudeQuota = vi.fn((updater: unknown) => {
    const current = quotaStoreState.claudeQuota as Record<string, unknown>;
    quotaStoreState.claudeQuota =
      typeof updater === 'function' ? (updater as (prev: typeof current) => typeof current)(current) : updater;
  });
  return {
    mocks: {
      fetchCodexQuota: vi.fn(),
      refreshCoreQuota: vi.fn(),
      quotaStoreState,
      showNotification: vi.fn(),
    },
  };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key}:${JSON.stringify(options)}` : key,
  }),
}));

vi.mock('@/utils/quota', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/quota')>();
  return {
    ...actual,
    fetchCodexQuota: mocks.fetchCodexQuota,
  };
});

vi.mock('@/stores', () => ({
  useNotificationStore: (selector: (state: unknown) => unknown) =>
    selector({
      showNotification: mocks.showNotification,
    }),
  useQuotaStore: (selector: (state: unknown) => unknown) => selector(mocks.quotaStoreState),
}));

vi.mock('@/services/api/quotaSnapshots', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api/quotaSnapshots')>();
  return {
    ...actual,
    quotaSnapshotsApi: { ...actual.quotaSnapshotsApi, refresh: mocks.refreshCoreQuota },
  };
});

const file: AuthFileItem = {
  name: 'shared-codex.json',
  type: 'codex',
  authIndex: 1,
};

const matchingQuota: CodexQuotaState = {
  status: 'success',
  windows: [],
  planType: 'pro',
  subscriptionActiveUntil: null,
  rateLimitResetCreditsAvailableCount: 2,
  authFileKey: 'shared-codex.json::1',
  authFileName: 'shared-codex.json',
  authIndex: '1',
};

const mismatchedQuota: CodexQuotaState = {
  ...matchingQuota,
  authFileKey: 'shared-codex.json::0',
  authIndex: '0',
};

const legacyQuotaWithoutIdentity: CodexQuotaState = {
  status: 'success',
  windows: [],
  planType: 'pro',
  subscriptionActiveUntil: null,
  rateLimitResetCreditsAvailableCount: 2,
};

const getText = (node: ReactTestInstance): string =>
  node.children
    .map((child) => {
      if (typeof child === 'string' || typeof child === 'number') return String(child);
      return getText(child);
    })
    .join('');

const findButtonByText = (renderer: ReactTestRenderer, text: string) => {
  const button = renderer.root.findAllByType('button').find((node) => getText(node).includes(text));
  if (!button) throw new Error(`Button not found: ${text}`);
  return button;
};

const renderSection = (quotaOverride?: CodexQuotaState | null) => {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(
      <AuthFileQuotaSection
        file={file}
        quotaType="codex"
        disableControls={false}
        quotaOverride={quotaOverride}
      />
    );
  });
  return renderer;
};

describe('AuthFileQuotaSection Codex quota scoping', () => {
  beforeEach(() => {
    mocks.fetchCodexQuota.mockReset();
    mocks.showNotification.mockReset();
    mocks.quotaStoreState.codexQuota = {};
    (mocks.quotaStoreState.setCodexQuota as ReturnType<typeof vi.fn>).mockClear();
  });

  it('does not fall back to stored Codex quota when override explicitly clears display quota', () => {
    mocks.quotaStoreState.codexQuota = {
      [file.name]: matchingQuota,
    };

    const renderer = renderSection(null);
    const text = getText(renderer.root);

    expect(text).toContain('codex_quota.idle');
    expect(text).not.toContain('codex_quota.plan_pro');
  });

  it('reads matching stored Codex quota by auth file identity key', () => {
    mocks.quotaStoreState.codexQuota = {
      [matchingQuota.authFileKey as string]: matchingQuota,
    };

    const renderer = renderSection();
    const text = getText(renderer.root);

    expect(text).toContain('codex_quota.plan_pro');
    expect(text).not.toContain('codex_quota.idle');
  });

  it('ignores stored Codex quota from another same-name auth file', () => {
    mocks.quotaStoreState.codexQuota = {
      [mismatchedQuota.authFileKey as string]: mismatchedQuota,
    };

    const renderer = renderSection();
    const text = getText(renderer.root);

    expect(text).toContain('codex_quota.idle');
    expect(text).not.toContain('codex_quota.plan_pro');
  });

  it('ignores legacy Codex quota without identity for auth-indexed files', () => {
    mocks.quotaStoreState.codexQuota = {
      [file.name]: legacyQuotaWithoutIdentity,
    };

    const renderer = renderSection();
    const text = getText(renderer.root);

    expect(text).toContain('codex_quota.idle');
    expect(text).not.toContain('codex_quota.plan_pro');
  });

  it('keeps previous Codex quota data when inline refresh fails', async () => {
    mocks.fetchCodexQuota.mockRejectedValue(new Error('refresh failed'));
    mocks.quotaStoreState.codexQuota = {
      [matchingQuota.authFileKey as string]: {
        ...matchingQuota,
        windows: [
          {
            id: 'spark-five-hour-0',
            label: 'Spark 5-hour limit',
            usedPercent: 30,
            resetLabel: '07/01 01:00',
            limitWindowSeconds: 18_000,
          },
        ],
      },
    };
    const renderer = renderSection(null);

    await act(async () => {
      findButtonByText(renderer, 'codex_quota.idle').props.onClick();
      await Promise.resolve();
    });

    expect(mocks.quotaStoreState.codexQuota).toMatchObject({
      [matchingQuota.authFileKey as string]: {
        status: 'error',
        error: 'refresh failed',
        windows: [
          {
            id: 'spark-five-hour-0',
            usedPercent: 30,
            limitWindowSeconds: 18_000,
          },
        ],
        rateLimitResetCreditsAvailableCount: 2,
      },
    });
    expect(
      (mocks.quotaStoreState.codexQuota as Record<string, CodexQuotaState>)[
        matchingQuota.authFileKey as string
      ].failedAtMs
    ).toEqual(expect.any(Number));
  });
});

describe('AuthFileQuotaSection Claude snapshot refresh availability', () => {
  const file: AuthFileItem = {
    name: 'ordinary-claude.json',
    type: 'claude',
    auth_index: 'fixture-slot',
    auth_id: 'fixture-id',
  };
  const lastRefreshedAt = '2026-09-09T04:00:00Z';
  const storedSnapshot = {
    auth_id: 'fixture-id', auth_index: 'fixture-slot', name: file.name, provider: 'claude',
    status: 'ok', last_refreshed_at: lastRefreshedAt,
    snapshot: { usage: { five_hour: { utilization: 27, resets_at: '2026-09-09T08:00:00Z' } } },
  };

  beforeEach(() => {
    mocks.refreshCoreQuota.mockReset();
    mocks.showNotification.mockReset();
    mocks.quotaStoreState.claudeQuota = {};
  });

  const element = () => (
    <AuthFileQuotaSection file={file} quotaType="claude" disableControls={false} quotaOverride={null} />
  );

  it.each([501, 403])('keeps the previous time and displays a reason after HTTP %s', async (status) => {
    mocks.refreshCoreQuota.mockRejectedValueOnce(Object.assign(new Error('provider action unavailable'), {
      status,
      data: { supported: status === 501 ? false : undefined, entries: [storedSnapshot] },
    }));
    let renderer!: ReactTestRenderer;
    act(() => { renderer = create(element()); });
    await act(async () => {
      findButtonByText(renderer, 'claude_quota.idle').props.onClick();
      await Promise.resolve();
    });
    expect(mocks.refreshCoreQuota).toHaveBeenCalledExactlyOnceWith({
      auth_id: 'fixture-id', name: file.name, provider: 'claude',
    });
    expect(Object.values(mocks.quotaStoreState.claudeQuota as Record<string, unknown>)).toEqual([
      expect.objectContaining({ status: 'success', source: 'core_snapshot', lastRefreshedAt,
        windows: [expect.objectContaining({ usedPercent: 27 })] }),
    ]);
    expect(mocks.showNotification).toHaveBeenCalledExactlyOnceWith('auth_files.quota_refresh_unavailable', 'warning');
    expect(getText(renderer.root.findByProps({ role: 'status' }))).toContain('auth_files.quota_refresh_unavailable');
    expect(getText(renderer.root)).toContain('quota_management.snapshot_refreshed_at');
    expect(renderer.root.findAllByType('button').some((button) => getText(button).includes('claude_quota.idle'))).toBe(false);
  });

  it('retains the shown snapshot when a later server rejects without returning one', async () => {
    const shown = {
      status: 'success', source: 'core_snapshot', lastRefreshedAt,
      windows: [{ id: 'five-hour', label: 'claude_quota.five_hour', usedPercent: 12, resetLabel: '-' }],
    };
    mocks.quotaStoreState.claudeQuota = {
      'ordinary-claude.json::fixture-slot': {
        ...shown, authFileKey: 'ordinary-claude.json::fixture-slot',
      },
    };
    mocks.refreshCoreQuota.mockRejectedValueOnce(Object.assign(new Error('not authorized'), { status: 403 }));
    let renderer!: ReactTestRenderer;
    act(() => { renderer = create(element()); });
    await act(async () => {
      findButtonByText(renderer, 'claude_quota.idle').props.onClick();
      await Promise.resolve();
    });
    expect(Object.values(mocks.quotaStoreState.claudeQuota as Record<string, unknown>)).toEqual([
      expect.objectContaining(shown),
    ]);
    expect(getText(renderer.root)).toContain('quota_management.snapshot_refreshed_at');
    expect(mocks.showNotification).toHaveBeenCalledExactlyOnceWith('auth_files.quota_refresh_unavailable', 'warning');
  });

  it('preserves a supported readback timestamp instead of stamping it as a live query', async () => {
    mocks.refreshCoreQuota.mockResolvedValueOnce({ supported: true, entries: [storedSnapshot] });
    let renderer!: ReactTestRenderer;
    act(() => { renderer = create(element()); });
    await act(async () => {
      findButtonByText(renderer, 'claude_quota.idle').props.onClick();
      await Promise.resolve();
    });
    expect(Object.values(mocks.quotaStoreState.claudeQuota as Record<string, unknown>)).toEqual([
      expect.objectContaining({ status: 'success', source: 'core_snapshot', lastRefreshedAt }),
    ]);
    expect(mocks.showNotification).toHaveBeenCalledWith(expect.stringContaining('auth_files.quota_refresh_success'), 'success');
  });
});
