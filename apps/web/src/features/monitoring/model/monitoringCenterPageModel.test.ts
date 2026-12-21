import type { TFunction } from 'i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchAntigravityQuota,
  fetchClaudeQuota,
  fetchCodexQuota,
  fetchKimiQuota,
  fetchXaiQuota,
} from '@/utils/quota';
import en from '@/i18n/locales/en.json';
import zhCN from '@/i18n/locales/zh-CN.json';
import zhTW from '@/i18n/locales/zh-TW.json';
import type { MonitoringAccountQuotaTarget } from '@/features/monitoring/accountOverviewQuotaTargets';
import type {
  MonitoringAccountRow,
  MonitoringApiKeyRow,
  MonitoringSummary,
} from '@/features/monitoring/hooks/useMonitoringData';
import {
  buildAccountOptions,
  buildApiKeyOptionsFromRows,
  buildChannelOptionsFromValues,
  buildAccountQuotaRefreshFailureEntry,
  buildMonitoringInitialStateFromQuery,
  buildModelOptionsFromValues,
  buildProviderOptionsFromValues,
  buildTokenSummary,
  computeCacheHitRate,
  formatMonitoringCustomRangeCompactLabel,
  formatMonitoringSummaryScopeText,
  mergeObservedAccountQuotaEntry,
  mergeObservedAccountQuotaState,
  requestAccountQuota,
} from './monitoringCenterPageModel';
import { getDefaultMonitoringCenterUiState } from '@/features/monitoring/monitoringCenterUiState';

vi.mock('@/utils/quota', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/quota')>();
  return {
    ...actual,
    fetchAntigravityQuota: vi.fn(),
    fetchClaudeQuota: vi.fn(),
    fetchCodexQuota: vi.fn(),
    fetchKimiQuota: vi.fn(),
    fetchXaiQuota: vi.fn(),
  };
});

const t = ((key: string, options?: Record<string, unknown>) => {
  const copy: Record<string, string> = {
    'antigravity_quota.title': 'Antigravity Quota',
    'claude_quota.title': 'Claude Quota',
    'claude_quota.plan_label': 'Plan',
    'claude_quota.plan_pro': 'Pro',
    'claude_quota.extra_usage_label': 'Extra Usage',
    'claude_quota.empty_windows': 'No Claude quota data',
    'claude_quota.five_hour': '5-hour limit',
    'codex_quota.title': 'Codex Quota',
    'codex_quota.empty_windows': 'No Codex quota data',
    'codex_quota.plan_label': 'Plan',
    'codex_quota.plan_free': 'Free',
    'codex_quota.monthly_window': 'Monthly limit',
    'codex_quota.window_usage_duration': '{{used}} / {{total}} used',
    'kimi_quota.title': 'Kimi Quota',
    'kimi_quota.empty_data': 'No Kimi quota data',
    'xai_quota.title': 'xAI Quota',
    'xai_quota.empty_data': 'No xAI quota data',
    'xai_quota.monthly_limit': 'Monthly billing limit',
    'xai_quota.monthly_credits': 'Monthly credits',
    'xai_quota.weekly_limit': 'Weekly limit',
    'xai_quota.used_percent': 'Used {{percent}}',
    'xai_quota.product_usage': '{{product}} usage',
    'xai_quota.pay_as_you_go_label': 'Pay-as-you-go',
    'xai_quota.on_demand_cap': 'On-demand cap',
    'xai_quota.usage_amount': '{{remaining}} / {{limit}} remaining',
  };
  let value = copy[key] ?? key;
  Object.entries(options ?? {}).forEach(([name, replacement]) => {
    value = value.replace(`{{${name}}}`, String(replacement));
  });
  return value;
}) as TFunction;

const createTarget = (
  overrides: Partial<MonitoringAccountQuotaTarget>
): MonitoringAccountQuotaTarget => ({
  key: overrides.key ?? 'claude::1::auth.json',
  provider: overrides.provider ?? 'claude',
  authIndex: overrides.authIndex ?? '1',
  authLabel: overrides.authLabel ?? 'Auth',
  fileName: overrides.fileName ?? 'auth.json',
  file: overrides.file ?? {
    name: overrides.fileName ?? 'auth.json',
    type: overrides.provider ?? 'claude',
    authIndex: overrides.authIndex ?? '1',
  },
  accountId: overrides.accountId ?? null,
  planType: overrides.planType ?? null,
});

const createAccountRow = (
  account: string,
  overrides: Partial<MonitoringAccountRow> = {}
): MonitoringAccountRow => ({
  id: account,
  account,
  displayAccount: account,
  accountMasked: account,
  authLabels: [],
  authIndices: [],
  channels: [],
  totalCalls: 1,
  successCalls: 1,
  failureCalls: 0,
  successRate: 1,
  inputTokens: 1,
  outputTokens: 1,
  cachedTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  totalTokens: 2,
  totalCost: 0,
  averageLatencyMs: null,
  lastSeenAt: 1,
  recentPattern: [],
  models: [],
  ...overrides,
});

const createApiKeyRow = (apiKeyHash: string, label: string): MonitoringApiKeyRow => ({
  id: apiKeyHash,
  apiKeyHash,
  apiKeyLabel: label,
  apiKeyMasked: label,
  isUnknown: false,
  authLabels: [],
  sourceLabels: [],
  channels: [],
  totalCalls: 1,
  successCalls: 1,
  failureCalls: 0,
  successRate: 1,
  inputTokens: 1,
  outputTokens: 1,
  cachedTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  totalTokens: 2,
  totalCost: 0,
  averageLatencyMs: null,
  lastSeenAt: 1,
  models: [],
});

