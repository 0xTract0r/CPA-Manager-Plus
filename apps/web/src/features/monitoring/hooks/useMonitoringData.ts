import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTimezone } from '@/hooks/useTimezone';
import type { MonitoringAnalyticsEventRow } from '@/services/api/usageService';
import type { AuthFileItem } from '@/types/authFile';
import type { CredentialInfo } from '@/types/sourceInfo';
import { buildSourceInfoMap } from '@/utils/sourceResolver';
import { collectUsageDetailsWithEndpoint, normalizeAuthIndex } from '@/utils/usage';
import {
  findAuthIndicesMatchingIdentityQuery,
  resolveAuthFileAccountIdentity,
  withIdentitySearchAuthIndices,
} from '@/utils/accountIdentity';
import { readString } from '../model/base';
import { buildApiKeyDisplayMap } from '../model/apiKeys';
import { buildMonitoringAuthMetaMap } from '../model/authMeta';
import { getRangeBounds, shouldUseHourlyTimeline } from '../model/range';
import {
  advanceOverviewClock,
  createOverviewClock,
  type OverviewClockState,
} from '../model/overviewRefreshGate';
import {
  buildChannelRows,
  buildFailureRows,
  buildFailureSourceRows,
  buildHourlyDistribution,
  buildModelRows,
  buildModelShareRows,
  buildStatusChips,
  buildTaskBuckets,
  buildTimeline,
} from '../model/chartBuilders';
import {
  buildAnalyticsFilters,
  buildMonitoringChannelIndex,
  readMonitoringAccountFocusId,
  isMonitoringUnsupportedFocusFilterValue,
  buildAccountRowsFromAnalytics,
  buildApiKeyRowsFromAnalytics,
  buildChannelRowsFromAnalytics,
  buildFailureRowsFromAnalytics,
  buildFailureSourceRowsFromAnalytics,
  buildFilterOptionsFromAnalytics,
  buildHourlyDistributionFromAnalytics,
  buildModelRowsFromAnalytics,
  buildModelShareRowsFromAnalytics,
  buildSummaryFromAnalytics,
  buildTaskBucketsFromAnalytics,
  buildTimelineFromAnalytics,
  buildUsageDetailsFromAnalyticsEvents,
  mergeAnalyticsEventItems,
} from '../model/analyticsAdapters';
import { buildEventRows } from '../model/eventRows';
import {
  buildMonitoringFilterSelectorsScopeKey,
  buildMonitoringFilterSelectorsInclude,
  collectIssuedAccountFocusIds,
  intersectMonitoringFocusWindow,
  markOnlineAccountRowsFailClosed,
  resolveMonitoringAccountFocusState,
  type MonitoringFocusWindow,
  mergeMonitoringAccountOptionRows,
} from '../model/monitoringAnalyticsModel';
import {
  buildAccountRows,
  buildApiKeyRows,
  buildMonitoringSummary,
  buildRangeFilteredRows,
  buildScopeFilteredRows,
  shouldIncludeInStats,
} from '../model/rowBuilders';
import type {
  MonitoringAuthMeta,
  MonitoringApiKeyRow,
  MonitoringChannelMeta,
  MonitoringFilterOptions,
  MonitoringMetadata,
  UseMonitoringDataParams,
  UseMonitoringDataReturn,
} from '../model/types';
import type { MonitoringMetaPayload } from '../model/types';
import { loadMonitoringMetaPayload } from '../services/monitoringMetaService';
import { useMonitoringAnalytics } from './useMonitoringAnalytics';

export type {
  MonitoringAccountModelSpendRow,
  MonitoringAccountRow,
  MonitoringApiKeyModelSpendRow,
  MonitoringApiKeyRow,
  MonitoringChannelMeta,
  MonitoringChannelRow,
  MonitoringCustomTimeRange,
  MonitoringEventRow,
  MonitoringFailureRow,
  MonitoringFailureSourceRow,
  MonitoringKpi,
  MonitoringMetadata,
  MonitoringModelRow,
  MonitoringModelShareRow,
  MonitoringRealtimeRow,
  MonitoringScopeFilters,
  MonitoringStatusChip,
  MonitoringStatusTone,
  MonitoringSummary,
  MonitoringTaskBucketRow,
  MonitoringTimeRange,
  MonitoringTimelinePoint,
  UseMonitoringDataParams,
  UseMonitoringDataReturn,
} from '../model/types';
export { buildApiKeyDisplayMap } from '../model/apiKeys';
export { buildMonitoringAuthMetaMap } from '../model/authMeta';
export { getRangeBounds } from '../model/range';
export {
  buildAccountRows,
  buildApiKeyRows,
  buildMonitoringSummary,
  buildRangeFilteredRows,
  buildScopeFilteredRows,
  buildRealtimeMonitorRows,
} from '../model/rowBuilders';

const MONITORING_EVENTS_PAGE_LIMIT = 500;
export const MONITORING_EVENTS_RETENTION_LIMIT = 2_000;
// 事件明细分页(events_page)体积大(500 条/页可达约 1.9MB)，从首屏聚合请求中拆出，
// 用独立的 useMonitoringAnalytics 实例单独请求，避免拖慢首屏概览面板(KPI/图表)。
// 拆分后的请求耗时更长（大范围/慢查询），超时相应调大到 60s，与 usageService 默认
// 的 30s 通用超时区分开，只影响这一个较重的分页请求。
const MONITORING_EVENTS_REQUEST_TIMEOUT_MS = 60 * 1000;
const MONITORING_PRESENTATION_CACHE_LIMIT = 4;
const EMPTY_MONITORING_ANALYTICS_EVENT_ROWS: MonitoringAnalyticsEventRow[] = [];

interface MonitoringEventsPageState {
  scopeKey: string;
  beforeMs: number | null;
  beforeId: number | null;
  items: MonitoringAnalyticsEventRow[];
  hasMore: boolean;
  loadingMore: boolean;
  lastPageKey: string;
}

export type MonitoringPresentationSnapshot = Pick<
  UseMonitoringDataReturn,
  | 'summary'
  | 'coverage'
  | 'timeline'
  | 'timelineGranularity'
  | 'hourlyDistribution'
  | 'modelShareRows'
  | 'channelRows'
  | 'modelRows'
  | 'failureSourceRows'
  | 'taskBuckets'
  | 'recentFailures'
  | 'accountRows'
  | 'apiKeyRows'
  | 'filterOptions'
  | 'filteredRows'
  | 'eventsHasMore'
  | 'eventsLoadingMore'
  | 'eventsRetentionLimited'
  | 'eventsTotalCount'
  | 'eventsLoadedCount'
  | 'lastRefreshedAt'
>;

export interface MonitoringPresentationSnapshotResolution {
  snapshot: MonitoringPresentationSnapshot;
  hasPresentationSnapshot: boolean;
  usingSnapshotFallback: boolean;
}

interface MonitoringPresentationSnapshotStore {
  cachedSnapshots: Map<string, MonitoringPresentationSnapshot>;
  lastStableSnapshot: MonitoringPresentationSnapshot | null;
}

const createEventsPageState = (scopeKey = ''): MonitoringEventsPageState => ({
  scopeKey,
  beforeMs: null,
  beforeId: null,
  items: [],
  hasMore: false,
  loadingMore: false,
  lastPageKey: '',
});

const buildEventsPageKey = (
  scopeKey: string,
  beforeMs: number | null,
  pageItems: MonitoringAnalyticsEventRow[],
  nextBeforeMs: number
) =>
  [
    scopeKey,
    beforeMs ?? 'root',
    nextBeforeMs,
    pageItems.length,
    pageItems[0]?.event_hash ?? '',
    pageItems[pageItems.length - 1]?.event_hash ?? '',
  ].join(':');

