import { usePageTransitionLayer } from '@/components/common/PageTransitionLayer';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMonitoringAnalytics } from '@/features/monitoring/hooks/useMonitoringAnalytics';
import { useUsageData } from '@/features/monitoring/hooks/useUsageData';
import { buildApiKeyDisplayMap } from '@/features/monitoring/model/apiKeys';
import { buildMonitoringAuthMetaMap } from '@/features/monitoring/model/authMeta';
import { readString } from '@/features/monitoring/model/base';
import type { MonitoringChannelMeta } from '@/features/monitoring/model/types';
import { loadMonitoringMetaPayload } from '@/features/monitoring/services/monitoringMetaService';
import { useTimezone } from '@/hooks';
import type { MonitoringAnalyticsFilters } from '@/services/api/usageService';
import { useConfigStore } from '@/stores';
import type { AuthFileItem } from '@/types/authFile';
import type { CredentialInfo } from '@/types/sourceInfo';
import { buildSourceInfoMap } from '@/utils/sourceResolver';
import { normalizeAuthIndex } from '@/utils/usage';
import {
  findAuthIndicesMatchingIdentityQuery,
  resolveAuthFileAccountIdentity,
  withIdentitySearchAuthIndices,
} from '@/utils/accountIdentity';
import {
  adaptUsageAnalyticsData,
  analyzeUsageBucket,
  buildSelectedApiKeyTrendSeries,
  buildSelectedCredentialTrendSeries,
  buildCredentialQuotaRows,
  buildEntityTrendSeries,
  buildKeyAnomalies,
  buildUsageInsights,
  buildUsageHeatmap,
  buildUsageHeatmapCellDetail,
  buildUsageHeatmapCellDateOptions,
  buildUsageHeatmapHighlights,
  buildUsageHeatmapRangeContext,
  buildUsageMatrix,
  buildUsageSummaryDelta,
  buildUsageAnalyticsFilters,
  buildUsageAnalyticsFilterSelectorsInclude,
  buildUsageAnalyticsInclude,
  buildUsageTimeline,
  getSelectableApiKeyHash,
  getUsageRangeBounds,
  resolveUsageGranularity,
  USAGE_ANALYTICS_DEFAULT_FILTERS,
  USAGE_MODEL_DISPLAY_LIMIT,
  type UsageMatrixDimension,
  type UsageMatrixMetricKey,
  type UsageTrendMetricKey,
  type UsageAnalyticsFiltersState,
  type UsageAnalyticsTab,
  type UsageAnalyticsTimeRange,
  type UsageSelectedFilterKey,
  type UsageAnomalyAnalysis,
  type UsageHeatmapCellSelection,
  type UsageHeatmapDateOption,
  type UsageHeatmapMetricKey,
  type UsageHeatmapScaleMode,
  type UsageTimelinePoint,
  type UsageCredentialDisplayContext,
} from './usageAnalyticsModel';
import {
  buildUsageAnalyticsSearchParams,
  buildUsageAnalyticsUiStateFromSearchParams,
  readUsageAnalyticsUiState,
  writeUsageAnalyticsUiState,
  type UsageAnalyticsUiState,
} from './usageAnalyticsUiState';

const USAGE_SEARCH_DEBOUNCE_MS = 350;
const USAGE_HEATMAP_ALL_DATES_KEY = 'all';

type UsageAnalyticsMonitoringMeta = {
  authFiles: AuthFileItem[];
  channels: MonitoringChannelMeta[];
};

const EMPTY_USAGE_ANALYTICS_MONITORING_META: UsageAnalyticsMonitoringMeta = {
  authFiles: [],
  channels: [],
};

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debouncedValue, setDebouncedValue] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedValue(value), delayMs);
    return () => clearTimeout(timer);
  }, [delayMs, value]);

  return debouncedValue;
}

// 仅在同一页面会话内保留用户明确选择后台继续的滚动时间锚点。
let pendingSnapshot: { time: number; expires: number; tab: string; range: string } | undefined;

