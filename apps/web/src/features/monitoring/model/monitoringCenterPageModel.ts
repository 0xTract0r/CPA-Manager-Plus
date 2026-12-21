import type { TFunction } from 'i18next';
import type {
  AntigravityQuotaGroup,
  AuthFileItem,
  ClaudeQuotaWindow,
  CodexQuotaWindow,
  KimiQuotaRow,
  XaiBillingSummary,
} from '@/types';
import type { UsageHeaderSnapshot } from '@/services/api/usageService';
import { formatInUtc8 } from '@/utils/datetime';
import type {
  MonitoringAccountRow,
  MonitoringApiKeyRow,
  MonitoringEventRow,
  MonitoringSummary,
  MonitoringTimeRange,
} from '@/features/monitoring/hooks/useMonitoringData';
import {
  resolveAccountDisplayText,
  type AccountDisplayMode,
  type AccountSortKey,
} from '@/features/monitoring/accountOverviewState';
import type { MonitoringCenterUiState } from '@/features/monitoring/monitoringCenterUiState';
import type {
  AccountQuotaEntry,
  AccountQuotaState,
  AccountQuotaWindow,
} from '@/features/monitoring/components/accountOverviewPresentation';
import {
  formatPercent,
  getCodexPlanLabel,
} from '@/features/monitoring/components/accountOverviewPresentation';
import type { SummaryCardProps } from '@/features/monitoring/components/MonitoringShared';
import type {
  MonitoringAccountQuotaProvider,
  MonitoringAccountQuotaTarget,
} from '@/features/monitoring/accountOverviewQuotaTargets';
import { formatStatusWindowLabel } from '@/features/monitoring/model/statusWindow';
import {
  fetchAntigravityQuota,
  fetchClaudeQuota,
  fetchCodexQuota,
  fetchKimiQuota,
  fetchXaiQuota,
  buildCodexQuotaWindowInfos,
  formatKimiResetHint,
  formatQuotaResetTime,
} from '@/utils/quota';
import {
  buildObservedCodexQuotaFromHeaderSnapshot,
  getHeaderSnapshotErrorCode,
  getHeaderSnapshotErrorKind,
  getHeaderSnapshotPlanType,
  getHeaderSnapshotRecoverAtMs,
  getHeaderSnapshotTraceId,
  getHeaderSnapshotUsedPercent,
  hasUsageHeaderQuotaSignal,
} from '@/utils/usageHeaderSnapshots';
import {
  formatCompactNumber,
  formatDurationMs,
  formatUsd,
  normalizeAuthIndex,
  type ModelPrice,
} from '@/utils/usage';

export type StatusFilter = 'all' | 'success' | 'failed';

// 自定义时间范围描述符：记录用户在 自定义弹层 里实际选择的方式(N小时/N天/日期范围)，
// 供"当前统计范围"caption 与时间行"自定义"段展示实际所选范围，而不是笼统的"自定义"文案。
// 仅描述"如何得到这个范围"，不参与范围计算本身(计算仍由 shared/model/timeRange 负责)。
export type MonitoringCustomRangeDescriptor =
  | { mode: 'hours'; hours: number }
  | { mode: 'days'; days: number }
  | { mode: 'range'; startMs: number; endMs: number };

export type FocusSnapshot = {
  searchInput: string;
  selectedAccount: string;
  selectedProvider: string;
  selectedModel: string;
  selectedChannel: string;
  selectedApiKeyHash: string;
  selectedStatus: StatusFilter;
  selectedHeaderTraceId: string;
};

export type PriceDraft = {
  prompt: string;
  completion: string;
  cache: string;
};

export type RealtimeLogRow = MonitoringEventRow & {
  requestCount: number;
  successRate: number;
  streamKey: string;
  recentPattern: boolean[];
};

export type AccountOverviewColumn = {
  key: string;
  label: string;
  fullLabel?: string;
  sortKey?: AccountSortKey;
};

export type MonitoringOption = {
  value: string;
  label: string;
};

export type PaginationState<T> = {
  currentPage: number;
  totalPages: number;
  pageItems: T[];
  startItem: number;
  endItem: number;
};

const padDateUnit = (value: number) => String(value).padStart(2, '0');

export const formatDateTimeLocalValue = (date: Date) =>
  `${date.getFullYear()}-${padDateUnit(date.getMonth() + 1)}-${padDateUnit(date.getDate())}T${padDateUnit(date.getHours())}:${padDateUnit(date.getMinutes())}`;

export const getTodayStartInputValue = () => {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  return formatDateTimeLocalValue(date);
};

export const getCurrentInputValue = () => formatDateTimeLocalValue(new Date());

const formatFullNumber = (value: number, locale?: string) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';

  try {
    return new Intl.NumberFormat(locale || undefined, {
      maximumFractionDigits: 0,
    }).format(num);
  } catch {
    return String(Math.round(num));
  }
};

export const parseDateTimeLocalValue = (value: string) => {
  if (!value) return null;
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
};

const parseQueryTimestamp = (params: URLSearchParams, key: string) => {
  const value = Number(params.get(key));
  return Number.isFinite(value) && value > 0 ? value : null;
};

// 深链的毫秒边界必须原样送回 API；手工输入仍沿用分钟默认。
const formatDrilldownDateTime = (ms: number) => {
  const date = new Date(ms);
  const base = formatDateTimeLocalValue(date);
  return date.getSeconds() || date.getMilliseconds()
    ? `${base}:${padDateUnit(date.getSeconds())}.${String(date.getMilliseconds()).padStart(3, '0')}`
    : base;
};

export const buildMonitoringInitialStateFromQuery = (
  search: string,
  state: MonitoringCenterUiState
): MonitoringCenterUiState => {
  const params = new URLSearchParams(search);
  const fromMs = parseQueryTimestamp(params, 'from_ms');
  const toMs = parseQueryTimestamp(params, 'to_ms');
  const model = params.get('model')?.trim();
  const apiKeyHash = params.get('api_key_hash')?.trim();
  const status = params.get('status')?.trim();
  const provider = params.get('provider')?.trim();
  const authFile = params.get('auth_file')?.trim();
  const projectId = params.get('project_id')?.trim();
  const requestType = params.get('request_type')?.trim();
  const searchQuery = params.get('search')?.trim();
  const minLatencyMs = params.get('min_latency_ms')?.trim();
  const cacheStatus = params.get('cache_status')?.trim();
  const headerTraceId = params.get('header_trace_id')?.trim();
  const hasRange = fromMs !== null && toMs !== null && fromMs < toMs;
  const hasStructuredScopeFilter = Boolean(
    params.get('auth_index') ||
    params.get('request_id') ||
    params.get('resolved_model') ||
    params.get('unresolved_model') ||
    authFile ||
    projectId ||
    requestType ||
    minLatencyMs ||
    cacheStatus ||
    headerTraceId
  );

  return {
    ...state,
    timeRange: hasRange ? 'custom' : state.timeRange,
    customStartInput: hasRange ? formatDrilldownDateTime(fromMs) : state.customStartInput,
    customEndInput: hasRange ? formatDrilldownDateTime(toMs) : state.customEndInput,
    selectedAccount: params.has('auth_index') ? 'all' : state.selectedAccount,
    selectedChannel: params.has('auth_index') ? 'all' : state.selectedChannel,
    selectedModel: (params.has('resolved_model') || params.has('unresolved_model')) ? 'all' : model || state.selectedModel,
    selectedProvider: provider || state.selectedProvider,
    selectedApiKeyHash: apiKeyHash || (params.has('auth_index') ? 'all' : state.selectedApiKeyHash),
    selectedHeaderTraceId:
      headerTraceId || (params.has('auth_index') ? 'all' : state.selectedHeaderTraceId),
    selectedStatus:
      status === 'success' || status === 'failed' || status === 'all'
        ? status
        : state.selectedStatus,
    searchInput: searchQuery || (params.has('auth_index') ? '' : state.searchInput),
    activeDataTab:
      hasRange ||
      model ||
      apiKeyHash ||
      status ||
      provider ||
      searchQuery ||
      hasStructuredScopeFilter
        ? 'realtime'
        : state.activeDataTab,
  };
};