describe('monitoringCenterPageModel filter options', () => {
  it('keeps Chinese compact all-filter labels contextual', () => {
    const keys = [
      'filter_all_accounts_short',
      'filter_all_providers_short',
      'filter_all_models_short',
      'filter_all_channels_short',
      'filter_all_api_keys_short',
      'filter_all_statuses_short',
    ] as const;

    expect(keys.map((key) => zhCN.monitoring[key])).toEqual([
      '全部账号',
      '全部提供方',
      '全部模型',
      '全部渠道',
      '全部调用方密钥',
      '全部状态',
    ]);
    expect(keys.map((key) => zhTW.monitoring[key])).toEqual([
      '全部帳號',
      '全部提供方',
      '全部模型',
      '全部渠道',
      '全部呼叫方密鑰',
      '全部狀態',
    ]);
    expect(new Set(keys.map((key) => zhCN.monitoring[key])).size).toBe(keys.length);
    expect(new Set(keys.map((key) => zhTW.monitoring[key])).size).toBe(keys.length);
  });

  it('maps usage analytics drilldown query into initial realtime filters', () => {
    const initialState = {
      ...getDefaultMonitoringCenterUiState(),
      searchInput: 'retained search',
    };
    const state = buildMonitoringInitialStateFromQuery(
      '?from_ms=1780000000000&to_ms=1780003600000&model=gpt-4o&api_key_hash=abcdef1234&status=failed&provider=OpenAI&auth_file=codex-auth.json&project_id=project-1&request_type=codex&search=req-42&min_latency_ms=10000&cache_status=hit',
      initialState
    );

    expect(state).toMatchObject({
      activeDataTab: 'realtime',
      timeRange: 'custom',
      selectedModel: 'gpt-4o',
      selectedApiKeyHash: 'abcdef1234',
      selectedStatus: 'failed',
      selectedProvider: 'OpenAI',
      searchInput: 'req-42',
    });
    expect(state.customStartInput).toBeTruthy();
    expect(state.customEndInput).toBeTruthy();
  });

  it('keeps alternate candidates when a dynamic filter already has a selected value', () => {
    expect(
      buildProviderOptionsFromValues(['codex', 'gemini'], 'codex', t).map((item) => item.value)
    ).toEqual(['all', 'codex', 'gemini']);
    expect(
      buildAccountOptions(
        [createAccountRow('alice@example.com'), createAccountRow('bob@example.com')],
        'alice@example.com',
        t
      ).map((item) => item.value)
    ).toEqual(['all', 'alice@example.com', 'bob@example.com']);
    expect(
      buildModelOptionsFromValues(['gpt-a', 'gpt-b'], 'gpt-a', t).map((item) => item.value)
    ).toEqual(['all', 'gpt-a', 'gpt-b']);
    expect(
      buildChannelOptionsFromValues(['Primary', 'Backup'], 'Primary', t).map((item) => item.value)
    ).toEqual(['all', 'Backup', 'Primary']);
    expect(
      buildApiKeyOptionsFromRows(
        [createApiKeyRow('key-a', 'Key A'), createApiKeyRow('key-b', 'Key B')],
        'key-a',
        t
      ).map((item) => item.value)
    ).toEqual(['all', 'key-a', 'key-b']);
  });

  it.each(['alice@example.com', 'codex:alice@example.com', 'private-alias'])(
    'keeps a missing selection functional without displaying its value: %s',
    (value) => {
      expect(buildAccountOptions([], value, t, 'masked')[1]).toEqual({ value, label: '••••' });
      expect(buildAccountOptions([], value, t, 'full')[1]).toEqual({ value, label: value });
    }
  );

  it('uses account row filter values for account options', () => {
    expect(
      buildAccountOptions(
        [
          createAccountRow('OpenAI Compatible', {
            filterValue: 'auth:openai-auth',
          }),
        ],
        'auth:openai-auth',
        t
      ).map((item) => item.value)
    ).toEqual(['all', 'auth:openai-auth']);
  });
});

