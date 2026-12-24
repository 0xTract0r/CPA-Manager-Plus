import type { AnalyticsProgress } from '@/services/api/analyticsJob';
import type { RequestTelemetry } from '@/features/performance/types';
import type {
  ApiKeyAlias,
  MonitoringAnalyticsCoverage,
  ResponseHeaderMetadata,
} from '@/services/api/usageService';
import type { AuthFileItem } from '@/types/authFile';
import type { Config } from '@/types/config';
import type { ModelPrice } from '@/utils/usage';
import type { UsageTimeRangeValue } from '@/components/usage/timeRangePresets';
import type { MonitoringDataTab } from '../monitoringCenterUiState';

export type MonitoringChannelMeta = {
  key: string;
  name: string;
  baseUrl: string;
  host: string;
  disabled: boolean;
  authIndices: string[];
  modelNames: string[];
};

export type MonitoringAuthMeta = {
  authIndex: string;
  label: string;
  account: string;
  note?: string;
  email?: string;
  provider: string;
  status: string;
  disabled: boolean;
  unavailable: boolean;
  runtimeOnly: boolean;
  planType: string;
  updatedAt: string;
};

// 时间范围预设统一到共享的 hybrid 值空间（日历预设 today/yesterday/this_week/this_month/custom
// ∪ 一键滚动快捷档 1h/3h/24h/7d/14d/30d），
// 与分析页共用同一套 presets + UsageTimeRangeControl。原先 fork 独有的滚动档
// (1h/3h/24h/7d/14d/30d/all) 收敛进自定义弹层的快速选择(24h/7d/30d/6m)，不再作为顶层预设。
export type MonitoringTimeRange = UsageTimeRangeValue;

export type MonitoringCustomTimeRange = {
  startMs: number;
  endMs: number;
};

export type MonitoringStatusTone = 'good' | 'warn' | 'bad';

export type MonitoringStatusChip = {
  key: string;
  label: string;
  value: string;
  tone: MonitoringStatusTone;
};

export type MonitoringKpi = {
  key: string;
  label: string;
  value: number;
  meta: number;
};

export type MonitoringTimelinePoint = {
  label: string;
  requests: number;
  tokens: number;
  cost: number;
};

export type MonitoringModelShareRow = {
  model: string;
  requests: number;
  totalTokens: number;
  totalCost: number;
  successRate: number;
};

export type MonitoringChannelRow = {
  id: string;
  label: string;
  host: string;
  provider: string;
  planTypes: string[];
  disabled: boolean;
  authCount: number;
  modelCount: number;
  requests: number;
  failures: number;
  successRate: number;
  totalTokens: number;
  totalCost: number;
  averageLatencyMs: number | null;
  authLabels: string[];
};

export type MonitoringModelRow = {
  model: string;
  requests: number;
  failures: number;
  successRate: number;
  totalTokens: number;
  totalCost: number;
  averageLatencyMs: number | null;
  sources: number;
  channels: number;
};

export type MonitoringFailureSourceRow = {
  id: string;
  label: string;
  channel: string;
  failures: number;
  totalRequests: number;
  failureRate: number;
  lastSeenAt: number;
  averageLatencyMs: number | null;
};

export type MonitoringTaskBucketRow = {
  id: string;
  timestampMs: number;
  timestamp: string;
  source: string;
  sourceMasked: string;
  channel: string;
  authLabel: string;
  planType: string;
  calls: number;
  failedCalls: number;
  failed: boolean;
  modelsText: string;
  totalTokens: number;
  cachedTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalCost: number;
  averageLatencyMs: number | null;
  maxLatencyMs: number | null;
  endpointsText: string;
};

export type MonitoringFailureRow = {
  id: string;
  timestampMs: number;
  timestamp: string;
  model: string;
  source: string;
  channel: string;
  authIndex: string;
  latencyMs: number | null;
};