export const ensureSelectedOption = <T extends { value: string; label: string }>(
  options: T[],
  value: string,
  label = value
): T[] => {
  if (!value || value === 'all' || options.some((option) => option.value === value)) {
    return options;
  }
  return [...options, { value, label } as T];
};

const buildSortedValueOptions = (values: string[]): MonitoringOption[] =>
  Array.from(new Set(values))
    .filter(Boolean)
    .sort((left, right) => left.localeCompare(right))
    .map((value) => ({ value, label: value }));

const shortLabel = (
  t: TFunction,
  shortKey: string,
  fallbackKey: string,
  options?: Record<string, unknown>
) => {
  const fallback = t(fallbackKey, options);
  const label = t(shortKey, { ...(options ?? {}), defaultValue: fallback });
  return label === shortKey ? fallback : label;
};

export const buildProviderOptions = (
  rows: MonitoringEventRow[],
  selectedProvider: string,
  t: TFunction
) =>
  buildProviderOptionsFromValues(
    rows.map((row) => row.provider),
    selectedProvider,
    t
  );

export const buildProviderOptionsFromValues = (
  providers: string[],
  selectedProvider: string,
  t: TFunction
) =>
  ensureSelectedOption(
    [
      {
        value: 'all',
        label: shortLabel(
          t,
          'monitoring.filter_all_providers_short',
          'monitoring.filter_all_providers'
        ),
      },
      ...buildSortedValueOptions(providers),
    ],
    selectedProvider
  );

export const buildAccountOptions = (
  rows: MonitoringAccountRow[],
  selectedAccount: string,
  t: TFunction,
  accountDisplayMode: AccountDisplayMode = 'masked'
) =>
  ensureSelectedOption(
    [
      {
        value: 'all',
        label: shortLabel(
          t,
          'monitoring.filter_all_accounts_short',
          'monitoring.filter_all_accounts'
        ),
      },
      ...Array.from(
        new Map(
          rows.map((row) => [
            row.filterValue || row.account,
            buildAccountOptionLabel(row, accountDisplayMode),
          ])
        ).entries()
      )
        .sort((left, right) => left[1].localeCompare(right[1]))
        .map(([value, label]) => ({ value, label })),
    ],
    selectedAccount,
    // 已保存的选择可能先于候选列表恢复，原值可能包含提供方前缀和明文邮箱。
    accountDisplayMode === 'masked' ? '••••' : selectedAccount
  );

export const buildModelOptions = (
  rows: MonitoringEventRow[],
  selectedModel: string,
  t: TFunction
) =>
  buildModelOptionsFromValues(
    rows.map((row) => row.model),
    selectedModel,
    t
  );

export const buildModelOptionsFromValues = (
  models: string[],
  selectedModel: string,
  t: TFunction
) =>
  ensureSelectedOption(
    [
      {
        value: 'all',
        label: shortLabel(t, 'monitoring.filter_all_models_short', 'monitoring.filter_all_models'),
      },
      ...buildSortedValueOptions(models),
    ],
    selectedModel
  );

export const buildChannelOptions = (
  rows: MonitoringEventRow[],
  selectedChannel: string,
  t: TFunction
) =>
  buildChannelOptionsFromValues(
    rows.map((row) => row.channel),
    selectedChannel,
    t
  );

export const buildChannelOptionsFromValues = (
  channels: string[],
  selectedChannel: string,
  t: TFunction
) =>
  ensureSelectedOption(
    [
      {
        value: 'all',
        label: shortLabel(
          t,
          'monitoring.filter_all_channels_short',
          'monitoring.filter_all_channels'
        ),
      },
      ...buildSortedValueOptions(channels),
    ],
    selectedChannel
  );

const buildApiKeyOptionsFromMap = (
  optionMap: Map<string, string>,
  selectedApiKeyHash: string,
  t: TFunction
) =>
  ensureSelectedOption(
    [
      {
        value: 'all',
        label: shortLabel(
          t,
          'monitoring.filter_all_api_keys_short',
          'monitoring.filter_all_api_keys'
        ),
      },
      ...Array.from(optionMap.entries())
        .sort((left, right) => left[1].localeCompare(right[1]))
        .map(([value, label]) => ({ value, label })),
    ],
    selectedApiKeyHash,
    selectedApiKeyHash
  );

export const buildApiKeyOptions = (
  rows: MonitoringEventRow[],
  selectedApiKeyHash: string,
  t: TFunction
) => {
  const optionMap = new Map<string, string>();
  rows.forEach((row) => {
    if (!row.apiKeyHash || optionMap.has(row.apiKeyHash)) return;
    optionMap.set(row.apiKeyHash, row.apiKeyLabel || row.apiKeyMasked || row.apiKeyHash);
  });

  return buildApiKeyOptionsFromMap(optionMap, selectedApiKeyHash, t);
};

export const buildApiKeyOptionsFromRows = (
  rows: MonitoringApiKeyRow[],
  selectedApiKeyHash: string,
  t: TFunction
) => {
  const optionMap = new Map<string, string>();
  rows.forEach((row) => {
    if (!row.apiKeyHash || optionMap.has(row.apiKeyHash)) return;
    optionMap.set(row.apiKeyHash, row.apiKeyLabel || row.apiKeyMasked || row.apiKeyHash);
  });

  return buildApiKeyOptionsFromMap(optionMap, selectedApiKeyHash, t);
};

export const buildStatusOptions = (t: TFunction): MonitoringOption[] => [
  {
    value: 'all',
    label: shortLabel(t, 'monitoring.filter_all_statuses_short', 'monitoring.filter_all_statuses'),
  },
  {
    value: 'success',
    label: shortLabel(
      t,
      'monitoring.filter_status_success_short',
      'monitoring.filter_status_success'
    ),
  },
  {
    value: 'failed',
    label: shortLabel(
      t,
      'monitoring.filter_status_failed_short',
      'monitoring.filter_status_failed'
    ),
  },
];

export const buildSyncPriceModels = (
  rows: MonitoringEventRow[],
  modelPrices: Record<string, ModelPrice>
) =>
  Array.from(
    new Set([
      ...rows.map((row) => row.model),
      ...rows.map((row) => row.resolvedModel ?? ''),
      ...Object.keys(modelPrices),
    ])
  )
    .filter(Boolean)
    .sort((left, right) => left.localeCompare(right));

export const buildPriceModelOptions = (models: string[], t: TFunction): MonitoringOption[] => [
  { value: '', label: t('usage_stats.model_price_select_placeholder') },
  ...models.map((value) => ({ value, label: value })),
];

export const buildAuthFilesByAuthIndex = (authFiles: AuthFileItem[]) => {
  const map = new Map<string, AuthFileItem>();
  authFiles.forEach((file) => {
    const authIndex = normalizeAuthIndex(file['auth_index'] ?? file.authIndex);
    if (!authIndex || map.has(authIndex)) return;
    map.set(authIndex, file);
  });
  return map;
};