export const buildMonitoringEventsScopeKey = (
  timeRange: UseMonitoringDataParams['timeRange'],
  analyticsBounds: { startMs: number; endMs: number } | null,
  searchQuery: string,
  searchApiKeyHash: string | undefined,
  filters: unknown,
  granularity: string
) =>
  // 事件表 scope 身份/staleness 判定用 key。滚动档(24h/7d/…)的 analyticsBounds.startMs
  // 会随每 30s 自动刷新前移(nowMs - N)，若把它纳入 scopeKey，会让"同一档位的定时刷新"
  // 被误判为切换到了新 scope → eventsDataStale 翻 true → 事件表回退到被清空事件的缓存快照
  // (filteredRows=[]) → 实时表某一帧渲染 0 行 → 整表卸载重挂载(闪屏)。
  //
  // 修复：非 custom 的滚动/锚定档 scopeKey 只纳入 range 档位标识，剔除会漂移的 startMs。
  // 档位名本身已唯一区分各滚动档(24h/7d/…)与锚定档(today/yesterday)，切换档位时 scopeKey
  // 仍会变化 → 正常触发 stale/refetch。custom 档仍纳入显式 startMs/endMs 边界。
  //
  // 注意：真实请求体仍使用漂移的 analyticsBounds.startMs/endMs 与 nowMs(见 useMonitoringData
  // 中 useMonitoringAnalytics 的 fromMs/toMs/nowMs)，scopeKey 不参与请求参数，只做 staleness
  // 判定 → 数据每 30s 仍真实刷新，稳定 scopeKey 下拿到新数据会原地覆盖 displayedRows。
  JSON.stringify({
    range: timeRange,
    bounds: timeRange === 'custom' ? analyticsBounds : null,
    searchQuery,
    searchApiKeyHash,
    filters,
    granularity,
  });

export const mergeMonitoringEventsPageItems = (
  previousItems: MonitoringAnalyticsEventRow[],
  pageItems: MonitoringAnalyticsEventRow[],
  requestBeforeMs: number | null
) => {
  if (requestBeforeMs) {
    return mergeAnalyticsEventItems(previousItems, pageItems).slice(
      0,
      MONITORING_EVENTS_RETENTION_LIMIT
    );
  }
  if (previousItems.length === 0) {
    return pageItems.slice(0, MONITORING_EVENTS_RETENTION_LIMIT);
  }
  return mergeAnalyticsEventItems(pageItems, previousItems).slice(
    0,
    MONITORING_EVENTS_RETENTION_LIMIT
  );
};

export const resetMonitoringEventsPageCursor = (
  state: MonitoringEventsPageState
): MonitoringEventsPageState => {
  if (state.beforeMs === null && state.beforeId === null && !state.loadingMore) {
    return state;
  }
  return {
    ...state,
    beforeMs: null,
    beforeId: null,
    loadingMore: false,
  };
};

export const withoutMonitoringSnapshotEvents = (
  snapshot: MonitoringPresentationSnapshot
): MonitoringPresentationSnapshot => ({
  ...snapshot,
  filteredRows: [],
  eventsHasMore: false,
  eventsLoadingMore: false,
  eventsRetentionLimited: false,
  eventsTotalCount: 0,
  eventsLoadedCount: 0,
});

const uniqueOptionValues = (values: Array<string | null | undefined>) =>
  Array.from(new Set(values.map((value) => String(value || '').trim()).filter(Boolean))).sort(
    (left, right) => left.localeCompare(right)
  );

const mergeMonitoringApiKeyOptionRows = (
  ...collections: ReadonlyArray<readonly MonitoringApiKeyRow[]>
) => {
  const rows = new Map<string, MonitoringApiKeyRow>();
  collections.flat().forEach((row) => {
    const key = row.apiKeyHash.trim().toLowerCase() || row.id;
    if (!rows.has(key)) {
      rows.set(key, row);
    }
  });
  return Array.from(rows.values());
};

const refreshConversationMetadata = (
  items: MonitoringAnalyticsEventRow[],
  page: MonitoringAnalyticsEventRow[]
) => {
  const latest = new Map<string, MonitoringAnalyticsEventRow>();
  for (const row of page) {
    if (row.session_id) latest.set(row.session_id, row);
  }
  let result = items;
  items.forEach((item, index) => {
    const row = item.session_id && latest.get(item.session_id);
    if (!row ||
        (row.conversation_title === item.conversation_title &&
         row.conversation_mode === item.conversation_mode &&
         row.conversation_fixed === item.conversation_fixed)) return;
    if (result === items) result = items.slice();
    result[index] = {
      ...item,
      conversation_title: row.conversation_title,
      conversation_mode: row.conversation_mode,
      conversation_fixed: row.conversation_fixed,
    };
  });
  return result;
};

export const resolveMonitoringDisplayEventItems = ({
  analyticsData,
  currentPageItems,
  eventsPageItems,
  eventsBeforeMs,
  dataStale,
}: {
  analyticsData: { events?: { items: MonitoringAnalyticsEventRow[] } } | null;
  currentPageItems: MonitoringAnalyticsEventRow[] | null;
  eventsPageItems: MonitoringAnalyticsEventRow[];
  eventsBeforeMs: number | null;
  dataStale: boolean;
}): MonitoringAnalyticsEventRow[] => {
  if (dataStale) {
    return eventsPageItems.length > 0
      ? eventsPageItems
      : (analyticsData?.events?.items ?? EMPTY_MONITORING_ANALYTICS_EVENT_ROWS);
  }

  if (!currentPageItems) {
    return eventsPageItems;
  }

  // 请求标识不会随标题变化。将本页的新名称、模式和固定状态同步到已加载的同会话行。
  const updated = refreshConversationMetadata(eventsPageItems, currentPageItems);
  const existingEventHashes = new Set(updated.map((item) => item.event_hash));
  if (currentPageItems.every((item) => existingEventHashes.has(item.event_hash))) {
    return updated;
  }

  return mergeMonitoringEventsPageItems(updated, currentPageItems, eventsBeforeMs);
};

export const resolveMonitoringPresentationSnapshot = ({
  computedSnapshot,
  scopeKey,
  dataStale,
  cachedSnapshots,
  lastStableSnapshot,
}: {
  computedSnapshot: MonitoringPresentationSnapshot;
  scopeKey: string;
  dataStale: boolean;
  cachedSnapshots: ReadonlyMap<string, MonitoringPresentationSnapshot>;
  lastStableSnapshot: MonitoringPresentationSnapshot | null;
}): MonitoringPresentationSnapshotResolution => {
  if (!dataStale) {
    return {
      snapshot: computedSnapshot,
      hasPresentationSnapshot: true,
      usingSnapshotFallback: false,
    };
  }

  const snapshot = cachedSnapshots.get(scopeKey) ?? lastStableSnapshot;
  return {
    snapshot: snapshot ?? computedSnapshot,
    hasPresentationSnapshot: Boolean(snapshot),
    usingSnapshotFallback: Boolean(snapshot),
  };
};