describe('formatMonitoringSummaryScopeText', () => {
  const buildLocaleT = (locale: Record<string, string>) =>
    ((key: string, options?: Record<string, unknown>) => {
      const rawKey = key.startsWith('monitoring.') ? key.slice('monitoring.'.length) : key;
      let value = locale[rawKey] ?? key;
      Object.entries(options ?? {}).forEach(([name, replacement]) => {
        value = value.replace(`{{${name}}}`, String(replacement));
      });
      return value;
    }) as TFunction;

  it('states the currently selected time window unambiguously so "today" is never mistaken for a longer range', () => {
    expect(formatMonitoringSummaryScopeText('today', buildLocaleT(en.monitoring))).toBe(
      'Current stats window: Today'
    );
    expect(formatMonitoringSummaryScopeText('7d', buildLocaleT(en.monitoring))).toBe(
      'Current stats window: Last 7 Days'
    );
    expect(formatMonitoringSummaryScopeText('today', buildLocaleT(zhCN.monitoring))).toBe(
      '当前统计范围：今天'
    );
    expect(formatMonitoringSummaryScopeText('7d', buildLocaleT(zhCN.monitoring))).toBe(
      '当前统计范围：最近 7 天'
    );
    expect(formatMonitoringSummaryScopeText('today', buildLocaleT(zhTW.monitoring))).toBe(
      '目前統計範圍：今天'
    );
  });

  it('reflects every supported time range option', () => {
    const localeT = buildLocaleT(zhCN.monitoring);
    expect(formatMonitoringSummaryScopeText('14d', localeT)).toBe('当前统计范围：最近 14 天');
    expect(formatMonitoringSummaryScopeText('30d', localeT)).toBe('当前统计范围：最近 30 天');
    expect(formatMonitoringSummaryScopeText('all', localeT)).toBe('当前统计范围：全部');
    // 没有描述符(如旧持久化状态只存了 timeRange='custom')时回退到笼统"自定义"文案，
    // 保持向后兼容。
    expect(formatMonitoringSummaryScopeText('custom', localeT)).toBe('当前统计范围：自定义');
  });

  it('covers the new relative and calendar-day presets added by the time-range redesign', () => {
    const localeT = buildLocaleT(zhCN.monitoring);
    expect(formatMonitoringSummaryScopeText('1h', localeT)).toBe('当前统计范围：最近 1 小时');
    expect(formatMonitoringSummaryScopeText('3h', localeT)).toBe('当前统计范围：最近 3 小时');
    expect(formatMonitoringSummaryScopeText('24h', localeT)).toBe('当前统计范围：最近 24 小时');
    expect(formatMonitoringSummaryScopeText('yesterday', localeT)).toBe('当前统计范围：昨天');
  });

  it('shows the actual selected custom range instead of the generic "custom" label once a descriptor is recorded', () => {
    const localeT = buildLocaleT(zhCN.monitoring);
    expect(
      formatMonitoringSummaryScopeText('custom', localeT, { mode: 'days', days: 20 }, 'zh-CN')
    ).toBe('当前统计范围：最近 20 天');
    expect(
      formatMonitoringSummaryScopeText('custom', localeT, { mode: 'hours', hours: 20 }, 'zh-CN')
    ).toBe('当前统计范围：最近 20 小时');

    // 用固定 UTC 瞬间：映射到全局展示时区（默认 Asia/Shanghai, UTC+8）恰为
    // 07-01 00:00 / 07-14 12:00，使断言与运行机器本地时区无关。
    const startMs = Date.UTC(2026, 5, 30, 16, 0, 0);
    const endMs = Date.UTC(2026, 6, 14, 4, 0, 0);
    expect(
      formatMonitoringSummaryScopeText(
        'custom',
        localeT,
        { mode: 'range', startMs, endMs },
        'zh-CN'
      )
    ).toBe('当前统计范围：7/1 00:00 - 7/14 12:00');
  });

  it('formats a compact custom-range label for the segmented control tab, distinct from the full caption', () => {
    const localeT = buildLocaleT(zhCN.monitoring);
    expect(formatMonitoringCustomRangeCompactLabel(null, 'zh-CN', localeT)).toBe('自定义');
    expect(
      formatMonitoringCustomRangeCompactLabel({ mode: 'days', days: 20 }, 'zh-CN', localeT)
    ).toBe('最近20天');
    expect(
      formatMonitoringCustomRangeCompactLabel({ mode: 'hours', hours: 20 }, 'zh-CN', localeT)
    ).toBe('最近20小时');

    // 用固定 UTC 瞬间：映射到全局展示时区（默认 Asia/Shanghai, UTC+8）恰为
    // 07-01 00:00 / 07-14 12:00，使断言与运行机器本地时区无关。
    const startMs = Date.UTC(2026, 5, 30, 16, 0, 0);
    const endMs = Date.UTC(2026, 6, 14, 4, 0, 0);
    expect(
      formatMonitoringCustomRangeCompactLabel({ mode: 'range', startMs, endMs }, 'zh-CN', localeT)
    ).toBe('07/01~07/14');
  });
});