export type MonitoringEventRow = {
  conversationTitle?: string;
  conversationMode?: string;
  conversationFixed?: boolean;
  telemetry?: RequestTelemetry;
  id: string;
  timestamp: string;
  timestampMs: number;
  dayKey: string;
  hourLabel: string;
  model: string;
  requestedModel?: string;
  resolvedModel?: string;
  responseModel?: string;
  sessionId?: string;
  parentSessionId?: string;
  accessTokenSha256?: string;
  generate?: boolean;
  stream?: boolean;
  endpoint: string;
  endpointMethod: string;
  endpointPath: string;
  clientIp?: string;
  xForwardedFor?: string;
  userAgent?: string;
  sourceKey: string;
  source: string;
  sourceIdentity?: string;
  sourceHashIdentity?: string;
  sourceMasked: string;
  account: string;
  accountIdentity?: string;
  accountMasked: string;
  accountNote?: string;
  authIndex: string;
  authIndexIdentity?: string;
  authIndexMasked: string;
  authLabel: string;
  authLabelIdentity?: string;
  accountId?: string;
  projectId: string;
  apiKeyHash: string;
  apiKeyLabel: string;
  apiKeyMasked: string;
  provider: string;
  serverAttributionFiltered?: boolean;
  providerIdentity?: string;
  authProviderSnapshot?: string;
  planType: string;
  channel: string;
  channelHost: string;
  channelDisabled: boolean;
  failed: boolean;
  statsIncluded: boolean;
  latencyMs: number | null;
  ttftMs: number | null;
  tokensPerSecond: number | null;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cachedTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalTokens: number;
  costPriced?: boolean;
  totalCost: number;
  reasoningEffort?: string;
  serviceTier?: string;
  requestServiceTier?: string;
  responseServiceTier?: string;
  executorType?: string;
  failStatusCode?: number | null;
  failSummary?: string;
  responseMetadata?: ResponseHeaderMetadata;
  headerQuotaRecoverAtMs?: number | null;
  headerQuotaUsedPercent?: number | null;
  headerQuotaPlanType?: string;
  headerErrorKind?: string;
  headerErrorCode?: string;
  headerTraceId?: string;
  /** core 稳定 request_id，用于「查看原始请求」按 id 取回原始日志；缺失时该行不可溯源。 */
  requestId?: string;
  taskKey: string;
  searchText: string;
};

export type MonitoringSummary = {
  cacheHitTokens?: number;
  cacheInputTokens?: number;
  totalCalls: number;
  successCalls: number;
  failureCalls: number;
  successRate: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cachedTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  cacheHitRate?: number;
  totalTokens: number;
  totalCost: number;
  averageLatencyMs: number | null;
  rpm30m: number;
  tpm30m: number;
  avgDailyRequests: number;
  avgDailyTokens: number;
  approxTasks: number;
  approxTaskFailures: number;
  approxTaskSuccessRate: number;
  zeroTokenCalls: number;
  zeroTokenModels: string[];
};

export type MonitoringAccountModelSpendRow = {
  model: string;
  totalCalls: number;
  successCalls: number;
  failureCalls: number;
  successRate: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalTokens: number;
  totalCost: number;
  lastSeenAt: number;
};

export type MonitoringAccountRow = {
  id: string;
  account: string;
  provider?: string;
  filterValue?: string;
  /** focus/group token 行对应的旧口径选择器，仅用于选项去重。 */
  legacyFilterValue?: string;
  /** 服务端本轮返回的 opaque 聚焦 token（原样）。 */
  accountFocusId?: string;
  displayAccount: string;
  accountMasked: string;
  authLabels: string[];
  authIndices: string[];
  sourceKeys?: string[];
  channels: string[];
  /** Raw provider plan values; presentation is resolved at the UI boundary. */
  planTypes?: string[];
  totalCalls: number;
  successCalls: number;
  failureCalls: number;
  successRate: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalTokens: number;
  totalCost: number;
  averageLatencyMs: number | null;
  lastSeenAt: number;
  recentPattern: boolean[];
  models: MonitoringAccountModelSpendRow[];
};

export type MonitoringApiKeyModelSpendRow = MonitoringAccountModelSpendRow;

export type MonitoringApiKeyRow = {
  id: string;
  apiKeyHash: string;
  apiKeyLabel: string;
  apiKeyMasked: string;
  apiKeyCopyValue?: string;
  isUnknown: boolean;
  authLabels: string[];
  sourceLabels: string[];
  channels: string[];
  totalCalls: number;
  successCalls: number;
  failureCalls: number;
  successRate: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalTokens: number;
  totalCost: number;
  averageLatencyMs: number | null;
  lastSeenAt: number;
  models: MonitoringApiKeyModelSpendRow[];
};

export type MonitoringFilterOptions = {
  accountRows: MonitoringAccountRow[];
  apiKeyRows: MonitoringApiKeyRow[];
  accountCount?: number;
  apiKeyCount?: number;
  providers: string[];
  models: string[];
  channels: string[];
  headerTraceIds: string[];
};

