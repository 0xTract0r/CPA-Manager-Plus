import type { TitleUpdate } from '@/services/api/usageService';
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import { useLocation } from 'react-router-dom';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useMonitoringLookup } from './hooks/useMonitoringLookup';
import { useTimezone } from '@/hooks/useTimezone';
import {
  buildRealtimeMonitorRows,
  getRangeBounds,
  type MonitoringAccountRow,
  type MonitoringCustomTimeRange,
  type MonitoringStatusTone,
  type MonitoringTimeRange,
  useMonitoringData,
} from '@/features/monitoring/hooks/useMonitoringData';
import {
  ACCOUNT_OVERVIEW_CARD_PAGE_SIZE_OPTIONS,
  ACCOUNT_OVERVIEW_TABLE_PAGE_SIZE_OPTIONS,
  buildEmptyMonitoringStatusData,
  buildMonitoringAccountAuthStateMap,
  buildMonitoringAccountStatusDataMap,
  normalizeAccountOverviewPageSize,
  resolveMonitoringStatusRangeBounds,
  shouldClampAccountOverviewPage,
  shouldResetAccountOverviewPage,
  sortAccountRows,
  readAccountOverviewUiState,
  writeAccountOverviewUiState,
  type AccountDisplayMode,
  type AccountOverviewPageResetState,
  type AccountSortKey,
  type AccountSortState,
  type MonitoringAccountOverviewMode,
} from '@/features/monitoring/accountOverviewState';
import { buildMonitoringAccountQuotaTargetsByAccount } from '@/features/monitoring/accountOverviewQuotaTargets';
import {
  AccountExpandedDetails,
  AccountOverviewCard,
} from '@/features/monitoring/components/AccountOverviewCard';
import {
  AccountOverviewPanel,
  AccountOverviewPanelActions,
} from '@/features/monitoring/components/AccountOverviewPanel';
import {
  ApiKeySummaryPanel,
  ApiKeySummaryPanelActions,
} from '@/features/monitoring/components/ApiKeySummaryPanel';
import { MonitoringDataPanel } from '@/features/monitoring/components/MonitoringDataPanel';
import { MonitoringActionBar } from '@/features/monitoring/components/MonitoringActionBar';
import { MonitoringCustomRangeModal } from '@/features/monitoring/components/MonitoringCustomRangeModal';
import { MonitoringFiltersPanel } from '@/features/monitoring/components/MonitoringFiltersPanel';
import { usePageTransitionLayer } from '@/components/common/PageTransitionLayer';
import { IconInbox } from '@/components/ui/icons';
import {
  MonitoringStatusHeader,
  MonitoringStatusSummary,
} from '@/features/monitoring/components/MonitoringStatusHeader';
import { MonitoringOverviewStatus } from './components/MonitoringOverviewStatus';
import { MonitoringSummarySection } from '@/features/monitoring/components/MonitoringSummarySection';
import type { MonitoringTab } from '@/features/monitoring/components/MonitoringTabsBar';
import {
  RealtimeEventsPanel,
  RealtimeEventsPanelActions,
} from '@/features/monitoring/components/RealtimeEventsPanel';
import type { AccountQuotaState } from '@/features/monitoring/components/accountOverviewPresentation';
import {
  buildAccountOptions,
  buildAccountOverviewColumns,
  buildAccountSortOptions,
  buildApiKeyOptionsFromRows,
  buildApiKeyOverviewColumns,
  buildAuthFilesByAuthIndex,
  buildAccountQuotaRefreshFailureEntry,
  buildObservedCodexAccountQuotaEntry,
  buildChannelOptionsFromValues,
  buildMonitoringInitialStateFromQuery,
  buildModelOptionsFromValues,
  buildPaginationState,
  buildPrimarySummaryCards,
  buildProviderOptionsFromValues,
  buildRealtimeLogRows,
  buildTokenSummary,
  buildStatusOptions,
  deriveMonitoringKpiLoadingState,
  formatAccountOverviewScopeText,
  formatDateTimeLocalValue,
  formatMonitoringCustomRangeCompactLabel,
  formatMonitoringSummaryScopeText,
  getCurrentInputValue,
  getTodayStartInputValue,
  isUsageImportFile,
  mergeObservedAccountQuotaState,
  parseDateTimeLocalValue,
  requestAccountQuota,
  type FocusSnapshot,
  type MonitoringCustomRangeDescriptor,
  type StatusFilter,
} from '@/features/monitoring/model/monitoringCenterPageModel';
import {
  runSyncCoreHistoryCursorLoop,
  useUsageData,
  type SyncCoreHistoryCursorProgress,
} from '@/features/monitoring/hooks/useUsageData';
import { useUsageCatchUpStatus } from '@/features/monitoring/hooks/useUsageCatchUpStatus';
import { presentUsageCatchUpStatus } from '@/features/monitoring/model/usageCatchUpPresentation';
import {
  getUsageServiceErrorCode,
  monitoringAnalyticsApi,
  type UsageHeaderSnapshot,
} from '@/services/api/usageService';
import {
  normalizeLowCacheHitRateThreshold,
  readMonitoringCenterUiState,
  writeMonitoringCenterUiState,
  type MonitoringDataTab,
} from '@/features/monitoring/monitoringCenterUiState';
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh';
import { useInterval } from '@/hooks/useInterval';
import { useRequestMonitoringAvailability } from '@/hooks/useRequestMonitoringAvailability';
import { isFileLogsAvailable } from '@/features/logs/logFeatureAvailability';
import { useAuthStore, useConfigStore, useNotificationStore } from '@/stores';
import { useAccountPrivacyStore } from '@/stores/useAccountPrivacyStore';
import { formatFileSize } from '@/utils/format';
import type { StatusBarData } from '@/utils/recentRequests';
import { downloadBlob } from '@/utils/download';
import { sha256Hex } from '@/utils/apiKeyHash';
import { formatCompactNumber } from '@/utils/usage';
import {
  buildUsageHeaderSnapshotLookup,
  getHighConfidenceUsageHeaderSnapshotForAuthFile,
} from '@/utils/usageHeaderSnapshots';
import { buildSourceInfoMap, buildSourceProviderStateMap } from '@/utils/sourceResolver';
import styles from './MonitoringCenterPage.module.scss';

export { AccountExpandedDetails, AccountOverviewCard };

const DEFAULT_ACCOUNT_PAGE_SIZE = ACCOUNT_OVERVIEW_TABLE_PAGE_SIZE_OPTIONS[0];
const MAX_USAGE_IMPORT_FILE_SIZE = 64 * 1024 * 1024;
const EMPTY_STATUS_BAR_DATA: StatusBarData = {
  blocks: [],
  blockDetails: [],
  successRate: 100,
  totalSuccess: 0,
  totalFailure: 0,
};

const shortLabel = (t: TFunction, shortKey: string, fallbackKey: string) => {
  const fallback = t(fallbackKey);
  const label = t(shortKey, { defaultValue: fallback });
  return label === shortKey ? fallback : label;
};

const looksLikeSecret = (value: string) => /^sk-[\w-]{12,}$/i.test(value.trim());