export const buildAccountOverviewColumns = (t: TFunction): AccountOverviewColumn[] => [
  {
    key: 'account',
    label: shortLabel(
      t,
      'monitoring.account_overview_col_account_short',
      'monitoring.account_overview_col_account'
    ),
    fullLabel: t('monitoring.account_overview_col_account'),
  },
  { key: 'status', label: t('monitoring.column_status') },
  {
    key: 'total-calls',
    label: shortLabel(t, 'monitoring.total_calls_short', 'monitoring.total_calls'),
    fullLabel: t('monitoring.total_calls'),
    sortKey: 'totalCalls',
  },
  {
    key: 'success-calls',
    label: shortLabel(t, 'monitoring.success_calls_short', 'monitoring.success_calls'),
    fullLabel: t('monitoring.success_calls'),
    sortKey: 'successCalls',
  },
  {
    key: 'failure-calls',
    label: shortLabel(t, 'monitoring.failure_calls_short', 'monitoring.failure_calls'),
    fullLabel: t('monitoring.failure_calls'),
    sortKey: 'failureCalls',
  },
  {
    key: 'success-rate',
    label: shortLabel(t, 'monitoring.column_success_rate_short', 'monitoring.column_success_rate'),
    fullLabel: t('monitoring.column_success_rate'),
    sortKey: 'successRate',
  },
  {
    key: 'total-tokens',
    label: shortLabel(t, 'monitoring.total_tokens_short', 'monitoring.total_tokens'),
    fullLabel: t('monitoring.total_tokens'),
    sortKey: 'totalTokens',
  },
  {
    key: 'estimated-cost',
    label: shortLabel(
      t,
      'monitoring.account_overview_col_cost_short',
      'monitoring.account_overview_col_cost'
    ),
    fullLabel: t('monitoring.account_overview_col_cost'),
    sortKey: 'totalCost',
  },
  {
    key: 'latest-request-time',
    label: shortLabel(t, 'monitoring.latest_request_time_short', 'monitoring.latest_request_time'),
    fullLabel: t('monitoring.latest_request_time'),
    sortKey: 'lastSeenAt',
  },
  { key: 'action', label: t('common.action') },
];

export const buildApiKeyOverviewColumns = (t: TFunction): AccountOverviewColumn[] => [
  {
    key: 'api-key',
    label: shortLabel(
      t,
      'monitoring.api_key_summary_col_key_short',
      'monitoring.api_key_summary_col_key'
    ),
    fullLabel: t('monitoring.api_key_summary_col_key'),
  },
  {
    key: 'total-calls',
    label: shortLabel(t, 'monitoring.total_calls_short', 'monitoring.total_calls'),
    fullLabel: t('monitoring.total_calls'),
  },
  {
    key: 'success-calls',
    label: shortLabel(t, 'monitoring.success_calls_short', 'monitoring.success_calls'),
    fullLabel: t('monitoring.success_calls'),
  },
  {
    key: 'failure-calls',
    label: shortLabel(t, 'monitoring.failure_calls_short', 'monitoring.failure_calls'),
    fullLabel: t('monitoring.failure_calls'),
  },
  {
    key: 'total-tokens',
    label: shortLabel(t, 'monitoring.total_tokens_short', 'monitoring.total_tokens'),
    fullLabel: t('monitoring.total_tokens'),
  },
  {
    key: 'estimated-cost',
    label: shortLabel(
      t,
      'monitoring.account_overview_col_cost_short',
      'monitoring.account_overview_col_cost'
    ),
    fullLabel: t('monitoring.account_overview_col_cost'),
  },
  {
    key: 'latest-request-time',
    label: shortLabel(t, 'monitoring.latest_request_time_short', 'monitoring.latest_request_time'),
    fullLabel: t('monitoring.latest_request_time'),
  },
];

export const buildAccountSortOptions = (
  columns: AccountOverviewColumn[],
  t: TFunction
): MonitoringOption[] => {
  const prefix = t('monitoring.account_overview_sort_prefix');
  return columns
    .filter((column): column is AccountOverviewColumn & { sortKey: AccountSortKey } =>
      Boolean(column.sortKey)
    )
    .map((column) => ({
      value: column.sortKey,
      label: `${prefix}${column.label}`,
    }));
};

export const buildPrimarySummaryCards = ({
  summary,
  accountCount,
  failedGroupCount,
  hasPrices,
  locale,
  t,
}: {
  summary: MonitoringSummary;
  accountCount: number;
  failedGroupCount: number;
  hasPrices: boolean;
  locale: string;
  t: TFunction;
}): SummaryCardProps[] => [
  {
    label: shortLabel(t, 'monitoring.total_calls_short', 'monitoring.total_calls'),
    fullLabel: t('monitoring.total_calls'),
    value: formatCompactNumber(summary.totalCalls),
    valueTitle: formatFullNumber(summary.totalCalls, locale),
    meta: `${accountCount} ${t('monitoring.accounts_suffix')}`,
    icon: 'calls',
    accent: 'blue',
  },
  {
    label: shortLabel(t, 'monitoring.call_success_rate_short', 'monitoring.call_success_rate'),
    fullLabel: t('monitoring.call_success_rate'),
    value: formatPercent(summary.successRate),
    meta: `${t('usage_analytics.metric_average_latency')} ${formatDurationMs(summary.averageLatencyMs, { locale })}`,
    tone: summary.successRate >= 0.95 ? 'good' : summary.successRate >= 0.85 ? 'warn' : 'bad',
    icon: 'success',
    accent: 'green',
  },
  {
    label: shortLabel(t, 'monitoring.failure_calls_short', 'monitoring.failure_calls'),
    fullLabel: t('monitoring.failure_calls'),
    value: formatCompactNumber(summary.failureCalls),
    valueTitle: formatFullNumber(summary.failureCalls, locale),
    meta: `${failedGroupCount} ${t('monitoring.groups_suffix')}`,
    tone: summary.failureCalls > 0 ? 'bad' : 'good',
    icon: 'failure',
    accent: 'red',
  },
  {
    label: shortLabel(t, 'monitoring.estimated_cost_short', 'monitoring.estimated_cost'),
    fullLabel: t('monitoring.estimated_cost'),
    value: hasPrices ? formatUsd(summary.totalCost) : '--',
    valueTitle: hasPrices ? formatUsd(summary.totalCost) : undefined,
    meta: hasPrices ? t('monitoring.estimated_cost_hint') : t('monitoring.estimated_cost_missing'),
    tone: hasPrices ? undefined : 'warn',
    icon: 'cost',
    accent: 'amber',
  },
];

// Anthropic/Claude 系上报的 input_tokens 不含缓存，cache_read/cache_creation 是独立叠加的
// bucket；OpenAI 系（含 gpt-5.6-* 等）上报的 input_tokens 本身已经是包含缓存命中的超集，
// cache_read 只是重复披露同一批已在 input 里的 token，不能再叠加进分母，否则会把命中率
// 腰斩（真实案例：gpt-5.6-sol 单条 input=55406/cache_read=54784 应≈98.9%，误加 cache_read
// 到分母后被算成 49.7%）。判据对齐后端 pricing/cost.go 的 isAnthropicModel。
const isAnthropicModelSlug = (model?: string | null): boolean => {
  if (!model) return false;
  const trimmed = model.trim().toLowerCase();
  const index = trimmed.lastIndexOf('/');
  const slug = index >= 0 ? trimmed.slice(index + 1) : trimmed;
  return slug.startsWith('claude') || slug.startsWith('anthropic');
};