export type MonitoringRealtimeRow = {
  id: string;
  account: string;
  accountMasked: string;
  authLabel: string;
  authIndexMasked: string;
  provider: string;
  requestType: string;
  model: string;
  channel: string;
  latestFailed: boolean;
  successRate: number;
  totalCalls: number;
  successCalls: number;
  failureCalls: number;
  averageLatencyMs: number | null;
  latestLatencyMs: number | null;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalTokens: number;
  totalCost: number;
  lastSeenAt: number;
  recentPattern: boolean[];
};

export type MonitoringMetadata = {
  totalAuthFiles: number;
  activeAuthFiles: number;
  unavailableAuthFiles: number;
  runtimeOnlyAuthFiles: number;
  totalChannels: number;
  enabledChannels: number;
  configuredModels: number;
  planTypes: string[];
};

export interface MonitoringScopeFilters {
  sessionId?: string;
  unresolvedModel?: string;
  authIndex?: string;
  requestId?: string;
  resolvedModel?: string;
  account?: string;
  provider?: string;
  authFile?: string;
  projectId?: string;
  requestType?: string;
  model?: string;
  channel?: string;
  apiKeyHash?: string;
  status?: 'all' | 'success' | 'failed';
  minLatencyMs?: number;
  cacheStatus?: string;
  headerTraceId?: string;
  // G2b "低命中率全量筛" 阈值：开启后下推到后端 SQL 层做全量筛选（而非仅对已加载分页
  // 本地过滤）。undefined/未开启时不筛选。
  maxCacheHitRate?: number;
}

export interface UseMonitoringDataParams {
  usage?: unknown;
  config: Config | null | undefined;
  connectionScopeKey?: string | null;
  modelPrices: Record<string, ModelPrice>;
  apiKeyAliases?: ApiKeyAlias[];
  timeRange: MonitoringTimeRange;
  customTimeRange?: MonitoringCustomTimeRange | null;
  searchQuery: string;
  searchApiKeyHash?: string;
  scopeFilters?: MonitoringScopeFilters;
  activeDataTab?: MonitoringDataTab;
}

export interface UseMonitoringDataReturn {
  overview: {
    loading: boolean;
    hasData: boolean;
    error: string;
    progress?: AnalyticsProgress;
    cancelled?: boolean;
    cancel: () => void;
    retry: () => void;
  };
  loading: boolean;
  error: string;
  authFiles: AuthFileItem[];
  authFilesLoaded: boolean;
  channels: MonitoringChannelMeta[];
  channelsLoaded: boolean;
  summary: MonitoringSummary;
  coverage?: MonitoringAnalyticsCoverage;
  metadata: MonitoringMetadata;
  statusChips: MonitoringStatusChip[];
  timeline: MonitoringTimelinePoint[];
  timelineGranularity: 'hour' | 'day';
  hourlyDistribution: MonitoringTimelinePoint[];
  modelShareRows: MonitoringModelShareRow[];
  channelRows: MonitoringChannelRow[];
  modelRows: MonitoringModelRow[];
  failureSourceRows: MonitoringFailureSourceRow[];
  taskBuckets: MonitoringTaskBucketRow[];
  recentFailures: MonitoringFailureRow[];
  accountRows: MonitoringAccountRow[];
  apiKeyRows: MonitoringApiKeyRow[];
  filterOptions: MonitoringFilterOptions;
  filteredRows: MonitoringEventRow[];
  eventsHasMore: boolean;
  eventsLoadingMore: boolean;
  eventsRetentionLimited: boolean;
  eventsTotalCount: number;
  eventsLoadedCount: number;
  lastRefreshedAt: Date | null;
  isTransitioningScope: boolean;
  /**
   * 服务端精确聚焦 token 状态：none=未选 focus token；pending=能力/选项加载中；
   * active=本轮服务端确认并已下发；unavailable=旧服务/过期/被拒，需刷新账号列表重新选择。
   */
  accountFocusState?: 'none' | 'pending' | 'active' | 'unavailable' | 'unsupported';
  // 仅在「切时间窗」转场时为 true(同窗后台刷新恒 false)，供 KPI 卡片「更新中」遮罩判定。
  overviewDataStale: boolean;
  hasPresentationSnapshot: boolean;
  refreshTitles: () => void;
  refreshMeta: (
    showLoading?: boolean,
    options?: { forceOverview?: boolean }
  ) => Promise<MonitoringMetaPayload | null>;
  loadMoreEvents: () => void;
}

export type MonitoringMetaPayload = {
  authFiles: AuthFileItem[];
  authFilesLoaded?: boolean;
  channels: MonitoringChannelMeta[];
  channelsLoaded?: boolean;
  error: string;
  authFailed?: boolean;
  channelsFailed?: boolean;
};