export function MonitoringCenterPage() {
  const { t, i18n } = useTranslation();
  // 订阅全局时区：切换时区时账号总览/实时事件/状态条等时间戳随之重渲染，无需刷新。
  // timeZone 还要显式进入下方范围文案(scope text)的 useMemo 依赖，否则缓存值不随切换更新。
  const { timeZone } = useTimezone();
  const location = useLocation();
  const config = useConfigStore((state) => state.config);
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const managementKey = useAuthStore((state) => state.managementKey);
  const showNotification = useNotificationStore((state) => state.showNotification);
  const showConfirmation = useNotificationStore((state) => state.showConfirmation);
  const requestMonitoringAvailability = useRequestMonitoringAvailability();
  const pageTransitionLayer = usePageTransitionLayer();
  const isCurrentLayer = pageTransitionLayer ? pageTransitionLayer.status === 'current' : true;
  const usageCatchUpStatusQuery = useUsageCatchUpStatus({
    serviceBase: requestMonitoringAvailability.serviceBase,
    enabled: isCurrentLayer && requestMonitoringAvailability.available,
  });
  const initialAccountOverviewUiState = useRef(readAccountOverviewUiState());
  const initialMonitoringCenterUiState = useRef(
    buildMonitoringInitialStateFromQuery(location.search, readMonitoringCenterUiState())
  );
  const initialMonitoringDrilldownFilters = useRef(
    (() => {
      const params = new URLSearchParams(location.search);
      const minLatencyMs = Number(params.get('min_latency_ms'));
      return {
        authIndex: params.get('auth_index')?.trim() || '',
        requestId: params.get('request_id')?.trim() || '',
        resolvedModel: params.get('resolved_model')?.trim() || '',
        unresolvedModel: params.get('unresolved_model')?.trim() || '',
        authFile: params.get('auth_file')?.trim() || '',
        projectId: params.get('project_id')?.trim() || '',
        requestType: params.get('request_type')?.trim() || '',
        minLatencyMs: Number.isFinite(minLatencyMs) && minLatencyMs > 0 ? minLatencyMs : undefined,
        cacheStatus: params.get('cache_status')?.trim() || '',
      };
    })()
  );
  const [timeRange, setTimeRange] = useState<MonitoringTimeRange>(
    initialMonitoringCenterUiState.current.timeRange
  );
  const [customStartInput, setCustomStartInput] = useState(
    () => initialMonitoringCenterUiState.current.customStartInput || getTodayStartInputValue()
  );
  const [customEndInput, setCustomEndInput] = useState(
    () => initialMonitoringCenterUiState.current.customEndInput || getCurrentInputValue()
  );
  const [customDraftStartInput, setCustomDraftStartInput] = useState(
    () => initialMonitoringCenterUiState.current.customStartInput || getTodayStartInputValue()
  );
  const [customDraftEndInput, setCustomDraftEndInput] = useState(
    () => initialMonitoringCenterUiState.current.customEndInput || getCurrentInputValue()
  );
  const [searchInput, setSearchInput] = useState(
    () => initialMonitoringCenterUiState.current.searchInput
  );
  const [autoRefreshMs, setAutoRefreshMs] = useState(
    () => initialMonitoringCenterUiState.current.autoRefreshMs
  );
  const [documentVisible, setDocumentVisible] = useState(
    () => typeof document === 'undefined' || document.visibilityState !== 'hidden'
  );
  const [headerSnapshots, setHeaderSnapshots] = useState<UsageHeaderSnapshot[]>([]);
  const [selectedAccount, setSelectedAccount] = useState(
    () => initialMonitoringCenterUiState.current.selectedAccount
  );
  const [selectedProvider, setSelectedProvider] = useState(
    () => initialMonitoringCenterUiState.current.selectedProvider
  );
  const [selectedModel, setSelectedModel] = useState(
    () => initialMonitoringCenterUiState.current.selectedModel
  );
  const [selectedChannel, setSelectedChannel] = useState(
    () => initialMonitoringCenterUiState.current.selectedChannel
  );
  const [selectedApiKeyHash, setSelectedApiKeyHash] = useState(
    () => initialMonitoringCenterUiState.current.selectedApiKeyHash
  );
  const [selectedHeaderTraceId, setSelectedHeaderTraceId] = useState(
    () => initialMonitoringCenterUiState.current.selectedHeaderTraceId
  );
  const [selectedStatus, setSelectedStatus] = useState<StatusFilter>(
    () => initialMonitoringCenterUiState.current.selectedStatus
  );
  const [preciseDrilldown, setPreciseDrilldown] = useState(() => ({
    authIndex: initialMonitoringDrilldownFilters.current.authIndex,
    requestId: initialMonitoringDrilldownFilters.current.requestId,
    resolvedModel: initialMonitoringDrilldownFilters.current.resolvedModel,
    unresolvedModel: initialMonitoringDrilldownFilters.current.unresolvedModel,
  }));
  const [drilldownAuthFile, setDrilldownAuthFile] = useState(
    () => initialMonitoringDrilldownFilters.current.authFile
  );
  const [drilldownProjectId, setDrilldownProjectId] = useState(
    () => initialMonitoringDrilldownFilters.current.projectId
  );
  const [drilldownRequestType, setDrilldownRequestType] = useState(
    () => initialMonitoringDrilldownFilters.current.requestType
  );
  const [drilldownMinLatencyMs, setDrilldownMinLatencyMs] = useState(
    () => initialMonitoringDrilldownFilters.current.minLatencyMs
  );
  const [drilldownCacheStatus, setDrilldownCacheStatus] = useState(
    () => initialMonitoringDrilldownFilters.current.cacheStatus
  );
  const [expandedAccounts, setExpandedAccounts] = useState<Record<string, boolean>>({});
  const [expandedApiKeys, setExpandedApiKeys] = useState<Record<string, boolean>>({});
  const [focusedAccount, setFocusedAccount] = useState<string | null>(null);
  const [isCustomRangeModalOpen, setIsCustomRangeModalOpen] = useState(false);
  // 记录用户在 自定义弹层 里实际选择的方式(N小时/N天/日期范围)，供"当前统计范围"caption
  // 与时间行"自定义"段还原实际所选范围，而不是笼统展示"自定义"。刷新页面后没有描述符
  // (旧持久化状态只存了 timeRange='custom')时，两处都回退到笼统文案，不报错、不空白。
  const [customRangeDescriptor, setCustomRangeDescriptor] =
    useState<MonitoringCustomRangeDescriptor | null>(null);
  const [usageExporting, setUsageExporting] = useState(false);
  const [usageImporting, setUsageImporting] = useState(false);
  const [usageSyncingFromCore, setUsageSyncingFromCore] = useState(false);
  const [usageSyncCancelling, setUsageSyncCancelling] = useState(false);
  const [usageSyncProgress, setUsageSyncProgress] = useState<SyncCoreHistoryCursorProgress | null>(
    null
  );
  const usageSyncCancelRef = useRef(false);
  const usageSyncAbortControllerRef = useRef<AbortController | null>(null);
  const usageSyncResumeSinceRef = useRef<string | undefined>(undefined);
  // 续传起点 undefined 合法地表示"从全部历史开头续传"，不能用它判断是否可续传；
  // 必须用独立标志区分"是否存在可续传的同步"与"续传起点值"。
  const [usageSyncResumable, setUsageSyncResumable] = useState(false);
  const [accountQuotaStates, setAccountQuotaStates] = useState<Record<string, AccountQuotaState>>(
    {}
  );
  const [activeDataTab, setActiveDataTab] = useState<MonitoringDataTab>(
    initialMonitoringCenterUiState.current.activeDataTab
  );
  const [accountOverviewMode, setAccountOverviewMode] = useState<MonitoringAccountOverviewMode>(
    initialAccountOverviewUiState.current.mode
  );
  const maskAccountEmails = useAccountPrivacyStore((state) => state.maskEmails);
  const setMaskAccountEmails = useAccountPrivacyStore((state) => state.setMaskEmails);
  const accountDisplayMode: AccountDisplayMode = maskAccountEmails ? 'masked' : 'full';
  const setAccountDisplayMode = useCallback(
    (mode: AccountDisplayMode) => setMaskAccountEmails(mode === 'masked'),
    [setMaskAccountEmails]
  );
  const [accountSort, setAccountSort] = useState<AccountSortState>(
    initialAccountOverviewUiState.current.sort
  );
  const [accountPageByMode, setAccountPageByMode] = useState(() => ({
    table: 1,
    card: initialAccountOverviewUiState.current.cardPagination.page,
  }));
  const [accountPageSizeByMode, setAccountPageSizeByMode] = useState(() => ({
    table: DEFAULT_ACCOUNT_PAGE_SIZE,
    card: initialAccountOverviewUiState.current.cardPagination.pageSize,
  }));
  const [apiKeyPage, setApiKeyPage] = useState(1);
  const [apiKeyPageSize, setApiKeyPageSize] = useState<number>(
    initialMonitoringCenterUiState.current.apiKeyPageSize
  );
  const [realtimePage, setRealtimePage] = useState(1);
  const [realtimePageSize, setRealtimePageSize] = useState(
    initialMonitoringCenterUiState.current.realtimePageSize
  );
  // "仅显示低命中率" 筛选状态提升到页面级：masthead 工具条 chip 与实时表过滤共享同一状态，
  // 保证它与 "仅显示失败" chip 在同一行、embedded 与非 embedded 两条渲染路径都可达。
  const [realtimeLowCacheHitRateOnly, setRealtimeLowCacheHitRateOnly] = useState(false);
  // 低命中率筛选阈值同样提升到页面级并持久化：用户可在预设档位(<50%/<30%/<10%)间切换，
  // 或输入自定义百分比；默认沿用原先写死的 0.3，不改变既有默认体验。
  const [realtimeLowCacheHitRateThreshold, setRealtimeLowCacheHitRateThreshold] = useState(
    () => initialMonitoringCenterUiState.current.realtimeLowCacheHitRateThreshold
  );
  const focusSnapshotRef = useRef<FocusSnapshot | null>(null);
  const previousAccountPageResetStateRef = useRef<AccountOverviewPageResetState | null>(null);
  const accountQuotaStatesRef = useRef<Record<string, AccountQuotaState>>({});
  const accountQuotaRequestIdsRef = useRef<Record<string, number>>({});
  const usageImportInputRef = useRef<HTMLInputElement | null>(null);
  const deferredSearch = useDeferredValue(searchInput);
  const deferredSearchApiKeyHash = useMemo(() => sha256Hex(deferredSearch), [deferredSearch]);
  const accountPage =
    accountOverviewMode === 'card' ? accountPageByMode.card : accountPageByMode.table;
  const accountPageSize =
    accountOverviewMode === 'card' ? accountPageSizeByMode.card : accountPageSizeByMode.table;
  const customStartMs = useMemo(
    () => parseDateTimeLocalValue(customStartInput),
    [customStartInput]
  );
  const customEndMs = useMemo(() => parseDateTimeLocalValue(customEndInput), [customEndInput]);
  const customDraftStartMs = useMemo(
    () => parseDateTimeLocalValue(customDraftStartInput),
    [customDraftStartInput]
  );
  const customDraftEndMs = useMemo(
    () => parseDateTimeLocalValue(customDraftEndInput),
    [customDraftEndInput]
  );
  const customTimeRangeError = useMemo(() => {
    if (timeRange !== 'custom') return '';
    if (customStartMs === null || customEndMs === null) {
      return t('monitoring.custom_range_required');
    }
    if (customStartMs > customEndMs) {
      return t('monitoring.custom_range_invalid');
    }
    return '';
  }, [customEndMs, customStartMs, t, timeRange]);
  const customTimeRange = useMemo<MonitoringCustomTimeRange | null>(() => {
    if (
      timeRange !== 'custom' ||
      customTimeRangeError ||
      customStartMs === null ||
      customEndMs === null
    ) {
      return null;
    }
    return {
      startMs: customStartMs,
      endMs: customEndMs,
    };
  }, [customEndMs, customStartMs, customTimeRangeError, timeRange]);
  const customDraftTimeRangeError = useMemo(() => {
    if (customDraftStartMs === null || customDraftEndMs === null) {
      return t('monitoring.custom_range_required');
    }
    if (customDraftStartMs > customDraftEndMs) {
      return t('monitoring.custom_range_invalid');
    }
    return '';
  }, [customDraftEndMs, customDraftStartMs, t]);

  const {
    loading: usageLoading,
    error: usageError,
    modelPrices,
    apiKeyAliases,
    loadApiKeyAliases,
    exportUsage,
    importUsage,
    syncCoreHistory,
  } = useUsageData({ loadUsageEvents: false });

  const [selectedSession, setSelectedSession] = useState<{ id: string; title: string } | null>(null);
  const selectConversation = useCallback((id: string, title: string) => {
    setRealtimePage(1);
    setSelectedSession({ id, title });
  }, []);
  const monitoringScopeFilters = useMemo(
    () => ({
      ...preciseDrilldown,
      sessionId: selectedSession?.id,
      account: selectedAccount,
      provider: selectedProvider,
      authFile: drilldownAuthFile || undefined,
      projectId: drilldownProjectId || undefined,
      requestType: drilldownRequestType || undefined,
      minLatencyMs: drilldownMinLatencyMs,
      cacheStatus: drilldownCacheStatus || undefined,
      model: selectedModel,
      channel: selectedChannel,
      apiKeyHash: selectedApiKeyHash,
      headerTraceId: selectedHeaderTraceId,
      status: selectedStatus,
      // G2b：仅当"仅显示低命中率" chip 开启时才下推阈值，让后端做跨全部数据的 SQL 层
      // 全量筛选；未开启时不传，保持原有"不筛选"行为。
      maxCacheHitRate: realtimeLowCacheHitRateOnly ? realtimeLowCacheHitRateThreshold : undefined,
    }),
    [
      preciseDrilldown,
      selectedSession,
      drilldownAuthFile,
      drilldownCacheStatus,
      drilldownMinLatencyMs,
      drilldownProjectId,
      drilldownRequestType,
      realtimeLowCacheHitRateOnly,
      realtimeLowCacheHitRateThreshold,
      selectedAccount,
      selectedApiKeyHash,
      selectedChannel,
      selectedHeaderTraceId,
      selectedModel,
      selectedProvider,
      selectedStatus,
    ]
  );

  const {
    loading: monitoringLoading,
    overview,
    error: monitoringError,
    authFiles,
    summary: monitoringSummary,
    accountRows: monitoringAccountRows,
    apiKeyRows: monitoringApiKeyRows,
    filterOptions: monitoringFilterOptions,
    filteredRows,
    eventsHasMore,
    eventsLoadingMore,
    eventsRetentionLimited,
    eventsTotalCount,
    eventsLoadedCount,
    lastRefreshedAt: monitoringLastRefreshedAt,
    isTransitioningScope: monitoringScopeTransitioning,
    overviewDataStale: monitoringOverviewDataStale,
    hasPresentationSnapshot: hasMonitoringPresentationSnapshot,
    refreshMeta,
    refreshTitles,
    loadMoreEvents,
  } = useMonitoringData({
    config,
    modelPrices,
    apiKeyAliases,
    timeRange,
    customTimeRange,
    searchQuery: looksLikeSecret(deferredSearch) ? '' : deferredSearch,
    searchApiKeyHash: deferredSearchApiKeyHash,
    scopeFilters: monitoringScopeFilters,
  });

  const saveTitles = useCallback(async (payload: TitleUpdate) => {
    const base = requestMonitoringAvailability.serviceBase;
    if (!base) throw Error('Unavailable');
    const updated = await monitoringAnalyticsApi.updateTitles(base, managementKey, payload);
    if (updated) {
      refreshTitles();
      const item = payload.items.find((entry) => entry.session_id === selectedSession?.id);
      if (item) setSelectedSession((last) => last?.id === item.session_id
        ? { ...last, title: item.title || t('monitoring.conversation') } : last);
    }
    return updated;
  }, [managementKey, refreshTitles, requestMonitoringAvailability.serviceBase, selectedSession?.id, t]);

  const fetchHeaders = useCallback(async () => {
    if (!requestMonitoringAvailability.serviceBase) return [];
    const response = await monitoringAnalyticsApi.getHeaderSnapshots(
      requestMonitoringAvailability.serviceBase, managementKey, { days: 30, limit: 1000 }
    );
    return response.items ?? [];
  }, [managementKey, requestMonitoringAvailability.serviceBase]);
  const loadHeaderSnapshots = useMonitoringLookup(fetchHeaders, setHeaderSnapshots, isCurrentLayer);

  // options.forceOverview 默认 true：所有用户主动触发的刷新(顶部刷新、手动刷新按钮、
  // 导入/导出/同步后回刷)都强制立即重拉概览聚合。只有下方 useInterval 的同窗后台自动
  // 刷新显式传 false，走概览降频门(events 一路不受影响，仍按 autoRefreshMs 照常刷)。
  const refreshAll = useCallback(
    async (options?: { forceOverview?: boolean }) => {
      await Promise.all([
        loadApiKeyAliases(),
        refreshMeta(false, { forceOverview: options?.forceOverview ?? true }),
        loadHeaderSnapshots(options?.forceOverview ?? true).catch(() => {}),
      ]);
    },
    [loadApiKeyAliases, loadHeaderSnapshots, refreshMeta]
  );

  const setCurrentAccountPage = useCallback(
    (page: number) => {
      setAccountPageByMode((previous) => ({
        ...previous,
        [accountOverviewMode]: page,
      }));
    },
    [accountOverviewMode]
  );

  const resetCurrentAccountPage = useCallback(() => {
    setCurrentAccountPage(1);
  }, [setCurrentAccountPage]);

  useHeaderRefresh(refreshAll, isCurrentLayer);
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const updateVisibility = () => setDocumentVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', updateVisibility);
    return () => document.removeEventListener('visibilitychange', updateVisibility);
  }, []);
  useInterval(
    () => {
      // 同窗后台自动刷新：概览聚合走降频门(forceOverview:false)，事件流仍每个 tick 照常刷。
      void refreshAll({ forceOverview: false }).catch(() => {});
    },
    isCurrentLayer &&
      documentVisible &&
      connectionStatus === 'connected' &&
      Number(autoRefreshMs) > 0
      ? Number(autoRefreshMs)
      : null
  );

  const monitoringUnavailable =
    !requestMonitoringAvailability.checking && !requestMonitoringAvailability.available;
  const usageTransferAvailable = requestMonitoringAvailability.available;
  const monitoringUnavailableTitle =
    requestMonitoringAvailability.reason === 'monitoring_disabled'
      ? t('monitoring.request_monitoring_disabled_title')
      : t('monitoring.request_monitoring_unavailable_title');
  const monitoringUnavailableBody =
    requestMonitoringAvailability.reason === 'monitoring_disabled'
      ? t('monitoring.request_monitoring_disabled_body')
      : requestMonitoringAvailability.reason === 'service_unavailable'
        ? t('monitoring.request_monitoring_service_unavailable_body')
        : t('monitoring.request_monitoring_not_configured_body');
  const monitoringBlockingLoading =
    monitoringLoading && (!monitoringScopeTransitioning || !hasMonitoringPresentationSnapshot);
  const overallLoading =
    usageLoading || monitoringBlockingLoading || requestMonitoringAvailability.checking;
  // KPI 卡片级 loading 反馈：区分"切时间窗转场"（变暗+更新中遮罩）与"首屏还没有任何展示
  // 快照"（骨架占位）。去闪烁关键：kpiUpdating 用 overviewDataStale(切窗才 true、同窗后台
  // 刷新恒 false)而非 monitoringLoading，使同窗每次后台刷新不再变灰转圈，数值静默原地更新。
  const { kpiUpdating, kpiFirstLoad } = deriveMonitoringKpiLoadingState({
    monitoringLoading: overview.loading,
    overviewDataStale: monitoringOverviewDataStale,
    hasPresentationSnapshot: overview.hasData,
  });
  const combinedError = monitoringUnavailable
    ? monitoringError
    : [usageError, monitoringError].filter(Boolean).join('；');
  // 显式 stale-on-error 提示：请求失败/超时时，useMonitoringData 会保留上一次成功范围
  // 的展示快照(hasPresentationSnapshot)而不是清空页面，但这必须让用户明确知道，而不是
  // 静默地把旧数据当作最新结果展示。仅在真的还在为新 scope 转场、且已有旧快照可显示时
  // 才提示，避免和首次加载失败(还没有任何快照)的 combinedError 重复。
  const staleDataNotice =
    monitoringError && monitoringScopeTransitioning && hasMonitoringPresentationSnapshot
      ? t('monitoring.stale_data_notice')
      : null;
  const hasPrices = Object.keys(modelPrices).length > 0;
  const usageCatchUpStatusPresentation = presentUsageCatchUpStatus(
    usageCatchUpStatusQuery.found,
    usageCatchUpStatusQuery.status,
    i18n.language,
    t
  );

  useEffect(() => {
    accountQuotaStatesRef.current = accountQuotaStates;
  }, [accountQuotaStates]);

  useEffect(() => {
    writeAccountOverviewUiState({
      mode: accountOverviewMode,
      accountDisplayMode,
      sort: accountSort,
      cardPagination: {
        page: accountPageByMode.card,
        pageSize: accountPageSizeByMode.card,
      },
    });
  }, [
    accountDisplayMode,
    accountOverviewMode,
    accountPageByMode.card,
    accountPageSizeByMode.card,
    accountSort,
  ]);

  useEffect(() => {
    writeMonitoringCenterUiState({
      activeDataTab,
      timeRange,
      customStartInput,
      customEndInput,
      searchInput: maskAccountEmails || looksLikeSecret(searchInput) ? '' : searchInput,
      autoRefreshMs,
      selectedAccount,
      selectedProvider,
      selectedModel,
      selectedChannel,
      selectedApiKeyHash,
      selectedHeaderTraceId,
      selectedStatus,
      apiKeyPageSize,
      realtimePageSize,
      realtimeLowCacheHitRateThreshold,
    });
  }, [
    activeDataTab,
    apiKeyPageSize,
    autoRefreshMs,
    customEndInput,
    customStartInput,
    realtimeLowCacheHitRateThreshold,
    realtimePageSize,
    searchInput,
    maskAccountEmails,
    selectedAccount,
    selectedApiKeyHash,
    selectedChannel,
    selectedHeaderTraceId,
    selectedModel,
    selectedProvider,
    selectedStatus,
    timeRange,
  ]);

  const providerOptions = useMemo(
    () => buildProviderOptionsFromValues(monitoringFilterOptions.providers, selectedProvider, t),
    [monitoringFilterOptions.providers, selectedProvider, t]
  );

  const accountOptions = useMemo(
    () =>
      buildAccountOptions(
        monitoringFilterOptions.accountRows,
        selectedAccount,
        t,
        accountDisplayMode
      ),
    [accountDisplayMode, monitoringFilterOptions.accountRows, selectedAccount, t]
  );

  const modelOptions = useMemo(
    () => buildModelOptionsFromValues(monitoringFilterOptions.models, selectedModel, t),
    [monitoringFilterOptions.models, selectedModel, t]
  );

  const channelOptions = useMemo(
    () => buildChannelOptionsFromValues(monitoringFilterOptions.channels, selectedChannel, t),
    [monitoringFilterOptions.channels, selectedChannel, t]
  );

  // 页面内按首次出现分配编号。已分配的号码不会因刷新、排序或筛选而重新使用。
  const [knownKeys, setKnownKeys] = useState<ReadonlyMap<string, number>>(() => new Map());
  const maskedKeys = useMemo(() => {
    const missing = new Set<string>();
    const remember = (hash: string) => {
      if (hash && hash !== 'all' && !knownKeys.has(hash)) missing.add(hash);
    };
    monitoringFilterOptions.apiKeyRows.forEach((row) => remember(row.apiKeyHash));
    monitoringApiKeyRows.forEach((row) => remember(row.apiKeyHash));
    filteredRows.forEach((row) => remember(row.apiKeyHash));
    remember(selectedApiKeyHash);
    if (!missing.size) return knownKeys;
    const next = new Map(knownKeys);
    Array.from(missing).sort().forEach((hash) => next.set(hash, next.size + 1));
    return next;
  }, [knownKeys, monitoringFilterOptions.apiKeyRows, monitoringApiKeyRows, filteredRows, selectedApiKeyHash]);
  useEffect(() => {
    if (knownKeys !== maskedKeys) setKnownKeys(maskedKeys);
  }, [knownKeys, maskedKeys]);
  const maskedKeyLabel = useCallback((hash: string) => {
    const number = maskedKeys.get(hash);
    return number ? `${t('monitoring.realtime_api_key_label')} ${number}: ******` : '******';
  }, [maskedKeys, t]);

  const apiKeyOptions = useMemo(
    () => buildApiKeyOptionsFromRows(monitoringFilterOptions.apiKeyRows, selectedApiKeyHash, t).map(
      (option) => accountDisplayMode === 'masked' && option.value !== 'all'
        ? { ...option, label: maskedKeyLabel(option.value) }
        : option
    ),
    [accountDisplayMode, maskedKeyLabel, monitoringFilterOptions.apiKeyRows, selectedApiKeyHash, t]
  );

  const statusOptions = useMemo(() => buildStatusOptions(t), [t]);

  const authFilesByAuthIndex = useMemo(() => buildAuthFilesByAuthIndex(authFiles), [authFiles]);
  const accountSourceProviderStateBySourceKey = useMemo(
    () =>
      buildSourceProviderStateMap(
        buildSourceInfoMap({
          geminiApiKeys: config?.geminiApiKeys || [],
          claudeApiKeys: config?.claudeApiKeys || [],
          codexApiKeys: config?.codexApiKeys || [],
          vertexApiKeys: config?.vertexApiKeys || [],
          openaiCompatibility: config?.openaiCompatibility || [],
        })
      ),
    [config]
  );

  const scopedRows = filteredRows;
  const scopedStatsRows = useMemo(
    () => scopedRows.filter((row) => row.statsIncluded),
    [scopedRows]
  );
  const accountStatusNowMs = monitoringLastRefreshedAt?.getTime() ?? Date.now();
  const accountStatusBounds = useMemo(
    () => getRangeBounds(timeRange, accountStatusNowMs, customTimeRange),
    [accountStatusNowMs, customTimeRange, timeRange]
  );
  // 下面三个范围文案都经 formatInUtc8(读全局时区)渲染起止时刻，必须把 timeZone 纳入
  // 依赖，否则切换时区后 useMemo 命中旧缓存、文案不即时更新(R5-4 切换滞后根因)。
  // timeZone 是在被调函数内部间接读取(全局 store)，exhaustive-deps 看不到这层依赖会误报
  // "unnecessary dependency"，此处的依赖是有意的缓存失效信号，故在依赖数组行按需禁用该规则。
  const accountOverviewScopeText = useMemo(
    () => formatAccountOverviewScopeText(accountStatusBounds, i18n.language, t),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [accountStatusBounds, i18n.language, t, timeZone]
  );
  const monitoringSummaryScopeText = useMemo(
    () => formatMonitoringSummaryScopeText(
      timeRange, t, customRangeDescriptor ?? (customTimeRange ? { mode: 'range', ...customTimeRange } : null),
      i18n.language
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [customRangeDescriptor, customTimeRange, i18n.language, t, timeRange, timeZone]
  );
  // 时间行"自定义"段的紧凑标签：仅在真的处于 custom 档时用描述符还原实际选择，
  // 其余快捷档下 timeRange !== 'custom'，回退到笼统的"自定义"文案(段本身不高亮)。
  const customRangeCompactLabel = useMemo(
    () =>
      timeRange === 'custom'
        ? formatMonitoringCustomRangeCompactLabel(customRangeDescriptor, i18n.language, t)
        : t('monitoring.range_custom'),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [customRangeDescriptor, i18n.language, t, timeRange, timeZone]
  );

  const scopedSummary = monitoringSummary;
  const accountRows = monitoringAccountRows;
  const apiKeyRows = monitoringApiKeyRows;
  const accountStatusDataByRowId = useMemo(
    () => buildMonitoringAccountStatusDataMap(scopedRows, accountStatusBounds),
    [accountStatusBounds, scopedRows]
  );
  const emptyAccountStatusData = useMemo(() => {
    const resolvedBounds = resolveMonitoringStatusRangeBounds(scopedRows, accountStatusBounds);
    return resolvedBounds ? buildEmptyMonitoringStatusData(resolvedBounds) : EMPTY_STATUS_BAR_DATA;
  }, [accountStatusBounds, scopedRows]);
  const accountAuthStateByRowId = useMemo(
    () =>
      buildMonitoringAccountAuthStateMap(
        accountRows,
        authFilesByAuthIndex,
        accountSourceProviderStateBySourceKey
      ),
    [accountRows, accountSourceProviderStateBySourceKey, authFilesByAuthIndex]
  );
  const sortedAccountRows = useMemo(
    () => sortAccountRows(accountRows, accountSort),
    [accountRows, accountSort]
  );
  const groupedRealtimeRows = useMemo(
    () => buildRealtimeMonitorRows(scopedStatsRows),
    [scopedStatsRows]
  );
  const realtimeLogRows = useMemo(() => buildRealtimeLogRows(scopedRows), [scopedRows]);
  const accountPagination = useMemo(
    () => buildPaginationState(sortedAccountRows, accountPage, accountPageSize),
    [accountPage, accountPageSize, sortedAccountRows]
  );
  const apiKeyPagination = useMemo(
    () => buildPaginationState(apiKeyRows, apiKeyPage, apiKeyPageSize),
    [apiKeyPage, apiKeyPageSize, apiKeyRows]
  );
  const realtimePagination = useMemo(
    () => buildPaginationState(realtimeLogRows, realtimePage, realtimePageSize),
    [realtimeLogRows, realtimePage, realtimePageSize]
  );
  const accountPageResetState = useMemo<AccountOverviewPageResetState>(
    () => ({
      customEndInput,
      customStartInput,
      deferredSearch,
      selectedAccount,
      selectedApiKeyHash,
      selectedChannel,
      selectedHeaderTraceId,
      selectedModel,
      selectedProvider,
      selectedStatus,
      timeRange,
    }),
    [
      customEndInput,
      customStartInput,
      deferredSearch,
      selectedAccount,
      selectedApiKeyHash,
      selectedChannel,
      selectedHeaderTraceId,
      selectedModel,
      selectedProvider,
      selectedStatus,
      timeRange,
    ]
  );

  useEffect(() => {
    if (
      shouldResetAccountOverviewPage(
        previousAccountPageResetStateRef.current,
        accountPageResetState
      )
    ) {
      if (monitoringScopeTransitioning && hasMonitoringPresentationSnapshot) {
        return;
      }
      resetCurrentAccountPage();
      setApiKeyPage(1);
      setRealtimePage(1);
    }

    previousAccountPageResetStateRef.current = accountPageResetState;
  }, [
    accountPageResetState,
    hasMonitoringPresentationSnapshot,
    monitoringScopeTransitioning,
    resetCurrentAccountPage,
  ]);

  useEffect(() => {
    if (
      !shouldClampAccountOverviewPage(overallLoading, accountPage, accountPagination.currentPage)
    ) {
      return;
    }

    setCurrentAccountPage(accountPagination.currentPage);
  }, [accountPage, accountPagination.currentPage, overallLoading, setCurrentAccountPage]);

  const accountQuotaTargetsByAccount = useMemo(
    () => buildMonitoringAccountQuotaTargetsByAccount(accountRows, accountAuthStateByRowId),
    [accountAuthStateByRowId, accountRows]
  );
  const headerSnapshotLookup = useMemo(
    () => buildUsageHeaderSnapshotLookup(headerSnapshots),
    [headerSnapshots]
  );
  const scopedFailureCount = scopedSummary.failureCalls;
  const accountQuotaStatesWithObservedHeaders = useMemo(() => {
    let changed = false;
    const nextStates = Object.fromEntries(
      Object.entries(accountQuotaStates).map(([account, state]) => {
        const targets = accountQuotaTargetsByAccount.get(account) ?? [];
        const observedEntries = targets
          .map((target) =>
            buildObservedCodexAccountQuotaEntry(
              target,
              getHighConfidenceUsageHeaderSnapshotForAuthFile(headerSnapshotLookup, target.file),
              t
            )
          )
          .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
        const nextState = mergeObservedAccountQuotaState(state, targets, observedEntries) ?? state;
        changed = changed || nextState !== state;
        return [account, nextState] as const;
      })
    );
    return changed ? nextStates : accountQuotaStates;
  }, [accountQuotaStates, accountQuotaTargetsByAccount, headerSnapshotLookup, t]);

  const hasSearchFilter = Boolean(deferredSearch.trim());
  const hasDrilldown = selectedHeaderTraceId !== 'all' ||
    Boolean(
      preciseDrilldown.authIndex || preciseDrilldown.requestId || preciseDrilldown.resolvedModel || preciseDrilldown.unresolvedModel
    ) ||
    Boolean(drilldownAuthFile) ||
    Boolean(drilldownProjectId) ||
    Boolean(drilldownRequestType) ||
    Boolean(drilldownMinLatencyMs) ||
    Boolean(drilldownCacheStatus);
  const hasScopeFilter =
    Boolean(selectedSession) ||
    selectedAccount !== 'all' ||
    selectedProvider !== 'all' ||
    selectedModel !== 'all' ||
    selectedChannel !== 'all' ||
    selectedApiKeyHash !== 'all' ||
    selectedStatus !== 'all' ||
    realtimeLowCacheHitRateOnly ||
    hasDrilldown;
  const hasActiveDataFilter = hasSearchFilter || hasScopeFilter;
  const failedGroupCount = groupedRealtimeRows.filter((row) => row.failureCalls > 0).length;
  const failedOnlyActive = selectedStatus === 'failed';
  const connectionTone: MonitoringStatusTone =
    connectionStatus === 'connected' ? 'good' : connectionStatus === 'connecting' ? 'warn' : 'bad';
  const connectionLabel =
    connectionStatus === 'connected'
      ? t('common.connected_status')
      : connectionStatus === 'connecting'
        ? t('common.connecting_status')
        : connectionStatus === 'error'
          ? t('common.error')
          : t('common.disconnected_status');

  const accountOverviewColumns = useMemo(() => buildAccountOverviewColumns(t), [t]);

  const apiKeyOverviewColumns = useMemo(() => buildApiKeyOverviewColumns(t), [t]);

  const accountSortOptions = useMemo(
    () => buildAccountSortOptions(accountOverviewColumns, t),
    [accountOverviewColumns, t]
  );

  const accountPageSizeOptions =
    accountOverviewMode === 'card'
      ? ACCOUNT_OVERVIEW_CARD_PAGE_SIZE_OPTIONS
      : ACCOUNT_OVERVIEW_TABLE_PAGE_SIZE_OPTIONS;

  const primarySummaryCards = useMemo(
    () =>
      buildPrimarySummaryCards({
        summary: scopedSummary,
        accountCount: accountRows.length,
        failedGroupCount,
        hasPrices,
        locale: i18n.language,
        t,
      }),
    [accountRows.length, failedGroupCount, hasPrices, i18n.language, scopedSummary, t]
  );

  const tokenSummary = useMemo(
    () => buildTokenSummary(scopedSummary, i18n.language, t),
    [i18n.language, scopedSummary, t]
  );

  const dataTabs = useMemo<MonitoringTab<MonitoringDataTab>[]>(() => {
    const totalCalls = scopedSummary.totalCalls;
    const failureCount = scopedFailureCount;
    const realtimeHasFailure = failureCount > 0;
    const realtimeBadge = realtimeHasFailure ? failureCount : formatCompactNumber(totalCalls);
    return [
      {
        id: 'accounts',
        label: shortLabel(t, 'monitoring.data_tab_accounts_short', 'monitoring.data_tab_accounts'),
        fullLabel: t('monitoring.data_tab_accounts'),
        icon: 'accounts',
        badge: accountRows.length,
        badgeTitle: t('monitoring.data_tab_accounts_badge_title', { count: accountRows.length }),
      },
      {
        id: 'apiKeys',
        label: shortLabel(t, 'monitoring.data_tab_api_keys_short', 'monitoring.data_tab_api_keys'),
        fullLabel: t('monitoring.data_tab_api_keys'),
        icon: 'apiKeys',
        badge: apiKeyRows.length,
        badgeTitle: t('monitoring.data_tab_api_keys_badge_title', { count: apiKeyRows.length }),
      },
      {
        id: 'realtime',
        label: shortLabel(t, 'monitoring.data_tab_realtime_short', 'monitoring.data_tab_realtime'),
        fullLabel: t('monitoring.data_tab_realtime'),
        icon: 'realtime',
        badge: realtimeBadge,
        badgeTone: realtimeHasFailure ? 'failure' : 'default',
        badgeTitle: t('monitoring.data_tab_realtime_badge_title', {
          failed: failureCount,
          total: totalCalls,
        }),
      },
    ];
  }, [accountRows.length, apiKeyRows.length, scopedFailureCount, scopedSummary.totalCalls, t]);

  const handleDataTabChange = useCallback((tab: MonitoringDataTab) => {
    setActiveDataTab(tab);
  }, []);

  const restoreFocusSnapshot = useCallback(() => {
    const snapshot = focusSnapshotRef.current;
    focusSnapshotRef.current = null;
    setFocusedAccount(null);

    if (!snapshot) {
      setSelectedAccount('all');
      return;
    }

    setSearchInput(snapshot.searchInput);
    setSelectedAccount(snapshot.selectedAccount);
    setSelectedProvider(snapshot.selectedProvider);
    setSelectedModel(snapshot.selectedModel);
    setSelectedChannel(snapshot.selectedChannel);
    setSelectedApiKeyHash(snapshot.selectedApiKeyHash);
    setSelectedHeaderTraceId(snapshot.selectedHeaderTraceId);
    setSelectedStatus(snapshot.selectedStatus);
  }, []);

  const clearFilters = useCallback(() => {
    setSelectedSession(null);
    setRealtimeLowCacheHitRateOnly(false);
    setRealtimePage(1);
    focusSnapshotRef.current = null;
    setFocusedAccount(null);
    setSearchInput('');
    setSelectedAccount('all');
    setSelectedProvider('all');
    setSelectedModel('all');
    setSelectedChannel('all');
    setSelectedApiKeyHash('all');
    setSelectedHeaderTraceId('all');
    setSelectedStatus('all');
    setPreciseDrilldown({ authIndex: '', requestId: '', resolvedModel: '', unresolvedModel: '' });
    setDrilldownAuthFile('');
    setDrilldownProjectId('');
    setDrilldownRequestType('');
    setDrilldownMinLatencyMs(undefined);
    setDrilldownCacheStatus('');
  }, []);

  const renderMonitoringEmptyState = () => (
    <div className={styles.emptyState}>
      <IconInbox size={48} className={styles.emptyStateIcon} aria-hidden="true" />
      <strong className={styles.emptyStateTitle}>
        {hasActiveDataFilter ? t('monitoring.no_filtered_data') : t('monitoring.no_data')}
      </strong>
      {!hasActiveDataFilter ? (
        <details className={styles.emptyStateDetails}>
          <summary className={styles.emptyStateSummary}>
            {t('monitoring.empty_diagnostics_link')}
          </summary>
          <span className={styles.emptyStateBody}>{t('monitoring.empty_diagnostics_body')}</span>
        </details>
      ) : null}
    </div>
  );

  const openCustomRangeModal = useCallback(() => {
    setCustomDraftStartInput(customStartInput || getTodayStartInputValue());
    setCustomDraftEndInput(customEndInput || getCurrentInputValue());
    setIsCustomRangeModalOpen(true);
  }, [customEndInput, customStartInput]);

  const handleTimeRangeChange = useCallback(
    (range: MonitoringTimeRange) => {
      if (range === 'custom') {
        openCustomRangeModal();
        return;
      }
      setIsCustomRangeModalOpen(false);
      setTimeRange(range);
    },
    [openCustomRangeModal]
  );

  const handleCustomDraftStartChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setCustomDraftStartInput(event.target.value);
  }, []);

  const handleCustomDraftEndChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setCustomDraftEndInput(event.target.value);
  }, []);

  const applyCustomTimeRange = useCallback(() => {
    if (customDraftTimeRangeError) return;
    setCustomStartInput(customDraftStartInput);
    setCustomEndInput(customDraftEndInput);
    // 日期范围模式的描述符只在提交时(而不是每次草稿改动时)重新计算一次，
    // 用最终确认的开始/结束时间还原展示，与其余 hours/days 模式一致。
    const startMs = parseDateTimeLocalValue(customDraftStartInput);
    const endMs = parseDateTimeLocalValue(customDraftEndInput);
    setCustomRangeDescriptor(
      startMs !== null && endMs !== null ? { mode: 'range', startMs, endMs } : null
    );
    setTimeRange('custom');
    setIsCustomRangeModalOpen(false);
  }, [customDraftEndInput, customDraftStartInput, customDraftTimeRangeError]);

  // 任意 N 小时/N 天：换算成 [now - N, now] 的 datetime-local 输入值，复用既有
  // custom 日期区间提交路径(customStartInput/customEndInput + timeRange='custom')，
  // 不新增单独的时间范围计算口径；额外记录 hours/days 描述符，供 caption 与时间行
  // "自定义"段还原"最近 N 小时/N 天"这种更直观的展示，而不是退化成日期范围格式。
  const applyHoursTimeRange = useCallback((hours: number) => {
    const endDate = new Date();
    const startDate = new Date(endDate.getTime() - hours * 60 * 60 * 1000);
    const startValue = formatDateTimeLocalValue(startDate);
    const endValue = formatDateTimeLocalValue(endDate);
    setCustomStartInput(startValue);
    setCustomEndInput(endValue);
    setCustomDraftStartInput(startValue);
    setCustomDraftEndInput(endValue);
    setCustomRangeDescriptor({ mode: 'hours', hours });
    setTimeRange('custom');
    setIsCustomRangeModalOpen(false);
  }, []);

  const applyDaysTimeRange = useCallback((days: number) => {
    const endDate = new Date();
    const startDate = new Date(endDate.getTime() - days * 24 * 60 * 60 * 1000);
    const startValue = formatDateTimeLocalValue(startDate);
    const endValue = formatDateTimeLocalValue(endDate);
    setCustomStartInput(startValue);
    setCustomEndInput(endValue);
    setCustomDraftStartInput(startValue);
    setCustomDraftEndInput(endValue);
    setCustomRangeDescriptor({ mode: 'days', days });
    setTimeRange('custom');
    setIsCustomRangeModalOpen(false);
  }, []);

  const toggleFailedOnly = useCallback(() => {
    setSelectedStatus((previous) => (previous === 'failed' ? 'all' : 'failed'));
  }, []);

  const toggleRealtimeLowCacheHitRateOnly = useCallback(() => {
    setRealtimePage(1);
    setRealtimeLowCacheHitRateOnly((previous) => !previous);
  }, []);

  const changeRealtimeLowCacheHitRateThreshold = useCallback((threshold: number) => {
    setRealtimePage(1);
    setRealtimeLowCacheHitRateThreshold(normalizeLowCacheHitRateThreshold(threshold));
  }, []);

  const toggleApiKeyExpanded = useCallback((apiKeyId: string) => {
    setExpandedApiKeys((previous) => ({
      ...previous,
      [apiKeyId]: !previous[apiKeyId],
    }));
  }, []);

  const loadAccountQuota = useCallback(
    async (account: string, force: boolean = false) => {
      const currentState = accountQuotaStatesRef.current[account];
      const targets = accountQuotaTargetsByAccount.get(account) ?? [];
      const targetKey = targets.map((target) => target.key).join('|');
      const previousEntriesByKey =
        currentState?.targetKey === targetKey
          ? new Map(currentState.entries.map((entry) => [entry.key, entry]))
          : new Map();
      const observedEntries = targets
        .map((target) =>
          buildObservedCodexAccountQuotaEntry(
            target,
            getHighConfidenceUsageHeaderSnapshotForAuthFile(headerSnapshotLookup, target.file),
            t
          )
        )
        .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
      if (
        !force &&
        currentState &&
        currentState.status !== 'idle' &&
        currentState.targetKey === targetKey
      ) {
        return;
      }

      const requestId = (accountQuotaRequestIdsRef.current[account] ?? 0) + 1;
      accountQuotaRequestIdsRef.current[account] = requestId;

      setAccountQuotaStates((previous) => ({
        ...previous,
        [account]: {
          status: 'loading',
          targetKey,
          entries:
            previous[account]?.targetKey === targetKey
              ? (previous[account]?.entries ?? observedEntries)
              : observedEntries,
          lastRefreshedAt: previous[account]?.lastRefreshedAt,
        },
      }));

      if (targets.length === 0) {
        if (accountQuotaRequestIdsRef.current[account] !== requestId) return;
        setAccountQuotaStates((previous) => ({
          ...previous,
          [account]: {
            status: 'success',
            targetKey,
            entries: [],
            lastRefreshedAt: Date.now(),
          },
        }));
        return;
      }

      const settled = await Promise.allSettled(
        targets.map((target) => requestAccountQuota(target, t))
      );
      if (accountQuotaRequestIdsRef.current[account] !== requestId) return;

      const hasFailure = settled.some((result) => result.status === 'rejected');
      const completedAtMs = Date.now();
      const entries = settled.map((result, index) => {
        const fallback = targets[index];
        if (result.status === 'fulfilled') {
          return result.value;
        }

        const error =
          result.reason instanceof Error
            ? result.reason.message
            : String(result.reason || t('common.unknown_error'));
        const observedEntry = buildObservedCodexAccountQuotaEntry(
          fallback,
          getHighConfidenceUsageHeaderSnapshotForAuthFile(headerSnapshotLookup, fallback.file),
          t
        );
        return buildAccountQuotaRefreshFailureEntry(
          fallback,
          error,
          t,
          previousEntriesByKey.get(fallback.key),
          observedEntry,
          completedAtMs
        );
      });

      const hasSuccess = entries.some((entry) => !entry.error);
      const firstError = entries.find((entry) => entry.error)?.error;
      setAccountQuotaStates((previous) => ({
        ...previous,
        [account]: {
          status: hasFailure ? 'error' : hasSuccess ? 'success' : 'error',
          targetKey,
          entries,
          error: hasFailure ? firstError || t('common.unknown_error') : '',
          failedAtMs: hasFailure ? completedAtMs : undefined,
          lastRefreshedAt: hasFailure ? previous[account]?.lastRefreshedAt : completedAtMs,
        },
      }));
    },
    [accountQuotaTargetsByAccount, headerSnapshotLookup, t]
  );

  const toggleAccountExpanded = useCallback(
    (accountId: string) => {
      if (!expandedAccounts[accountId]) {
        void loadAccountQuota(accountId);
      }
      setExpandedAccounts((previous) => ({
        ...previous,
        [accountId]: !previous[accountId],
      }));
    },
    [expandedAccounts, loadAccountQuota]
  );

  const focusAccount = useCallback(
    (row: MonitoringAccountRow) => {
      const account = row.id;
      const accountFilterValue = row.filterValue || row.account;
      if (focusedAccount === account) {
        restoreFocusSnapshot();
        return;
      }

      if (!focusSnapshotRef.current) {
        focusSnapshotRef.current = {
          searchInput,
          selectedAccount,
          selectedProvider,
          selectedModel,
          selectedChannel,
          selectedApiKeyHash,
          selectedHeaderTraceId,
          selectedStatus,
        };
      }

      setFocusedAccount(account);
      setSelectedAccount(accountFilterValue);
    },
    [
      focusedAccount,
      restoreFocusSnapshot,
      searchInput,
      selectedAccount,
      selectedApiKeyHash,
      selectedChannel,
      selectedHeaderTraceId,
      selectedModel,
      selectedProvider,
      selectedStatus,
    ]
  );

  const handleAccountFilterChange = useCallback(
    (value: string) => {
      setSelectedAccount(value);

      if (focusedAccount && value !== focusedAccount) {
        focusSnapshotRef.current = null;
        setFocusedAccount(null);
      }
    },
    [focusedAccount]
  );

  const handleAccountPageSizeChange = useCallback(
    (pageSize: number) => {
      setAccountPageSizeByMode((previous) => ({
        ...previous,
        [accountOverviewMode]: normalizeAccountOverviewPageSize(pageSize, accountOverviewMode),
      }));
      resetCurrentAccountPage();
    },
    [accountOverviewMode, resetCurrentAccountPage]
  );

  const handleApiKeyPageSizeChange = useCallback((pageSize: number) => {
    setApiKeyPageSize(normalizeAccountOverviewPageSize(pageSize, 'table'));
    setApiKeyPage(1);
  }, []);

  const handleRealtimePageSizeChange = useCallback((pageSize: number) => {
    setRealtimePageSize(pageSize);
    setRealtimePage(1);
  }, []);

  const handleAccountSortKeyChange = useCallback(
    (key: AccountSortKey) => {
      resetCurrentAccountPage();
      setAccountSort((previous) =>
        previous.key === key
          ? previous
          : {
              key,
              direction: 'desc',
            }
      );
    },
    [resetCurrentAccountPage]
  );

  const handleAccountSort = useCallback(
    (key: AccountSortKey) => {
      resetCurrentAccountPage();
      setAccountSort((previous) =>
        previous.key === key
          ? {
              key,
              direction: previous.direction === 'desc' ? 'asc' : 'desc',
            }
          : {
              key,
              direction: 'desc',
            }
      );
    },
    [resetCurrentAccountPage]
  );

  const dataPanelActions = useMemo(() => {
    if (activeDataTab === 'accounts') {
      return (
        <AccountOverviewPanelActions
          mode={accountOverviewMode}
          accountDisplayMode={accountDisplayMode}
          searchInput={searchInput}
          accountSort={accountSort}
          accountSortOptions={accountSortOptions}
          overallLoading={overallLoading}
          t={t}
          onSearchChange={setSearchInput}
          onRefreshAll={refreshAll}
          onAccountSortKeyChange={handleAccountSortKeyChange}
          onModeChange={setAccountOverviewMode}
          onAccountDisplayModeChange={setAccountDisplayMode}
        />
      );
    }

    if (activeDataTab === 'apiKeys') {
      return <ApiKeySummaryPanelActions rowCount={apiKeyRows.length} t={t} />;
    }

    return (
      <RealtimeEventsPanelActions
        rowCount={realtimeLogRows.length}
        scopedFailureCount={scopedFailureCount}
        failedOnlyActive={failedOnlyActive}
        lowCacheHitRateOnly={realtimeLowCacheHitRateOnly}
        lowCacheHitRateThreshold={realtimeLowCacheHitRateThreshold}
        accountDisplayMode={accountDisplayMode}
        exportRows={realtimeLogRows}
        onSaveTitles={saveTitles}
        hasPrices={hasPrices}
        t={t}
        onToggleFailedOnly={toggleFailedOnly}
        onToggleLowCacheHitRateOnly={toggleRealtimeLowCacheHitRateOnly}
        onLowCacheHitRateThresholdChange={changeRealtimeLowCacheHitRateThreshold}
        onAccountDisplayModeChange={setAccountDisplayMode}
      />
    );
  }, [
    accountOverviewMode,
    accountDisplayMode,
    accountSort,
    accountSortOptions,
    activeDataTab,
    apiKeyRows.length,
    changeRealtimeLowCacheHitRateThreshold,
    failedOnlyActive,
    handleAccountSortKeyChange,
    hasPrices,
    overallLoading,
    realtimeLogRows,
    realtimeLowCacheHitRateOnly,
    realtimeLowCacheHitRateThreshold,
    refreshAll,
    saveTitles,
    scopedFailureCount,
    searchInput,
    setAccountDisplayMode,
    t,
    toggleFailedOnly,
    toggleRealtimeLowCacheHitRateOnly,
  ]);

  const handleAccountPageChange = useCallback(
    (page: number) => {
      setCurrentAccountPage(page);
    },
    [setCurrentAccountPage]
  );

  const handleApiKeyPageChange = useCallback((page: number) => {
    setApiKeyPage(page);
  }, []);

  const resolveUsageTransferError = useCallback(
    (error: unknown) => {
      const rawMessage =
        error instanceof Error ? error.message : String(error || t('common.unknown_error'));
      return rawMessage === 'usage_import_export_requires_usage_service'
        ? t('usage_stats.import_export_requires_usage_service')
        : rawMessage;
    },
    [t]
  );

  const handleUsageExport = useCallback(async () => {
    setUsageExporting(true);
    try {
      const response = await exportUsage();
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      downloadBlob({
        filename: response.filename || `usage-events-${timestamp}.jsonl`,
        blob: response.blob,
      });
      showNotification(t('usage_stats.export_success'), 'success');
    } catch (error: unknown) {
      const message = resolveUsageTransferError(error);
      showNotification(
        `${t('notification.download_failed')}${message ? `: ${message}` : ''}`,
        'error'
      );
    } finally {
      setUsageExporting(false);
    }
  }, [exportUsage, resolveUsageTransferError, showNotification, t]);

  const runSyncCoreHistory = useCallback(
    async (since: string | undefined) => {
      usageSyncCancelRef.current = false;
      setUsageSyncCancelling(false);
      const abortController = new AbortController();
      usageSyncAbortControllerRef.current = abortController;
      setUsageSyncingFromCore(true);
      setUsageSyncProgress({ batchCount: 0, added: 0, skipped: 0 });
      try {
        const outcome = await runSyncCoreHistoryCursorLoop(syncCoreHistory, {
          since,
          onProgress: (progress) => setUsageSyncProgress(progress),
          isCancelled: () => usageSyncCancelRef.current,
          signal: abortController.signal,
        });

        if (outcome.status === 'no_data') {
          usageSyncResumeSinceRef.current = undefined;
          setUsageSyncResumable(false);
          showNotification(t('usage_stats.sync_core_history_no_data'), 'warning');
          return;
        }

        if (outcome.status === 'cancelled') {
          usageSyncResumeSinceRef.current = outcome.nextSince;
          setUsageSyncResumable(true);
          showNotification(
            t('usage_stats.sync_core_history_cancelled', {
              batches: outcome.batchCount,
              added: outcome.added,
            }),
            'warning'
          );
          if (outcome.batchCount > 0) await refreshAll();
          return;
        }

        if (outcome.status === 'failed') {
          usageSyncResumeSinceRef.current = outcome.nextSince;
          setUsageSyncResumable(true);
          const code = getUsageServiceErrorCode(outcome.error);
          const message =
            code === 'cpa_core_connection_not_configured'
              ? t('usage_stats.sync_core_history_not_configured')
              : resolveUsageTransferError(outcome.error);
          if (outcome.batchCount > 0) {
            showNotification(
              t('usage_stats.sync_core_history_partial_failed', {
                batches: outcome.batchCount,
                added: outcome.added,
                nextBatch: outcome.batchCount + 1,
                message,
              }),
              'error'
            );
            await refreshAll();
          } else {
            showNotification(
              `${t('usage_stats.sync_core_history_failed')}${message ? `: ${message}` : ''}`,
              'error'
            );
          }
          return;
        }

        // completed
        usageSyncResumeSinceRef.current = undefined;
        setUsageSyncResumable(false);
        showNotification(
          t('usage_stats.sync_core_history_success', {
            added: outcome.added,
            skipped: outcome.skipped,
            batches: outcome.batchCount,
          }),
          'success'
        );
        await refreshAll();
      } finally {
        usageSyncAbortControllerRef.current = null;
        setUsageSyncingFromCore(false);
        setUsageSyncCancelling(false);
        setUsageSyncProgress(null);
      }
    },
    [refreshAll, resolveUsageTransferError, showNotification, syncCoreHistory, t]
  );

  const handleSyncCoreHistoryRangeSelect = useCallback(
    (sinceMs: number | null) => {
      const since = sinceMs === null ? undefined : new Date(sinceMs).toISOString();
      void runSyncCoreHistory(since);
    },
    [runSyncCoreHistory]
  );

  const handleSyncCoreHistoryRetry = useCallback(() => {
    void runSyncCoreHistory(usageSyncResumeSinceRef.current);
  }, [runSyncCoreHistory]);

  const handleSyncCoreHistoryCancel = useCallback(() => {
    usageSyncCancelRef.current = true;
    setUsageSyncCancelling(true);
    // 立即中断在途请求，而不是等到下一批开始前才检查取消标志；
    // 否则单批耗时较长时点击取消不会有任何效果，请求会一直跑到完成。
    usageSyncAbortControllerRef.current?.abort();
  }, []);

  const importUsageFile = useCallback(
    async (file: File) => {
      setUsageImporting(true);
      try {
        const result = await importUsage(file);
        const unsupported = result.unsupported ?? 0;
        showNotification(
          `${t('usage_stats.import_success', {
            added: result.added ?? 0,
            skipped: result.skipped ?? 0,
            total: result.total ?? 0,
            failed: result.failed ?? 0,
          })}${unsupported > 0 ? `, ${t('usage_stats.import_unsupported', { count: unsupported })}` : ''}`,
          (result.failed ?? 0) > 0 || unsupported > 0 ? 'warning' : 'success'
        );
        if (result.format?.startsWith('legacy') || (result.warnings ?? []).length > 0) {
          showNotification(t('usage_stats.import_legacy_warning'), 'warning');
        }
        await refreshAll();
      } catch (error: unknown) {
        const message = resolveUsageTransferError(error);
        showNotification(
          `${t('notification.upload_failed')}${message ? `: ${message}` : ''}`,
          'error'
        );
      } finally {
        setUsageImporting(false);
      }
    },
    [importUsage, refreshAll, resolveUsageTransferError, showNotification, t]
  );

  const handleUsageImportClick = useCallback(() => {
    if (!requestMonitoringAvailability.available) {
      showNotification(t('usage_stats.import_export_requires_usage_service'), 'warning');
      return;
    }
    usageImportInputRef.current?.click();
  }, [requestMonitoringAvailability.available, showNotification, t]);

  const handleUsageImportChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;

      if (!isUsageImportFile(file)) {
        showNotification(t('usage_stats.import_invalid'), 'error');
        return;
      }
      if (file.size > MAX_USAGE_IMPORT_FILE_SIZE) {
        showNotification(
          t('usage_stats.import_file_too_large', {
            maxSize: formatFileSize(MAX_USAGE_IMPORT_FILE_SIZE),
          }),
          'error'
        );
        return;
      }

      showConfirmation({
        title: t('usage_stats.import_confirm_title'),
        message: t('usage_stats.import_confirm_body', { name: file.name }),
        confirmText: t('usage_stats.import'),
        variant: 'primary',
        onConfirm: () => importUsageFile(file),
      });
    },
    [importUsageFile, showConfirmation, showNotification, t]
  );

  if (monitoringUnavailable) {
    return (
      <div className={styles.page}>
        <MonitoringStatusHeader
          showLoadingOverlay={false}
          monitoringUnavailable={monitoringUnavailable}
          monitoringUnavailableTitle={monitoringUnavailableTitle}
          monitoringUnavailableBody={monitoringUnavailableBody}
          t={t}
        />
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <MonitoringStatusHeader
        showLoadingOverlay={
          overallLoading &&
          !overview.progress &&
          filteredRows.length === 0 &&
          (!monitoringScopeTransitioning || !hasMonitoringPresentationSnapshot)
        }
        monitoringUnavailable={monitoringUnavailable}
        monitoringUnavailableTitle={monitoringUnavailableTitle}
        monitoringUnavailableBody={monitoringUnavailableBody}
        t={t}
      />

      <MonitoringActionBar
        usageTransferAvailable={usageTransferAvailable}
        usageExporting={usageExporting}
        usageImporting={usageImporting}
        usageSyncingFromCore={usageSyncingFromCore}
        usageSyncCancelling={usageSyncCancelling}
        usageSyncProgress={usageSyncProgress}
        hasResumableCoreHistorySync={usageSyncResumable}
        loggingToFile={isFileLogsAvailable(config)}
        modelPricesAvailable={requestMonitoringAvailability.modelPricesAvailable}
        usageImportInputRef={usageImportInputRef}
        t={t}
        onUsageExport={handleUsageExport}
        onUsageImportClick={handleUsageImportClick}
        onUsageImportChange={handleUsageImportChange}
        onSyncCoreHistoryRangeSelect={handleSyncCoreHistoryRangeSelect}
        onSyncCoreHistoryRetry={handleSyncCoreHistoryRetry}
        onSyncCoreHistoryCancel={handleSyncCoreHistoryCancel}
        statusSummary={
          <MonitoringStatusSummary
            connectionTone={connectionTone}
            connectionLabel={connectionLabel}
            lastRefreshedAt={monitoringLastRefreshedAt}
            locale={i18n.language}
            scopedFailureCount={scopedFailureCount}
            totalCalls={scopedSummary.totalCalls}
            t={t}
            usageCatchUpStatus={usageCatchUpStatusPresentation}
          />
        }
      />

      <MonitoringFiltersPanel
        masked={maskAccountEmails}
        hasDrilldown={hasDrilldown}
        conversation={selectedSession ? {
          title: filteredRows.find((row) => row.sessionId === selectedSession.id)?.conversationTitle ||
            selectedSession.title,
          onClear: () => {
            setSelectedSession(null);
            setRealtimePage(1);
          },
        } : undefined}
        timeRange={timeRange}
        customRangeCompactLabel={customRangeCompactLabel}
        autoRefreshMs={autoRefreshMs}
        selectedAccount={selectedAccount}
        selectedProvider={selectedProvider}
        selectedModel={selectedModel}
        selectedChannel={selectedChannel}
        selectedApiKeyHash={selectedApiKeyHash}
        selectedStatus={selectedStatus}
        searchInput={searchInput}
        accountOptions={accountOptions}
        providerOptions={providerOptions}
        modelOptions={modelOptions}
        channelOptions={channelOptions}
        apiKeyOptions={apiKeyOptions}
        statusOptions={statusOptions}
        combinedError={combinedError}
        staleDataNotice={staleDataNotice}
        usageStatisticsEnabled={Boolean(config?.usageStatisticsEnabled)}
        overallLoading={overallLoading}
        t={t}
        onTimeRangeChange={handleTimeRangeChange}
        onAutoRefreshChange={setAutoRefreshMs}
        onRefreshAll={refreshAll}
        onAccountFilterChange={handleAccountFilterChange}
        onProviderChange={setSelectedProvider}
        onModelChange={setSelectedModel}
        onChannelChange={setSelectedChannel}
        onApiKeyChange={setSelectedApiKeyHash}
        onStatusChange={(value) => setSelectedStatus(value as StatusFilter)}
        onSearchChange={setSearchInput}
        onClearFilters={clearFilters}
      />

      <MonitoringOverviewStatus overview={overview} stale={monitoringOverviewDataStale} />
      {(overview.hasData || (!overview.error && !overview.cancelled)) && (
        <MonitoringSummarySection
          detailsLabel={t('monitoring.summary_details')}
          primaryCards={primarySummaryCards}
          tokenSummary={tokenSummary}
          scopeText={monitoringOverviewDataStale ? t('monitoring.overview_previous') : monitoringSummaryScopeText}
          updating={kpiUpdating && !overview.progress}
          firstLoad={kpiFirstLoad}
        />
      )}

      <MonitoringDataPanel
        tabs={dataTabs}
        activeTab={activeDataTab}
        onTabChange={handleDataTabChange}
        ariaLabel={t('monitoring.data_tabs_aria_label')}
        actions={dataPanelActions}
        renderContent={(tab) => {
          if (tab === 'accounts') {
            return (
              <AccountOverviewPanel
                embedded
                mode={accountOverviewMode}
                accountDisplayMode={accountDisplayMode}
                searchInput={searchInput}
                columns={accountOverviewColumns}
                rows={sortedAccountRows}
                pagination={accountPagination}
                accountSort={accountSort}
                accountSortOptions={accountSortOptions}
                expandedAccounts={expandedAccounts}
                focusedAccount={focusedAccount}
                accountAuthStateByRowId={accountAuthStateByRowId}
                accountStatusDataByRowId={accountStatusDataByRowId}
                emptyAccountStatusData={emptyAccountStatusData}
                accountQuotaStates={accountQuotaStatesWithObservedHeaders}
                accountPageSize={accountPageSize}
                accountPageSizeOptions={accountPageSizeOptions}
                accountOverviewScopeText={accountOverviewScopeText}
                hasPrices={hasPrices}
                overallLoading={overallLoading}
                locale={i18n.language}
                emptyState={renderMonitoringEmptyState()}
                t={t}
                onSearchChange={setSearchInput}
                onRefreshAll={refreshAll}
                onAccountSortKeyChange={handleAccountSortKeyChange}
                onModeChange={setAccountOverviewMode}
                onAccountDisplayModeChange={setAccountDisplayMode}
                onAccountSort={handleAccountSort}
                onLoadAccountQuota={loadAccountQuota}
                onToggleExpanded={toggleAccountExpanded}
                onFocusAccount={focusAccount}
                onPageChange={handleAccountPageChange}
                onPageSizeChange={handleAccountPageSizeChange}
              />
            );
          }

          if (tab === 'apiKeys') {
            return (
              <ApiKeySummaryPanel
                maskedKeyLabel={maskedKeyLabel}
                embedded
                rows={apiKeyRows}
                columns={apiKeyOverviewColumns}
                pagination={apiKeyPagination}
                expandedApiKeys={expandedApiKeys}
                hasPrices={hasPrices}
                locale={i18n.language}
                pageSize={apiKeyPageSize}
                pageSizeOptions={ACCOUNT_OVERVIEW_TABLE_PAGE_SIZE_OPTIONS}
                emptyState={renderMonitoringEmptyState()}
                t={t}
                onToggleApiKey={toggleApiKeyExpanded}
                onPageChange={handleApiKeyPageChange}
                onPageSizeChange={handleApiKeyPageSizeChange}
              />
            );
          }

          return (
            <RealtimeEventsPanel
              onSelectConversation={selectConversation}
              onSaveTitles={saveTitles}
              maskedKeyLabel={maskedKeyLabel}
              embedded
              rows={realtimeLogRows}
              pagination={realtimePagination}
              pageSize={realtimePageSize}
              scopedFailureCount={scopedFailureCount}
              failedOnlyActive={failedOnlyActive}
              lowCacheHitRateOnly={realtimeLowCacheHitRateOnly}
              lowCacheHitRateThreshold={realtimeLowCacheHitRateThreshold}
              eventsHasMore={eventsHasMore}
              eventsLoadingMore={eventsLoadingMore}
              eventsRetentionLimited={eventsRetentionLimited}
              eventsTotalCount={eventsTotalCount}
              eventsLoadedCount={eventsLoadedCount}
              overallLoading={overallLoading}
              hasPrices={hasPrices}
              accountDisplayMode={accountDisplayMode}
              locale={i18n.language}
              emptyState={renderMonitoringEmptyState()}
              t={t}
              onToggleFailedOnly={toggleFailedOnly}
              onToggleLowCacheHitRateOnly={toggleRealtimeLowCacheHitRateOnly}
              onLowCacheHitRateThresholdChange={changeRealtimeLowCacheHitRateThreshold}
              onAccountDisplayModeChange={setAccountDisplayMode}
              onPageChange={setRealtimePage}
              onPageSizeChange={handleRealtimePageSizeChange}
              onLoadMoreEvents={loadMoreEvents}
            />
          );
        }}
      />

      <MonitoringCustomRangeModal
        open={isCustomRangeModalOpen}
        onClose={() => setIsCustomRangeModalOpen(false)}
        startInput={customDraftStartInput}
        endInput={customDraftEndInput}
        error={customDraftTimeRangeError}
        t={t}
        onApply={applyCustomTimeRange}
        onStartChange={handleCustomDraftStartChange}
        onEndChange={handleCustomDraftEndChange}
        onApplyHours={applyHoursTimeRange}
        onApplyDays={applyDaysTimeRange}
      />
    </div>
  );
}