describe('monitoringCenterPageModel account quota', () => {
  beforeEach(() => {
    vi.mocked(fetchAntigravityQuota).mockReset();
    vi.mocked(fetchClaudeQuota).mockReset();
    vi.mocked(fetchCodexQuota).mockReset();
    vi.mocked(fetchXaiQuota).mockReset();
  });

  it('maps Claude usage windows into account quota entries', async () => {
    vi.mocked(fetchClaudeQuota).mockResolvedValue({
      windows: [
        {
          id: 'five-hour',
          label: '5-hour limit',
          labelKey: 'claude_quota.five_hour',
          usedPercent: 40,
          resetLabel: '05/20 12:00',
        },
      ],
      planType: 'plan_pro',
      extraUsage: {
        is_enabled: true,
        used_credits: 150,
        monthly_limit: 500,
        utilization: null,
      },
    });

    const entry = await requestAccountQuota(createTarget({ provider: 'claude' }), t);

    expect(entry).toMatchObject({
      provider: 'claude',
      providerLabel: 'Claude Quota',
      metaLabels: ['Claude Quota', 'Plan: Pro', 'Extra Usage: $1.50 / $5.00'],
      windows: [
        {
          id: 'five-hour',
          label: '5-hour limit',
          remainingPercent: 60,
          resetLabel: '05/20 12:00',
        },
      ],
    });
  });

  it('maps Codex monthly quota windows into account quota entries', async () => {
    vi.mocked(fetchCodexQuota).mockResolvedValue({
      planType: 'free',
      subscriptionActiveUntil: null,
      rateLimitResetCreditsAvailableCount: null,
      rateLimitResetCredits: [],
      rateLimitResetCreditsError: null,
      windows: [
        {
          id: 'monthly',
          label: 'Monthly limit',
          labelKey: 'codex_quota.monthly_window',
          usedPercent: 5,
          resetLabel: '06/30 12:00',
          limitWindowSeconds: 2_592_000,
        },
      ],
    });

    const entry = await requestAccountQuota(
      createTarget({
        provider: 'codex',
        authIndex: '2',
        fileName: 'codex.json',
      }),
      t
    );

    expect(entry).toMatchObject({
      provider: 'codex',
      providerLabel: 'Codex Quota',
      metaLabels: ['Codex Quota', 'Plan: Free'],
      planType: 'free',
      windows: [
        {
          id: 'monthly',
          label: 'Monthly limit',
          remainingPercent: 95,
          resetLabel: '06/30 12:00',
          usageLabel: '1.5d / 30d used',
        },
      ],
    });
  });

  it('merges observed Codex account quota without dropping existing API-only windows', () => {
    const activeEntry = {
      key: 'codex::2::codex.json',
      provider: 'codex' as const,
      providerLabel: 'Codex Quota',
      authLabel: 'Auth',
      fileName: 'codex.json',
      planType: 'free',
      metaLabels: ['Codex Quota', 'Plan: Free'],
      windows: [
        {
          id: 'monthly',
          label: 'Monthly limit',
          remainingPercent: 95,
          resetLabel: '06/30 12:00',
          usageLabel: '1.5d / 30d used',
        },
        {
          id: 'spark-five-hour-0',
          label: 'spark 5-hour limit',
          remainingPercent: 70,
          resetLabel: '07/01 01:00',
          usageLabel: '1.5h / 5h used',
        },
      ],
    };
    const observedEntry = {
      key: 'codex::2::codex.json',
      provider: 'codex' as const,
      providerLabel: 'Codex Quota',
      authLabel: 'Auth',
      fileName: 'codex.json',
      planType: 'plus',
      metaLabels: ['Codex Quota', 'Plan: Plus', 'Observed from latest usage response headers'],
      windows: [
        {
          id: 'monthly',
          label: 'Monthly limit',
          remainingPercent: 55,
          resetLabel: '07/01 02:00',
          usageLabel: '13.5d / 30d used',
        },
      ],
    };

    const merged = mergeObservedAccountQuotaEntry(activeEntry, observedEntry);

    expect(merged).toMatchObject({
      planType: 'plus',
      metaLabels: ['Codex Quota', 'Plan: Plus', 'Observed from latest usage response headers'],
      windows: [
        {
          id: 'monthly',
          remainingPercent: 55,
          resetLabel: '07/01 02:00',
          usageLabel: '13.5d / 30d used',
        },
        {
          id: 'spark-five-hour-0',
          remainingPercent: 70,
          resetLabel: '07/01 01:00',
          usageLabel: '1.5h / 5h used',
        },
      ],
    });
  });

  it('marks manual quota refresh failures instead of treating cached entries as success', () => {
    const target = createTarget({
      provider: 'codex',
      key: 'codex::2::codex.json',
      authIndex: '2',
      fileName: 'codex.json',
    });
    const activeEntry = {
      key: 'codex::2::codex.json',
      provider: 'codex' as const,
      providerLabel: 'Codex Quota',
      authLabel: 'Auth',
      fileName: 'codex.json',
      planType: 'free',
      metaLabels: ['Codex Quota', 'Plan: Free'],
      windows: [
        {
          id: 'monthly',
          label: 'Monthly limit',
          remainingPercent: 95,
          resetLabel: '06/30 12:00',
          usageLabel: '1.5d / 30d used',
        },
      ],
    };

    const failedEntry = buildAccountQuotaRefreshFailureEntry(
      target,
      '502 bad gateway',
      t,
      activeEntry,
      null
    );

    expect(failedEntry).toMatchObject({
      key: 'codex::2::codex.json',
      error: '502 bad gateway',
      windows: [
        {
          id: 'monthly',
          remainingPercent: 95,
        },
      ],
    });
  });

  it('keeps header-updated fields on manual quota refresh failures', () => {
    const target = createTarget({
      provider: 'codex',
      key: 'codex::2::codex.json',
      authIndex: '2',
      fileName: 'codex.json',
    });
    const activeEntry = {
      key: 'codex::2::codex.json',
      provider: 'codex' as const,
      providerLabel: 'Codex Quota',
      authLabel: 'Auth',
      fileName: 'codex.json',
      planType: 'free',
      metaLabels: ['Codex Quota', 'Plan: Free'],
      windows: [
        {
          id: 'monthly',
          label: 'Monthly limit',
          remainingPercent: 95,
          resetLabel: '06/30 12:00',
          usageLabel: '1.5d / 30d used',
        },
        {
          id: 'spark-five-hour-0',
          label: 'spark 5-hour limit',
          remainingPercent: 70,
          resetLabel: '07/01 01:00',
          usageLabel: '1.5h / 5h used',
        },
      ],
    };
    const observedEntry = {
      key: 'codex::2::codex.json',
      provider: 'codex' as const,
      providerLabel: 'Codex Quota',
      authLabel: 'Auth',
      fileName: 'codex.json',
      planType: 'plus',
      metaLabels: ['Codex Quota', 'Plan: Plus', 'Observed from latest usage response headers'],
      windows: [
        {
          id: 'monthly',
          label: 'Monthly limit',
          remainingPercent: 55,
          resetLabel: '07/01 02:00',
          usageLabel: '13.5d / 30d used',
        },
      ],
    };

    const failedEntry = buildAccountQuotaRefreshFailureEntry(
      target,
      '502 bad gateway',
      t,
      activeEntry,
      observedEntry
    );

    expect(failedEntry).toMatchObject({
      planType: 'plus',
      error: '502 bad gateway',
      windows: [
        {
          id: 'monthly',
          remainingPercent: 55,
          resetLabel: '07/01 02:00',
        },
        {
          id: 'spark-five-hour-0',
          remainingPercent: 70,
          resetLabel: '07/01 01:00',
        },
      ],
    });
  });

  it('keeps API-only windows across repeated manual quota refresh failures', () => {
    const target = createTarget({
      provider: 'codex',
      key: 'codex::2::codex.json',
      authIndex: '2',
      fileName: 'codex.json',
    });
    const activeEntry = {
      key: 'codex::2::codex.json',
      provider: 'codex' as const,
      providerLabel: 'Codex Quota',
      authLabel: 'Auth',
      fileName: 'codex.json',
      planType: 'free',
      metaLabels: ['Codex Quota', 'Plan: Free'],
      windows: [
        {
          id: 'monthly',
          label: 'Monthly limit',
          remainingPercent: 95,
          resetLabel: '06/30 12:00',
          usageLabel: '1.5d / 30d used',
        },
        {
          id: 'spark-five-hour-0',
          label: 'spark 5-hour limit',
          remainingPercent: 70,
          resetLabel: '07/01 01:00',
          usageLabel: '1.5h / 5h used',
        },
      ],
    };
    const firstFailedEntry = buildAccountQuotaRefreshFailureEntry(
      target,
      '502 bad gateway',
      t,
      activeEntry,
      null
    );
    const observedEntry = {
      key: 'codex::2::codex.json',
      provider: 'codex' as const,
      providerLabel: 'Codex Quota',
      authLabel: 'Auth',
      fileName: 'codex.json',
      planType: 'plus',
      metaLabels: ['Codex Quota', 'Plan: Plus', 'Observed from latest usage response headers'],
      windows: [
        {
          id: 'monthly',
          label: 'Monthly limit',
          remainingPercent: 55,
          resetLabel: '07/01 02:00',
          usageLabel: '13.5d / 30d used',
        },
      ],
    };

    const secondFailedEntry = buildAccountQuotaRefreshFailureEntry(
      target,
      '504 timeout',
      t,
      firstFailedEntry,
      observedEntry
    );

    expect(secondFailedEntry.error).toBe('504 timeout');
    expect(secondFailedEntry.windows.map((window) => window.id)).toEqual([
      'monthly',
      'spark-five-hour-0',
    ]);
    expect(secondFailedEntry).toMatchObject({
      planType: 'plus',
      windows: [
        {
          id: 'monthly',
          remainingPercent: 55,
          resetLabel: '07/01 02:00',
        },
        {
          id: 'spark-five-hour-0',
          remainingPercent: 70,
          resetLabel: '07/01 01:00',
        },
      ],
    });
  });

  it('merges older header entries into failed account quota state without clearing the failure', () => {
    const target = createTarget({
      provider: 'codex',
      key: 'codex::2::codex.json',
      authIndex: '2',
      fileName: 'codex.json',
    });
    const state = {
      status: 'error' as const,
      targetKey: 'codex::2::codex.json',
      error: '502 bad gateway',
      failedAtMs: 2_000,
      entries: [
        {
          key: 'codex::2::codex.json',
          provider: 'codex' as const,
          providerLabel: 'Codex Quota',
          authLabel: 'Auth',
          fileName: 'codex.json',
          planType: 'free',
          metaLabels: ['Codex Quota', 'Plan: Free'],
          error: '502 bad gateway',
          failedAtMs: 2_000,
          windows: [
            {
              id: 'monthly',
              label: 'Monthly limit',
              remainingPercent: 95,
              resetLabel: '06/30 12:00',
              usageLabel: '1.5d / 30d used',
            },
            {
              id: 'spark-five-hour-0',
              label: 'spark 5-hour limit',
              remainingPercent: 70,
              resetLabel: '07/01 01:00',
              usageLabel: '1.5h / 5h used',
            },
          ],
        },
      ],
    };
    const observedEntry = {
      key: 'codex::2::codex.json',
      provider: 'codex' as const,
      providerLabel: 'Codex Quota',
      authLabel: 'Auth',
      fileName: 'codex.json',
      planType: 'plus',
      metaLabels: ['Codex Quota', 'Plan: Plus', 'Observed from latest usage response headers'],
      observedAtMs: 1_000,
      observedFromUsageHeaders: true,
      windows: [
        {
          id: 'monthly',
          label: 'Monthly limit',
          remainingPercent: 55,
          resetLabel: '07/01 02:00',
          usageLabel: '13.5d / 30d used',
        },
      ],
    };

    const merged = mergeObservedAccountQuotaState(state, [target], [observedEntry]);

    expect(merged).not.toBe(state);
    expect(merged).toMatchObject({
      status: 'error',
      error: '502 bad gateway',
      failedAtMs: 2_000,
      entries: [
        {
          planType: 'plus',
          error: '502 bad gateway',
          failedAtMs: 2_000,
          windows: [
            {
              id: 'monthly',
              remainingPercent: 55,
              resetLabel: '07/01 02:00',
            },
            {
              id: 'spark-five-hour-0',
              remainingPercent: 70,
              resetLabel: '07/01 01:00',
            },
          ],
        },
      ],
    });
  });

  it('recovers failed account quota state with newer header entries', () => {
    const target = createTarget({
      provider: 'codex',
      key: 'codex::2::codex.json',
      authIndex: '2',
      fileName: 'codex.json',
    });
    const state = {
      status: 'error' as const,
      targetKey: 'codex::2::codex.json',
      error: '502 bad gateway',
      failedAtMs: 1_000,
      entries: [
        {
          key: 'codex::2::codex.json',
          provider: 'codex' as const,
          providerLabel: 'Codex Quota',
          authLabel: 'Auth',
          fileName: 'codex.json',
          planType: 'free',
          metaLabels: ['Codex Quota', 'Plan: Free'],
          error: '502 bad gateway',
          failedAtMs: 1_000,
          windows: [
            {
              id: 'monthly',
              label: 'Monthly limit',
              remainingPercent: 95,
              resetLabel: '06/30 12:00',
              usageLabel: '1.5d / 30d used',
            },
            {
              id: 'spark-five-hour-0',
              label: 'spark 5-hour limit',
              remainingPercent: 70,
              resetLabel: '07/01 01:00',
              usageLabel: '1.5h / 5h used',
            },
          ],
        },
      ],
    };
    const observedEntry = {
      key: 'codex::2::codex.json',
      provider: 'codex' as const,
      providerLabel: 'Codex Quota',
      authLabel: 'Auth',
      fileName: 'codex.json',
      planType: 'plus',
      metaLabels: ['Codex Quota', 'Plan: Plus', 'Observed from latest usage response headers'],
      observedAtMs: 2_000,
      observedFromUsageHeaders: true,
      windows: [
        {
          id: 'monthly',
          label: 'Monthly limit',
          remainingPercent: 55,
          resetLabel: '07/01 02:00',
          usageLabel: '13.5d / 30d used',
        },
      ],
    };

    const merged = mergeObservedAccountQuotaState(state, [target], [observedEntry]);

    expect(merged).not.toBe(state);
    expect(merged).toMatchObject({
      status: 'success',
      error: '',
      failedAtMs: undefined,
      entries: [
        {
          planType: 'plus',
          observedAtMs: 2_000,
          observedFromUsageHeaders: true,
          windows: [
            {
              id: 'monthly',
              remainingPercent: 55,
              resetLabel: '07/01 02:00',
            },
            {
              id: 'spark-five-hour-0',
              remainingPercent: 70,
              resetLabel: '07/01 01:00',
            },
          ],
        },
      ],
    });
    expect(merged?.entries[0].error).toBeUndefined();
    expect(merged?.entries[0].failedAtMs).toBeUndefined();
  });

  it('does not merge later header entries when the account quota target set changed', () => {
    const target = createTarget({
      provider: 'codex',
      key: 'codex::2::codex.json',
      authIndex: '2',
      fileName: 'codex.json',
    });
    const state = {
      status: 'error' as const,
      targetKey: 'codex::1::old.json',
      error: '502 bad gateway',
      entries: [],
    };
    const observedEntry = {
      key: 'codex::2::codex.json',
      provider: 'codex' as const,
      providerLabel: 'Codex Quota',
      authLabel: 'Auth',
      fileName: 'codex.json',
      planType: 'plus',
      metaLabels: ['Codex Quota', 'Plan: Plus'],
      windows: [
        {
          id: 'monthly',
          label: 'Monthly limit',
          remainingPercent: 55,
          resetLabel: '07/01 02:00',
          usageLabel: '13.5d / 30d used',
        },
      ],
    };

    expect(mergeObservedAccountQuotaState(state, [target], [observedEntry])).toBe(state);
  });

  it('maps Antigravity grouped buckets into account quota entries', async () => {
    vi.mocked(fetchAntigravityQuota).mockResolvedValue({
      serverTimeOffsetMs: null,
      groups: [
        {
          id: 'agent',
          label: 'Agent',
          buckets: [
            {
              id: 'daily',
              label: 'Daily',
              window: '24h',
              remainingFraction: 0.25,
              resetTime: undefined,
            },
            {
              id: 'weekly',
              label: 'Weekly',
              window: '7d',
              remainingFraction: 0.5,
              resetTime: undefined,
            },
          ],
        },
      ],
    });

    const entry = await requestAccountQuota(
      createTarget({
        provider: 'antigravity',
        authIndex: '2',
        fileName: 'antigravity.json',
      }),
      t
    );

    expect(entry.metaLabels).toEqual(['Antigravity Quota']);
    expect(entry.windows).toMatchObject([
      {
        id: 'agent',
        label: 'Agent',
        remainingPercent: 25,
        resetLabel: '-',
        usageLabel: null,
      },
    ]);
  });

  it('maps Kimi quota rows without amount labels in account quota entries', async () => {
    vi.mocked(fetchKimiQuota).mockResolvedValue([
      {
        id: 'daily',
        label: 'Daily',
        used: 25,
        limit: 100,
        resetHint: '2026-07-31T00:00:00Z',
      },
    ]);

    const entry = await requestAccountQuota(
      createTarget({
        provider: 'kimi',
        authIndex: '4',
        fileName: 'kimi.json',
      }),
      t
    );

    expect(entry).toMatchObject({
      provider: 'kimi',
      providerLabel: 'Kimi Quota',
      windows: [
        {
          id: 'daily',
          label: 'Daily',
          remainingPercent: 75,
          usageLabel: null,
        },
      ],
    });
  });

  it('maps xAI billing into account quota entries', async () => {
    vi.mocked(fetchXaiQuota).mockResolvedValue({
      periodType: 'monthly',
      usagePercent: 100,
      productUsage: [],
      monthlyLimitCents: 10000,
      usedCents: 12500,
      includedUsedCents: 10000,
      onDemandCapCents: 5000,
      onDemandUsedCents: 2500,
      onDemandUsedPercent: 50,
      billingPeriodStart: '2026-05-01T00:00:00Z',
      billingPeriodEnd: '2026-06-01T00:00:00Z',
      usedPercent: 100,
    });

    const entry = await requestAccountQuota(
      createTarget({
        provider: 'xai',
        authIndex: '3',
        fileName: 'xai.json',
      }),
      t
    );

    expect(entry).toMatchObject({
      provider: 'xai',
      providerLabel: 'xAI Quota',
      metaLabels: ['xAI Quota', 'On-demand cap: $50.00'],
      windows: [
        {
          id: 'monthly-limit',
          label: 'Monthly credits',
          remainingPercent: 0,
          usageLabel: '$0.00 / $100.00 remaining',
        },
        {
          id: 'pay-as-you-go',
          label: 'Pay-as-you-go',
          remainingPercent: 50,
          usageLabel: '$25.00 / $50.00 remaining',
        },
      ],
    });
  });

  it('maps xAI weekly and product usage into account quota entries', async () => {
    vi.mocked(fetchXaiQuota).mockResolvedValue({
      periodType: 'weekly',
      usagePercent: 40,
      periodStart: '2026-07-01T00:00:00Z',
      periodEnd: '2026-07-08T00:00:00Z',
      productUsage: [{ product: 'Grok 4', usagePercent: 25 }],
      monthlyLimitCents: 10000,
      usedCents: 2500,
      includedUsedCents: 2500,
      onDemandCapCents: null,
      onDemandUsedCents: null,
      onDemandUsedPercent: null,
      billingPeriodStart: '2026-07-01T00:00:00Z',
      billingPeriodEnd: '2026-08-01T00:00:00Z',
      usedPercent: 25,
    });

    const entry = await requestAccountQuota(
      createTarget({
        provider: 'xai',
        authIndex: '3',
        fileName: 'xai.json',
      }),
      t
    );

    expect(entry).toMatchObject({
      provider: 'xai',
      providerLabel: 'xAI Quota',
      windows: [
        {
          id: 'weekly-limit',
          label: 'Weekly limit',
          remainingPercent: 60,
          usageLabel: 'Used 40%',
        },
        {
          id: 'product-0-Grok 4',
          label: 'Grok 4 usage',
          remainingPercent: 75,
          usageLabel: 'Used 25%',
        },
        {
          id: 'monthly-limit',
          label: 'Monthly credits',
          remainingPercent: 75,
          usageLabel: '$75.00 / $100.00 remaining',
        },
      ],
    });
  });
});