export function useMonitoringData({
  usage,
  config,
  connectionScopeKey,
  modelPrices,
  apiKeyAliases,
  timeRange,
  customTimeRange,
  searchQuery,
  searchApiKeyHash,
  scopeFilters,
  activeDataTab = 'accounts',
}: UseMonitoringDataParams): UseMonitoringDataReturn {
  // 订阅全局时区：切换时区时，按天/小时分桶的 dayKey/hourLabel(row 预烘焙)与时间线
  // 坐标轴标签(buildHourLabel/buildDayLabel)都读同一个全局配置，需要把 timeZone 纳入
  // allRows / timelineData 的 useMemo 依赖，才能在切换时即时重算、无需刷新页面。
  const { timeZone } = useTimezone();
  const connectionScopeKeyRef = useRef<string | null>(connectionScopeKey ?? null);
  const authFilesLoadedRef = useRef(false);
  const channelsLoadedRef = useRef(false);
  useLayoutEffect(() => {
    connectionScopeKeyRef.current = connectionScopeKey ?? null;
    authFilesLoadedRef.current = false;
    channelsLoadedRef.current = false;
  }, [connectionScopeKey]);
  const [authFiles, setAuthFiles] = useState<AuthFileItem[]>([]);
  const [authFilesLoaded, setAuthFilesLoaded] = useState(false);
  const [channels, setChannels] = useState<MonitoringChannelMeta[]>([]);
  const [channelsLoaded, setChannelsLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [analyticsNowMs, setAnalyticsNowMs] = useState(() => Date.now());
  // 概览聚合(重的那套 stats)独立的降频时钟：与事件流共用 range/scope，但「当前时刻」锚点
  // 只按降频门/scope 重锚前移，不随事件流每个 tick 前移，避免 7d/30d 全量每 5s 猛拉一遍。
  const [overviewClock, setOverviewClock] = useState<OverviewClockState & { pausedScope?: string }>(() =>
    createOverviewClock(Date.now())
  );
  const [eventsPageState, setEventsPageState] = useState<MonitoringEventsPageState>(() =>
    createEventsPageState()
  );
  const [presentationSnapshotStore, setPresentationSnapshotStore] =
    useState<MonitoringPresentationSnapshotStore>(() => ({
      cachedSnapshots: new Map(),
      lastStableSnapshot: null,
    }));
  const metaRequestGenerationRef = useRef(0);

  const analyticsBounds = useMemo(() => {
    const bounds = getRangeBounds(timeRange, analyticsNowMs, customTimeRange);
    if (!bounds) return null;
    return {
      startMs: Number.isFinite(bounds.startMs) && bounds.startMs > 0 ? bounds.startMs : 1,
      endMs: Math.max(bounds.endMs, 1),
    };
  }, [analyticsNowMs, customTimeRange, timeRange]);

  // 概览聚合请求的时间边界：与 analyticsBounds 同构，但锚点用降频的 overviewClock.nowMs，
  // 使概览请求在同窗后台刷新时保持稳定、不随事件流每个 tick 前移(避免 7d/30d 全量重拉)。
  // 对 custom 档 getRangeBounds 返回固定边界(与 nowMs 无关)，故与 analyticsBounds 完全一致。
  const overviewBounds = useMemo(() => {
    const bounds = getRangeBounds(timeRange, overviewClock.nowMs, customTimeRange);
    if (!bounds) return null;
    return {
      startMs: Number.isFinite(bounds.startMs) && bounds.startMs > 0 ? bounds.startMs : 1,
      endMs: Math.max(bounds.endMs, 1),
    };
  }, [overviewClock.nowMs, customTimeRange, timeRange]);

  const [titleRevision, setTitleRevision] = useState(0);
  const refreshTitles = useCallback(() => {
    // 改名可能改变搜索结果和翻页范围，丢弃修改前的游标与在途响应。
    setTitleRevision((n) => n + 1);
  }, []);

  const refreshMeta = useCallback(
    async (
      showLoading: boolean = true,
      options: { forceOverview?: boolean } = {}
    ): Promise<MonitoringMetaPayload | null> => {
      const requestScopeKey = connectionScopeKey ?? null;
      if (connectionScopeKeyRef.current !== requestScopeKey) return null;
      const requestGeneration = ++metaRequestGenerationRef.current;

      const { forceOverview = true } = options;
      if (showLoading) {
        setLoading(true);
        setError('');
      }

      const payload = await loadMonitoringMetaPayload(config);
      if (
        connectionScopeKeyRef.current !== requestScopeKey ||
        metaRequestGenerationRef.current !== requestGeneration
      ) {
        return null;
      }

      const replaceAuthFiles = payload.authFilesLoaded || !authFilesLoadedRef.current;
      const replaceChannels = payload.channelsLoaded || !channelsLoadedRef.current;
      if (replaceAuthFiles) setAuthFiles(payload.authFiles);
      if (replaceChannels) setChannels(payload.channels);
      if (payload.authFilesLoaded) authFilesLoadedRef.current = true;
      if (payload.channelsLoaded) channelsLoadedRef.current = true;
      setAuthFilesLoaded(authFilesLoadedRef.current);
      setChannelsLoaded(channelsLoadedRef.current);
      setError(payload.error);
      setLoading(false);
      setEventsPageState((previous) =>
        previous.beforeMs === null && previous.beforeId === null && !previous.loadingMore
          ? previous
          : { ...previous, beforeMs: null, beforeId: null, loadingMore: false }
      );
      // 事件流每次刷新都前移(贴近实时)。
      const nextNowMs = Date.now();
      setAnalyticsNowMs(nextNowMs);
      // 概览聚合走降频门：手动/强制刷新(forceOverview=true)立即前移；同窗后台自动刷新
      // (forceOverview=false)仅在距上次前移达最小间隔时才前移，未达门限时保持原时钟不重拉。
      setOverviewClock((previous) =>
        previous.pausedScope && !forceOverview
          ? previous
          : advanceOverviewClock(previous, { nowMs: nextNowMs, force: forceOverview })
      );
      return payload;
    },
    [config, connectionScopeKey]
  );

  useEffect(() => {
    let cancelled = false;
    const requestScopeKey = connectionScopeKey ?? null;
    const requestGeneration = ++metaRequestGenerationRef.current;

    loadMonitoringMetaPayload(config).then((payload) => {
      if (
        cancelled ||
        connectionScopeKeyRef.current !== requestScopeKey ||
        metaRequestGenerationRef.current !== requestGeneration
      ) {
        return;
      }
      setAuthFiles(payload.authFiles);
      authFilesLoadedRef.current = Boolean(payload.authFilesLoaded);
      setAuthFilesLoaded(Boolean(payload.authFilesLoaded));
      setChannels(payload.channels);
      channelsLoadedRef.current = Boolean(payload.channelsLoaded);
      setChannelsLoaded(Boolean(payload.channelsLoaded));
      setError(payload.error);
      setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [config, connectionScopeKey]);

  const authMetaMap = useMemo(() => buildMonitoringAuthMetaMap(authFiles), [authFiles]);

  const uniqueAuthMeta = useMemo(() => {
    const map = new Map<string, MonitoringAuthMeta>();
    authMetaMap.forEach((item) => {
      map.set(item.authIndex, item);
    });
    return Array.from(map.values());
  }, [authMetaMap]);

  const authFileMap = useMemo(() => {
    const map = new Map<string, CredentialInfo>();
    authFiles.forEach((entry) => {
      const authIndex = normalizeAuthIndex(entry['auth_index'] ?? entry.authIndex);
      if (!authIndex) return;
      map.set(authIndex, {
        name: resolveAuthFileAccountIdentity(entry).primary || authIndex,
        type: readString(entry.provider) || readString(entry.type),
      });
    });
    return map;
  }, [authFiles]);

  const sourceInfoMap = useMemo(
    () =>
      buildSourceInfoMap({
        geminiApiKeys: config?.geminiApiKeys || [],
        claudeApiKeys: config?.claudeApiKeys || [],
        codexApiKeys: config?.codexApiKeys || [],
        xaiApiKeys: config?.xaiApiKeys || [],
        metaApiKeys: config?.metaApiKeys || [],
        vertexApiKeys: config?.vertexApiKeys || [],
        openaiCompatibility: config?.openaiCompatibility || [],
      }),
    [config]
  );

  const channelByAuthIndex = useMemo(() => buildMonitoringChannelIndex(channels), [channels]);

  const apiKeyDisplayMap = useMemo(() => {
    return buildApiKeyDisplayMap(config?.apiKeys || [], apiKeyAliases || []);
  }, [apiKeyAliases, config?.apiKeys]);

  const identitySearchAuthIndices = useMemo(
    () => findAuthIndicesMatchingIdentityQuery(authFiles, searchQuery),
    [authFiles, searchQuery]
  );
  const selectedAccountFocusId = useMemo(
    () => readMonitoringAccountFocusId(scopeFilters?.account),
    [scopeFilters?.account]
  );
  // 服务端确认过的 focus token 集合：来自轻量选择器与账号列表两条入口；
  // 账号列表请求在 focus 生效时本身被该 token 过滤，故需保留上次被确认的集合。
  const [issuedAccountFocusIds, setIssuedAccountFocusIds] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [accountFocusSettledScope, setAccountFocusSettledScope] = useState('');
  const [rejectedAccountFocusId, setRejectedAccountFocusId] = useState('');
  const accountFocusUnsupported = isMonitoringUnsupportedFocusFilterValue(scopeFilters?.account);
  // token -> 签发它的列表请求窗口（成员快照绑定该窗口）。
  const issuedFocusWindowsRef = useRef(new Map<string, MonitoringFocusWindow>());
  const [issuedFocusWindowsVersion, setIssuedFocusWindowsVersion] = useState(0);
  const selectedIssuedFocusWindow = useMemo(
    () =>
      selectedAccountFocusId
        ? (issuedFocusWindowsRef.current.get(selectedAccountFocusId) ?? null)
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [issuedFocusWindowsVersion, selectedAccountFocusId]
  );
  // 相对窗口（如最近 24h）列表与点击分别计算 now：focus 生效时请求固定为“签发窗口 ∩ 当前窗口”，
  // 既吸收毫秒漂移，也不放宽用户当前选择的范围；交集为空视为过期。
  const focusRequestWindow = useMemo(
    () =>
      selectedAccountFocusId && selectedIssuedFocusWindow
        ? intersectMonitoringFocusWindow(selectedIssuedFocusWindow, analyticsBounds)
        : null,
    [analyticsBounds, selectedAccountFocusId, selectedIssuedFocusWindow]
  );
  const focusWindowExpired = Boolean(
    selectedAccountFocusId && selectedIssuedFocusWindow && !focusRequestWindow
  );
  const accountFocusAcceptedId =
    selectedAccountFocusId &&
    !focusWindowExpired &&
    rejectedAccountFocusId !== selectedAccountFocusId &&
    issuedAccountFocusIds.has(selectedAccountFocusId)
      ? selectedAccountFocusId
      : '';
  const analyticsFilters = useMemo(() => {
    const base = buildAnalyticsFilters(scopeFilters, authMetaMap, channels, {
      acceptedFocusId: accountFocusAcceptedId,
    });
    return withIdentitySearchAuthIndices(base, identitySearchAuthIndices);
  }, [accountFocusAcceptedId, authMetaMap, channels, identitySearchAuthIndices, scopeFilters]);

  const analyticsGranularity = useMemo(
    () => (shouldUseHourlyTimeline(timeRange, customTimeRange) ? 'hour' : 'day'),
    [customTimeRange, timeRange]
  );

  const eventsScopeKey = useMemo(
    () =>
      buildMonitoringEventsScopeKey(
        timeRange,
        analyticsBounds,
        searchQuery,
        searchApiKeyHash,
        analyticsFilters,
        analyticsGranularity
      ) + ':' + titleRevision,
    [
      titleRevision,
      analyticsBounds,
      analyticsFilters,
      analyticsGranularity,
      searchApiKeyHash,
      searchQuery,
      timeRange,
    ]
  );

  // 取消仅冻结当前概览，事件时钟仍在走。跨范围时在 effect 发请求之前
  // 对齐最新事件时钟，避免跨日后把昨天的数据展示为「今天」。
  if (overviewClock.pausedScope && overviewClock.pausedScope !== eventsScopeKey) {
    setOverviewClock(createOverviewClock(analyticsNowMs));
  }

  const activeEventsPageState = useMemo(
    () =>
      eventsPageState.scopeKey === eventsScopeKey
        ? eventsPageState
        : createEventsPageState(eventsScopeKey),
    [eventsPageState, eventsScopeKey]
  );
  const eventsBeforeMs = activeEventsPageState.beforeMs;
  const eventsBeforeId = activeEventsPageState.beforeId;
  const eventItems = activeEventsPageState.items;
  const eventsHasMore = activeEventsPageState.hasMore;
  const eventsLoadingMore = activeEventsPageState.loadingMore;

  // 首屏概览请求：只取 KPI/图表/账号-API Key 汇总等聚合数据，不再勾 events_page /
  // recent_failures。recent_failures 在监控页当前 UI 未被任何面板消费（"最近失败"是
  // 独立的仪表盘页面 dashboard/summary 接口，与本页无关），移出首屏后无可见回归。
  // 用降频的 overviewBounds/overviewClock.nowMs 作为请求锚点：同窗后台刷新时这两个值稳定，
  // 概览聚合不会每 5s 重发；切窗(scope 重锚)/手动强制刷新时会前移，立即重拉。dataScopeKey
  // 仍用共享的 eventsScopeKey，保证 dataStale 在切窗时即时翻 true(供 KPI「更新中」判定)。
  const analytics = useMonitoringAnalytics({
    allowStoredHistoryWhenPaused: true,
    fromMs:
      accountFocusAcceptedId && focusRequestWindow
        ? focusRequestWindow.fromMs
        : overviewBounds?.startMs,
    toMs:
      accountFocusAcceptedId && focusRequestWindow
        ? focusRequestWindow.toMs
        : overviewBounds?.endMs,
    nowMs: overviewClock.nowMs,
    dataScopeKey: eventsScopeKey,
    searchQuery,
    searchApiKeyHash,
    filters: analyticsFilters,
    include: {
      summary: true,
      timeline: true,
      hourly_distribution: true,
      model_share: true,
      channel_share: true,
      model_stats: true,
      failure_sources: true,
      account_stats: true,
      api_key_stats: true,
      filter_options: true,
      task_buckets: true,
      // 账号列表需提供“点击详情”，显式请求 account_focus_id；事件请求不设置。
      account_focus: true,
      granularity: analyticsGranularity,
    },
    throttleMs: 1_000,
  });
  const analyticsData = analytics.data;
  const currentAnalyticsData = analytics.dataStale ? null : analyticsData;

  // 事件明细分页独立请求：账号总览的"近期状态"迷你条形图（accountStatusDataByRowId）
  // 需要事件级时间戳，因此不能完全推迟到用户滚动到"实时"分栏才请求；但把它从首屏聚合
  // 请求中拆开后，概览面板（KPI/图表）不必等这个大分页请求返回即可先渲染，且该请求可
  // 独立设置更长超时/更低 limit。分页游标(loadMoreEvents)固定走这个独立请求。
  const eventsAnalytics = useMonitoringAnalytics({
    allowStoredHistoryWhenPaused: true,
    fromMs:
      accountFocusAcceptedId && focusRequestWindow
        ? focusRequestWindow.fromMs
        : analyticsBounds?.startMs,
    toMs:
      accountFocusAcceptedId && focusRequestWindow
        ? focusRequestWindow.toMs
        : analyticsBounds?.endMs,
    nowMs: analyticsNowMs,
    dataScopeKey: eventsScopeKey,
    searchQuery,
    searchApiKeyHash,
    filters: analyticsFilters,
    include: {
      events_page: {
        limit: MONITORING_EVENTS_PAGE_LIMIT,
        before_ms: eventsBeforeMs,
        before_id: eventsBeforeId,
      },
      granularity: analyticsGranularity,
    },
    throttleMs: 1_000,
    timeoutMs: MONITORING_EVENTS_REQUEST_TIMEOUT_MS,
  });
  const eventsAnalyticsData = eventsAnalytics.data;
  const currentEventsAnalyticsData = eventsAnalytics.dataStale ? null : eventsAnalyticsData;
  const filterSelectorsInclude = useMemo(() => buildMonitoringFilterSelectorsInclude(), []);
  const filterSelectorsScopeKey = useMemo(
    () =>
      buildMonitoringFilterSelectorsScopeKey(
        timeRange,
        analyticsBounds,
        searchQuery,
        searchApiKeyHash
      ),
    [analyticsBounds, searchApiKeyHash, searchQuery, timeRange]
  );
  const filterSelectorsAnalytics = useMonitoringAnalytics({
    allowStoredHistoryWhenPaused: true,
    fromMs: analyticsBounds?.startMs,
    toMs: analyticsBounds?.endMs,
    nowMs: analyticsNowMs,
    dataScopeKey: filterSelectorsScopeKey,
    searchQuery,
    searchApiKeyHash,
    include: filterSelectorsInclude,
    throttleMs: 1_000,
    timeoutMs: MONITORING_EVENTS_REQUEST_TIMEOUT_MS,
  });
  const currentFilterSelectorsData = filterSelectorsAnalytics.dataStale
    ? null
    : filterSelectorsAnalytics.data;

  // 记录各请求最近一次实际使用的窗口；签发窗口取“上次与本次窗口的交集”，偏保守，
  // 保证详情窗口不越出真实签发窗口（相对窗口下两者只差毫秒级）。
  const selectorRequestWindowRef = useRef<MonitoringFocusWindow | null>(null);
  const overviewRequestWindowRef = useRef<MonitoringFocusWindow | null>(null);
  const trackWindow = (
    ref: { current: MonitoringFocusWindow | null },
    bounds: { startMs: number; endMs: number } | null
  ) => {
    if (!bounds) return;
    const previous = ref.current;
    ref.current = previous
      ? (intersectMonitoringFocusWindow(previous, bounds) ?? {
          fromMs: bounds.startMs,
          toMs: bounds.endMs,
        })
      : { fromMs: bounds.startMs, toMs: bounds.endMs };
  };
  useEffect(() => {
    selectorRequestWindowRef.current = null;
    trackWindow(selectorRequestWindowRef, analyticsBounds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentFilterSelectorsData]);
  useEffect(() => {
    if (!selectorRequestWindowRef.current) trackWindow(selectorRequestWindowRef, analyticsBounds);
    if (!accountFocusAcceptedId) {
      overviewRequestWindowRef.current = overviewBounds
        ? { fromMs: overviewBounds.startMs, toMs: overviewBounds.endMs }
        : null;
    }
  }, [accountFocusAcceptedId, analyticsBounds, overviewBounds]);
  const recordIssuedFocusWindows = (
    issued: ReadonlySet<string>,
    window: MonitoringFocusWindow | null
  ) => {
    if (!window) return;
    let changed = false;
    issued.forEach((id) => {
      if (issuedFocusWindowsRef.current.has(id)) return;
      issuedFocusWindowsRef.current.set(id, window);
      changed = true;
    });
    if (changed) setIssuedFocusWindowsVersion((value) => value + 1);
  };

  // 选择器（不带账号过滤）返回即视为“能力已结算”；旧服务不返回 token => unavailable。
  useEffect(() => {
    if (!currentFilterSelectorsData) return;
    const issued = collectIssuedAccountFocusIds(
      currentFilterSelectorsData.filter_options?.account_stats,
      currentFilterSelectorsData.account_stats
    );
    // 选择器请求不带账号过滤，是本轮能力/有效 token 的权威来源：未再发出的 token 视为过期。
    recordIssuedFocusWindows(issued, selectorRequestWindowRef.current);
    setIssuedAccountFocusIds(issued);
    setAccountFocusSettledScope(filterSelectorsScopeKey);
  }, [currentFilterSelectorsData, filterSelectorsScopeKey]);
  useEffect(() => {
    if (!currentAnalyticsData || accountFocusAcceptedId) return;
    const issued = collectIssuedAccountFocusIds(
      currentAnalyticsData.account_stats,
      currentAnalyticsData.filter_options?.account_stats
    );
    if (issued.size === 0) return;
    recordIssuedFocusWindows(issued, overviewRequestWindowRef.current);
    setIssuedAccountFocusIds((previous) => {
      if (Array.from(issued).every((id) => previous.has(id))) return previous;
      return new Set([...previous, ...issued]);
    });
  }, [accountFocusAcceptedId, currentAnalyticsData]);
  // 已下发 focus token 但服务端报错（拒绝/过期）=> 标记失效，不回退全量。
  useEffect(() => {
    if (accountFocusAcceptedId && analytics.error && !analytics.loading) {
      setRejectedAccountFocusId(accountFocusAcceptedId);
    }
  }, [accountFocusAcceptedId, analytics.error, analytics.loading]);
  useEffect(() => {
    if (!selectedAccountFocusId) setRejectedAccountFocusId('');
  }, [selectedAccountFocusId]);
  const accountFocusState = resolveMonitoringAccountFocusState({
    focusId: selectedAccountFocusId,
    issuedIds: issuedAccountFocusIds,
    optionsSettled:
      accountFocusSettledScope === filterSelectorsScopeKey ||
      Boolean(filterSelectorsAnalytics.error),
    rejected: Boolean(selectedAccountFocusId) && rejectedAccountFocusId === selectedAccountFocusId,
    unsupported: accountFocusUnsupported,
    windowExpired: focusWindowExpired,
  });
  const onlineAccountMode = analytics.enabled || filterSelectorsAnalytics.enabled;
  const displayEventItems = useMemo(
    () =>
      resolveMonitoringDisplayEventItems({
        analyticsData: eventsAnalyticsData,
        currentPageItems: currentEventsAnalyticsData?.events?.items ?? null,
        eventsPageItems: eventItems,
        eventsBeforeMs,
        dataStale: eventsAnalytics.dataStale,
      }),
    [
      eventsAnalytics.dataStale,
      eventsAnalyticsData,
      currentEventsAnalyticsData?.events?.items,
      eventItems,
      eventsBeforeMs,
    ]
  );
  const eventsLoadedCount = displayEventItems.length;
  const displayEventsTotalCount =
    currentEventsAnalyticsData?.events?.total_count ?? eventsLoadedCount;
  const eventsRetentionLimited =
    eventsLoadedCount >= MONITORING_EVENTS_RETENTION_LIMIT &&
    (Boolean(currentEventsAnalyticsData?.events?.has_more) ||
      eventsHasMore ||
      displayEventsTotalCount > MONITORING_EVENTS_RETENTION_LIMIT);
  const displayEventsHasMore =
    !eventsRetentionLimited && (currentEventsAnalyticsData?.events?.has_more ?? eventsHasMore);

  useEffect(() => {
    const page = currentEventsAnalyticsData?.events;
    if (!page) return;
    const requestBeforeMs = eventsBeforeMs;
    const requestBeforeId = eventsBeforeId;
    const pageKey = buildEventsPageKey(
      eventsScopeKey,
      requestBeforeMs,
      page.items,
      page.next_before_ms
    );
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setEventsPageState((previous) => {
        const base =
          previous.scopeKey === eventsScopeKey ? previous : createEventsPageState(eventsScopeKey);
        const updated = refreshConversationMetadata(base.items, page.items);
        if (base.lastPageKey === pageKey) {
          return updated === base.items ? base : { ...base, items: updated };
        }
        const items = mergeMonitoringEventsPageItems(updated, page.items, requestBeforeMs);
        return {
          scopeKey: eventsScopeKey,
          beforeMs: requestBeforeMs,
          beforeId: requestBeforeId,
          items,
          hasMore: page.has_more && items.length < MONITORING_EVENTS_RETENTION_LIMIT,
          loadingMore: false,
          lastPageKey: pageKey,
        };
      });
    });
    return () => {
      cancelled = true;
    };
  }, [currentEventsAnalyticsData?.events, eventsScopeKey, eventsBeforeMs, eventsBeforeId]);

  useEffect(() => {
    if (eventsAnalytics.error) {
      let cancelled = false;
      queueMicrotask(() => {
        if (cancelled) return;
        setEventsPageState((previous) =>
          previous.loadingMore ? { ...previous, loadingMore: false } : previous
        );
      });
      return () => {
        cancelled = true;
      };
    }
  }, [eventsAnalytics.error]);

  useEffect(() => {
    if (activeDataTab !== 'realtime') {
      let cancelled = false;
      queueMicrotask(() => {
        if (cancelled) return;
        setEventsPageState((previous) => resetMonitoringEventsPageCursor(previous));
      });
      return () => {
        cancelled = true;
      };
    }
  }, [activeDataTab]);

  const loadMoreEvents = useCallback(() => {
    if (
      activeDataTab !== 'realtime' ||
      eventsAnalytics.loading ||
      eventsLoadingMore ||
      !eventsHasMore ||
      eventItems.length >= MONITORING_EVENTS_RETENTION_LIMIT
    )
      return;
    const nextBeforeMs = currentEventsAnalyticsData?.events?.next_before_ms;
    if (!nextBeforeMs) return;
    const nextBeforeId = currentEventsAnalyticsData?.events?.next_before_id ?? null;
    setEventsPageState((previous) => {
      const base =
        previous.scopeKey === eventsScopeKey ? previous : createEventsPageState(eventsScopeKey);
      if (base.loadingMore) return base;
      return { ...base, beforeMs: nextBeforeMs, beforeId: nextBeforeId, loadingMore: true };
    });
  }, [
    currentEventsAnalyticsData?.events?.next_before_ms,
    currentEventsAnalyticsData?.events?.next_before_id,
    eventsAnalytics.loading,
    eventItems.length,
    eventsScopeKey,
    eventsHasMore,
    eventsLoadingMore,
  ]);

  // timeZone 在 buildEventRows 内部间接读取全局 store 来烘焙 dayKey/hourLabel，
  // exhaustive-deps 看不到这层依赖会误报 unnecessary，此处是有意的缓存失效信号。
  const allRows = useMemo(() => {
    const details = eventsAnalyticsData
      ? buildUsageDetailsFromAnalyticsEvents(displayEventItems)
      : collectUsageDetailsWithEndpoint(usage);
    return buildEventRows(
      details,
      authMetaMap,
      authFileMap,
      sourceInfoMap,
      channelByAuthIndex,
      modelPrices,
      apiKeyDisplayMap
    ).sort((left, right) => right.timestampMs - left.timestampMs);
    // buildEventRows 把 row.dayKey/row.hourLabel 以全局时区预烘焙，切换时区需重算；
    // timeZone 属间接依赖，exhaustive-deps 看不到，故在依赖数组处按需禁用其误报。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    apiKeyDisplayMap,
    authFileMap,
    authMetaMap,
    channelByAuthIndex,
    eventsAnalyticsData,
    displayEventItems,
    modelPrices,
    sourceInfoMap,
    usage,
    timeZone,
  ]);

  const rangeFilteredRows = useMemo(
    () =>
      buildRangeFilteredRows(allRows, timeRange, customTimeRange, searchQuery, searchApiKeyHash),
    [allRows, customTimeRange, searchApiKeyHash, searchQuery, timeRange]
  );
  const filteredRows = useMemo(
    () =>
      buildScopeFilteredRows(rangeFilteredRows, scopeFilters, {
        acceptedFocusId: accountFocusState === 'active' ? accountFocusAcceptedId : '',
        useServerAttribution: !!currentEventsAnalyticsData?.events,
      }),
    [accountFocusAcceptedId, accountFocusState, currentEventsAnalyticsData?.events, rangeFilteredRows, scopeFilters]
  );
  // 独立分页最多只有最近的一页，不能把这一页冒充全时间窗的统计值。
  const serverOverview = analytics.enabled;
  const statsRows = useMemo(
    () => (serverOverview ? [] : filteredRows.filter(shouldIncludeInStats)),
    [filteredRows, serverOverview]
  );

  const summary = useMemo(
    () =>
      currentAnalyticsData?.summary
        ? buildSummaryFromAnalytics(currentAnalyticsData.summary)
        : buildMonitoringSummary(statsRows),
    [currentAnalyticsData, statsRows]
  );
  const timelineData = useMemo(
    () =>
      currentAnalyticsData?.timeline
        ? {
            granularity:
              currentAnalyticsData.granularity === 'hour' ? ('hour' as const) : ('day' as const),
            points: buildTimelineFromAnalytics(
              currentAnalyticsData.timeline,
              currentAnalyticsData.granularity
            ),
          }
        : buildTimeline(statsRows, timeRange, customTimeRange),
    // 时间线小时/日轴标签(buildHourLabel/buildDayLabel)走全局时区；分析数据路径
    // (buildTimelineFromAnalytics)不经 statsRows，故必须显式依赖 timeZone 才能切换即时更新。
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentAnalyticsData, customTimeRange, statsRows, timeRange, timeZone]
  );
  const hourlyDistribution = useMemo(
    () =>
      currentAnalyticsData?.hourly_distribution
        ? buildHourlyDistributionFromAnalytics(currentAnalyticsData.hourly_distribution)
        : buildHourlyDistribution(statsRows),
    [currentAnalyticsData, statsRows]
  );
  const modelShareRows = useMemo(
    () =>
      currentAnalyticsData?.model_share
        ? buildModelShareRowsFromAnalytics(
            currentAnalyticsData.model_share,
            currentAnalyticsData.model_stats
          )
        : buildModelShareRows(statsRows),
    [currentAnalyticsData, statsRows]
  );
  const channelRows = useMemo(
    () =>
      currentAnalyticsData?.channel_share
        ? buildChannelRowsFromAnalytics(
            currentAnalyticsData.channel_share,
            authMetaMap,
            authFileMap,
            sourceInfoMap,
            channelByAuthIndex
          )
        : buildChannelRows(statsRows),
    [currentAnalyticsData, authFileMap, authMetaMap, channelByAuthIndex, sourceInfoMap, statsRows]
  );
  const modelRows = useMemo(
    () =>
      currentAnalyticsData?.model_stats
        ? buildModelRowsFromAnalytics(currentAnalyticsData.model_stats)
        : buildModelRows(statsRows),
    [currentAnalyticsData, statsRows]
  );
  const failureSourceRows = useMemo(
    () =>
      currentAnalyticsData?.failure_sources
        ? buildFailureSourceRowsFromAnalytics(
            currentAnalyticsData.failure_sources,
            authMetaMap,
            authFileMap,
            sourceInfoMap,
            channelByAuthIndex
          )
        : buildFailureSourceRows(statsRows),
    [currentAnalyticsData, authFileMap, authMetaMap, channelByAuthIndex, sourceInfoMap, statsRows]
  );
  const taskBuckets = useMemo(
    () =>
      currentAnalyticsData?.task_buckets
        ? buildTaskBucketsFromAnalytics(
            currentAnalyticsData.task_buckets,
            authMetaMap,
            authFileMap,
            sourceInfoMap,
            channelByAuthIndex
          )
        : buildTaskBuckets(statsRows),
    [currentAnalyticsData, authFileMap, authMetaMap, channelByAuthIndex, sourceInfoMap, statsRows]
  );
  const recentFailures = useMemo(
    () =>
      currentAnalyticsData?.recent_failures
        ? buildFailureRowsFromAnalytics(
            currentAnalyticsData.recent_failures,
            authMetaMap,
            authFileMap,
            sourceInfoMap,
            channelByAuthIndex
          )
        : buildFailureRows(statsRows),
    [currentAnalyticsData, authFileMap, authMetaMap, channelByAuthIndex, sourceInfoMap, statsRows]
  );
  const accountRows = useMemo(
    () =>
      currentAnalyticsData?.account_stats
        ? buildAccountRowsFromAnalytics(
            currentAnalyticsData.account_stats,
            authMetaMap,
            authFileMap,
            sourceInfoMap,
            channelByAuthIndex
          )
        : serverOverview
          ? []
          : onlineAccountMode
            ? markOnlineAccountRowsFailClosed(buildAccountRows(filteredRows))
            : buildAccountRows(filteredRows),
    [
      serverOverview,
      onlineAccountMode,
      currentAnalyticsData,
      authFileMap,
      authMetaMap,
      channelByAuthIndex,
      filteredRows,
      sourceInfoMap,
    ]
  );
  const apiKeyRows = useMemo(
    () =>
      currentAnalyticsData?.api_key_stats
        ? buildApiKeyRowsFromAnalytics(
            currentAnalyticsData.api_key_stats,
            authMetaMap,
            authFileMap,
            sourceInfoMap,
            channelByAuthIndex,
            apiKeyDisplayMap
          )
        : serverOverview ? [] : buildApiKeyRows(filteredRows, apiKeyDisplayMap),
    [
      serverOverview,
      apiKeyDisplayMap,
      currentAnalyticsData,
      authFileMap,
      authMetaMap,
      channelByAuthIndex,
      filteredRows,
      sourceInfoMap,
    ]
  );
  const fallbackFilterOptions = useMemo<MonitoringFilterOptions>(() => {
    const fallbackAccountRows = buildAccountRows(rangeFilteredRows);
    const fallbackApiKeyRows = buildApiKeyRows(rangeFilteredRows, apiKeyDisplayMap);
    return {
      accountRows: fallbackAccountRows,
      apiKeyRows: fallbackApiKeyRows,
      accountCount: fallbackAccountRows.length,
      apiKeyCount: fallbackApiKeyRows.length,
      providers: uniqueOptionValues(rangeFilteredRows.map((row) => row.provider)),
      models: uniqueOptionValues(rangeFilteredRows.map((row) => row.model)),
      channels: uniqueOptionValues(rangeFilteredRows.map((row) => row.channel)),
      headerTraceIds: uniqueOptionValues(rangeFilteredRows.map((row) => row.headerTraceId)),
    };
  }, [apiKeyDisplayMap, rangeFilteredRows]);
  const analyticsFilterOptions =
    currentFilterSelectorsData?.filter_options ?? currentAnalyticsData?.filter_options;
  const filterOptions = useMemo(() => {
    const selectorOptions = analyticsFilterOptions
      ? buildFilterOptionsFromAnalytics(
          analyticsFilterOptions,
          authMetaMap,
          authFileMap,
          sourceInfoMap,
          channelByAuthIndex,
          apiKeyDisplayMap
        )
      : null;
    const mergedAccountRows = mergeMonitoringAccountOptionRows(
      accountRows,
      selectorOptions?.accountRows ?? [],
      onlineAccountMode
        ? markOnlineAccountRowsFailClosed(fallbackFilterOptions.accountRows)
        : fallbackFilterOptions.accountRows
    );
    const mergedApiKeyRows = mergeMonitoringApiKeyOptionRows(
      apiKeyRows,
      selectorOptions?.apiKeyRows ?? [],
      fallbackFilterOptions.apiKeyRows
    );
    return {
      accountRows: mergedAccountRows,
      apiKeyRows: mergedApiKeyRows,
      accountCount: analyticsFilterOptions
        ? (analyticsFilterOptions.account_count ?? selectorOptions?.accountRows.length ?? 0)
        : mergedAccountRows.length,
      apiKeyCount: analyticsFilterOptions
        ? (analyticsFilterOptions.api_key_count ?? selectorOptions?.apiKeyRows.length ?? 0)
        : mergedApiKeyRows.length,
      providers: uniqueOptionValues([
        ...(selectorOptions?.providers ?? []),
        ...fallbackFilterOptions.providers,
      ]),
      models: uniqueOptionValues([
        ...(selectorOptions?.models ?? []),
        ...fallbackFilterOptions.models,
      ]),
      channels: uniqueOptionValues([
        ...(selectorOptions?.channels ?? []),
        ...fallbackFilterOptions.channels,
      ]),
      headerTraceIds: uniqueOptionValues([
        ...(selectorOptions?.headerTraceIds ?? []),
        ...fallbackFilterOptions.headerTraceIds,
      ]),
    };
  }, [
    onlineAccountMode,
    apiKeyDisplayMap,
    authFileMap,
    authMetaMap,
    accountRows,
    apiKeyRows,
    channelByAuthIndex,
    analyticsFilterOptions,
    fallbackFilterOptions,
    sourceInfoMap,
  ]);

  const computedPresentationSnapshot = useMemo<MonitoringPresentationSnapshot>(
    () => ({
      summary,
      coverage: currentAnalyticsData?.coverage,
      timeline: timelineData.points,
      timelineGranularity: timelineData.granularity,
      hourlyDistribution,
      modelShareRows,
      channelRows,
      modelRows,
      failureSourceRows,
      taskBuckets,
      recentFailures,
      accountRows,
      apiKeyRows,
      filterOptions,
      filteredRows,
      eventsHasMore: displayEventsHasMore,
      eventsLoadingMore,
      eventsRetentionLimited,
      eventsTotalCount: displayEventsTotalCount,
      eventsLoadedCount,
      lastRefreshedAt: analytics.lastRefreshedAt,
    }),
    [
      analytics.lastRefreshedAt,
      accountRows,
      apiKeyRows,
      channelRows,
      currentAnalyticsData?.coverage,
      displayEventsHasMore,
      displayEventsTotalCount,
      eventsLoadedCount,
      eventsLoadingMore,
      eventsRetentionLimited,
      failureSourceRows,
      filterOptions,
      filteredRows,
      hourlyDistribution,
      modelRows,
      modelShareRows,
      recentFailures,
      summary,
      taskBuckets,
      timelineData.granularity,
      timelineData.points,
    ]
  );

  // 概览聚合(analytics)与事件分页(eventsAnalytics)是两个独立请求、独立完成时机。
  // 概览类展示(summary/timeline/图表/账号-API Key 汇总卡片等)只依赖 analytics 本身，
  // 数据一到手就应该渲染，不应该被"事件分页(大数据量下明显更慢)还没追上新 scope"
  // 拖成空/旧数据——这正是曾经出现过的生产 bug：概览请求早已拿到新 scope 的真实数据，
  // 但因为把两者的 stale 状态耦合在一起判断，导致概览被一直挡在上一个 scope 的旧快照。
  // 事件明细表(filteredRows/eventsXxx)则仍然只应该看 eventsAnalytics 自己的 stale，
  // 独立 loading，不被概览请求的状态影响、也不反过来拖累概览。
  // 缓存快照仍然合并存一份完整对象（withoutMonitoringSnapshotEvents 清空其中的事件字段
  // 后落盘），只是"是否使用该缓存"这一步分别用各自的 stale 判断，两条门禁互不影响。
  const overviewDataStale = analytics.dataStale;
  const eventsDataStale = eventsAnalytics.dataStale;
  // 仍然保留一个"整体是否在转场"的合并信号，供页面级 loading 遮罩/stale 提示等场景使用
  // （这些场景关心的是"任一路数据还没追上新 scope"，不需要拆分为概览/事件两路）。
  // 缓存快照写入门禁仍用合并信号：只要有一路还在为新 scope 转场，就不把当前计算结果
  // 当作稳定态缓存，避免把"事件分页还没到"的半成品误存成该 scope 的稳定快照。
  const combinedAnalyticsDataStale = overviewDataStale || eventsDataStale;

  useEffect(() => {
    if (combinedAnalyticsDataStale || (analytics.enabled && !analytics.data?.summary)) return;

    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setPresentationSnapshotStore((previous) => {
        if (
          previous.lastStableSnapshot === computedPresentationSnapshot &&
          previous.cachedSnapshots.get(eventsScopeKey) === computedPresentationSnapshot
        ) {
          return previous;
        }

        const cachedSnapshot = withoutMonitoringSnapshotEvents(computedPresentationSnapshot);
        const cachedSnapshots = new Map(previous.cachedSnapshots);
        cachedSnapshots.delete(eventsScopeKey);
        cachedSnapshots.set(eventsScopeKey, cachedSnapshot);
        while (cachedSnapshots.size > MONITORING_PRESENTATION_CACHE_LIMIT) {
          const oldestKey = cachedSnapshots.keys().next().value;
          if (oldestKey === undefined) break;
          cachedSnapshots.delete(oldestKey);
        }
        return {
          cachedSnapshots,
          lastStableSnapshot: cachedSnapshot,
        };
      });
    });
    return () => {
      cancelled = true;
    };
  }, [analytics.enabled, analytics.data, combinedAnalyticsDataStale, computedPresentationSnapshot, eventsScopeKey]);

  // 概览展示门禁：只由 analytics.dataStale 决定。一旦为 false，直接用本次计算结果
  // （不必等缓存快照），概览数据到手即可见；为 true 时才回退缓存/上一次稳定快照。
  const overviewPresentationResolution = useMemo(
    () =>
      resolveMonitoringPresentationSnapshot({
        computedSnapshot: computedPresentationSnapshot,
        scopeKey: eventsScopeKey,
        dataStale: overviewDataStale,
        cachedSnapshots: presentationSnapshotStore.cachedSnapshots,
        lastStableSnapshot: presentationSnapshotStore.lastStableSnapshot,
      }),
    [
      overviewDataStale,
      computedPresentationSnapshot,
      eventsScopeKey,
      presentationSnapshotStore.cachedSnapshots,
      presentationSnapshotStore.lastStableSnapshot,
    ]
  );
  // 事件表展示门禁：只由 eventsAnalytics.dataStale 决定，独立于概览请求的状态。
  const eventsPresentationResolution = useMemo(
    () =>
      resolveMonitoringPresentationSnapshot({
        computedSnapshot: computedPresentationSnapshot,
        scopeKey: eventsScopeKey,
        dataStale: eventsDataStale,
        cachedSnapshots: presentationSnapshotStore.cachedSnapshots,
        lastStableSnapshot: presentationSnapshotStore.lastStableSnapshot,
      }),
    [
      eventsDataStale,
      computedPresentationSnapshot,
      eventsScopeKey,
      presentationSnapshotStore.cachedSnapshots,
      presentationSnapshotStore.lastStableSnapshot,
    ]
  );
  // 合并展示：概览字段取 overview 门禁的结果，事件表字段取 events 门禁的结果。
  // hasPresentationSnapshot/usingSnapshotFallback 仍然用合并信号，供页面级"整体是否
  // 还在转场"判断使用（loading 遮罩、stale 提示等不区分概览/事件两路）。
  const presentationSnapshot = useMemo<MonitoringPresentationSnapshot>(
    () => ({
      ...overviewPresentationResolution.snapshot,
      filteredRows: eventsPresentationResolution.snapshot.filteredRows,
      eventsHasMore: eventsPresentationResolution.snapshot.eventsHasMore,
      eventsLoadingMore: eventsPresentationResolution.snapshot.eventsLoadingMore,
      eventsRetentionLimited: eventsPresentationResolution.snapshot.eventsRetentionLimited,
      eventsTotalCount: eventsPresentationResolution.snapshot.eventsTotalCount,
      eventsLoadedCount: eventsPresentationResolution.snapshot.eventsLoadedCount,
    }),
    [overviewPresentationResolution.snapshot, eventsPresentationResolution.snapshot]
  );
  const presentationResolution = useMemo(
    () => ({
      hasPresentationSnapshot:
        overviewPresentationResolution.hasPresentationSnapshot ||
        eventsPresentationResolution.hasPresentationSnapshot,
      usingSnapshotFallback:
        overviewPresentationResolution.usingSnapshotFallback ||
        eventsPresentationResolution.usingSnapshotFallback,
    }),
    [
      overviewPresentationResolution.hasPresentationSnapshot,
      overviewPresentationResolution.usingSnapshotFallback,
      eventsPresentationResolution.hasPresentationSnapshot,
      eventsPresentationResolution.usingSnapshotFallback,
    ]
  );

  const metadata = useMemo<MonitoringMetadata>(() => {
    const planTypes = Array.from(
      new Set(uniqueAuthMeta.map((item) => item.planType).filter((item) => item && item !== '-'))
    ).sort();

    return {
      totalAuthFiles: authFiles.length,
      activeAuthFiles: uniqueAuthMeta.filter(
        (item) => !item.disabled && !item.unavailable && item.status === 'active'
      ).length,
      unavailableAuthFiles: uniqueAuthMeta.filter((item) => item.unavailable).length,
      runtimeOnlyAuthFiles: uniqueAuthMeta.filter((item) => item.runtimeOnly).length,
      totalChannels: channels.length,
      enabledChannels: channels.filter((item) => !item.disabled).length,
      configuredModels: Array.from(new Set(channels.flatMap((item) => item.modelNames))).length,
      planTypes,
    };
  }, [authFiles.length, channels, uniqueAuthMeta]);

  const statusChips = useMemo(() => buildStatusChips(metadata), [metadata]);

  return {
    // 首屏阻塞态只看概览请求；事件分页请求独立、较慢，不应阻塞 KPI/图表先渲染。
    loading: loading || analytics.loading,
    overview: {
      loading: analytics.loading,
      hasData: Boolean(analytics.data?.summary),
      error: analytics.error,
      progress: analytics.progress,
      cancelled: analytics.cancelled,
      cancel: () => {
        setOverviewClock((previous) => ({ ...previous, pausedScope: eventsScopeKey }));
        analytics.cancel?.();
      },
      retry: () => {
        const now = Date.now();
        setOverviewClock(createOverviewClock(now));
        // 时间变化会由请求 effect 自动发起；同毫秒重试才需要显式刷新。
        if (now === overviewClock.nowMs) void analytics.refresh({ force: true });
      },
    },
    // 错误信息合并各路请求：事件分页/筛选选择器失败也必须让用户看见（"刷新失败"必须
    // 显式提示，不能静默只保留旧数据），而不是被首屏请求的成功状态掩盖。
    error: [error, analytics.error, eventsAnalytics.error, filterSelectorsAnalytics.error]
      .filter(Boolean)
      .join('；'),
    authFiles,
    authFilesLoaded,
    channels,
    channelsLoaded,
    summary: presentationSnapshot.summary,
    coverage: presentationSnapshot.coverage,
    metadata,
    statusChips,
    timeline: presentationSnapshot.timeline,
    timelineGranularity: presentationSnapshot.timelineGranularity,
    hourlyDistribution: presentationSnapshot.hourlyDistribution,
    modelShareRows: presentationSnapshot.modelShareRows,
    channelRows: presentationSnapshot.channelRows,
    modelRows: presentationSnapshot.modelRows,
    failureSourceRows: presentationSnapshot.failureSourceRows,
    taskBuckets: presentationSnapshot.taskBuckets,
    recentFailures: presentationSnapshot.recentFailures,
    accountRows: presentationSnapshot.accountRows,
    apiKeyRows: presentationSnapshot.apiKeyRows,
    filterOptions: presentationSnapshot.filterOptions,
    filteredRows: presentationSnapshot.filteredRows,
    eventsHasMore: presentationSnapshot.eventsHasMore,
    eventsLoadingMore: presentationSnapshot.eventsLoadingMore,
    eventsRetentionLimited: presentationSnapshot.eventsRetentionLimited,
    eventsTotalCount: presentationSnapshot.eventsTotalCount,
    eventsLoadedCount: presentationSnapshot.eventsLoadedCount,
    lastRefreshedAt: presentationSnapshot.lastRefreshedAt,
    isTransitioningScope: combinedAnalyticsDataStale,
    accountFocusState,
    // 仅在「切时间窗」转场时为 true(同窗后台刷新恒 false)：供 KPI 卡片「更新中」遮罩用，
    // 使同窗每次后台刷新不再变灰闪烁，只有真正切窗时才对旧概览快照显示一次「更新中」。
    overviewDataStale,
    hasPresentationSnapshot: presentationResolution.hasPresentationSnapshot,
    refreshMeta,
    refreshTitles,
    loadMoreEvents,
  };
}