// 新服务逐条归一后返回汇总分子、分母。单条事件和旧版汇总仍在这里按可用字段计算。
export const computeCacheTokenBreakdown = (tokens: {
  cacheHitTokens?: number;
  cacheInputTokens?: number;
  inputTokens: number;
  cachedTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  model?: string | null;
}) => {
  // 明确的 read/create 桶优先；只有旧数据没有拆分桶时才回退 cached。
  // cached 在 Anthropic 数据中可等于 read + create，不能把“仅创建缓存”算成命中。
  const read = Math.max(0, tokens.cacheReadTokens);
  const writeTokens = Math.max(0, tokens.cacheCreationTokens);
  const hitTokens = tokens.cacheHitTokens ?? (read > 0 || writeTokens > 0 ? read : Math.max(0, tokens.cachedTokens));
  const input = Math.max(0, tokens.inputTokens);
  const inputSideTokens = tokens.cacheInputTokens ?? (isAnthropicModelSlug(tokens.model)
    ? input + hitTokens + writeTokens
    : Math.max(input, hitTokens) + writeTokens);
  const missTokens = Math.max(0, inputSideTokens - hitTokens);
  return {
    inputSideTokens,
    hitTokens,
    writeTokens,
    missTokens,
    uncachedInputTokens: Math.max(0, missTokens - writeTokens),
  };
};

export const computeCacheHitRate = (tokens: Parameters<typeof computeCacheTokenBreakdown>[0]): number | null => {
  const { inputSideTokens, hitTokens } = computeCacheTokenBreakdown(tokens);
  return inputSideTokens > 0 ? Math.min(1, hitTokens / inputSideTokens) : null;
};

export const buildTokenSummary = (summary: MonitoringSummary, locale: string, t: TFunction) => {
  const { inputSideTokens, hitTokens, writeTokens, uncachedInputTokens } =
    computeCacheTokenBreakdown(summary);
  const hitRate = computeCacheHitRate(summary);
  const amount = (label: string, count: number) => ({
    label,
    value: formatCompactNumber(count),
    valueTitle: formatFullNumber(count, locale),
  });
  // 构成按含缓存输入和输出计算。允许不影响显示精度的微小差异，保留上报总量。
  const mixTotal = inputSideTokens + summary.outputTokens;
  const canSplit = summary.totalTokens > 0 && mixTotal > 0 &&
    inputSideTokens >= 0 && summary.outputTokens >= 0 &&
    formatPercent(mixTotal / summary.totalTokens) === formatPercent(1);
  const share = (count: number) => {
    const fraction = canSplit ? count / mixTotal : undefined;
    return { fraction, share: fraction === undefined ? null : formatPercent(fraction) };
  };

  // 旧事件可能只带合并缓存量。它参与兼容命中率，但不能当成明确上报的读取。
  const read = Math.min(hitTokens, Math.max(0, summary.cacheReadTokens));
  const legacy = hitTokens - read;
  const parts = [
    { key: 'read', label: t('monitoring.cache_read_tokens_short'), count: read },
    { key: 'write', label: t('monitoring.token_cache_write'), count: writeTokens },
    { key: 'legacy', label: t('monitoring.token_legacy_cache'), count: legacy },
    { key: 'uncached', label: t('monitoring.token_uncached_input'), count: uncachedInputTokens },
  ] as const;

  const details = {
    total: amount(t('monitoring.token_usage_total'), summary.totalTokens),
    input: {
      ...amount(t('monitoring.realtime_input_total'), inputSideTokens),
      shortLabel: t('monitoring.input_tokens_short'),
      ...share(inputSideTokens),
    },
    output: {
      ...amount(t('monitoring.output_tokens_short'), summary.outputTokens),
      ...share(summary.outputTokens),
    },
    reasoning: amount(t('monitoring.reasoning_tokens_short'), summary.reasoningTokens),
    cached: amount(
      t(legacy > 0 ? 'monitoring.cached_tokens' : 'monitoring.token_cache_total'),
      summary.cachedTokens
    ),
    rate: {
      label: t('monitoring.column_cache_hit_rate'),
      value: hitRate === null ? '--' : formatPercent(hitRate),
    },
    parts: parts
      .filter((part) => part.key !== 'legacy' || part.count > 0)
      .map(({ key, label, count }) => ({
        key,
        ...amount(label, count),
        fraction: inputSideTokens > 0 ? count / inputSideTokens : 0,
      })),
  };

  // 概览和详情共用归一化后的输入及命中率，缓存量直接取后端汇总，不能再次加上读写。
  const { total, input, output, reasoning, cached, rate } = details;
  const mix = (value: string | null) => value ? `${t('monitoring.of_token_mix')} ${value}` : '--';
  const cards: SummaryCardProps[] = [
    {
      ...total,
      label: shortLabel(t, 'monitoring.total_tokens_short', 'monitoring.total_tokens'),
      fullLabel: total.label,
      meta: `${t('monitoring.reasoning_tokens')} ${reasoning.value}`,
      variant: 'secondary',
      icon: 'tokens',
      accent: 'indigo',
    },
    {
      ...input,
      label: input.shortLabel,
      fullLabel: input.label,
      meta: mix(input.share),
      variant: 'secondary',
      icon: 'input',
      accent: 'cyan',
    },
    {
      ...output,
      fullLabel: t('monitoring.output_tokens'),
      meta: mix(output.share),
      variant: 'secondary',
      icon: 'output',
      accent: 'violet',
    },
    {
      ...rate,
      meta: `${t('monitoring.token_cache_usage')} ${cached.value}`,
      extra: `${cached.label} ${cached.valueTitle}`,
      variant: 'secondary',
      icon: 'cache',
      accent: 'teal',
    },
  ];
  return { ...details, cards };
};

export type TokenSummary = ReturnType<typeof buildTokenSummary>;

export const isUsageImportFile = (file: File) => {
  const normalizedName = file.name.toLowerCase();
  const normalizedType = file.type.toLowerCase();
  return (
    /\.(json|jsonl|ndjson|txt)$/.test(normalizedName) ||
    normalizedType === 'application/json' ||
    normalizedType === 'application/x-ndjson' ||
    normalizedType === 'text/plain'
  );
};

export const buildPaginationState = <T>(
  items: readonly T[],
  page: number,
  pageSize: number
): PaginationState<T> => {
  const safePageSize = Math.max(1, pageSize);
  const totalPages = Math.max(1, Math.ceil(items.length / safePageSize));
  const currentPage = Math.min(Math.max(1, page), totalPages);
  const startIndex = (currentPage - 1) * safePageSize;
  const endIndex = Math.min(startIndex + safePageSize, items.length);

  return {
    currentPage,
    totalPages,
    pageItems: items.slice(startIndex, endIndex),
    startItem: items.length > 0 ? startIndex + 1 : 0,
    endItem: endIndex,
  };
};

export const createPriceDraft = (price?: ModelPrice): PriceDraft => ({
  prompt: price ? String(price.prompt) : '',
  completion: price ? String(price.completion) : '',
  cache: price ? String(price.cache) : '',
});

export const parsePriceValue = (value: string) => {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
};

export const buildAccountOptionLabel = (
  row: MonitoringAccountRow,
  accountDisplayMode: AccountDisplayMode = 'masked'
) => {
  const display = resolveAccountDisplayText(row, accountDisplayMode);
  if (!display.secondary || display.secondary === display.primary) {
    return display.primary;
  }
  return `${display.primary} / ${display.secondary}`;
};