describe('computeCacheHitRate', () => {
  it('returns null when the denominator is zero', () => {
    expect(
      computeCacheHitRate({
        inputTokens: 0,
        cachedTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
      })
    ).toBeNull();
  });

  it('prefers cacheReadTokens over cachedTokens for the hit numerator (no double count) when no model is given', () => {
    const rate = computeCacheHitRate({
      inputTokens: 10,
      cachedTokens: 5,
      cacheReadTokens: 3,
      cacheCreationTokens: 2,
    });

    // hit = cacheReadTokens (3, takes priority over cachedTokens)
    // denom (default/OpenAI-style, no model) = max(10, 3) + 2 = 12
    // 3 / 12 = 0.25
    expect(rate).toBeCloseTo(0.25, 6);
  });

  it('counts legacy cachedTokens toward both hit tokens and the input-side denominator', () => {
    const rate = computeCacheHitRate({
      inputTokens: 0,
      cachedTokens: 6,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
    });

    // hit = cachedTokens fallback (6) since cacheReadTokens is 0
    // denom (default/OpenAI-style) = max(0, 6) + 0 = 6
    expect(rate).toBe(1);
  });

  it('regression: OpenAI-style gpt-5.6-sol with cache_read only must not double-count cache_read into the denominator', () => {
    // 真实回归案例：单条 input=55406/cache_read=54784，旧公式误算 0.497，正确应约 0.989。
    const rate = computeCacheHitRate({
      model: 'gpt-5.6-sol',
      inputTokens: 55406,
      cachedTokens: 0,
      cacheReadTokens: 54784,
      cacheCreationTokens: 0,
    });

    expect(rate).not.toBeNull();
    expect(rate!).toBeGreaterThan(0.9);
    expect(rate!).toBeCloseTo(0.9888, 3);
  });

  it('regression: Anthropic-style model adds cacheReadTokens/cacheCreationTokens on top of inputTokens', () => {
    const rate = computeCacheHitRate({
      model: 'claude-opus-4-6',
      inputTokens: 1000,
      cachedTokens: 0,
      cacheReadTokens: 5000,
      cacheCreationTokens: 200,
    });

    expect(rate).not.toBeNull();
    expect(rate!).toBeCloseTo(0.8065, 3);
  });

  it('strips the provider/ prefix before matching Anthropic model slugs, aligned with the backend isAnthropicModel', () => {
    // 后端 service.go 的 isAnthropicModelSlug 用 strings.LastIndex(slug, '/') 剥前缀；
    // 前端要与之一致，否则 'openrouter/claude-...' 这类带前缀的 model 会被误判成非
    // Anthropic，从而走错分母分支。
    const prefixed = computeCacheHitRate({
      model: 'openrouter/claude-opus-4-6',
      inputTokens: 1000,
      cachedTokens: 0,
      cacheReadTokens: 5000,
      cacheCreationTokens: 200,
    });
    const bare = computeCacheHitRate({
      model: 'claude-opus-4-6',
      inputTokens: 1000,
      cachedTokens: 0,
      cacheReadTokens: 5000,
      cacheCreationTokens: 200,
    });

    expect(prefixed).not.toBeNull();
    expect(prefixed).toBeCloseTo(bare!, 6);
    expect(prefixed).toBeCloseTo(0.8065, 3);
  });
});