export function useUsageAnalytics() {
  const transitionLayer = usePageTransitionLayer();
  const isCurrentLayer = transitionLayer?.isCurrentLayer !== false;
  const config = useConfigStore((state) => state.config);
  const { apiKeyAliases, loadApiKeyAliases } = useUsageData({ loadUsageEvents: false });
  const [monitoringMeta, setMonitoringMeta] = useState<UsageAnalyticsMonitoringMeta>(
    EMPTY_USAGE_ANALYTICS_MONITORING_META
  );
  const [searchParams, setSearchParams] = useSearchParams();
  const [initialUiState] = useState<UsageAnalyticsUiState>(() =>
    buildUsageAnalyticsUiStateFromSearchParams(searchParams, readUsageAnalyticsUiState())
  );
  const [filters, setFiltersState] = useState<UsageAnalyticsFiltersState>(() => ({
    ...initialUiState.filters,
    performanceView: 'overview',
    apiKeyHash: getSelectableApiKeyHash(initialUiState.filters.apiKeyHash) || 'all',
  }));
  const [activeTabState, setActiveTabState] = useState<UsageAnalyticsTab>(
    () => initialUiState.activeTab
  );
  const fastAuthIndexRef = useRef(
    initialUiState.activeTab === 'codexFast' ? initialUiState.filters.authIndex || 'all' : 'all'
  );
  const [nowMs, setNowMs] = useState(() =>
    pendingSnapshot && pendingSnapshot.expires > Date.now() && pendingSnapshot.tab === activeTabState &&
    pendingSnapshot.range === filters.timeRange ? pendingSnapshot.time : getLocalSnapshotTime() ?? Date.now()
  );
  const [selectedBucketMs, setSelectedBucketMs] = useState<number | null>(null);
  const [selectedModelId, setSelectedModelId] = useState('');
  const [selectedApiKeyHash, setSelectedApiKeyHash] = useState('');
  const [selectedCredentialId, setSelectedCredentialId] = useState('');
  const [trendMetric, setTrendMetric] = useState<UsageTrendMetricKey>('requestCount');
  const [matrixDimension, setMatrixDimension] = useState<UsageMatrixDimension>('apiKeyModel');
  const [matrixMetric, setMatrixMetric] = useState<UsageMatrixMetricKey>('requestCount');
  const [heatmapMetric, setHeatmapMetric] = useState<UsageHeatmapMetricKey>('requestCount');
  const [heatmapScaleMode, setHeatmapScaleMode] = useState<UsageHeatmapScaleMode>('absolute');
  const [selectedHeatmapDateKey, setSelectedHeatmapDateKey] = useState(USAGE_HEATMAP_ALL_DATES_KEY);
  const [selectedHeatmapCell, setSelectedHeatmapCell] = useState<UsageHeatmapCellSelection | null>(
    null
  );
  // 用量分析的热力图分桶/展示时区改由全局时区配置驱动（默认 UTC+8/Asia/Shanghai），
  // 与其余前端时间展示统一；TZ2 切换时区后本 hook 随全局配置重渲染。
  // 注意：返回字段名保留 `browserTimeZone` 仅为兼容既有 props / 测试，语义已是「全局展示时区」。
  const { timeZone: browserTimeZone } = useTimezone();
  const apiKeyDisplayMap = useMemo(
    () => buildApiKeyDisplayMap(config?.apiKeys || [], apiKeyAliases || []),
    [apiKeyAliases, config?.apiKeys]
  );
  const loadMonitoringMeta = useCallback(async () => {
    const payload = await loadMonitoringMetaPayload(config);
    setMonitoringMeta({
      authFiles: payload.authFiles,
      channels: payload.channels,
    });
  }, [config]);
  useEffect(() => {
    let cancelled = false;
    loadMonitoringMetaPayload(config)
      .then((payload) => {
        if (cancelled) return;
        setMonitoringMeta({
          authFiles: payload.authFiles,
          channels: payload.channels,
        });
      })
      .catch(() => {
        if (!cancelled) {
          setMonitoringMeta(EMPTY_USAGE_ANALYTICS_MONITORING_META);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [config]);
  const authMetaMap = useMemo(
    () => buildMonitoringAuthMetaMap(monitoringMeta.authFiles),
    [monitoringMeta.authFiles]
  );
  const authFileMap = useMemo(() => {
    const map = new Map<string, CredentialInfo>();
    monitoringMeta.authFiles.forEach((entry) => {
      const authIndex = normalizeAuthIndex(entry['auth_index'] ?? entry.authIndex);
      if (!authIndex) return;
      map.set(authIndex, {
        name: resolveAuthFileAccountIdentity(entry).primary || authIndex,
        type: readString(entry.provider) || readString(entry.type),
      });
    });
    return map;
  }, [monitoringMeta.authFiles]);
  const sourceInfoMap = useMemo(
    () =>
      buildSourceInfoMap({
        geminiApiKeys: config?.geminiApiKeys || [],
        claudeApiKeys: config?.claudeApiKeys || [],
        codexApiKeys: config?.codexApiKeys || [],
        vertexApiKeys: config?.vertexApiKeys || [],
        openaiCompatibility: config?.openaiCompatibility || [],
      }),
    [config]
  );
  const channelByAuthIndex = useMemo(() => {
    const map = new Map<string, MonitoringChannelMeta>();
    monitoringMeta.channels.forEach((channel) => {
      channel.authIndices.forEach((authIndex) => {
        map.set(authIndex, channel);
      });
    });
    return map;
  }, [monitoringMeta.channels]);
  const credentialDisplayContext = useMemo<UsageCredentialDisplayContext>(
    () => ({
      authMetaMap,
      authFileMap,
      sourceInfoMap,
      channelByAuthIndex,
    }),
    [authFileMap, authMetaMap, channelByAuthIndex, sourceInfoMap]
  );
  const setActiveTab = useCallback((tab: UsageAnalyticsTab) => {
    if (tab === 'codexFast') {
      setFiltersState(current => {
        const candidate = current.authIndex || fastAuthIndexRef.current;
        const authIndex = monitoringMeta.authFiles.some(a =>
          String(a.auth_index ?? a.authIndex) === candidate && (a.provider || a.type) !== 'codex'
        ) ? 'all' : candidate || 'all';
        fastAuthIndexRef.current = authIndex;
        return {
          ...USAGE_ANALYTICS_DEFAULT_FILTERS,
          timeRange: current.timeRange,
          customRange: current.customRange,
          authIndex,
          provider: 'codex',
          fastMode: 'tier',
          fastMetric: 'end_to_end_tps',
        };
      });
    } else if (activeTabState === 'codexFast') {
      setFiltersState(current => {
        fastAuthIndexRef.current = current.authIndex || 'all';
        return {
          ...current,
          authIndex: undefined,
          performanceView: 'overview',
          provider: USAGE_ANALYTICS_DEFAULT_FILTERS.provider,
        };
      });
    }
    setActiveTabState(tab);
    writeUsageAnalyticsUiState({ activeTab: tab });
  }, [activeTabState, monitoringMeta.authFiles]);
  const fastAuthIndex = monitoringMeta.authFiles.some(a =>
    String(a.auth_index ?? a.authIndex) === filters.authIndex && (a.provider || a.type) !== 'codex'
  ) ? 'all' : filters.authIndex;
  const debouncedSearchQuery = useDebouncedValue(
    filters.searchQuery.trim(),
    USAGE_SEARCH_DEBOUNCE_MS
  );
  const identitySearchAuthIndices = useMemo(
    () => findAuthIndicesMatchingIdentityQuery(monitoringMeta.authFiles, debouncedSearchQuery),
    [debouncedSearchQuery, monitoringMeta.authFiles]
  );
  const applyIdentitySearchScope = useCallback(
    (base: MonitoringAnalyticsFilters): MonitoringAnalyticsFilters =>
      withIdentitySearchAuthIndices(base, identitySearchAuthIndices),
    [identitySearchAuthIndices]
  );
  const identitySearchFilters = useMemo(
    () => withIdentitySearchAuthIndices({}, identitySearchAuthIndices),
    [identitySearchAuthIndices]
  );

  const bounds = useMemo(() => getUsageRangeBounds(filters, nowMs), [filters, nowMs]);
  const heatmapRangeContext = useMemo(
    () => buildUsageHeatmapRangeContext(bounds, 'en-US', browserTimeZone),
    [bounds, browserTimeZone]
  );
  const heatmapDateOptions = useMemo(
    () => buildUsageHeatmapCellDateOptions(heatmapRangeContext, selectedHeatmapCell),
    [heatmapRangeContext, selectedHeatmapCell]
  );
  const selectedHeatmapDate = useMemo<UsageHeatmapDateOption | null>(
    () =>
      selectedHeatmapDateKey === USAGE_HEATMAP_ALL_DATES_KEY
        ? null
        : (heatmapDateOptions.find((option) => option.key === selectedHeatmapDateKey) ?? null),
    [heatmapDateOptions, selectedHeatmapDateKey]
  );
  const activeHeatmapDateKey = selectedHeatmapDate
    ? selectedHeatmapDateKey
    : USAGE_HEATMAP_ALL_DATES_KEY;
  const resolvedGranularity = useMemo(
    () => resolveUsageGranularity(filters, nowMs),
    [filters, nowMs]
  );
  const analyticsFilters = useMemo(
    () => activeTabState === 'codexFast'
      ? buildUsageAnalyticsFilters({ authIndex: fastAuthIndex, provider: 'codex' })
      : applyIdentitySearchScope(buildUsageAnalyticsFilters({
          ...filters, apiKeyHash: getSelectableApiKeyHash(filters.apiKeyHash) || 'all',
        })),
    [activeTabState, fastAuthIndex, applyIdentitySearchScope, filters]
  );

  const lastSearch = useRef(searchParams.toString());
  const pendingSearch = useRef<string | null>(null);
  useEffect(() => {
    if (!isCurrentLayer) return;
    const incomingSearch = searchParams.toString();
    if (incomingSearch !== lastSearch.current) {
      if (pendingSearch.current === incomingSearch) {
        lastSearch.current = incomingSearch;
        pendingSearch.current = null;
        return;
      }
      const incoming = buildUsageAnalyticsUiStateFromSearchParams(searchParams);
      let cancelled = false;
      queueMicrotask(() => {
        if (cancelled) return;
        lastSearch.current = incomingSearch;
        pendingSearch.current = null;
        setActiveTabState(incoming.activeTab);
        setFiltersState({ ...incoming.filters, performanceView: 'overview' });
      });
      return () => { cancelled = true; };
    }
    const nextState = { activeTab: activeTabState, filters };
    writeUsageAnalyticsUiState(nextState);
    const nextParams = buildUsageAnalyticsSearchParams(nextState);
    if (
      nextParams.toString() !== searchParams.toString() &&
      nextParams.toString() !== pendingSearch.current
    ) {
      pendingSearch.current = nextParams.toString();
      setSearchParams(nextParams, { replace: true });
    }
  }, [activeTabState, filters, searchParams, setSearchParams, isCurrentLayer]);
  const drilldownPreview = useMemo(() => {
    if (selectedBucketMs === null) return null;
    return {
      fromMs: selectedBucketMs,
      toMs:
        selectedBucketMs + (resolvedGranularity === 'day' ? 24 * 60 * 60 * 1000 : 60 * 60 * 1000),
      limit: 12,
    };
  }, [resolvedGranularity, selectedBucketMs]);
  const include = useMemo(
    () =>
      activeTabState === 'codexFast'
        ? {
            fast_impact: Boolean(fastAuthIndex && fastAuthIndex !== 'all'),
            granularity: resolvedGranularity,
          }
        : buildUsageAnalyticsInclude(activeTabState, resolvedGranularity, drilldownPreview),
    [
      activeTabState,
      drilldownPreview,
      resolvedGranularity,
      fastAuthIndex,
    ]
  );
  const fastImpactOptions = useMemo(
    () => ({ mode: 'tier', metric: 'end_to_end_tps' } as const),
    []
  );
  const dataScopeKey = useMemo(
    () =>
      JSON.stringify({
        fastView: filters.performanceView,
        fastImpactOptions,
        activeTab: activeTabState,
        bounds,
        drilldownPreview,
        filters: analyticsFilters,
        granularity: resolvedGranularity,
        searchQuery: debouncedSearchQuery,
      }),
    [
      activeTabState,
      filters.performanceView,
      fastImpactOptions,
      analyticsFilters,
      bounds,
      debouncedSearchQuery,
      drilldownPreview,
      resolvedGranularity,
    ]
  );

  const analytics = useMonitoringAnalytics({
    jobs: activeTabState !== 'codexFast',
    fromMs: activeTabState === 'codexFast' && !include.fast_impact ? null : bounds?.fromMs,
    toMs: bounds?.toMs,
    nowMs,
    dataScopeKey,
    fastImpactOptions: include.fast_impact ? fastImpactOptions : undefined,
    searchQuery: activeTabState === 'codexFast' ? '' : debouncedSearchQuery,
    filters: analyticsFilters,
    include,
    throttleMs: 0,
  });

  // 只有完整结果可以成为上一次成功快照。上期对比未完成时单独展示本期。
  const [lastGood, setLastGood] = useState<{
    data: NonNullable<typeof analytics.data>;
    tab: UsageAnalyticsTab;
    grain: string;
    timeRange: UsageAnalyticsTimeRange;
    session?: object;
  }>();
  if (!analytics.dataStale && analytics.data && analytics.data !== lastGood?.data) {
    setLastGood({
      data: analytics.data,
      tab: activeTabState,
      grain: resolvedGranularity,
      timeRange: filters.timeRange,
      session: analytics.session,
    });
  }
  const lastGoodAnalyticsData = lastGood && lastGood.session === analytics.session &&
    lastGood.tab === activeTabState && lastGood.grain === resolvedGranularity ? lastGood.data : null;
  const hasPreviousAnalyticsData = lastGoodAnalyticsData !== null;
  const backgroundAnchor = useRef<typeof pendingSnapshot>(undefined);
  useEffect(() => {
    backgroundAnchor.current = analytics.background && analytics.loading ?
      { time:nowMs, expires:Date.now()+15*60_000, tab:activeTabState,range:filters.timeRange } : undefined;
  }, [analytics.background,analytics.loading,nowMs,activeTabState,filters.timeRange]);
  useEffect(() => {
    pendingSnapshot=undefined;
    return () => {pendingSnapshot=backgroundAnchor.current;};
  }, []);
  const partial = analytics.progress?.partial;
  const isFirstLoad = analytics.loading && !hasPreviousAnalyticsData && !partial;
  const isUpdating = analytics.loading && hasPreviousAnalyticsData && !partial;
  const previousBounds = hasPreviousAnalyticsData && !partial &&
    (analytics.dataStale || analytics.loading || analytics.error || analytics.cancelled)
    ? analytics.dataBounds
    : undefined;

  const filterSelectorsInclude = useMemo(() => buildUsageAnalyticsFilterSelectorsInclude(), []);
  const filterSelectorsDataScopeKey = useMemo(
    () =>
      JSON.stringify({
        bounds,
        filters: identitySearchFilters,
        searchQuery: debouncedSearchQuery,
      }),
    [bounds, debouncedSearchQuery, identitySearchFilters]
  );
  const filterSelectorsAnalytics = useMonitoringAnalytics({
    jobs: true,
    fromMs: activeTabState === 'codexFast' ? null : bounds?.fromMs,
    toMs: bounds?.toMs,
    nowMs,
    dataScopeKey: filterSelectorsDataScopeKey,
    searchQuery: debouncedSearchQuery,
    filters: identitySearchFilters,
    include: filterSelectorsInclude,
    throttleMs: 0,
  });

  const heatmapDateInclude = useMemo(
    () => ({
      granularity: 'hour' as const,
      heatmap: true,
    }),
    []
  );
  const heatmapDateDataScopeKey = useMemo(
    () =>
      JSON.stringify({
        date: selectedHeatmapDate
          ? {
              fromMs: selectedHeatmapDate.fromMs,
              key: selectedHeatmapDate.key,
              toMs: selectedHeatmapDate.toMs,
            }
          : null,
        filters: analyticsFilters,
        searchQuery: debouncedSearchQuery,
      }),
    [analyticsFilters, debouncedSearchQuery, selectedHeatmapDate]
  );
  const heatmapDateAnalytics = useMonitoringAnalytics({
    fromMs: selectedHeatmapDate?.fromMs,
    toMs: selectedHeatmapDate?.toMs,
    nowMs,
    dataScopeKey: heatmapDateDataScopeKey,
    searchQuery: debouncedSearchQuery,
    filters: analyticsFilters,
    include: heatmapDateInclude,
    throttleMs: 0,
  });

  const analyticsData = partial ?? (analytics.dataStale ? lastGoodAnalyticsData : analytics.data);
  const filterSelectorsData = filterSelectorsAnalytics.dataStale
    ? null
    : filterSelectorsAnalytics.data;
  const adapted = useMemo(
    () =>
      adaptUsageAnalyticsData(
        analyticsData,
        resolvedGranularity,
        filters.apiKeyKeyword,
        apiKeyDisplayMap,
        credentialDisplayContext
      ),
    [
      analyticsData,
      apiKeyDisplayMap,
      credentialDisplayContext,
      filters.apiKeyKeyword,
      resolvedGranularity,
    ]
  );
  const heatmapDateData = heatmapDateAnalytics.dataStale ? null : heatmapDateAnalytics.data;
  const heatmapDateRows = useMemo(
    () => buildUsageHeatmap(heatmapDateData?.heatmap ?? [], apiKeyDisplayMap),
    [apiKeyDisplayMap, heatmapDateData]
  );
  const heatmapDetailSource = selectedHeatmapDate ? heatmapDateRows : adapted.heatmap;
  const heatmapDateRefreshing = Boolean(
    selectedHeatmapDate &&
    (heatmapDateAnalytics.loading ||
      heatmapDateAnalytics.dataStale ||
      (!heatmapDateAnalytics.data && !heatmapDateAnalytics.error))
  );
  const summaryDelta = useMemo(
    () => buildUsageSummaryDelta(adapted.summary, adapted.summaryComparison),
    [adapted.summary, adapted.summaryComparison]
  );

  const selectedBucket = useMemo(
    () =>
      selectedBucketMs === null
        ? null
        : (adapted.timeline.find((point) => point.bucketMs === selectedBucketMs) ?? null),
    [adapted.timeline, selectedBucketMs]
  );

  const anomalyAnalysis = useMemo<UsageAnomalyAnalysis | null>(
    () =>
      selectedBucketMs === null ? null : analyzeUsageBucket(adapted.timeline, selectedBucketMs),
    [adapted.timeline, selectedBucketMs]
  );

  const selectedModel =
    adapted.modelRows.find((row) => row.id === selectedModelId) ?? adapted.modelRows[0] ?? null;
  const selectedApiKey =
    (selectedApiKeyHash
      ? adapted.apiKeyRows.find(
          (row) => getSelectableApiKeyHash(row.apiKeyHash) === selectedApiKeyHash
        )
      : undefined) ??
    adapted.apiKeyRows.find((row) => Boolean(getSelectableApiKeyHash(row.apiKeyHash))) ??
    adapted.apiKeyRows[0] ??
    null;
  const selectedCredential =
    adapted.credentialRows.find((row) => row.id === selectedCredentialId) ??
    adapted.credentialRows[0] ??
    null;

  const trendModelSelection = activeTabState === 'models' ? selectedModelId : undefined;
  const modelTrendSeries = useMemo(
    () => buildEntityTrendSeries(
      adapted.modelRows,
      adapted.timeline,
      trendMetric,
      USAGE_MODEL_DISPLAY_LIMIT,
      adapted.modelRows,
      trendModelSelection
    ),
    [adapted.modelRows, adapted.timeline, trendMetric, trendModelSelection]
  );
  const apiKeyTrendRows = useMemo(
    () => adapted.apiKeyRows.filter((row) => Boolean(getSelectableApiKeyHash(row.apiKeyHash))),
    [adapted.apiKeyRows]
  );
  const apiKeyTrendSeries = useMemo(
    () =>
      buildEntityTrendSeries(apiKeyTrendRows, adapted.timeline, trendMetric, 4, adapted.apiKeyRows),
    [adapted.apiKeyRows, adapted.timeline, apiKeyTrendRows, trendMetric]
  );
  const selectedApiKeyFilterHash = getSelectableApiKeyHash(selectedApiKey?.apiKeyHash);
  const selectedApiKeyTimelineFilters = useMemo(
    () =>
      selectedApiKeyFilterHash
        ? applyIdentitySearchScope(
            buildUsageAnalyticsFilters({ ...filters, apiKeyHash: selectedApiKeyFilterHash })
          )
        : {},
    [applyIdentitySearchScope, filters, selectedApiKeyFilterHash]
  );
  const selectedApiKeyTimelineInclude = useMemo(
    () => ({
      granularity: resolvedGranularity,
      timeline: true,
    }),
    [resolvedGranularity]
  );
  const selectedApiKeyTimelineDataScopeKey = useMemo(
    () =>
      JSON.stringify({
        activeTab: activeTabState,
        bounds,
        filters: selectedApiKeyTimelineFilters,
        granularity: resolvedGranularity,
        searchQuery: debouncedSearchQuery,
        selectedApiKeyHash: selectedApiKeyFilterHash,
      }),
    [
      activeTabState,
      bounds,
      debouncedSearchQuery,
      resolvedGranularity,
      selectedApiKeyFilterHash,
      selectedApiKeyTimelineFilters,
    ]
  );
  const selectedApiKeyTimelineAnalytics = useMonitoringAnalytics({
    fromMs: activeTabState === 'apiKeys' && !analytics.cancelled && !analytics.dataStale && selectedApiKeyFilterHash ? bounds?.fromMs : undefined,
    toMs: activeTabState === 'apiKeys' && !analytics.cancelled && !analytics.dataStale && selectedApiKeyFilterHash ? bounds?.toMs : undefined,
    nowMs,
    dataScopeKey: selectedApiKeyTimelineDataScopeKey,
    searchQuery: debouncedSearchQuery,
    filters: selectedApiKeyTimelineFilters,
    include: selectedApiKeyTimelineInclude,
    throttleMs: 0,
  });
  const selectedApiKeyTimelineData = selectedApiKeyTimelineAnalytics.dataStale
    ? null
    : selectedApiKeyTimelineAnalytics.data;
  const selectedApiKeyTimeline = useMemo(
    () => buildUsageTimeline(selectedApiKeyTimelineData?.timeline ?? [], resolvedGranularity),
    [resolvedGranularity, selectedApiKeyTimelineData]
  );
  const selectedApiKeyTrendSeries = useMemo(
    () => buildSelectedApiKeyTrendSeries(selectedApiKey, selectedApiKeyTimeline, trendMetric),
    [selectedApiKey, selectedApiKeyTimeline, trendMetric]
  );
  const credentialTrendSeries = useMemo(
    () =>
      buildSelectedCredentialTrendSeries(
        selectedCredential,
        adapted.credentialTimeline,
        trendMetric
      ),
    [adapted.credentialTimeline, selectedCredential, trendMetric]
  );
  const heatmapDetail = useMemo(
    () => buildUsageHeatmapCellDetail(heatmapDetailSource, selectedHeatmapCell, heatmapMetric),
    [heatmapDetailSource, heatmapMetric, selectedHeatmapCell]
  );
  const heatmapHighlights = useMemo(
    () => buildUsageHeatmapHighlights(adapted.heatmap),
    [adapted.heatmap]
  );
  const matrix = useMemo(
    () =>
      buildUsageMatrix({
        apiKeyRows: adapted.apiKeyRows,
        credentialRows: adapted.credentialRows,
        dimension: matrixDimension,
        metric: matrixMetric,
      }),
    [adapted.apiKeyRows, adapted.credentialRows, matrixDimension, matrixMetric]
  );
  const keyAnomalies = useMemo(() => buildKeyAnomalies(adapted.apiKeyRows), [adapted.apiKeyRows]);
  const credentialAnomalies = useMemo(
    () => buildKeyAnomalies(adapted.credentialRows),
    [adapted.credentialRows]
  );
  const credentialQuotaRows = useMemo(
    () => buildCredentialQuotaRows(adapted.credentialRows, nowMs),
    [adapted.credentialRows, nowMs]
  );
  const insights = useMemo(
    () =>
      buildUsageInsights({
        apiKeyRows: adapted.apiKeyRows,
        credentialRows: adapted.credentialRows,
        modelRows: adapted.modelRows,
        providerRows: adapted.providerRows,
        summary: adapted.summary,
      }),
    [
      adapted.apiKeyRows,
      adapted.credentialRows,
      adapted.modelRows,
      adapted.providerRows,
      adapted.summary,
    ]
  );
  const setFilters = useCallback((patch: Partial<UsageAnalyticsFiltersState>) => {
    if (activeTabState === 'codexFast' && patch.authIndex !== undefined) {
      fastAuthIndexRef.current = patch.authIndex || 'all';
    }
    setFiltersState((current) => {
      const next = {
        ...current,
        ...patch,
        ...(patch.apiKeyHash === undefined
          ? {}
          : { apiKeyHash: getSelectableApiKeyHash(patch.apiKeyHash) || 'all' }),
      };
      writeUsageAnalyticsUiState({ filters: next });
      return next;
    });
    setSelectedBucketMs(null);
    setSelectedHeatmapDateKey(USAGE_HEATMAP_ALL_DATES_KEY);
    setSelectedHeatmapCell(null);
  }, [activeTabState]);

  const resetFilters = useCallback(() => {
    if (activeTabState === 'codexFast') fastAuthIndexRef.current = 'all';
    setFiltersState(USAGE_ANALYTICS_DEFAULT_FILTERS);
    writeUsageAnalyticsUiState({ filters: USAGE_ANALYTICS_DEFAULT_FILTERS });
    setSelectedBucketMs(null);
    setSelectedHeatmapDateKey(USAGE_HEATMAP_ALL_DATES_KEY);
    setSelectedHeatmapCell(null);
  }, [activeTabState]);

  const clearFilter = useCallback((key: UsageSelectedFilterKey) => {
    setFiltersState((current) => {
      const next = {
        ...current,
        [key]: 'all',
      };
      writeUsageAnalyticsUiState({ filters: next });
      return next;
    });
    setSelectedBucketMs(null);
    setSelectedHeatmapDateKey(USAGE_HEATMAP_ALL_DATES_KEY);
    setSelectedHeatmapCell(null);
  }, []);

  const selectBucket = useCallback((point: UsageTimelinePoint | null) => {
    setSelectedBucketMs(point?.bucketMs ?? null);
  }, []);

  const selectHeatmapCell = useCallback((cell: UsageHeatmapCellSelection | null) => {
    setSelectedHeatmapCell(cell);
    setSelectedHeatmapDateKey(USAGE_HEATMAP_ALL_DATES_KEY);
  }, []);

  const selectHeatmapDate = useCallback((key: string) => {
    setSelectedHeatmapDateKey(key || USAGE_HEATMAP_ALL_DATES_KEY);
  }, []);

  const selectApiKeyHash = useCallback((hash: string) => {
    setSelectedApiKeyHash(getSelectableApiKeyHash(hash));
  }, []);

  const refresh = useCallback(() => {
    pendingSnapshot = undefined;
    const nextTime = getLocalSnapshotTime() ?? Date.now();
    setNowMs(nextTime);
    void loadApiKeyAliases();
    void loadMonitoringMeta();
    // 新的时间锚点会自动发请求，避免先强刷一次旧时间范围。
    if (analytics.cancel && nextTime !== nowMs) return;
    void analytics.refresh({ force: true });
    void filterSelectorsAnalytics.refresh({ force: true });
    if (selectedApiKeyTimelineAnalytics.enabled) {
      void selectedApiKeyTimelineAnalytics.refresh({ force: true });
    }
    if (selectedHeatmapDate) {
      void heatmapDateAnalytics.refresh({ force: true });
    }
  }, [
    nowMs,
    analytics,
    filterSelectorsAnalytics,
    heatmapDateAnalytics,
    loadApiKeyAliases,
    loadMonitoringMeta,
    selectedApiKeyTimelineAnalytics,
    selectedHeatmapDate,
  ]);

  return {
    filters,
    setFilters,
    resetFilters,
    clearFilter,
    activeTab: activeTabState,
    setActiveTab,
    bounds,
    resolvedGranularity,
    loading: analytics.loading,
    isUpdating,
    isFirstLoad,
    progress: analytics.progress,
    cancelled: analytics.cancelled,
    background: analytics.background,
    previousBounds,
    previousTimeRange: previousBounds ? lastGood?.timeRange : undefined,
    noSnapshot: !hasPreviousAnalyticsData && !partial,
    selectorError: filterSelectorsAnalytics.error,
    keepRunning: () => {
      analytics.keepRunning?.();
      filterSelectorsAnalytics.keepRunning?.();
    },
    cancelAnalysis: () => {
      pendingSnapshot=undefined;
      analytics.cancel?.();
      filterSelectorsAnalytics.cancel?.();
      selectedApiKeyTimelineAnalytics.cancel?.();
      heatmapDateAnalytics.cancel?.();
    },
    retryAnalysis: () => {
      void analytics.refresh({force:true,retry:true});
      if (filterSelectorsAnalytics.cancelled) void filterSelectorsAnalytics.refresh({force:true});
    },
    retrySelectors: () => void filterSelectorsAnalytics.refresh({force:true,retry:true}),
    error: analytics.error,
    enabled: analytics.enabled,
    apiKeyDisplayMap,
    unavailableReason: analytics.unavailableReason,
    lastRefreshedAt: analytics.lastRefreshedAt,
    refresh,
    fastImpact: analyticsData?.fast_impact,
    fastFilters: {
      ...USAGE_ANALYTICS_DEFAULT_FILTERS, authIndex: fastAuthIndex, provider: 'codex',
      timeRange: filters.timeRange, customRange: filters.customRange,
      fastMode: 'tier' as const, fastMetric: 'end_to_end_tps' as const,
    },
    performance: analyticsData?.performance,
    performanceAuthFiles: monitoringMeta.authFiles,
    performanceAccountSnapshots: analyticsData?.account_stats,
    summary: adapted.summary,
    summaryDelta,
    timeline: adapted.timeline,
    modelRows: adapted.modelRows,
    apiKeyRows: adapted.apiKeyRows,
    credentialRows: adapted.credentialRows,
    allCredentialRows: adapted.credentialRows,
    providerRows: adapted.providerRows,
    heatmap: adapted.heatmap,
    heatmapMetric,
    setHeatmapMetric,
    heatmapScaleMode,
    setHeatmapScaleMode,
    heatmapDateOptions,
    selectedHeatmapDateKey: activeHeatmapDateKey,
    selectHeatmapDate,
    heatmapDateLoading: heatmapDateRefreshing,
    heatmapDateError: selectedHeatmapDate ? heatmapDateAnalytics.error : '',
    selectedHeatmapCell,
    selectHeatmapCell,
    heatmapDetail,
    heatmapHighlights,
    browserTimeZone,
    matrix,
    matrixDimension,
    setMatrixDimension,
    matrixMetric,
    setMatrixMetric,
    trendMetric,
    setTrendMetric,
    modelTrendSeries,
    apiKeyTrendSeries,
    selectedApiKeyTrendSeries,
    credentialTrendSeries,
    keyAnomalies,
    credentialAnomalies,
    credentialQuotaRows,
    insights,
    anomalyPoints: adapted.anomalyPoints,
    drilldownPreview: adapted.drilldownPreview,
    filterOptions: filterSelectorsData?.filter_options ?? adapted.filterOptions,
    selectedBucket,
    selectBucket,
    anomalyAnalysis,
    selectedModel,
    setSelectedModelId,
    selectedApiKey,
    setSelectedApiKeyHash: selectApiKeyHash,
    selectedCredential,
    setSelectedCredentialId,
  };
}
import { getLocalSnapshotTime } from '@/utils/localSnapshot';