const clampRemainingPercent = (value: number | null | undefined): number | null =>
  value === null || value === undefined ? null : Math.max(0, Math.min(100, value));

const buildRemainingFromUsedPercent = (usedPercent: number | null | undefined) => {
  const clampedUsed = clampRemainingPercent(usedPercent);
  return clampedUsed === null ? null : Math.max(0, 100 - clampedUsed);
};

const formatQuotaWindowDurationValue = (value: number) =>
  Number.isInteger(value) ? value.toFixed(0) : value.toFixed(1);

const formatCodexQuotaWindowDuration = (seconds: number) => {
  const daySeconds = 86_400;
  const hourSeconds = 3_600;
  if (seconds >= daySeconds) {
    return `${formatQuotaWindowDurationValue(seconds / daySeconds)}d`;
  }
  return `${formatQuotaWindowDurationValue(seconds / hourSeconds)}h`;
};

const buildCodexAccountQuotaWindows = (
  windows: CodexQuotaWindow[],
  t: TFunction
): AccountQuotaWindow[] =>
  windows.map((window) => {
    const clampedUsed = clampRemainingPercent(window.usedPercent);
    const remainingPercent = buildRemainingFromUsedPercent(window.usedPercent);
    let usageLabel: string | null = null;

    if (
      window.limitWindowSeconds !== null &&
      window.limitWindowSeconds !== undefined &&
      window.limitWindowSeconds > 0 &&
      clampedUsed !== null
    ) {
      const usedSeconds = (window.limitWindowSeconds * clampedUsed) / 100;
      usageLabel = t('codex_quota.window_usage_duration', {
        used: formatCodexQuotaWindowDuration(usedSeconds),
        total: formatCodexQuotaWindowDuration(window.limitWindowSeconds),
      });
    }

    return {
      id: window.id,
      label: window.labelKey
        ? t(window.labelKey, window.labelParams as Record<string, string | number>)
        : window.label,
      remainingPercent,
      resetLabel: window.resetLabel,
      usageLabel,
    };
  });

const hasKnownAccountQuotaResetLabel = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed !== '' && trimmed !== '-';
};

const readFiniteTimestamp = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const mergeAccountQuotaWindow = (
  activeWindow: AccountQuotaWindow,
  observedWindow: AccountQuotaWindow
): AccountQuotaWindow => ({
  ...activeWindow,
  ...(observedWindow.label.trim() ? { label: observedWindow.label } : {}),
  ...(observedWindow.remainingPercent !== null &&
  observedWindow.remainingPercent !== undefined &&
  Number.isFinite(observedWindow.remainingPercent)
    ? { remainingPercent: observedWindow.remainingPercent }
    : {}),
  ...(hasKnownAccountQuotaResetLabel(observedWindow.resetLabel)
    ? { resetLabel: observedWindow.resetLabel }
    : {}),
  ...(observedWindow.usageLabel && observedWindow.usageLabel.trim()
    ? { usageLabel: observedWindow.usageLabel }
    : {}),
});

const mergeAccountQuotaWindows = (
  activeWindows: AccountQuotaWindow[],
  observedWindows: AccountQuotaWindow[]
): AccountQuotaWindow[] => {
  if (observedWindows.length === 0) return activeWindows;
  if (activeWindows.length === 0) return observedWindows;

  const observedById = new Map(observedWindows.map((window) => [window.id, window]));
  const mergedWindows = activeWindows.map((window) => {
    const observedWindow = observedById.get(window.id);
    if (!observedWindow) return window;
    observedById.delete(window.id);
    return mergeAccountQuotaWindow(window, observedWindow);
  });

  return [...mergedWindows, ...observedById.values()];
};

const mergeAccountQuotaMetaLabels = (
  activeLabels: string[] | undefined,
  observedLabels: string[] | undefined
) => {
  const labels: string[] = [];
  [...(activeLabels ?? []), ...(observedLabels ?? [])].forEach((label) => {
    const trimmed = label.trim();
    if (!trimmed || labels.includes(trimmed)) return;
    labels.push(trimmed);
  });
  return labels.length > 0 ? labels : undefined;
};

const mergeAccountQuotaEntryMetaLabels = (
  activeEntry: AccountQuotaEntry,
  observedEntry: AccountQuotaEntry
) => {
  if (
    observedEntry.planType &&
    observedEntry.planType !== activeEntry.planType &&
    observedEntry.metaLabels &&
    observedEntry.metaLabels.length > 0
  ) {
    return mergeAccountQuotaMetaLabels(undefined, observedEntry.metaLabels);
  }

  return mergeAccountQuotaMetaLabels(activeEntry.metaLabels, observedEntry.metaLabels);
};

const getMergeableAccountQuotaEntry = (
  entry: AccountQuotaEntry | undefined
): AccountQuotaEntry | undefined => {
  if (!entry?.error) return entry;
  const mergeableEntry = { ...entry };
  delete mergeableEntry.error;
  return mergeableEntry;
};

export const mergeObservedAccountQuotaEntry = (
  activeEntry: AccountQuotaEntry | undefined,
  observedEntry: AccountQuotaEntry | null
): AccountQuotaEntry | null => {
  const mergeableActiveEntry = getMergeableAccountQuotaEntry(activeEntry);
  if (!mergeableActiveEntry) return observedEntry;
  if (!observedEntry || observedEntry.error) return mergeableActiveEntry;

  return {
    ...mergeableActiveEntry,
    planType: observedEntry.planType ?? mergeableActiveEntry.planType,
    metaLabels: mergeAccountQuotaEntryMetaLabels(mergeableActiveEntry, observedEntry),
    windows: mergeAccountQuotaWindows(mergeableActiveEntry.windows, observedEntry.windows),
    fetchedAtMs: mergeableActiveEntry.fetchedAtMs,
    observedAtMs: observedEntry.observedAtMs ?? mergeableActiveEntry.observedAtMs,
    observedFromUsageHeaders:
      observedEntry.observedFromUsageHeaders ?? mergeableActiveEntry.observedFromUsageHeaders,
  };
};

const isObservedAccountQuotaNewerThanFailure = (
  failedAtMs: number | undefined,
  observedEntry: AccountQuotaEntry | null | undefined
) => {
  const failureTime = readFiniteTimestamp(failedAtMs);
  const observedTime = readFiniteTimestamp(observedEntry?.observedAtMs);
  return failureTime !== null && observedTime !== null && observedTime > failureTime;
};

const clearAccountQuotaEntryFailure = (entry: AccountQuotaEntry): AccountQuotaEntry => {
  const recovered = { ...entry };
  delete recovered.error;
  delete recovered.failedAtMs;
  return recovered;
};

export const buildAccountQuotaRefreshFailureEntry = (
  target: MonitoringAccountQuotaTarget,
  error: string,
  t: TFunction,
  activeEntry?: AccountQuotaEntry,
  observedEntry?: AccountQuotaEntry | null,
  failedAtMs = Date.now()
): AccountQuotaEntry => {
  const mergeableActiveEntry = getMergeableAccountQuotaEntry(activeEntry);
  const mergedEntry =
    mergeObservedAccountQuotaEntry(mergeableActiveEntry, observedEntry ?? null) ??
    observedEntry ??
    mergeableActiveEntry ??
    null;

  if (!mergedEntry) {
    return {
      ...buildAccountQuotaErrorEntry(target, error, t),
      failedAtMs,
    };
  }

  return {
    ...mergedEntry,
    error,
    failedAtMs,
  };
};