describe('buildTokenSummary', () => {
  const createSummary = (overrides: Partial<MonitoringSummary> = {}): MonitoringSummary => ({
    totalCalls: 100,
    successCalls: 100,
    failureCalls: 0,
    successRate: 1,
    inputTokens: 4000,
    outputTokens: 700,
    reasoningTokens: 0,
    cachedTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    totalTokens: 5000,
    totalCost: 0,
    averageLatencyMs: null,
    rpm30m: 0,
    tpm30m: 0,
    avgDailyRequests: 0,
    avgDailyTokens: 0,
    approxTasks: 0,
    approxTaskFailures: 0,
    approxTaskSuccessRate: 1,
    zeroTokenCalls: 0,
    zeroTokenModels: [],
    ...overrides,
  });

  it('counts cache reads and writes once within normalized input', () => {
    const tokens = buildTokenSummary(createSummary({
      cacheInputTokens: 4300,
      cacheHitTokens: 100,
      cachedTokens: 300,
      cacheReadTokens: 100,
      cacheCreationTokens: 200,
    }), 'en', t);
    expect(tokens.cached).toMatchObject({ value: '300', valueTitle: '300' });
    expect(tokens.parts.map((p) => [p.key, p.valueTitle])).toEqual([
      ['read', '100'], ['write', '200'], ['uncached', '4,000'],
    ]);
    expect(tokens.parts.reduce((sum, p) => sum + p.fraction, 0)).toBeCloseTo(1);
    expect(tokens.rate.value).toBe('2.3%');
  });

  it('does not report cache writes or old combined counters as actual reads', () => {
    const writes = buildTokenSummary(createSummary({
      inputTokens: 122, cacheInputTokens: 95929, cacheHitTokens: 0, cacheCreationTokens: 95807,
      cachedTokens: 95807,
    }), 'en', t);
    expect(writes.rate.value).toBe('0.0%');
    expect(writes.parts.map((p) => p.valueTitle)).toEqual(['0', '95,807', '122']);
    const legacy = buildTokenSummary(createSummary({cachedTokens: 1500}), 'en', t);
    expect(legacy.parts.find((p) => p.key === 'legacy')?.valueTitle).toBe('1,500');
    expect(legacy.parts.find((p) => p.key === 'read')?.valueTitle).toBe('0');
    expect(legacy.rate.value).toBe('37.5%');
  });

  it('keeps I/O shares for rounding-level discrepancies without changing the reported total', () => {
    const summary = createSummary({cacheInputTokens: 2_567_858_893, outputTokens: 5_283_255, totalTokens: 2_573_142_689});
    const result = buildTokenSummary(summary, 'en', t);
    expect(result.input.share).toBe('99.8%');
    expect(result.output.share).toBe('0.2%');
    expect(result.total.valueTitle).toBe('2,573,142,689');
    expect(buildTokenSummary({...summary, totalTokens: 4_000_000_000}, 'en', t).input.share).toBeNull();
    expect(buildTokenSummary({...summary, totalTokens: 1_000_000_000}, 'en', t).output.share).toBeNull();
  });

  it('keeps missing rates distinct from zero hits', () => {
    const empty = buildTokenSummary(createSummary({inputTokens: 0, outputTokens: 0, totalTokens: 0}), 'en', t);
    expect(empty.rate.value).toBe('--');
    expect(empty.parts.every((p) => p.fraction === 0)).toBe(true);
    expect(empty.input.share).toBeNull();
    expect(empty.output.share).toBeNull();
  });
});

it('preserves sub-minute boundaries when initializing a request drilldown', () => {
  const from = 1789741617856,
    to = 1789743906579;
  const state = buildMonitoringInitialStateFromQuery(
    `?from_ms=${from}&to_ms=${to}&auth_index=a`,
    {} as Parameters<typeof buildMonitoringInitialStateFromQuery>[1]
  );
  expect(new Date(state.customStartInput).getTime()).toBe(from);
  expect(new Date(state.customEndInput).getTime()).toBe(to);
});