export const mergeObservedAccountQuotaState = (
  state: AccountQuotaState | undefined,
  targets: MonitoringAccountQuotaTarget[],
  observedEntries: AccountQuotaEntry[]
): AccountQuotaState | undefined => {
  if (!state || state.status === 'loading' || observedEntries.length === 0) return state;

  const targetKey = targets.map((target) => target.key).join('|');
  if (state.targetKey !== targetKey) return state;

  const observedByKey = new Map(observedEntries.map((entry) => [entry.key, entry]));
  const activeKeys = new Set(state.entries.map((entry) => entry.key));
  let changed = false;

  const entries = state.entries.map((entry) => {
    const observedEntry = observedByKey.get(entry.key);
    if (!observedEntry) return entry;

    const mergedEntry = mergeObservedAccountQuotaEntry(entry, observedEntry) ?? entry;
    const nextEntry = entry.error
      ? isObservedAccountQuotaNewerThanFailure(entry.failedAtMs, observedEntry)
        ? clearAccountQuotaEntryFailure(mergedEntry)
        : { ...mergedEntry, error: entry.error, failedAtMs: entry.failedAtMs }
      : mergedEntry;
    changed = changed || nextEntry !== entry;
    return nextEntry;
  });

  const targetKeys = new Set(targets.map((target) => target.key));
  observedEntries.forEach((observedEntry) => {
    if (!targetKeys.has(observedEntry.key) || activeKeys.has(observedEntry.key)) return;

    if (
      state.status === 'error' &&
      !isObservedAccountQuotaNewerThanFailure(state.failedAtMs, observedEntry)
    ) {
      if (!state.error) return;
      entries.push({ ...observedEntry, error: state.error, failedAtMs: state.failedAtMs });
    } else {
      entries.push(observedEntry);
    }
    changed = true;
  });

  if (!changed) return state;

  const firstError = entries.find((entry) => entry.error)?.error;
  return {
    ...state,
    status: firstError ? 'error' : 'success',
    entries,
    error: firstError || '',
    failedAtMs: firstError ? state.failedAtMs : undefined,
  };
};

const buildClaudeAccountQuotaWindows = (
  windows: ClaudeQuotaWindow[],
  t: TFunction
): AccountQuotaWindow[] =>
  windows.map((window) => ({
    id: window.id,
    label: window.labelKey ? t(window.labelKey) : window.label,
    remainingPercent: buildRemainingFromUsedPercent(window.usedPercent),
    resetLabel: window.resetLabel,
    usageLabel: null,
  }));

const buildAntigravityAccountQuotaWindows = (
  groups: AntigravityQuotaGroup[]
): AccountQuotaWindow[] =>
  groups
    .map((group): AccountQuotaWindow | null => {
      if (group.buckets.length === 0) return null;
      const remainingFraction = Math.min(
        ...group.buckets.map((bucket) => bucket.remainingFraction)
      );
      const resetTime = group.buckets.reduce<string | undefined>((current, bucket) => {
        if (!current) return bucket.resetTime;
        if (!bucket.resetTime) return current;
        const currentTime = new Date(current).getTime();
        const nextTime = new Date(bucket.resetTime).getTime();
        if (Number.isNaN(currentTime)) return bucket.resetTime;
        if (Number.isNaN(nextTime)) return current;
        return currentTime <= nextTime ? current : bucket.resetTime;
      }, undefined);

      return {
        id: group.id,
        label: group.label,
        remainingPercent: clampRemainingPercent(remainingFraction * 100),
        resetLabel: formatQuotaResetTime(resetTime),
        usageLabel: null,
      };
    })
    .filter((window): window is AccountQuotaWindow => window !== null);

const buildKimiAccountQuotaWindows = (rows: KimiQuotaRow[], t: TFunction): AccountQuotaWindow[] =>
  rows.map((row) => {
    const limit = row.limit;
    const used = row.used;
    const remainingPercent =
      limit > 0
        ? clampRemainingPercent(Math.round(((limit - used) / limit) * 100))
        : used > 0
          ? 0
          : null;
    const rowLabel = row.labelKey
      ? t(row.labelKey, (row.labelParams ?? {}) as Record<string, string | number>)
      : (row.label ?? '');
    const resetLabel = formatKimiResetHint(t, row.resetHint);

    return {
      id: row.id,
      label: rowLabel,
      remainingPercent,
      resetLabel: resetLabel || '-',
      usageLabel: null,
    };
  });

const formatXaiCurrency = (value: number | null): string => {
  if (value === null) return '--';
  return `$${(value / 100).toFixed(2)}`;
};

const buildXaiAccountQuotaWindows = (
  billing: XaiBillingSummary,
  t: TFunction
): AccountQuotaWindow[] => {
  const remainingCents =
    billing.monthlyLimitCents !== null && billing.includedUsedCents !== null
      ? Math.max(0, billing.monthlyLimitCents - billing.includedUsedCents)
      : null;
  const windows: AccountQuotaWindow[] = [];
  const hasWeeklyData =
    billing.periodType === 'weekly' &&
    (billing.usagePercent !== null ||
      Boolean(billing.periodEnd) ||
      billing.productUsage.length > 0);
  const hasMonthlyData =
    billing.monthlyLimitCents !== null ||
    billing.usedCents !== null ||
    Boolean(billing.billingPeriodEnd);

  if (hasWeeklyData) {
    windows.push({
      id: 'weekly-limit',
      label: t('xai_quota.weekly_limit'),
      remainingPercent: buildRemainingFromUsedPercent(billing.usagePercent),
      resetLabel: billing.periodEnd ? formatQuotaResetTime(billing.periodEnd) : '-',
      usageLabel: t('xai_quota.used_percent', {
        percent: billing.usagePercent === null ? '--' : `${Math.round(billing.usagePercent)}%`,
      }),
    });
  }

  billing.productUsage.forEach((item, index) => {
    windows.push({
      id: `product-${index}-${item.product}`,
      label: t('xai_quota.product_usage', { product: item.product }),
      remainingPercent: buildRemainingFromUsedPercent(item.usagePercent),
      resetLabel: '-',
      usageLabel: t('xai_quota.used_percent', {
        percent: item.usagePercent === null ? '--' : `${Math.round(item.usagePercent)}%`,
      }),
    });
  });

  if (hasMonthlyData) {
    windows.push({
      id: 'monthly-limit',
      label: t('xai_quota.monthly_credits'),
      remainingPercent: buildRemainingFromUsedPercent(billing.usedPercent),
      resetLabel: billing.billingPeriodEnd ? formatQuotaResetTime(billing.billingPeriodEnd) : '-',
      usageLabel: t('xai_quota.usage_amount', {
        remaining: formatXaiCurrency(remainingCents),
        limit: formatXaiCurrency(billing.monthlyLimitCents),
      }),
    });
  }

  if (billing.onDemandCapCents !== null && billing.onDemandCapCents > 0) {
    const onDemandRemainingCents =
      billing.onDemandUsedCents !== null
        ? Math.max(0, billing.onDemandCapCents - billing.onDemandUsedCents)
        : null;
    windows.push({
      id: 'pay-as-you-go',
      label: t('xai_quota.pay_as_you_go_label'),
      remainingPercent: buildRemainingFromUsedPercent(billing.onDemandUsedPercent),
      resetLabel: '-',
      usageLabel: t('xai_quota.usage_amount', {
        remaining: formatXaiCurrency(onDemandRemainingCents),
        limit: formatXaiCurrency(billing.onDemandCapCents),
      }),
    });
  }

  return windows;
};

export const getAccountQuotaProviderLabel = (
  provider: MonitoringAccountQuotaProvider,
  t: TFunction
) => {
  switch (provider) {
    case 'antigravity':
      return t('antigravity_quota.title');
    case 'claude':
      return t('claude_quota.title');
    case 'kimi':
      return t('kimi_quota.title');
    case 'xai':
      return t('xai_quota.title');
    case 'codex':
    default:
      return t('codex_quota.title');
  }
};

const getAccountQuotaEmptyMessage = (provider: MonitoringAccountQuotaProvider, t: TFunction) => {
  switch (provider) {
    case 'antigravity':
      return t('antigravity_quota.empty_models');
    case 'claude':
      return t('claude_quota.empty_windows');
    case 'kimi':
      return t('kimi_quota.empty_data');
    case 'xai':
      return t('xai_quota.empty_data');
    case 'codex':
    default:
      return t('codex_quota.empty_windows');
  }
};

const buildBaseAccountQuotaEntry = (
  target: MonitoringAccountQuotaTarget,
  t: TFunction,
  metaLabels: string[] = []
): Omit<AccountQuotaEntry, 'windows'> => {
  const providerLabel = getAccountQuotaProviderLabel(target.provider, t);
  return {
    key: target.key,
    provider: target.provider,
    providerLabel,
    authLabel: target.authLabel,
    fileName: target.fileName,
    planType: target.planType,
    metaLabels: [providerLabel, ...metaLabels].filter(Boolean),
    emptyMessage: getAccountQuotaEmptyMessage(target.provider, t),
  };
};

const stampAccountQuotaFetchTime = <T extends AccountQuotaEntry>(entry: T): T => ({
  ...entry,
  fetchedAtMs: Date.now(),
});

export const buildAccountQuotaErrorEntry = (
  target: MonitoringAccountQuotaTarget,
  error: string,
  t: TFunction
): AccountQuotaEntry => ({
  ...buildBaseAccountQuotaEntry(target, t),
  windows: [],
  error,
});

export const buildObservedCodexAccountQuotaEntry = (
  target: MonitoringAccountQuotaTarget,
  snapshot: UsageHeaderSnapshot | undefined,
  t: TFunction
): AccountQuotaEntry | null => {
  if (target.provider !== 'codex' || !hasUsageHeaderQuotaSignal(snapshot)) return null;
  const planType = target.planType ?? getHeaderSnapshotPlanType(snapshot) ?? null;
  const observedQuota = buildObservedCodexQuotaFromHeaderSnapshot(snapshot);
  const planLabel = getCodexPlanLabel(planType, t);
  const observedAtMs = readFiniteTimestamp(snapshot?.timestamp_ms) ?? undefined;
  const observedAt = observedAtMs
    ? formatInUtc8(observedAtMs, { dateStyle: 'medium', timeStyle: 'medium' })
    : '';
  const usedPercent = getHeaderSnapshotUsedPercent(snapshot);
  const recoverAtMS = getHeaderSnapshotRecoverAtMs(snapshot);
  const errorKind = getHeaderSnapshotErrorKind(snapshot);
  const errorCode = getHeaderSnapshotErrorCode(snapshot);
  const traceID = getHeaderSnapshotTraceId(snapshot);
  const metaLabels = [
    planLabel ? `${t('codex_quota.plan_label')}: ${planLabel}` : '',
    observedAt
      ? t('quota_management.observed_from_usage_headers_at', {
          time: observedAt,
          defaultValue: `Observed from latest usage response headers · ${observedAt}`,
        })
      : t('quota_management.observed_from_usage_headers', {
          defaultValue: 'Observed from latest usage response headers',
        }),
    [errorKind, errorCode].filter(Boolean).join(' / '),
    traceID ? `Trace: ${traceID}` : '',
  ].filter(Boolean);

  const observedWindows: CodexQuotaWindow[] = observedQuota?.payload
    ? buildCodexQuotaWindowInfos(observedQuota.payload, { planType }).map((window) => ({
        id: window.id,
        label: t(window.labelKey, window.labelParams),
        labelKey: window.labelKey,
        labelParams: window.labelParams,
        usedPercent: window.usedPercent,
        resetLabel: window.resetLabel,
        limitWindowSeconds: window.limitWindowSeconds,
      }))
    : [];
  const windows: AccountQuotaWindow[] =
    observedWindows.length > 0
      ? buildCodexAccountQuotaWindows(observedWindows, t)
      : usedPercent !== null || recoverAtMS
        ? [
            {
              id: 'usage-header-observed',
              label: t('codex_quota.observed_window', { defaultValue: 'Latest request' }),
              remainingPercent: buildRemainingFromUsedPercent(usedPercent),
              resetLabel: recoverAtMS
                ? formatInUtc8(recoverAtMS, {
                    year: 'numeric',
                    month: 'numeric',
                    day: 'numeric',
                    hour: 'numeric',
                    minute: 'numeric',
                    second: 'numeric',
                  })
                : '-',
              usageLabel:
                usedPercent !== null
                  ? t('monitoring.account_quota_observed_used', {
                      percent: `${Math.round(usedPercent)}%`,
                      defaultValue: `Observed used ${Math.round(usedPercent)}%`,
                    })
                  : null,
            },
          ]
        : [];

  return {
    ...buildBaseAccountQuotaEntry({ ...target, planType }, t, metaLabels),
    planType,
    windows,
    observedAtMs,
    observedFromUsageHeaders: true,
  };
};

export const requestAccountQuota = async (
  target: MonitoringAccountQuotaTarget,
  t: TFunction
): Promise<AccountQuotaEntry> => {
  switch (target.provider) {
    case 'antigravity': {
      const { groups } = await fetchAntigravityQuota(target.file, t);
      return stampAccountQuotaFetchTime({
        ...buildBaseAccountQuotaEntry(target, t),
        windows: buildAntigravityAccountQuotaWindows(groups),
      });
    }
    case 'claude': {
      const quota = await fetchClaudeQuota(target.file, t);
      const metaLabels: string[] = [];
      if (quota.planType) {
        metaLabels.push(`${t('claude_quota.plan_label')}: ${t(`claude_quota.${quota.planType}`)}`);
      }
      if (quota.extraUsage?.is_enabled) {
        metaLabels.push(
          `${t('claude_quota.extra_usage_label')}: $${(quota.extraUsage.used_credits / 100).toFixed(2)} / $${(quota.extraUsage.monthly_limit / 100).toFixed(2)}`
        );
      }
      return stampAccountQuotaFetchTime({
        ...buildBaseAccountQuotaEntry(target, t, metaLabels),
        planType: quota.planType ?? target.planType,
        windows: buildClaudeAccountQuotaWindows(quota.windows, t),
      });
    }
    case 'kimi': {
      const rows = await fetchKimiQuota(target.file, t);
      return stampAccountQuotaFetchTime({
        ...buildBaseAccountQuotaEntry(target, t),
        windows: buildKimiAccountQuotaWindows(rows, t),
      });
    }
    case 'xai': {
      const billing = await fetchXaiQuota(target.file, t);
      const metaLabels =
        billing.onDemandCapCents !== null
          ? [`${t('xai_quota.on_demand_cap')}: ${formatXaiCurrency(billing.onDemandCapCents)}`]
          : [];
      return stampAccountQuotaFetchTime({
        ...buildBaseAccountQuotaEntry(target, t, metaLabels),
        windows: buildXaiAccountQuotaWindows(billing, t),
      });
    }
    case 'codex':
    default: {
      const quota = await fetchCodexQuota(target.file, t);
      const planLabel = getCodexPlanLabel(quota.planType ?? target.planType, t);
      return stampAccountQuotaFetchTime({
        ...buildBaseAccountQuotaEntry(
          {
            ...target,
            planType: quota.planType ?? target.planType,
          },
          t,
          planLabel ? [`${t('codex_quota.plan_label')}: ${planLabel}`] : []
        ),
        planType: quota.planType ?? target.planType,
        windows: buildCodexAccountQuotaWindows(quota.windows, t),
      });
    }
  }
};

export const buildRealtimeLogRows = (rows: MonitoringEventRow[]): RealtimeLogRow[] => {
  const sortedAsc = [...rows].sort(
    (left, right) => left.timestampMs - right.timestampMs || left.id.localeCompare(right.id)
  );
  const metricsByStream = new Map<string, { total: number; success: number; pattern: boolean[] }>();

  const enriched = sortedAsc.map((row) => {
    const streamKey = [row.account, row.provider, row.model, row.channel].join('::');
    const previous = metricsByStream.get(streamKey) ?? { total: 0, success: 0, pattern: [] };
    const nextPattern = row.statsIncluded ? [...previous.pattern, !row.failed].slice(-10) : previous.pattern;
    const next = {
      total: previous.total + (row.statsIncluded ? 1 : 0),
      success: previous.success + (row.statsIncluded && !row.failed ? 1 : 0),
      pattern: nextPattern,
    };
    metricsByStream.set(streamKey, next);

    return {
      ...row,
      streamKey,
      requestCount: next.total,
      successRate: next.total > 0 ? next.success / next.total : 1,
      recentPattern: nextPattern,
    } satisfies RealtimeLogRow;
  });

  return enriched.sort(
    (left, right) =>
      right.timestampMs - left.timestampMs ||
      right.requestCount - left.requestCount ||
      right.id.localeCompare(left.id)
  );
};

export const formatAccountOverviewScopeText = (
  bounds: { startMs: number; endMs: number } | null,
  locale: string,
  t: TFunction
) => {
  if (!bounds) {
    return t('monitoring.account_overview_scope_current_filters');
  }

  const rangeLabel =
    Number.isFinite(bounds.startMs) && Number.isFinite(bounds.endMs)
      ? formatStatusWindowLabel(bounds.startMs, bounds.endMs, locale)
      : t('monitoring.range_all');

  return t('monitoring.account_overview_scope_range', { range: rangeLabel });
};

// 默认时间窗是 "today"，用户容易把"今天"数据误当成更长参考窗口(如 7 天)导致数字对不上。
// 在总计卡片区域标注当前生效的时间窗简称(与 chip 上文案一致，如"今天"/"7 天"），消除歧义。
const MONITORING_SUMMARY_RANGE_LABEL_KEYS: Record<MonitoringTimeRange, string> = {
  '1h': 'monitoring.range_1h',
  '3h': 'monitoring.range_3h',
  '24h': 'monitoring.range_24h',
  today: 'monitoring.range_today',
  yesterday: 'monitoring.range_yesterday',
  '7d': 'monitoring.range_7d',
  '14d': 'monitoring.range_14d',
  '30d': 'monitoring.range_30d',
  all: 'monitoring.range_all',
  custom: 'monitoring.range_custom',
};

// custom 档的紧凑标签：优先用描述符还原用户实际选择("最近 N 天/小时"或日期范围)；
// 没有描述符时(如首次进入、或旧持久化状态里只有 timeRange='custom' 没有描述符)回退到
// 笼统的"自定义"文案，保持向后兼容——不能因为加了描述符就让旧状态渲染出错误/空白文案。
export const formatMonitoringCustomRangeLabel = (
  descriptor: MonitoringCustomRangeDescriptor | null | undefined,
  locale: string,
  t: TFunction
): string => {
  if (!descriptor) return t('monitoring.range_custom');
  if (descriptor.mode === 'hours') {
    return t('monitoring.custom_hours_applied', { count: descriptor.hours });
  }
  if (descriptor.mode === 'days') {
    return t('monitoring.custom_days_applied', { count: descriptor.days });
  }
  return formatStatusWindowLabel(descriptor.startMs, descriptor.endMs, locale);
};

// 时间行"自定义"段专用的紧凑标签：与 caption 共用同一个描述符，但日期范围模式用更短的
// 月/日格式(如"07/01~07/14")而不是 formatStatusWindowLabel 的完整"月/日 时:分"格式，
// 避免撑破连体分段模块的单行布局。
export const formatMonitoringCustomRangeCompactLabel = (
  descriptor: MonitoringCustomRangeDescriptor | null | undefined,
  locale: string,
  t: TFunction
): string => {
  if (!descriptor) return t('monitoring.range_custom');
  if (descriptor.mode === 'hours') {
    return t('monitoring.custom_hours_compact', { count: descriptor.hours });
  }
  if (descriptor.mode === 'days') {
    return t('monitoring.custom_days_compact', { count: descriptor.days });
  }
  const dateOptions: Intl.DateTimeFormatOptions = { month: '2-digit', day: '2-digit' };
  const startLabel = formatInUtc8(descriptor.startMs, dateOptions, locale);
  const endLabel = formatInUtc8(descriptor.endMs, dateOptions, locale);
  return `${startLabel}~${endLabel}`;
};

export const formatMonitoringSummaryScopeText = (
  timeRange: MonitoringTimeRange,
  t: TFunction,
  customDescriptor?: MonitoringCustomRangeDescriptor | null,
  locale?: string
): string => {
  if (timeRange === 'custom') {
    return t('monitoring.summary_scope_current', {
      range: formatMonitoringCustomRangeLabel(customDescriptor, locale ?? 'zh-CN', t),
    });
  }
  return t('monitoring.summary_scope_current', {
    range: t(MONITORING_SUMMARY_RANGE_LABEL_KEYS[timeRange]),
  });
};

export interface MonitoringKpiLoadingState {
  /** 已有旧快照、且正在为「新 scope(切时间窗)」转场：变暗 + 「更新中」遮罩。 */
  kpiUpdating: boolean;
  /** 首屏还没有任何展示快照：渲染骨架占位。 */
  kpiFirstLoad: boolean;
}

// 统计卡片 loading 反馈派生（去闪烁核心）。
// 关键：kpiUpdating 用 overviewDataStale(只在切时间窗时为 true，同窗后台刷新恒 false)而不是
// monitoringLoading(每次后台刷新都翻 true)。这样同窗每 N 秒后台刷新不再让卡片变灰转圈，数值
// 静默原地更新(数据层已是 SWR，旧值保留到新值到手)；只有真正切换时间窗、且已有旧概览快照
// 可显示时，才对旧快照显示一次「更新中」。kpiFirstLoad 仍用 monitoringLoading，保持首屏骨架。
export const deriveMonitoringKpiLoadingState = ({
  monitoringLoading,
  overviewDataStale,
  hasPresentationSnapshot,
}: {
  monitoringLoading: boolean;
  overviewDataStale: boolean;
  hasPresentationSnapshot: boolean;
}): MonitoringKpiLoadingState => ({
  kpiUpdating: monitoringLoading && overviewDataStale && hasPresentationSnapshot,
  kpiFirstLoad: monitoringLoading && !hasPresentationSnapshot,
});
