import {
  useCallback,
  type CSSProperties,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useTimezone } from '@/hooks/useTimezone';
import { useNavigate } from 'react-router-dom';
import { animate } from 'motion/mini';
import type { AnimationPlaybackControlsWithThen } from 'motion-dom';
import { getAuthFileSourceMemberKey } from '@/features/authFiles/model/authFileMutationSnapshot';
import { useInterval } from '@/hooks/useInterval';
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh';
import { usePanelFeatureAvailability } from '@/hooks/usePanelFeatureAvailability';
import { usePageTransitionLayer } from '@/components/common/PageTransitionLayer';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { IconFilterAll, IconSearch } from '@/components/ui/icons';
import { EmptyState } from '@/components/ui/EmptyState';
import { ToggleSwitch } from '@/components/ui/ToggleSwitch';
import {
  CLAUDE_CONFIG,
  CODEX_CONFIG,
  buildObservedCodexQuotaState,
  getQuotaStoreKey,
  preferFresherCodexCredits,
  resolveQuotaDisplayState,
} from '@/components/quota';
import { copyToClipboard } from '@/utils/clipboard';
import { getStatusFromError, resolveAuthProvider } from '@/utils/quota';
import {
  MAX_CARD_PAGE_SIZE,
  MIN_CARD_PAGE_SIZE,
  QUOTA_PROVIDER_TYPES,
  clampCardPageSize,
  getAuthFileIcon,
  getTypeColor,
  getTypeLabel,
  hasAuthFileStatusWarning,
  isHealthyAuthFile,
  isRuntimeOnlyAuthFile,
  normalizeProviderKey,
  parsePriorityValue,
  supportsAuthFileWebsockets,
  type QuotaProviderType,
  type ResolvedTheme,
} from '@/features/authFiles/constants';
import { getPacingPreviewMeta, DemoPacingControls } from '@/features/demo/demoFixtures';
import { WarmupPacingModal } from '@/features/authFiles/components/WarmupPacing';
import { AccountLimitsModal } from '@/features/authFiles/components/AccountLimitsModal';
import { AuthFileCard } from '@/features/authFiles/components/AuthFileCard';
import { AuthJsonPasteModal } from '@/features/authFiles/components/AuthJsonPasteModal';
import { AuthFileModelsModal } from '@/features/authFiles/components/AuthFileModelsModal';
import { AuthFilesAccountSettingsModal } from '@/features/authFiles/components/AuthFilesAccountSettingsModal';
import { TestMessageModal } from '@/features/authFiles/components/TestMessageModal';
import { OAuthExcludedCard } from '@/features/authFiles/components/OAuthExcludedCard';
import { OAuthModelAliasCard } from '@/features/authFiles/components/OAuthModelAliasCard';
import { CodexReauthDialog } from '@/features/oauth/CodexReauthDialog';
import {
  createCodexReauthTargetFromAuthFile,
  type CodexReauthTarget,
} from '@/features/oauth/codexReauthModel';
import {
  monitoringAnalyticsApi,
  usageServiceApi,
  type QuotaCooldownInfo,
  type UsageHeaderSnapshot,
} from '@/services/api/usageService';
import {
  buildUsageHeaderSnapshotLookup,
  getHighConfidenceUsageHeaderSnapshotForAuthFile,
  isUsageHeaderQuotaSnapshotExpired,
  hasExpiredUsageHeaderQuotaWindow,
} from '@/utils/usageHeaderSnapshots';
import { quotaSnapshotsApi, type CoreQuotaSnapshotEntry } from '@/services/api/quotaSnapshots';
import {
  buildCoreQuotaSnapshotLookup,
  buildObservedClaudeQuotaStateFromCoreSnapshot,
  buildObservedCodexQuotaStateFromCoreSnapshot,
  getHighConfidenceCoreQuotaSnapshotForAuthFile,
} from '@/utils/quota/coreQuotaSnapshots';
import { useAuthFilesData } from '@/features/authFiles/hooks/useAuthFilesData';
import { useAuthFilesModels } from '@/features/authFiles/hooks/useAuthFilesModels';
import { useAuthFilesOauth } from '@/features/authFiles/hooks/useAuthFilesOauth';
import { useAuthFilesReauth } from '@/features/authFiles/hooks/useAuthFilesReauth';
import {
  useAuthFilesAccountSettings,
  type AccountSettingsSaveOptions,
} from '@/features/authFiles/hooks/useAuthFilesAccountSettings';
import { useAuthFilesTestMessage } from '@/features/authFiles/hooks/useAuthFilesTestMessage';
import { useAuthFilesStatusBarCache } from '@/features/authFiles/hooks/useAuthFilesStatusBarCache';
import {
  useCodexCreditsHistoryLookup,
  withCodexCreditsHistory,
} from '@/features/authFiles/hooks/useCodexCreditsHistoryLookup';
import { useAntigravitySubscriptions } from '@/features/authFiles/hooks/useAntigravitySubscriptions';
import { useFarmEnrolledDisableGuard } from '@/features/farm/hooks/useFarmEnrolledDisableGuard';
import { useFarmDeploymentEnv } from '@/features/farm/hooks/useFarmDeploymentEnv';
import {
  BATCH_BAR_BASE_TRANSFORM,
  BATCH_BAR_HIDDEN_TRANSFORM,
  DEFAULT_COMPACT_PAGE_SIZE,
  DEFAULT_REGULAR_PAGE_SIZE,
  authFileMatchesCodexPlanFilter,
  authFileMatchesCodexStatusFilter,
  buildAuthFileCodexInspectionMap,
  buildWildcardSearch,
  compareAuthFileCreated,
  compareAuthFileModified,
  compareAuthFileName,
  compareAuthFileNote,
  compareAuthFilePriority,
  easePower2In,
  easePower3Out,
  getAuthFileCodexInspectionKey,
  getAuthFileCodexInspectionKeyForFile,
  getAuthFileCodexStatus,
  getAuthFilePatchTarget,
  getAuthFilePlanSortRank,
  getAuthFileScopedCodexQuota,
  getAuthFileSearchValues,
  getAuthFileSelectionKey,
  getAuthFileNameFromSelectionKey,
  getFreshAuthFileCodexStatusSources,
  hasPartialSharedAuthFileSelection,
  matchesAuthFileSearchText,
  normalizeAuthFilesCodexPlanFilter,
  normalizeAuthFilesCodexStatusFilter,
  stringifySearchValue,
  type AuthFileCodexInspectionSnapshot,
  type AuthFilesCodexPlanFilter,
  type AuthFilesCodexStatusFilter,
} from '@/features/authFiles/model/authFilesPageModel';
import {
  createCodexInspectionConnectionFingerprint,
  loadCodexInspectionLastRun,
} from '@/features/monitoring/codexInspection';
import {
  normalizeAuthFilesSortMode,
  normalizeAuthFilesViewMode,
  readAuthFilesUiState,
  readPersistedAuthFilesCompactMode,
  writeAuthFilesUiState,
  writePersistedAuthFilesCompactMode,
  type AuthFilesSortMode,
} from '@/features/authFiles/uiState';
import type { AuthJsonInputType } from '@/features/authFiles/sessionAuthConverter';
import type { AuthFileItem, ClaudeQuotaState, CodexQuotaState } from '@/types';
import { useAuthStore, useNotificationStore, useQuotaStore, useThemeStore } from '@/stores';
import styles from './AuthFilesPage.module.scss';

// 迁移自 cpa fork：告警账号的定向静默状态刷新节奏（对照旧版 web 端）。
// interval：常规轮询间隔；reentry cooldown：从后台/切页回来时的最短间隔，
// 避免 visibilitychange / focus 和 interval 短时间内重复触发同一账号的刷新。
const WARNING_AUTO_REFRESH_INTERVAL_MS = 240_000;
const WARNING_AUTO_REFRESH_REENTRY_COOLDOWN_MS = 15_000;

const hasInlineQuotaLayout = (file: AuthFileItem): boolean => {
  if (isRuntimeOnlyAuthFile(file)) return false;
  const provider = resolveAuthProvider(file);
  return QUOTA_PROVIDER_TYPES.has(provider as QuotaProviderType);
};

type CodexInspectionSnapshotSource = {
  fileName: string;
  authIndex?: string | number | null;
  statusCode?: number | string | null;
  action?: string | null;
  usedPercent?: number | string | null;
  isQuota?: boolean | null;
};

const readCodexInspectionRunAtMs = (run: {
  finishedAtMs?: number;
  updatedAtMs?: number;
  startedAtMs?: number;
}): number | null =>
  run.finishedAtMs && Number.isFinite(run.finishedAtMs)
    ? run.finishedAtMs
    : run.updatedAtMs && Number.isFinite(run.updatedAtMs)
      ? run.updatedAtMs
      : run.startedAtMs && Number.isFinite(run.startedAtMs)
        ? run.startedAtMs
        : null;

const toAuthFileCodexInspectionSnapshots = (
  results: CodexInspectionSnapshotSource[],
  inspectionAtMs?: number | null
): AuthFileCodexInspectionSnapshot[] =>
  results.map((item) => ({
    fileName: item.fileName,
    authIndex: item.authIndex ?? null,
    statusCode: item.statusCode ?? null,
    action: item.action ?? null,
    usedPercent: item.usedPercent ?? null,
    isQuota: item.isQuota ?? null,
    inspectionAtMs: inspectionAtMs ?? null,
  }));

const isStaleCodexReauthSnapshot = (item: AuthFileCodexInspectionSnapshot): boolean => {
  const action = typeof item.action === 'string' ? item.action.trim().toLowerCase() : '';
  const statusCode =
    typeof item.statusCode === 'number'
      ? item.statusCode
      : typeof item.statusCode === 'string'
        ? Number(item.statusCode)
        : null;
  return action === 'reauth' || statusCode === 401;
};

type QuotaCooldownState = {
  contextKey: string;
  items: Map<string, QuotaCooldownInfo>;
};

const getQuotaCooldownContextKey = (managerServiceBase: string, managementKey: string): string =>
  `${managerServiceBase}\u0000${managementKey}`;

export function AuthFilesPage() {
  const { t, i18n } = useTranslation();
  // 订阅全局时区：切换时区时整页（含 AuthFileCard 的时间戳）随之重渲染，无需刷新。
  useTimezone();
  const showNotification = useNotificationStore((state) => state.showNotification);
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const apiBase = useAuthStore((state) => state.apiBase);
  const managementKey = useAuthStore((state) => state.managementKey);
  const authFilesRequestScope = useMemo(
    () => ({ apiBase, managementKey }),
    [apiBase, managementKey]
  );
  const headerSnapshotScopeRef = useRef(authFilesRequestScope);
  const resolvedTheme: ResolvedTheme = useThemeStore((state) => state.resolvedTheme);
  const codexQuota = useQuotaStore((state) => state.codexQuota);
  const setCodexQuota = useQuotaStore((state) => state.setCodexQuota);
  const claudeQuota = useQuotaStore((state) => state.claudeQuota);
  const featureAvailability = usePanelFeatureAvailability();
  const managerServiceBase = featureAvailability.managerServiceBase;
  const pageTransitionLayer = usePageTransitionLayer();
  const isCurrentLayer = pageTransitionLayer ? pageTransitionLayer.status === 'current' : true;
  const navigate = useNavigate();

  const [filter, setFilter] = useState<'all' | string>('all');
  const [problemOnly, setProblemOnly] = useState(false);
  const [disabledOnly, setDisabledOnly] = useState(false);
  const [healthyOnly, setHealthyOnly] = useState(false);
  const [codexStatusFilter, setCodexStatusFilter] = useState<AuthFilesCodexStatusFilter>('all');
  const [codexPlanFilter, setCodexPlanFilter] = useState<AuthFilesCodexPlanFilter>('all');
  const [compactMode, setCompactMode] = useState(false);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSizeByMode, setPageSizeByMode] = useState({
    regular: DEFAULT_REGULAR_PAGE_SIZE,
    compact: DEFAULT_COMPACT_PAGE_SIZE,
  });
  const [pageSizeInput, setPageSizeInput] = useState('9');
  const [viewMode, setViewMode] = useState<'diagram' | 'list'>('list');
  const [sortMode, setSortMode] = useState<AuthFilesSortMode>('default');
  const [batchActionBarVisible, setBatchActionBarVisible] = useState(false);
  const [uiStateHydrated, setUiStateHydrated] = useState(false);
  const [authJsonPasteOpen, setAuthJsonPasteOpen] = useState(false);
  const [pacingFileKey, setPacingFileKey] = useState<string | null>(null);
  const [accountLimits, setAccountLimits] = useState<{
    file: AuthFileItem;
    source: 'settings' | 'pacing';
  } | null>(null);
  const [batchPriorityOpen, setBatchPriorityOpen] = useState(false);
  const [batchPriorityValue, setBatchPriorityValue] = useState('');
  const [codexReauthTarget, setCodexReauthTarget] = useState<CodexReauthTarget | null>(null);
  const [lastCodexInspectionResults, setLastCodexInspectionResults] = useState<
    AuthFileCodexInspectionSnapshot[]
  >([]);
  const [quotaCooldownState, setQuotaCooldownState] = useState<QuotaCooldownState>(() => ({
    contextKey: getQuotaCooldownContextKey(managerServiceBase, managementKey),
    items: new Map(),
  }));
  const quotaCooldowns = quotaCooldownState.items;
  const [headerSnapshots, setHeaderSnapshots] = useState<UsageHeaderSnapshot[]>([]);
  const [headerSnapshotGeneratedAtMs, setHeaderSnapshotGeneratedAtMs] = useState(0);
  // core `GET /quota/snapshots` 只读持久快照：core 后台调度器周期刷新写入，
  // 前端只在挂载时拉一次作为 observed 兜底，不据此自建 provider 轮询。
  const [coreQuotaSnapshots, setCoreQuotaSnapshots] = useState<CoreQuotaSnapshotEntry[]>([]);
  const coreQuotaSnapshotReqId = useRef(0);
  const floatingBatchActionsRef = useRef<HTMLDivElement>(null);
  const batchActionAnimationRef = useRef<AnimationPlaybackControlsWithThen | null>(null);
  const previousSelectionCountRef = useRef(0);
  const selectionCountRef = useRef(0);
  const quotaCooldownsRef = useRef<QuotaCooldownState>({
    contextKey: getQuotaCooldownContextKey(managerServiceBase, managementKey),
    items: new Map(),
  });
  const pendingRecoveredCodexQuotaRefreshRef = useRef<Set<string>>(new Set());
  const autoRefreshingCodexQuotaRef = useRef<Map<string, { scope: typeof authFilesRequestScope }>>(
    new Map()
  );
  const expiredHeaderCodexQuotaRefreshRef = useRef<Set<string>>(new Set());
  const skipNextRecoveredCooldownRefreshRef = useRef(false);
  // Generation token for in-flight cooldown fetches. Every fetch and every
  // context identity change bump it, so a slow, superseded response can be
  // detected and dropped; otherwise it would re-introduce stale badges after
  // the old context was invalidated.
  const cooldownReqId = useRef(0);
  const headerSnapshotReqId = useRef(0);
  // Tracks the context identity so the layout effect can detect cross-context
  // transitions synchronously (before passive effects fire) and invalidate any
  // in-flight request that belongs to the old context.
  const cooldownContextRef = useRef({ managerServiceBase, managementKey });
  const cooldownRecoveryContextRef = useRef({ managerServiceBase, managementKey });
  const headerSnapshotContextRef = useRef({ managerServiceBase, managementKey });
  // bumpAuditReloadKey 定义在 useAuthFilesData 之后（依赖其 loadFiles 的其它 hook
  // 也在中间声明），用 ref 打破声明顺序依赖，供下面 onStatusHistoryChanged 回调使用。
  const bumpAuditReloadKeyRef = useRef<(fileName: string) => void>(() => {});
  // 迁移自 cpa fork：记录每个账号最近一次告警自动刷新的时间戳，用于 interval /
  // visibilitychange / focus 三路触发之间的去重节流。
  const warningAutoRefreshAtRef = useRef<Record<string, number>>({});

  const {
    files,
    selectedFiles,
    selectionCount,
    loading,
    error,
    uploading,
    authJsonPasteSaving,
    deleting,
    deletingAll,
    statusUpdating,
    statusRefreshing,
    messageTesting,
    setMessageTesting,
    batchStatusUpdating,
    batchFieldsUpdating,
    fileInputRef,
    loadFiles,
    handleUploadClick,
    handleFileChange,
    savePastedAuthJsonSingle: savePastedAuthJson,
    handleDelete,
    handleDeleteAll,
    handleDownload,
    handleStatusToggle,
    handleStatusRefresh,
    updateFileAccountScheduling,
    toggleSelect,
    selectAllVisible,
    invertVisibleSelection,
    deselectAll,
    batchDownload,
    batchSetStatus,
    batchPatchFieldsLegacy: batchPatchFields,
    batchDelete,
  } = useAuthFilesData({
    connectionFingerprint: `${apiBase}\u0000${managementKey}`,
    requestScope: authFilesRequestScope,
    onStatusHistoryChanged: (fileName: string) => bumpAuditReloadKeyRef.current(fileName),
  });

  const quotaRefreshContext = useRef<{
    scope: typeof authFilesRequestScope;
    files: AuthFileItem[];
    connected: boolean;
  } | null>(null);
  quotaRefreshContext.current = {
    scope: authFilesRequestScope,
    files,
    connected: connectionStatus === 'connected',
  };
  useEffect(
    () => () => {
      quotaRefreshContext.current = null;
    },
    []
  );

  // farm-account-standby-control R1：停用 farm_enrolled 账号时先弹语义澄清对话框
  // （停用只停服务、容器仍温着发遥测；可选"一并移出农场"调 standby 待机）。
  // 非 farm_enrolled / 非 Claude / 重新启用一律原样透传 handleStatusToggle。
  // env 由 useFarmDeploymentEnv 解析真实部署环境传入（不写死 'test'）：guard 在用户选
  // "一并移出农场"时按 env 查 /api/farm/accounts 定位容器，生产页必须用 prod 才找得到。
  const { env: farmEnv } = useFarmDeploymentEnv();
  const { guardedToggle: guardedStatusToggle } = useFarmEnrolledDisableGuard({
    onToggle: handleStatusToggle,
    env: farmEnv,
  });

  // 迁移自旧版：「测试消息」弹窗（可选模型 + 自定义文案），详见 useAuthFilesTestMessage。
  const {
    testMessageFile,
    testMessageModel,
    setTestMessageModel,
    testMessageText,
    setTestMessageText,
    testMessageMaxTokens,
    setTestMessageMaxTokens,
    testMessageResult,
    testMessageRawExpanded,
    setTestMessageRawExpanded,
    testMessageModelsLoading,
    testMessageModelsError,
    testMessageModelOptions,
    testMessageSubmitting,
    testMessageSubmitDisabled,
    parsedTestMessageMaxTokens,
    handleTestMessage,
    closeTestMessageModal,
    submitTestMessage,
  } = useAuthFilesTestMessage({
    messageTesting,
    setMessageTesting,
    loadFiles: async () => {
      await loadFiles();
    },
  });

  const statusBarCache = useAuthFilesStatusBarCache(files);
  const uniqueAuthFileKeyByFallbackCooldownKey = useMemo(() => {
    const fallbackEntries = new Map<string, { authFileKey: string; count: number }>();
    files.forEach((file) => {
      if (isRuntimeOnlyAuthFile(file) || resolveAuthProvider(file) !== 'codex') return;
      const fallbackKey = getAuthFileCodexInspectionKey(file.name, null);
      const authFileKey = getAuthFileCodexInspectionKeyForFile(file);
      const existing = fallbackEntries.get(fallbackKey);
      if (existing) {
        existing.count += 1;
        return;
      }
      fallbackEntries.set(fallbackKey, { authFileKey, count: 1 });
    });

    const uniqueKeys = new Map<string, string>();
    fallbackEntries.forEach((entry, fallbackKey) => {
      if (entry.count === 1) uniqueKeys.set(fallbackKey, entry.authFileKey);
    });
    return uniqueKeys;
  }, [files]);
  const getQuotaCooldownForFile = useCallback(
    (file: AuthFileItem): QuotaCooldownInfo | undefined => {
      if (isRuntimeOnlyAuthFile(file) || resolveAuthProvider(file) !== 'codex') {
        return undefined;
      }
      const authFileKey = getAuthFileCodexInspectionKeyForFile(file);
      const exactCooldown = quotaCooldowns.get(authFileKey);
      if (exactCooldown) return exactCooldown;

      const fallbackKey = getAuthFileCodexInspectionKey(file.name, null);
      if (uniqueAuthFileKeyByFallbackCooldownKey.get(fallbackKey) !== authFileKey) {
        return undefined;
      }
      return quotaCooldowns.get(fallbackKey);
    },
    [quotaCooldowns, uniqueAuthFileKeyByFallbackCooldownKey]
  );

  const {
    excluded,
    excludedError,
    modelAlias,
    modelAliasError,
    allProviderModels,
    loadExcluded,
    loadModelAlias,
    deleteExcluded,
    deleteModelAlias,
    handleMappingUpdate,
    handleDeleteLink,
    handleToggleFork,
    handleRenameAlias,
    handleDeleteAlias,
  } = useAuthFilesOauth({ viewMode, files, requestScope: authFilesRequestScope });

  const {
    modelsModalOpen,
    modelsLoading,
    modelsList,
    modelsFileName,
    modelsFileType,
    modelsError,
    showModels,
    closeModelsModal,
  } = useAuthFilesModels();

  const {
    accountSettingsEditor,
    accountSettingsUpdatedText,
    accountSettingsDirty,
    accountSettingsProxyDuplicate,
    openAccountSettingsEditor,
    closeAccountSettingsEditor,
    handleAccountSettingsChange,
    handleAccountSettingsProxyBlur,
    handleAccountSettingsSave,
  } = useAuthFilesAccountSettings({
    requestScope: authFilesRequestScope,
    disableControls: connectionStatus !== 'connected',
    loadFiles: async () => {
      await loadFiles();
    },
    // cpamp 当前没有独立的「key/用量统计」重载入口；account settings 保存后
    // `loadFiles()` 已经足以刷新该 auth 文件（含 account_settings 投影），
    // 这里传空实现只是满足 hook 的双回调契约，不引入未在本次范围内的新状态源。
    loadKeyStats: async () => {},
    // 保存前的代理查重（L2）复用已加载的账号列表（内联 account_settings.proxy_url），
    // 客户端比对，不新增后端。
    accounts: files,
  });

  // 认证文件卡片内两个审计面板（reauth / 状态检查历史）的按文件重载键。
  // 重新认证成功、账号设置保存成功等会改历史的操作后，对该文件的 key +1，
  // 面板下次展开时据此重新拉取，而不是长期缓存旧历史。
  const [auditReloadKeys, setAuditReloadKeys] = useState<Record<string, number>>({});
  const bumpAuditReloadKey = useCallback((fileName: string) => {
    setAuditReloadKeys((prev) => ({ ...prev, [fileName]: (prev[fileName] ?? 0) + 1 }));
  }, []);
  bumpAuditReloadKeyRef.current = bumpAuditReloadKey;

  // 通用 OAuth 重认证（非 codex 的 OAuth 账号）：inline 授权链接 / 取消 / 回调补全
  // + 轮询。codex 仍走上面的 CodexReauthDialog。成功/失败后 bump 该文件的审计面板
  // 重载键，让 reauth 历史面板下次展开时重新拉取。
  const {
    reauthStates,
    startReauth,
    copyReauthLink,
    cancelReauth,
    updateReauthCallbackUrl,
    submitReauthCallback,
  } = useAuthFilesReauth({
    loadFiles: async () => {
      await loadFiles();
    },
    onReauthHistoryChanged: bumpAuditReloadKey,
  });

  const disableControls = connectionStatus !== 'connected';
  const normalizedFilter = normalizeProviderKey(String(filter));
  const pageSize = compactMode ? pageSizeByMode.compact : pageSizeByMode.regular;
  const connectionFingerprint = useMemo(
    () => createCodexInspectionConnectionFingerprint(apiBase, managementKey),
    [apiBase, managementKey]
  );

  useEffect(() => {
    const persistedCompactMode = readPersistedAuthFilesCompactMode();
    if (typeof persistedCompactMode === 'boolean') {
      setCompactMode(persistedCompactMode);
    }

    const persisted = readAuthFilesUiState();
    if (persisted) {
      if (typeof persisted.filter === 'string' && persisted.filter.trim()) {
        setFilter(normalizeProviderKey(persisted.filter));
      }
      if (typeof persisted.problemOnly === 'boolean') {
        setProblemOnly(persisted.problemOnly);
      }
      if (typeof persisted.disabledOnly === 'boolean') {
        setDisabledOnly(persisted.disabledOnly);
      }
      if (typeof persisted.healthyOnly === 'boolean') {
        setHealthyOnly(persisted.healthyOnly);
      }
      const persistedCodexStatusFilter = normalizeAuthFilesCodexStatusFilter(
        persisted.codexStatusFilter
      );
      if (persistedCodexStatusFilter) {
        setCodexStatusFilter(persistedCodexStatusFilter);
      }
      const persistedCodexPlanFilter = normalizeAuthFilesCodexPlanFilter(persisted.codexPlanFilter);
      if (persistedCodexPlanFilter) {
        setCodexPlanFilter(persistedCodexPlanFilter);
      }
      if (typeof persistedCompactMode !== 'boolean' && typeof persisted.compactMode === 'boolean') {
        setCompactMode(persisted.compactMode);
      }
      if (typeof persisted.search === 'string') {
        setSearch(persisted.search);
      }
      if (typeof persisted.page === 'number' && Number.isFinite(persisted.page)) {
        setPage(Math.max(1, Math.round(persisted.page)));
      }
      const legacyPageSize =
        typeof persisted.pageSize === 'number' && Number.isFinite(persisted.pageSize)
          ? clampCardPageSize(persisted.pageSize)
          : null;
      const regularPageSize =
        typeof persisted.regularPageSize === 'number' && Number.isFinite(persisted.regularPageSize)
          ? clampCardPageSize(persisted.regularPageSize)
          : (legacyPageSize ?? DEFAULT_REGULAR_PAGE_SIZE);
      const compactPageSize =
        typeof persisted.compactPageSize === 'number' && Number.isFinite(persisted.compactPageSize)
          ? clampCardPageSize(persisted.compactPageSize)
          : (legacyPageSize ?? DEFAULT_COMPACT_PAGE_SIZE);
      setPageSizeByMode({
        regular: regularPageSize,
        compact: compactPageSize,
      });
      const persistedSortMode = normalizeAuthFilesSortMode(persisted.sortMode);
      if (persistedSortMode) {
        setSortMode(persistedSortMode);
      }
      const persistedViewMode = normalizeAuthFilesViewMode(persisted.viewMode);
      if (persistedViewMode) {
        setViewMode(persistedViewMode);
      }
    }

    setUiStateHydrated(true);
  }, []);

  useEffect(() => {
    if (!uiStateHydrated) return;

    writeAuthFilesUiState({
      filter,
      problemOnly,
      disabledOnly,
      healthyOnly,
      codexStatusFilter,
      codexPlanFilter,
      compactMode,
      search,
      page,
      pageSize,
      regularPageSize: pageSizeByMode.regular,
      compactPageSize: pageSizeByMode.compact,
      sortMode,
      viewMode,
    });
    writePersistedAuthFilesCompactMode(compactMode);
  }, [
    codexPlanFilter,
    codexStatusFilter,
    compactMode,
    disabledOnly,
    filter,
    healthyOnly,
    page,
    pageSize,
    pageSizeByMode,
    problemOnly,
    search,
    sortMode,
    uiStateHydrated,
    viewMode,
  ]);

  useEffect(() => {
    setPageSizeInput(String(pageSize));
  }, [pageSize]);

  // Codex 积分消耗预测序列：挂载拉一次，之后独立 5 分钟节流，不跟随 60s 轮询。
  const creditsHistoryLookup = useCodexCreditsHistoryLookup(managerServiceBase, managementKey);

  const loadCodexInspectionSnapshots = useCallback(async () => {
    const lastRun = connectionFingerprint
      ? loadCodexInspectionLastRun(connectionFingerprint)
      : null;

    const managerServiceBase = featureAvailability.managerServiceBase;
    if (
      !featureAvailability.checking &&
      featureAvailability.serverCodexInspectionAvailable &&
      managerServiceBase
    ) {
      try {
        const runs = await usageServiceApi.listCodexInspectionRuns(
          managerServiceBase,
          managementKey,
          1
        );
        const latestRun = runs.items[0];
        if (latestRun) {
          const detail = await usageServiceApi.getCodexInspectionRun(
            managerServiceBase,
            managementKey,
            latestRun.id
          );
          setLastCodexInspectionResults(
            toAuthFileCodexInspectionSnapshots(
              detail.results,
              readCodexInspectionRunAtMs(detail.run)
            )
          );
          return;
        }
      } catch {
        // Fall back to the browser-side cache when the manager service is unavailable.
      }
    }

    setLastCodexInspectionResults(
      lastRun
        ? toAuthFileCodexInspectionSnapshots(
            lastRun.result.results,
            lastRun.result.finishedAt || lastRun.result.startedAt || null
          )
        : []
    );
  }, [
    connectionFingerprint,
    featureAvailability.checking,
    featureAvailability.managerServiceBase,
    featureAvailability.serverCodexInspectionAvailable,
    managementKey,
  ]);

  useEffect(() => {
    if (!isCurrentLayer) return;
    void loadCodexInspectionSnapshots();
  }, [isCurrentLayer, loadCodexInspectionSnapshots]);

  const setCurrentModePageSize = useCallback(
    (next: number) => {
      setPageSizeByMode((current) =>
        compactMode ? { ...current, compact: next } : { ...current, regular: next }
      );
    },
    [compactMode]
  );

  const commitPageSizeInput = (rawValue: string) => {
    const trimmed = rawValue.trim();
    if (!trimmed) {
      setPageSizeInput(String(pageSize));
      return;
    }

    const value = Number(trimmed);
    if (!Number.isFinite(value)) {
      setPageSizeInput(String(pageSize));
      return;
    }

    const next = clampCardPageSize(value);
    setCurrentModePageSize(next);
    setPageSizeInput(String(next));
    setPage(1);
  };

  const handlePageSizeChange = (event: ChangeEvent<HTMLInputElement>) => {
    const rawValue = event.currentTarget.value;
    setPageSizeInput(rawValue);

    const trimmed = rawValue.trim();
    if (!trimmed) return;

    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return;

    const rounded = Math.round(parsed);
    if (rounded < MIN_CARD_PAGE_SIZE || rounded > MAX_CARD_PAGE_SIZE) return;

    setCurrentModePageSize(rounded);
    setPage(1);
  };

  const handleSortModeChange = useCallback(
    (value: string) => {
      const nextSortMode = normalizeAuthFilesSortMode(value);
      if (!nextSortMode || nextSortMode === sortMode) return;
      setSortMode(nextSortMode);
      setPage(1);
      void loadFiles().catch(() => {});
    },
    [loadFiles, sortMode]
  );

  const handleSavePastedAuthJson = useCallback(
    async (type: AuthJsonInputType, fileName: string, jsonText: string) => {
      const savedName = await savePastedAuthJson(type, fileName, jsonText);
      if (savedName) setAuthJsonPasteOpen(false);
    },
    [savePastedAuthJson]
  );

  const handleHeaderRefresh = useCallback(async () => {
    await Promise.all([
      loadFiles(),
      loadExcluded(),
      loadModelAlias(),
      loadCodexInspectionSnapshots(),
    ]);
  }, [loadFiles, loadExcluded, loadModelAlias, loadCodexInspectionSnapshots]);

  useHeaderRefresh(handleHeaderRefresh);

  useEffect(() => {
    if (!isCurrentLayer) return;
    loadFiles();
    loadExcluded();
    loadModelAlias();
  }, [isCurrentLayer, loadFiles, loadExcluded, loadModelAlias]);

  useInterval(
    () => {
      void loadFiles().catch(() => {});
    },
    isCurrentLayer ? 240_000 : null
  );

  // 迁移自 cpa fork：对「当前处于状态告警」的账号做定向静默刷新，补充上面
  // 每 240s 的全量粗刷——粗刷只重新拉取列表快照，不会主动触发 core 侧重新探测
  // 该账号的最新状态；这里显式调用 refresh-status，让告警账号有机会尽快恢复。
  const warningFilesForAutoRefresh = useMemo(
    () =>
      files.filter((file) => {
        if (isRuntimeOnlyAuthFile(file) || file.disabled) return false;
        if (!hasAuthFileStatusWarning(file)) return false;
        if (statusRefreshing[file.name] === true) return false;
        return true;
      }),
    [files, statusRefreshing]
  );

  const refreshWarningFilesSilently = useCallback(
    (reason: 'interval' | 'layer' | 'visible' | 'focus' = 'interval') => {
      if (warningFilesForAutoRefresh.length === 0) return;

      const now = Date.now();
      const minimumElapsed =
        reason === 'interval'
          ? WARNING_AUTO_REFRESH_INTERVAL_MS
          : WARNING_AUTO_REFRESH_REENTRY_COOLDOWN_MS;

      const candidates = warningFilesForAutoRefresh.filter((file) => {
        const lastRefreshedAt = warningAutoRefreshAtRef.current[file.name] ?? 0;
        return now - lastRefreshedAt >= minimumElapsed;
      });

      if (candidates.length === 0) return;

      candidates.forEach((file) => {
        warningAutoRefreshAtRef.current[file.name] = now;
        void handleStatusRefresh(file, { silent: true, trigger: 'auto' });
      });
    },
    [handleStatusRefresh, warningFilesForAutoRefresh]
  );

  useEffect(() => {
    if (!isCurrentLayer || loading) return;
    refreshWarningFilesSilently('layer');
  }, [isCurrentLayer, loading, refreshWarningFilesSilently]);

  useEffect(() => {
    if (!isCurrentLayer) return;
    if (typeof document === 'undefined' || typeof window === 'undefined') return;

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      refreshWarningFilesSilently('visible');
    };

    const handleWindowFocus = () => {
      refreshWarningFilesSilently('focus');
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleWindowFocus);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleWindowFocus);
    };
  }, [isCurrentLayer, refreshWarningFilesSilently]);

  useEffect(() => {
    // 仅在账号真正脱离 warning 候选集时清理 cooldown。
    // 不要因为“当前正在刷新中”就把 cooldown 删掉，否则会在 finally 后立刻再次触发 auto refresh。
    const retainedWarningNames = new Set(
      files
        .filter((file) => {
          if (isRuntimeOnlyAuthFile(file) || file.disabled) return false;
          return hasAuthFileStatusWarning(file);
        })
        .map((file) => file.name)
    );

    Object.keys(warningAutoRefreshAtRef.current).forEach((name) => {
      if (!retainedWarningNames.has(name)) {
        delete warningAutoRefreshAtRef.current[name];
      }
    });
  }, [files]);

  useInterval(
    () => {
      refreshWarningFilesSilently('interval');
    },
    isCurrentLayer ? WARNING_AUTO_REFRESH_INTERVAL_MS : null
  );

  const loadQuotaCooldowns = useCallback(async () => {
    // Stamp this fetch with a fresh id so a later fetch or context identity
    // invalidation can supersede it. If the generation has changed by the time
    // we land, we drop the result instead of writing stale badges back.
    const id = ++cooldownReqId.current;
    const contextKey = getQuotaCooldownContextKey(managerServiceBase, managementKey);
    try {
      const items = await usageServiceApi.getActiveQuotaCooldowns(
        managerServiceBase,
        managementKey
      );
      if (id !== cooldownReqId.current) return;
      const next = new Map<string, QuotaCooldownInfo>();
      for (const item of items) {
        if (!item.authFileName) continue;
        const cooldownKey = getAuthFileCodexInspectionKey(
          item.authFileName,
          item.authIndex ?? null
        );
        const existing = next.get(cooldownKey);
        if (!existing || (item.recoverAtMs ?? 0) > (existing.recoverAtMs ?? 0)) {
          next.set(cooldownKey, item);
        }
      }
      setQuotaCooldownState({ contextKey, items: next });
    } catch {
      // The cooldown badge is a derived hint; fail silently and keep the last known state.
    }
  }, [managerServiceBase, managementKey]);

  const loadHeaderSnapshots = useCallback(async () => {
    if (!managerServiceBase) {
      setHeaderSnapshots([]);
      setHeaderSnapshotGeneratedAtMs(0);
      return;
    }
    const id = ++headerSnapshotReqId.current;
    try {
      const response = await monitoringAnalyticsApi.getHeaderSnapshots(
        managerServiceBase,
        managementKey,
        {
          days: 30,
          limit: 1000,
        }
      );
      if (id !== headerSnapshotReqId.current) return;
      const generatedAtMs =
        response.generated_at_ms ??
        (response as { generatedAtMs?: number }).generatedAtMs ??
        Date.now();
      expiredHeaderCodexQuotaRefreshRef.current.clear();
      headerSnapshotScopeRef.current = authFilesRequestScope;
      setHeaderSnapshots(response.items ?? []);
      setHeaderSnapshotGeneratedAtMs(generatedAtMs);
    } catch {
      // Header snapshots are passive hints; keep the current page usable if Manager data is unavailable.
    }
  }, [managementKey, managerServiceBase]);

  // core `GET /quota/snapshots` 直连 core（复用 cpamp apiClient，不经
  // manager-server），只读持久快照；挂载拉一次即可作为 observed 兜底，周期刷新
  // 交给 core 后台调度器，前端不建 interval。
  const loadCoreQuotaSnapshots = useCallback(async () => {
    const id = ++coreQuotaSnapshotReqId.current;
    try {
      const response = await quotaSnapshotsApi.getSnapshots();
      if (id !== coreQuotaSnapshotReqId.current) return;
      setCoreQuotaSnapshots(response.entries ?? []);
    } catch {
      // Core quota snapshots are a passive observed source; keep the page usable
      // if core is unavailable and fall back to the existing observed sources.
    }
  }, []);

  const refreshRecoveredCodexQuotaForFile = useCallback(
    async (file: AuthFileItem) => {
      if (resolveAuthProvider(file) !== 'codex') return false;
      if (isRuntimeOnlyAuthFile(file) || file.disabled) return false;

      const authFileKey = getAuthFileCodexInspectionKeyForFile(file);
      if (autoRefreshingCodexQuotaRef.current.get(authFileKey)?.scope === authFilesRequestScope)
        return false;
      const operation = { scope: authFilesRequestScope };
      const capturedScope = authFilesRequestScope;
      const capturedIdentity = getAuthFileSourceMemberKey(file);
      const isCurrent = () =>
        quotaRefreshContext.current?.scope === capturedScope &&
        quotaRefreshContext.current.connected &&
        quotaRefreshContext.current.files.some(
          (current) => getAuthFileSourceMemberKey(current) === capturedIdentity
        );
      if (!isCurrent()) return false;
      autoRefreshingCodexQuotaRef.current.set(authFileKey, operation);

      const storeKey = getQuotaStoreKey(CODEX_CONFIG, file);
      const previousQuota =
        (codexQuota[storeKey] as CodexQuotaState | undefined) ??
        (codexQuota[file.name] as CodexQuotaState | undefined);
      setCodexQuota((prev) => ({
        ...prev,
        [storeKey]: CODEX_CONFIG.buildLoadingState(file),
      }));

      try {
        const data = await CODEX_CONFIG.fetchQuota(file, t, capturedScope);
        if (!isCurrent()) return false;
        setCodexQuota((prev) => ({
          ...prev,
          [storeKey]: CODEX_CONFIG.buildSuccessState(data, file),
        }));
        return true;
      } catch (err: unknown) {
        if (!isCurrent()) return false;
        const message = err instanceof Error ? err.message : t('common.unknown_error');
        const status = getStatusFromError(err);
        setCodexQuota((prev) => ({
          ...prev,
          [storeKey]: CODEX_CONFIG.buildFailureState
            ? CODEX_CONFIG.buildFailureState(message, status, file, previousQuota, Date.now())
            : CODEX_CONFIG.buildErrorState(message, status, file),
        }));
        return false;
      } finally {
        if (autoRefreshingCodexQuotaRef.current.get(authFileKey) === operation)
          autoRefreshingCodexQuotaRef.current.delete(authFileKey);
      }
    },
    [authFilesRequestScope, codexQuota, setCodexQuota, t]
  );

  const refreshPendingRecoveredCodexQuotas = useCallback(() => {
    if (pendingRecoveredCodexQuotaRefreshRef.current.size === 0) return;

    for (const file of files) {
      const authFileKey = getAuthFileCodexInspectionKeyForFile(file);
      const fallbackKey = getAuthFileCodexInspectionKey(file.name, null);
      const hasExactPending = pendingRecoveredCodexQuotaRefreshRef.current.has(authFileKey);
      const hasFallbackPending =
        fallbackKey !== authFileKey &&
        pendingRecoveredCodexQuotaRefreshRef.current.has(fallbackKey) &&
        uniqueAuthFileKeyByFallbackCooldownKey.get(fallbackKey) === authFileKey;
      if (!hasExactPending && !hasFallbackPending) continue;
      if (file.disabled || resolveAuthProvider(file) !== 'codex' || isRuntimeOnlyAuthFile(file)) {
        continue;
      }
      if (hasExactPending) pendingRecoveredCodexQuotaRefreshRef.current.delete(authFileKey);
      if (hasFallbackPending) pendingRecoveredCodexQuotaRefreshRef.current.delete(fallbackKey);
      void refreshRecoveredCodexQuotaForFile(file);
    }
  }, [files, refreshRecoveredCodexQuotaForFile, uniqueAuthFileKeyByFallbackCooldownKey]);

  // Synchronously invalidate in-flight cooldown requests when the context
  // (managerServiceBase or managementKey) changes, regardless of direction
  // (A to B, A to empty, empty to A). This runs in the layout phase, before any
  // passive effect that might fire a new loadQuotaCooldowns, so a stale
  // response that resolves between renders or inside the gap between a
  // re-render and its passive effects will find its generation token already
  // invalidated.
  useLayoutEffect(() => {
    const prev = cooldownContextRef.current;
    if (prev.managerServiceBase === managerServiceBase && prev.managementKey === managementKey) {
      return;
    }
    cooldownContextRef.current = { managerServiceBase, managementKey };
    cooldownReqId.current += 1;
    const contextKey = getQuotaCooldownContextKey(managerServiceBase, managementKey);
    quotaCooldownsRef.current = { contextKey, items: new Map() };
    pendingRecoveredCodexQuotaRefreshRef.current.clear();
    skipNextRecoveredCooldownRefreshRef.current = true;
    setQuotaCooldownState((current) =>
      current.contextKey === contextKey && current.items.size === 0
        ? current
        : { contextKey, items: new Map() }
    );
  }, [managerServiceBase, managementKey]);

  useLayoutEffect(() => {
    const prev = headerSnapshotContextRef.current;
    if (prev.managerServiceBase === managerServiceBase && prev.managementKey === managementKey) {
      return;
    }
    headerSnapshotContextRef.current = { managerServiceBase, managementKey };
    headerSnapshotReqId.current += 1;
    expiredHeaderCodexQuotaRefreshRef.current.clear();
    setHeaderSnapshots((current) => (current.length === 0 ? current : []));
    setHeaderSnapshotGeneratedAtMs(0);
  }, [managerServiceBase, managementKey]);

  useEffect(() => {
    if (!isCurrentLayer || !managerServiceBase) return;
    void loadQuotaCooldowns();
    void loadHeaderSnapshots();
  }, [isCurrentLayer, managerServiceBase, loadHeaderSnapshots, loadQuotaCooldowns]);

  // core 快照直连 core（不依赖 managerServiceBase）：挂载/回到当前 layer 时拉一次
  // 即可，周期刷新交由 core 后台调度器负责，这里不设 interval。
  useEffect(() => {
    if (!isCurrentLayer) return;
    void loadCoreQuotaSnapshots();
  }, [isCurrentLayer, loadCoreQuotaSnapshots]);

  useInterval(
    () => {
      void loadQuotaCooldowns();
      void loadHeaderSnapshots();
    },
    isCurrentLayer && managerServiceBase ? 60_000 : null
  );

  useEffect(() => {
    const previous = quotaCooldownsRef.current;
    const currentContextKey = getQuotaCooldownContextKey(managerServiceBase, managementKey);
    const previousContext = cooldownRecoveryContextRef.current;
    const contextChanged =
      previousContext.managerServiceBase !== managerServiceBase ||
      previousContext.managementKey !== managementKey;
    cooldownRecoveryContextRef.current = { managerServiceBase, managementKey };
    quotaCooldownsRef.current = quotaCooldownState;
    if (
      contextChanged ||
      previous.contextKey !== quotaCooldownState.contextKey ||
      quotaCooldownState.contextKey !== currentContextKey ||
      skipNextRecoveredCooldownRefreshRef.current
    ) {
      skipNextRecoveredCooldownRefreshRef.current = false;
      pendingRecoveredCodexQuotaRefreshRef.current.clear();
      return;
    }
    if (!isCurrentLayer || !managerServiceBase) return;

    const nowMs = Date.now();
    let hasRecovered = false;
    previous.items.forEach((item, authFileKey) => {
      if (quotaCooldowns.has(authFileKey)) return;
      if (item.owner && item.owner !== 'cpamp_usage_429') return;
      if (item.recoverAtMs > nowMs + 60_000) return;
      pendingRecoveredCodexQuotaRefreshRef.current.add(authFileKey);
      hasRecovered = true;
    });

    if (!hasRecovered) return;
    void loadFiles().catch(() => {});
    refreshPendingRecoveredCodexQuotas();
  }, [
    isCurrentLayer,
    loadFiles,
    managerServiceBase,
    managementKey,
    quotaCooldowns,
    quotaCooldownState,
    refreshPendingRecoveredCodexQuotas,
  ]);

  useEffect(() => {
    refreshPendingRecoveredCodexQuotas();
  }, [files, refreshPendingRecoveredCodexQuotas]);

  const existingTypes = useMemo(() => {
    const types = new Set<string>(['all']);
    files.forEach((file) => {
      const type = normalizeProviderKey(String(file.type ?? file.provider ?? ''));
      if (type) types.add(type);
    });
    return Array.from(types);
  }, [files]);

  const codexInspectionByAuthFile = useMemo(
    () => buildAuthFileCodexInspectionMap(lastCodexInspectionResults),
    [lastCodexInspectionResults]
  );

  const headerSnapshotLookup = useMemo(
    () =>
      buildUsageHeaderSnapshotLookup(
        headerSnapshotScopeRef.current === authFilesRequestScope ? headerSnapshots : []
      ),
    [authFilesRequestScope, headerSnapshots]
  );

  // core `GET /quota/snapshots` observed 源的多键 lookup（auth_id/auth_index/name），
  // 避免身份隔离下同名文件串号。
  const coreQuotaSnapshotLookup = useMemo(
    () => buildCoreQuotaSnapshotLookup(coreQuotaSnapshots),
    [coreQuotaSnapshots]
  );

  const getActiveCodexQuota = useCallback(
    (file: AuthFileItem): CodexQuotaState | undefined => {
      if (resolveAuthProvider(file) !== 'codex') return undefined;
      const storeKey = getAuthFileCodexInspectionKeyForFile(file);
      return getAuthFileScopedCodexQuota(file, codexQuota[storeKey] ?? codexQuota[file.name]);
    },
    [codexQuota]
  );

  useEffect(() => {
    if (!isCurrentLayer || !managerServiceBase) return;
    const nowMs = headerSnapshotGeneratedAtMs || Date.now();
    for (const file of files) {
      if (resolveAuthProvider(file) !== 'codex' || isRuntimeOnlyAuthFile(file) || file.disabled) {
        continue;
      }
      const headerSnapshot = getHighConfidenceUsageHeaderSnapshotForAuthFile(
        headerSnapshotLookup,
        file
      );
      if (!hasExpiredUsageHeaderQuotaWindow(headerSnapshot, nowMs)) continue;

      const activeQuota = getActiveCodexQuota(file);
      const fetchedAtMs =
        activeQuota?.status === 'success' && typeof activeQuota.fetchedAtMs === 'number'
          ? activeQuota.fetchedAtMs
          : 0;
      const headerAtMs =
        typeof headerSnapshot?.timestamp_ms === 'number' ? headerSnapshot.timestamp_ms : 0;
      if (fetchedAtMs > headerAtMs) continue;

      const authFileKey = getAuthFileCodexInspectionKeyForFile(file);
      const marker = `${authFileKey}:${headerSnapshot?.event_hash ?? ''}:${headerAtMs}`;
      if (expiredHeaderCodexQuotaRefreshRef.current.has(marker)) continue;
      expiredHeaderCodexQuotaRefreshRef.current.add(marker);
      void refreshRecoveredCodexQuotaForFile(file);
    }
  }, [
    files,
    getActiveCodexQuota,
    headerSnapshotGeneratedAtMs,
    headerSnapshotLookup,
    isCurrentLayer,
    managerServiceBase,
    refreshRecoveredCodexQuotaForFile,
  ]);

  const codexStatusSourcesByAuthFileKey = useMemo(() => {
    const sourcesMap = new Map<string, ReturnType<typeof getFreshAuthFileCodexStatusSources>>();
    files.forEach((file) => {
      const statusKey = getAuthFileCodexInspectionKeyForFile(file);
      const headerSnapshot = getHighConfidenceUsageHeaderSnapshotForAuthFile(
        headerSnapshotLookup,
        file
      );
      const freshHeaderSnapshot = isUsageHeaderQuotaSnapshotExpired(
        headerSnapshot,
        headerSnapshotGeneratedAtMs || Date.now()
      )
        ? undefined
        : headerSnapshot;
      sourcesMap.set(
        statusKey,
        getFreshAuthFileCodexStatusSources(
          file,
          getActiveCodexQuota(file),
          codexInspectionByAuthFile.get(statusKey),
          freshHeaderSnapshot
        )
      );
    });
    return sourcesMap;
  }, [
    codexInspectionByAuthFile,
    files,
    getActiveCodexQuota,
    headerSnapshotGeneratedAtMs,
    headerSnapshotLookup,
  ]);

  const getDisplayCodexQuota = useCallback(
    (file: AuthFileItem): CodexQuotaState | undefined => {
      if (resolveAuthProvider(file) !== 'codex') return undefined;
      const statusKey = getAuthFileCodexInspectionKeyForFile(file);
      const activeQuota = getActiveCodexQuota(file);
      // 请求头 usage snapshot 是"最近一次真实请求"观测，比 core 只读持久快照更
      // 新鲜，因此优先用它做 observed 兜底；core 快照只在没有请求头观测时兜底。
      const headerObservedQuota = buildObservedCodexQuotaState(
        file,
        codexStatusSourcesByAuthFileKey.get(statusKey)?.headerSnapshot,
        t,
        headerSnapshotGeneratedAtMs || Date.now()
      );
      const coreObservedQuota = buildObservedCodexQuotaStateFromCoreSnapshot(
        file,
        getHighConfidenceCoreQuotaSnapshotForAuthFile(coreQuotaSnapshotLookup, file),
        t
      );
      // 其余字段仍是请求头优先；仅积分三字段按两边时间戳择新，避免闲置账号显示陈旧余额。
      const observedQuota = preferFresherCodexCredits(
        headerObservedQuota ?? coreObservedQuota,
        headerObservedQuota,
        coreObservedQuota
      );
      // 与配额管理页 QuotaSection 同口径：只给 Codex 卡片挂积分序列，渲染由共用 renderCodexItems 完成。
      return withCodexCreditsHistory(
        resolveQuotaDisplayState(activeQuota, observedQuota),
        creditsHistoryLookup,
        file
      );
    },
    [
      codexStatusSourcesByAuthFileKey,
      coreQuotaSnapshotLookup,
      creditsHistoryLookup,
      getActiveCodexQuota,
      headerSnapshotGeneratedAtMs,
      t,
    ]
  );

  const getActiveClaudeQuota = useCallback(
    (file: AuthFileItem): ClaudeQuotaState | undefined => {
      if (resolveAuthProvider(file) !== 'claude') return undefined;
      const storeKey = getQuotaStoreKey(CLAUDE_CONFIG, file);
      return claudeQuota[storeKey] as ClaudeQuotaState | undefined;
    },
    [claudeQuota]
  );

  // Claude 目前没有请求头 usage snapshot 观测源（该机制只覆盖 Codex），core 只读
  // 持久快照是 Claude 认证文件页唯一的 observed 兜底源：挂载拉一次即可让用户不用
  // 点进详情才看到配额，不覆盖 cooldown 恢复 / expiry 触发的真实刷新结果。
  const getDisplayClaudeQuota = useCallback(
    (file: AuthFileItem): ClaudeQuotaState | undefined => {
      if (resolveAuthProvider(file) !== 'claude') return undefined;
      const activeQuota = getActiveClaudeQuota(file);
      const observedQuota = buildObservedClaudeQuotaStateFromCoreSnapshot(
        file,
        getHighConfidenceCoreQuotaSnapshotForAuthFile(coreQuotaSnapshotLookup, file),
        t
      );
      return resolveQuotaDisplayState(activeQuota, observedQuota);
    },
    [coreQuotaSnapshotLookup, getActiveClaudeQuota, t]
  );

  const codexStatusByAuthFileKey = useMemo(() => {
    const statusMap = new Map<string, ReturnType<typeof getAuthFileCodexStatus>>();
    files.forEach((file) => {
      const statusKey = getAuthFileCodexInspectionKeyForFile(file);
      const sources = codexStatusSourcesByAuthFileKey.get(statusKey);
      statusMap.set(
        statusKey,
        getAuthFileCodexStatus(
          file,
          getDisplayCodexQuota(file),
          sources?.inspection,
          sources?.headerSnapshot
        )
      );
    });
    return statusMap;
  }, [codexStatusSourcesByAuthFileKey, files, getDisplayCodexQuota]);

  const filesMatchingStatusFilters = useMemo(
    () =>
      files.filter((file) => {
        if (disabledOnly && file.disabled !== true) return false;
        if (healthyOnly && !isHealthyAuthFile(file)) return false;
        const codexStatus = codexStatusByAuthFileKey.get(
          getAuthFileCodexInspectionKeyForFile(file)
        );
        // 「仅显示有问题账号」判定改用结构化 hasAuthFileStatusWarning：
        // auto_quarantined 最高优先级，涵盖此前基于纯文本 status_message
        // 会漏判的隔离号（隔离锁清除与 status_message 落库非原子，隔离号可能
        // 暂时仍带健康文案）。
        if (problemOnly && !hasAuthFileStatusWarning(file) && !codexStatus?.badges.length) {
          return false;
        }
        if (codexStatus && !authFileMatchesCodexStatusFilter(codexStatus, codexStatusFilter)) {
          return false;
        }
        if (
          !authFileMatchesCodexPlanFilter(
            file,
            getDisplayCodexQuota(file),
            codexPlanFilter,
            getHighConfidenceUsageHeaderSnapshotForAuthFile(headerSnapshotLookup, file)
          )
        ) {
          return false;
        }
        return true;
      }),
    [
      codexPlanFilter,
      codexStatusByAuthFileKey,
      codexStatusFilter,
      disabledOnly,
      files,
      getDisplayCodexQuota,
      headerSnapshotLookup,
      healthyOnly,
      problemOnly,
    ]
  );

  const sortOptions = useMemo(
    () => [
      { value: 'default', label: t('auth_files.sort_default') },
      { value: 'name-asc', label: t('auth_files.sort_name_asc') },
      { value: 'note-asc', label: t('auth_files.sort_note_asc') },
      { value: 'note-desc', label: t('auth_files.sort_note_desc') },
      { value: 'priority-desc', label: t('auth_files.sort_priority_desc') },
      { value: 'priority-asc', label: t('auth_files.sort_priority_asc') },
      { value: 'plan-desc', label: t('auth_files.sort_plan_desc') },
      { value: 'plan-asc', label: t('auth_files.sort_plan_asc') },
      { value: 'added-desc', label: t('auth_files.sort_added_desc') },
      { value: 'added-asc', label: t('auth_files.sort_added_asc') },
      { value: 'modified-desc', label: t('auth_files.sort_modified_desc') },
      { value: 'modified-asc', label: t('auth_files.sort_modified_asc') },
    ],
    [t]
  );

  const codexStatusFilterOptions = useMemo(
    () => [
      { value: 'all', label: t('auth_files.codex_status_filter_all') },
      { value: 'reauth', label: t('auth_files.codex_status_filter_reauth') },
      { value: 'quota_limited', label: t('auth_files.codex_status_filter_quota_limited') },
      {
        value: 'five_hour_limited',
        label: t('auth_files.codex_status_filter_five_hour_limited'),
      },
      { value: 'weekly_limited', label: t('auth_files.codex_status_filter_weekly_limited') },
      { value: 'monthly_limited', label: t('auth_files.codex_status_filter_monthly_limited') },
      {
        value: 'disabled_with_reset',
        label: t('auth_files.codex_status_filter_disabled_with_reset'),
      },
    ],
    [t]
  );

  const codexPlanFilterOptions = useMemo(
    () => [
      { value: 'all', label: t('auth_files.codex_plan_filter_all') },
      { value: 'free', label: t('codex_quota.plan_free') },
      { value: 'plus', label: t('codex_quota.plan_plus') },
      { value: 'team', label: t('codex_quota.plan_team') },
      { value: 'prolite', label: t('codex_quota.plan_prolite') },
      { value: 'pro', label: t('codex_quota.plan_pro') },
      { value: 'unknown', label: t('auth_files.codex_plan_filter_unknown') },
    ],
    [t]
  );

  const typeCounts = useMemo(() => {
    const counts: Record<string, number> = { all: filesMatchingStatusFilters.length };
    filesMatchingStatusFilters.forEach((file) => {
      const type = normalizeProviderKey(String(file.type ?? file.provider ?? ''));
      if (!type) return;
      counts[type] = (counts[type] || 0) + 1;
    });
    return counts;
  }, [filesMatchingStatusFilters]);

  const normalizedSearch = search.trim();
  const wildcardSearch = useMemo(() => buildWildcardSearch(normalizedSearch), [normalizedSearch]);

  const filtered = useMemo(() => {
    return filesMatchingStatusFilters.filter((item) => {
      const type = normalizeProviderKey(String(item.type ?? item.provider ?? ''));
      const matchType = normalizedFilter === 'all' || type === normalizedFilter;
      const authFileKey = getAuthFileCodexInspectionKeyForFile(item);
      const planHeaderSnapshot = getHighConfidenceUsageHeaderSnapshotForAuthFile(
        headerSnapshotLookup,
        item
      );
      const statusHeaderSnapshot = codexStatusSourcesByAuthFileKey.get(authFileKey)?.headerSnapshot;
      const matchSearch =
        !normalizedSearch ||
        stringifySearchValue(
          getAuthFileSearchValues(
            item,
            t,
            getDisplayCodexQuota(item),
            codexStatusByAuthFileKey.get(authFileKey),
            statusHeaderSnapshot,
            planHeaderSnapshot
          )
        ).some((value) => {
          const content = value.toString();
          return wildcardSearch
            ? wildcardSearch.test(content)
            : matchesAuthFileSearchText(content, normalizedSearch);
        });
      return matchType && matchSearch;
    });
  }, [
    codexStatusByAuthFileKey,
    codexStatusSourcesByAuthFileKey,
    filesMatchingStatusFilters,
    getDisplayCodexQuota,
    headerSnapshotLookup,
    normalizedFilter,
    normalizedSearch,
    t,
    wildcardSearch,
  ]);

  const sorted = useMemo(() => {
    const copy = [...filtered];
    if (sortMode === 'default') {
      copy.sort((a, b) => {
        const providerA = normalizeProviderKey(String(a.provider ?? a.type ?? 'unknown'));
        const providerB = normalizeProviderKey(String(b.provider ?? b.type ?? 'unknown'));
        const providerCompare = providerA.localeCompare(providerB);
        if (providerCompare !== 0) return providerCompare;
        return compareAuthFileName(a, b);
      });
    } else if (sortMode === 'name-asc') {
      copy.sort(compareAuthFileName);
    } else if (sortMode === 'note-asc' || sortMode === 'note-desc') {
      copy.sort((a, b) => compareAuthFileNote(a, b, sortMode === 'note-desc' ? 'desc' : 'asc'));
    } else if (sortMode === 'priority-asc' || sortMode === 'priority-desc') {
      copy.sort((a, b) =>
        compareAuthFilePriority(a, b, sortMode === 'priority-desc' ? 'desc' : 'asc')
      );
    } else if (sortMode === 'added-asc' || sortMode === 'added-desc') {
      copy.sort((a, b) => compareAuthFileCreated(a, b, sortMode === 'added-desc' ? 'desc' : 'asc'));
    } else if (sortMode === 'modified-asc' || sortMode === 'modified-desc') {
      copy.sort((a, b) =>
        compareAuthFileModified(a, b, sortMode === 'modified-desc' ? 'desc' : 'asc')
      );
    } else if (sortMode === 'plan-asc' || sortMode === 'plan-desc') {
      copy.sort((a, b) => {
        const leftRank = getAuthFilePlanSortRank(
          a,
          getDisplayCodexQuota(a),
          getHighConfidenceUsageHeaderSnapshotForAuthFile(headerSnapshotLookup, a)
        );
        const rightRank = getAuthFilePlanSortRank(
          b,
          getDisplayCodexQuota(b),
          getHighConfidenceUsageHeaderSnapshotForAuthFile(headerSnapshotLookup, b)
        );
        const leftKnown = leftRank !== null && leftRank !== undefined;
        const rightKnown = rightRank !== null && rightRank !== undefined;

        if (leftKnown || rightKnown) {
          if (!leftKnown) return 1;
          if (!rightKnown) return -1;
          const rankDiff = sortMode === 'plan-desc' ? rightRank - leftRank : leftRank - rightRank;
          if (rankDiff !== 0) return rankDiff;
        }

        return compareAuthFileName(a, b);
      });
    }
    return copy;
  }, [filtered, getDisplayCodexQuota, headerSnapshotLookup, sortMode]);

  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const start = (currentPage - 1) * pageSize;
  const pageItems = useMemo(() => sorted.slice(start, start + pageSize), [pageSize, sorted, start]);
  const { subscriptions: antigravitySubscriptions, refreshSubscription } =
    useAntigravitySubscriptions();
  const pageHasInlineQuotaCards = !compactMode && pageItems.some(hasInlineQuotaLayout);
  const selectablePageItems = useMemo(
    () => pageItems.filter((file) => !isRuntimeOnlyAuthFile(file)),
    [pageItems]
  );
  const selectableFilteredItems = useMemo(
    () => sorted.filter((file) => !isRuntimeOnlyAuthFile(file)),
    [sorted]
  );
  const fileBySelectionKey = useMemo(() => {
    const map = new Map<string, AuthFileItem>();
    files.forEach((file) => {
      map.set(getAuthFileSelectionKey(file), file);
    });
    return map;
  }, [files]);
  const selectedKeys = useMemo(() => Array.from(selectedFiles), [selectedFiles]);
  const selectedFileNames = useMemo(
    () =>
      Array.from(
        new Set(selectedKeys.map(getAuthFileNameFromSelectionKey).filter((name) => name.trim()))
      ),
    [selectedKeys]
  );
  const selectedTargetFiles = useMemo(
    () =>
      selectedKeys
        .map((key) => fileBySelectionKey.get(key))
        .filter((file): file is AuthFileItem => Boolean(file)),
    [fileBySelectionKey, selectedKeys]
  );
  const selectedPatchTargets = useMemo(
    () => selectedTargetFiles.map(getAuthFilePatchTarget),
    [selectedTargetFiles]
  );
  const selectedWebsocketPatchTargets = useMemo(
    () =>
      selectedTargetFiles
        .filter((file) => supportsAuthFileWebsockets(String(file.type ?? file.provider ?? '')))
        .map(getAuthFilePatchTarget),
    [selectedTargetFiles]
  );
  const selectedHasStatusUpdating = useMemo(
    () => selectedFileNames.some((name) => statusUpdating[name] === true),
    [selectedFileNames, statusUpdating]
  );
  const selectedHasPartialSharedAuthFile = useMemo(
    () => hasPartialSharedAuthFileSelection(files, selectedKeys),
    [files, selectedKeys]
  );
  const batchStatusButtonsDisabled =
    disableControls ||
    selectedFileNames.length === 0 ||
    batchStatusUpdating ||
    selectedHasStatusUpdating;
  const batchFieldsButtonsDisabled =
    disableControls || selectedPatchTargets.length === 0 || batchFieldsUpdating;
  const batchCodexFieldsButtonsDisabled =
    disableControls || selectedWebsocketPatchTargets.length === 0 || batchFieldsUpdating;
  const batchDeleteButtonsDisabled =
    disableControls || selectedFileNames.length === 0 || selectedHasPartialSharedAuthFile;

  const copyTextWithNotification = useCallback(
    async (text: string) => {
      const copied = await copyToClipboard(text);
      showNotification(
        copied
          ? t('notification.link_copied', { defaultValue: 'Copied to clipboard' })
          : t('notification.copy_failed', { defaultValue: 'Copy failed' }),
        copied ? 'success' : 'error'
      );
    },
    [showNotification, t]
  );

  const handleOpenBatchPriority = useCallback(() => {
    setBatchPriorityValue('');
    setBatchPriorityOpen(true);
  }, []);

  const handleBatchPrioritySave = useCallback(async () => {
    const parsedPriority = parsePriorityValue(batchPriorityValue);
    if (parsedPriority === undefined) {
      showNotification(t('auth_files.batch_priority_invalid'), 'error');
      return;
    }

    const result = await batchPatchFields(selectedPatchTargets, { priority: parsedPriority });
    if (result) {
      setBatchPriorityOpen(false);
    }
  }, [batchPatchFields, batchPriorityValue, selectedPatchTargets, showNotification, t]);

  const handleBatchCodexWebsockets = useCallback(
    (websockets: boolean) => {
      void batchPatchFields(selectedWebsocketPatchTargets, { websockets });
    },
    [batchPatchFields, selectedWebsocketPatchTargets]
  );

  const handleCodexReauthSuccess = useCallback(async () => {
    const target = codexReauthTarget;
    await loadFiles();
    await loadCodexInspectionSnapshots();
    if (target?.fileName) {
      bumpAuditReloadKey(target.fileName);
    }
    if (!target?.fileName) return;

    const targetKey = getAuthFileCodexInspectionKey(target.fileName, target.authIndex ?? null);
    setLastCodexInspectionResults((current) =>
      current.filter((item) => {
        const itemKey = getAuthFileCodexInspectionKey(item.fileName, item.authIndex ?? null);
        return itemKey !== targetKey || !isStaleCodexReauthSnapshot(item);
      })
    );
  }, [bumpAuditReloadKey, codexReauthTarget, loadCodexInspectionSnapshots, loadFiles]);

  // 账号设置保存成功后（hook 内部会把 editor 置空）也会改变身份/审计相关历史，
  // 这里包一层：调用 hook 自带的保存逻辑，再据「保存前 fileName、保存后 editor 已关闭」
  // 判断成功，据此 bump 该文件的审计面板重载键。
  const handleAccountSettingsSaveWithAuditReload = useCallback(
    async (options?: AccountSettingsSaveOptions) => {
      const fileName = accountSettingsEditor?.fileName;
      await handleAccountSettingsSave(options);
      if (fileName) {
        bumpAuditReloadKey(fileName);
      }
    },
    [accountSettingsEditor, bumpAuditReloadKey, handleAccountSettingsSave]
  );

  const openExcludedEditor = useCallback(
    (provider?: string) => {
      const providerValue = (provider || (filter !== 'all' ? String(filter) : '')).trim();
      const params = new URLSearchParams();
      if (providerValue) {
        params.set('provider', providerValue);
      }
      const nextSearch = params.toString();
      navigate(`/auth-files/oauth-excluded${nextSearch ? `?${nextSearch}` : ''}`, {
        state: { fromAuthFiles: true },
      });
    },
    [filter, navigate]
  );

  const openModelAliasEditor = useCallback(
    (provider?: string) => {
      const providerValue = (provider || (filter !== 'all' ? String(filter) : '')).trim();
      const params = new URLSearchParams();
      if (providerValue) {
        params.set('provider', providerValue);
      }
      const nextSearch = params.toString();
      navigate(`/auth-files/oauth-model-alias${nextSearch ? `?${nextSearch}` : ''}`, {
        state: { fromAuthFiles: true },
      });
    },
    [filter, navigate]
  );

  useLayoutEffect(() => {
    if (typeof window === 'undefined') return;

    const actionsEl = floatingBatchActionsRef.current;
    if (!actionsEl) {
      document.documentElement.style.removeProperty('--auth-files-action-bar-height');
      return;
    }

    const updatePadding = () => {
      const height = actionsEl.getBoundingClientRect().height;
      document.documentElement.style.setProperty('--auth-files-action-bar-height', `${height}px`);
    };

    updatePadding();
    window.addEventListener('resize', updatePadding);

    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updatePadding);
    ro?.observe(actionsEl);

    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', updatePadding);
      document.documentElement.style.removeProperty('--auth-files-action-bar-height');
    };
  }, [batchActionBarVisible, selectionCount]);

  useEffect(() => {
    selectionCountRef.current = selectionCount;
    if (selectionCount > 0) {
      setBatchActionBarVisible(true);
    }
  }, [selectionCount]);

  useLayoutEffect(() => {
    if (!batchActionBarVisible) return;
    const currentCount = selectionCount;
    const previousCount = previousSelectionCountRef.current;
    const actionsEl = floatingBatchActionsRef.current;
    if (!actionsEl) return;

    batchActionAnimationRef.current?.stop();
    batchActionAnimationRef.current = null;

    if (currentCount > 0 && previousCount === 0) {
      batchActionAnimationRef.current = animate(
        actionsEl,
        {
          transform: [BATCH_BAR_HIDDEN_TRANSFORM, BATCH_BAR_BASE_TRANSFORM],
          opacity: [0, 1],
        },
        {
          duration: 0.28,
          ease: easePower3Out,
          onComplete: () => {
            actionsEl.style.transform = BATCH_BAR_BASE_TRANSFORM;
            actionsEl.style.opacity = '1';
          },
        }
      );
    } else if (currentCount === 0 && previousCount > 0) {
      batchActionAnimationRef.current = animate(
        actionsEl,
        {
          transform: [BATCH_BAR_BASE_TRANSFORM, BATCH_BAR_HIDDEN_TRANSFORM],
          opacity: [1, 0],
        },
        {
          duration: 0.22,
          ease: easePower2In,
          onComplete: () => {
            if (selectionCountRef.current === 0) {
              setBatchActionBarVisible(false);
            }
          },
        }
      );
    }

    previousSelectionCountRef.current = currentCount;
  }, [batchActionBarVisible, selectionCount]);

  useEffect(
    () => () => {
      batchActionAnimationRef.current?.stop();
      batchActionAnimationRef.current = null;
    },
    []
  );

  const renderFilterTags = () => (
    <div className={styles.filterTags}>
      {existingTypes.map((type) => {
        const isActive = normalizedFilter === type;
        const iconSrc = getAuthFileIcon(type, resolvedTheme);
        const color =
          type === 'all'
            ? { bg: 'var(--color-primary-light-9)', text: 'var(--primary-color)' }
            : getTypeColor(type, resolvedTheme);
        const buttonStyle = {
          '--filter-color': color.text,
          '--filter-surface': color.bg,
          '--filter-active-text': resolvedTheme === 'dark' ? '#111827' : '#ffffff',
        } as CSSProperties;

        return (
          <button
            key={type}
            className={`${styles.filterTag} ${isActive ? styles.filterTagActive : ''}`}
            style={buttonStyle}
            onClick={() => {
              setFilter(type);
              setPage(1);
            }}
          >
            <span className={styles.filterTagLabel}>
              {type === 'all' ? (
                <span className={`${styles.filterTagIconWrap} ${styles.filterAllIconWrap}`}>
                  <IconFilterAll className={styles.filterAllIcon} size={16} />
                </span>
              ) : (
                <span className={styles.filterTagIconWrap}>
                  {iconSrc ? (
                    <img src={iconSrc} alt="" className={styles.filterTagIcon} />
                  ) : (
                    <span className={styles.filterTagIconFallback}>
                      {getTypeLabel(t, type).slice(0, 1).toUpperCase()}
                    </span>
                  )}
                </span>
              )}
              <span className={styles.filterTagText}>{getTypeLabel(t, type)}</span>
            </span>
            <span className={styles.filterTagCount}>{typeCounts[type] ?? 0}</span>
          </button>
        );
      })}
    </div>
  );

  const codexResultFilterActive = codexStatusFilter !== 'all' || codexPlanFilter !== 'all';
  const deleteAllButtonLabel = (() => {
    if (disabledOnly || healthyOnly || codexResultFilterActive) {
      return t('auth_files.delete_filtered_result_button');
    }
    if (problemOnly) {
      return normalizedFilter === 'all'
        ? t('auth_files.delete_problem_button')
        : t('auth_files.delete_problem_button_with_type', {
            type: getTypeLabel(t, normalizedFilter),
          });
    }
    return normalizedFilter === 'all'
      ? t('auth_files.delete_all_button')
      : `${t('common.delete')} ${getTypeLabel(t, normalizedFilter)}`;
  })();

  return (
    <div className={styles.container}>
      {getPacingPreviewMeta() && (
        <div role="status" data-testid="pacing-preview-notice">
          {t('auth_files.pacing.local_preview_sources', {
            defaultValue:
              '本地隔离预览：APUS-01、APUS-03、AC-13、AC-16的账号与历史来自脱敏采样；AC-13/AC-16的可编辑上限及后续状态仅为本地模拟。其余速度演示、养号演示、QA-*和“本地模拟”账号及历史均为合成场景。所有更改只影响页面内存，卡片成功/失败总计未加载。采样时间',
          })}{' '}
          ·{' '}
          {new Intl.DateTimeFormat(i18n?.language || undefined, {
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
          }).format(new Date(getPacingPreviewMeta()!.captured_at))}
          <DemoPacingControls onRefresh={loadFiles} active={isCurrentLayer} />
        </div>
      )}
      <section className={styles.authFilesShell}>
        {error && <div className={styles.errorBox}>{error}</div>}

        <div className={styles.filterSection}>
          <div className={styles.filterPanel}>
            <div className={styles.filterPanelHeader}>
              <div className={styles.filterPanelTags}>{renderFilterTags()}</div>
              <div className={styles.headerActions}>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleHeaderRefresh}
                  disabled={loading}
                >
                  {t('common.refresh')}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setAuthJsonPasteOpen(true)}
                  disabled={disableControls || authJsonPasteSaving}
                  loading={authJsonPasteSaving}
                >
                  {t('auth_files.paste_button')}
                </Button>
                <Button
                  size="sm"
                  onClick={handleUploadClick}
                  disabled={disableControls || uploading}
                  loading={uploading}
                >
                  {t('auth_files.upload_button')}
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() =>
                    handleDeleteAll({
                      filter: normalizedFilter,
                      problemOnly,
                      disabledOnly,
                      healthyOnly,
                      filteredFiles: codexResultFilterActive ? filtered : undefined,
                      filterResultsForNotice: filtered,
                      onResetFilterToAll: () => setFilter('all'),
                      onResetProblemOnly: () => setProblemOnly(false),
                      onResetDisabledOnly: () => setDisabledOnly(false),
                      onResetHealthyOnly: () => setHealthyOnly(false),
                      onResetResultFilters: () => {
                        setCodexStatusFilter('all');
                        setCodexPlanFilter('all');
                      },
                    })
                  }
                  disabled={disableControls || loading || deletingAll}
                  loading={deletingAll}
                >
                  {deleteAllButtonLabel}
                </Button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  multiple
                  style={{ display: 'none' }}
                  onChange={handleFileChange}
                />
              </div>
            </div>
            <div className={styles.filterControlsPanel}>
              <div className={styles.filterControls}>
                <div className={styles.filterItem}>
                  <label>{t('auth_files.search_label')}</label>
                  <Input
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setPage(1);
                    }}
                    placeholder={t('auth_files.search_placeholder')}
                    rightElement={<IconSearch size={16} />}
                    aria-label={t('auth_files.search_label')}
                  />
                </div>
                <div className={styles.filterItem}>
                  <label>{t('auth_files.page_size_label')}</label>
                  <input
                    className={styles.pageSizeSelect}
                    type="number"
                    min={MIN_CARD_PAGE_SIZE}
                    max={MAX_CARD_PAGE_SIZE}
                    step={1}
                    value={pageSizeInput}
                    onChange={handlePageSizeChange}
                    onBlur={(e) => commitPageSizeInput(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.currentTarget.blur();
                      }
                    }}
                  />
                </div>
                <div className={styles.filterItem}>
                  <label>{t('auth_files.sort_label')}</label>
                  <Select
                    className={styles.sortSelect}
                    value={sortMode}
                    options={sortOptions}
                    onChange={handleSortModeChange}
                    ariaLabel={t('auth_files.sort_label')}
                    fullWidth
                  />
                </div>
                <div className={styles.filterItem}>
                  <label>{t('auth_files.codex_status_filter_label')}</label>
                  <Select
                    className={styles.sortSelect}
                    value={codexStatusFilter}
                    options={codexStatusFilterOptions}
                    onChange={(value) => {
                      const next = normalizeAuthFilesCodexStatusFilter(value);
                      if (!next || next === codexStatusFilter) return;
                      setCodexStatusFilter(next);
                      setPage(1);
                    }}
                    ariaLabel={t('auth_files.codex_status_filter_label')}
                    fullWidth
                  />
                </div>
                <div className={styles.filterItem}>
                  <label>{t('auth_files.codex_plan_filter_label')}</label>
                  <Select
                    className={styles.sortSelect}
                    value={codexPlanFilter}
                    options={codexPlanFilterOptions}
                    onChange={(value) => {
                      const next = normalizeAuthFilesCodexPlanFilter(value);
                      if (!next || next === codexPlanFilter) return;
                      setCodexPlanFilter(next);
                      setPage(1);
                    }}
                    ariaLabel={t('auth_files.codex_plan_filter_label')}
                    fullWidth
                  />
                </div>
                <div className={`${styles.filterItem} ${styles.filterToggleItem}`}>
                  <label>{t('auth_files.display_options_label')}</label>
                  <div className={styles.filterToggleGroup}>
                    <div className={styles.filterToggleCard}>
                      <ToggleSwitch
                        checked={problemOnly}
                        onChange={(value) => {
                          setProblemOnly(value);
                          if (value) setHealthyOnly(false);
                          setPage(1);
                        }}
                        ariaLabel={t('auth_files.problem_filter_only')}
                        label={
                          <span className={styles.filterToggleLabel}>
                            {t('auth_files.problem_filter_only')}
                          </span>
                        }
                      />
                    </div>
                    <div className={styles.filterToggleCard}>
                      <ToggleSwitch
                        checked={disabledOnly}
                        onChange={(value) => {
                          setDisabledOnly(value);
                          if (value) setHealthyOnly(false);
                          setPage(1);
                        }}
                        ariaLabel={t('auth_files.disabled_filter_only')}
                        label={
                          <span className={styles.filterToggleLabel}>
                            {t('auth_files.disabled_filter_only')}
                          </span>
                        }
                      />
                    </div>
                    <div className={styles.filterToggleCard}>
                      <ToggleSwitch
                        checked={healthyOnly}
                        onChange={(value) => {
                          setHealthyOnly(value);
                          if (value) {
                            setProblemOnly(false);
                            setDisabledOnly(false);
                          }
                          setPage(1);
                        }}
                        ariaLabel={t('auth_files.healthy_filter_only')}
                        label={
                          <span className={styles.filterToggleLabel}>
                            {t('auth_files.healthy_filter_only')}
                          </span>
                        }
                      />
                    </div>
                    <div className={styles.filterToggleCard}>
                      <ToggleSwitch
                        checked={compactMode}
                        onChange={(value) => setCompactMode(value)}
                        ariaLabel={t('auth_files.compact_mode_label')}
                        label={
                          <span className={styles.filterToggleLabel}>
                            {t('auth_files.compact_mode_label')}
                          </span>
                        }
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className={styles.filterContent}>
            {loading ? (
              <div className={styles.hint}>{t('common.loading')}</div>
            ) : pageItems.length === 0 ? (
              <EmptyState
                title={t('auth_files.search_empty_title')}
                description={t('auth_files.search_empty_desc')}
              />
            ) : (
              <div
                className={`${styles.fileGrid} ${pageHasInlineQuotaCards ? styles.fileGridQuotaManaged : ''} ${compactMode ? styles.fileGridCompact : ''}`}
              >
                {pageItems.map((file) => {
                  const authFileKey = getAuthFileCodexInspectionKeyForFile(file);
                  const codexStatus = codexStatusByAuthFileKey.get(authFileKey);
                  return (
                    <AuthFileCard
                      key={authFileKey}
                      file={file}
                      compact={compactMode}
                      selected={selectedFiles.has(getAuthFileSelectionKey(file))}
                      resolvedTheme={resolvedTheme}
                      disableControls={disableControls}
                      deleting={deleting}
                      statusUpdating={statusUpdating}
                      statusRefreshing={statusRefreshing}
                      messageTesting={messageTesting}
                      statusBarCache={statusBarCache}
                      codexStatusBadges={codexStatus?.badges ?? []}
                      codexNeedsReauth={codexStatus?.needsReauth ?? false}
                      codexDisplayQuota={getDisplayCodexQuota(file)}
                      claudeDisplayQuota={getDisplayClaudeQuota(file)}
                      antigravitySubscription={antigravitySubscriptions[file.name]}
                      onRefreshAntigravitySubscription={refreshSubscription}
                      quotaCooldown={getQuotaCooldownForFile(file)}
                      onShowModels={showModels}
                      onShowWarmupPacing={setPacingFileKey}
                      onReauth={(targetFile) =>
                        setCodexReauthTarget(createCodexReauthTargetFromAuthFile(targetFile))
                      }
                      reauthState={reauthStates[file.name]}
                      onReauthenticate={startReauth}
                      onCopyReauthLink={copyReauthLink}
                      onCancelReauth={cancelReauth}
                      onChangeReauthCallbackUrl={updateReauthCallbackUrl}
                      onSubmitReauthCallback={submitReauthCallback}
                      onRefreshStatus={handleStatusRefresh}
                      onTestMessage={handleTestMessage}
                      onDownload={handleDownload}
                      onOpenAccountSettings={openAccountSettingsEditor}
                      onDelete={() => handleDelete(file)}
                      onToggleStatus={guardedStatusToggle}
                      onToggleSelect={() => toggleSelect(getAuthFileSelectionKey(file))}
                    />
                  );
                })}
              </div>
            )}

            {!loading && sorted.length > pageSize && (
              <div className={styles.pagination}>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setPage(Math.max(1, currentPage - 1))}
                  disabled={currentPage <= 1}
                >
                  {t('auth_files.pagination_prev')}
                </Button>
                <div className={styles.pageInfo}>
                  {t('auth_files.pagination_info', {
                    current: currentPage,
                    total: totalPages,
                    count: sorted.length,
                  })}
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setPage(Math.min(totalPages, currentPage + 1))}
                  disabled={currentPage >= totalPages}
                >
                  {t('auth_files.pagination_next')}
                </Button>
              </div>
            )}
          </div>
        </div>
      </section>

      <OAuthExcludedCard
        disableControls={disableControls}
        loadState={excludedError}
        onRetry={loadExcluded}
        excluded={excluded}
        onAdd={() => openExcludedEditor()}
        onEdit={openExcludedEditor}
        onDelete={deleteExcluded}
      />

      <OAuthModelAliasCard
        disableControls={disableControls}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        onAdd={() => openModelAliasEditor()}
        onEditProvider={openModelAliasEditor}
        onDeleteProvider={deleteModelAlias}
        loadState={modelAliasError}
        onRetry={loadModelAlias}
        modelAlias={modelAlias}
        allProviderModels={allProviderModels}
        onUpdate={handleMappingUpdate}
        onDeleteLink={handleDeleteLink}
        onToggleFork={handleToggleFork}
        onRenameAlias={handleRenameAlias}
        onDeleteAlias={handleDeleteAlias}
      />

      <WarmupPacingModal
        file={pacingFileKey === null ? null : (fileBySelectionKey.get(pacingFileKey) ?? null)}
        open={pacingFileKey !== null}
        onClose={() => setPacingFileKey(null)}
        onOpenLimits={(file) => {
          setPacingFileKey(null);
          setAccountLimits({ file, source: 'pacing' });
        }}
      />
      {accountLimits && (
        <AccountLimitsModal
          key={getAuthFileSelectionKey(accountLimits.file)}
          file={accountLimits.file}
          disabled={disableControls}
          backLabel={t(
            `auth_files.pacing.${accountLimits.source === 'settings' ? 'back_settings' : 'back_detail'}`
          )}
          onClose={() => setAccountLimits(null)}
          onBack={() => {
            const file =
              fileBySelectionKey.get(getAuthFileSelectionKey(accountLimits.file)) ??
              accountLimits.file;
            const source = accountLimits.source;
            setAccountLimits(null);
            if (source === 'pacing') setPacingFileKey(getAuthFileSelectionKey(file));
            else void openAccountSettingsEditor(file);
          }}
          onApplied={updateFileAccountScheduling}
        />
      )}
      <AuthFileModelsModal
        open={modelsModalOpen}
        fileName={modelsFileName}
        fileType={modelsFileType}
        loading={modelsLoading}
        error={modelsError}
        models={modelsList}
        excluded={excluded}
        onClose={closeModelsModal}
        onCopyText={copyTextWithNotification}
      />

      <AuthFilesAccountSettingsModal
        disableControls={disableControls}
        editor={accountSettingsEditor}
        updatedText={accountSettingsUpdatedText}
        dirty={accountSettingsDirty}
        auditReloadKey={auditReloadKeys[accountSettingsEditor?.fileName ?? ''] ?? 0}
        onClose={closeAccountSettingsEditor}
        onCopyText={copyTextWithNotification}
        onSave={(options) => void handleAccountSettingsSaveWithAuditReload(options)}
        onChange={handleAccountSettingsChange}
        onProxyBlur={() => void handleAccountSettingsProxyBlur()}
        proxyDuplicate={accountSettingsProxyDuplicate}
        onOpenLimits={() => {
          if (!accountSettingsEditor?.file || accountSettingsDirty || accountSettingsEditor.saving)
            return;
          setAccountLimits({ file: accountSettingsEditor.file, source: 'settings' });
          closeAccountSettingsEditor();
        }}
      />

      <TestMessageModal
        testMessageFile={testMessageFile}
        testMessageModel={testMessageModel}
        setTestMessageModel={setTestMessageModel}
        testMessageText={testMessageText}
        setTestMessageText={setTestMessageText}
        testMessageMaxTokens={testMessageMaxTokens}
        setTestMessageMaxTokens={setTestMessageMaxTokens}
        testMessageResult={testMessageResult}
        testMessageRawExpanded={testMessageRawExpanded}
        setTestMessageRawExpanded={setTestMessageRawExpanded}
        testMessageModelsLoading={testMessageModelsLoading}
        testMessageModelsError={testMessageModelsError}
        testMessageModelOptions={testMessageModelOptions}
        testMessageSubmitting={testMessageSubmitting}
        testMessageSubmitDisabled={testMessageSubmitDisabled}
        parsedTestMessageMaxTokens={parsedTestMessageMaxTokens}
        closeTestMessageModal={closeTestMessageModal}
        submitTestMessage={submitTestMessage}
        onCopyText={copyTextWithNotification}
      />

      <AuthJsonPasteModal
        open={authJsonPasteOpen}
        saving={authJsonPasteSaving}
        disabled={disableControls}
        onClose={() => {
          if (!authJsonPasteSaving) setAuthJsonPasteOpen(false);
        }}
        onSave={handleSavePastedAuthJson}
      />

      <CodexReauthDialog
        open={Boolean(codexReauthTarget)}
        target={codexReauthTarget}
        onClose={() => setCodexReauthTarget(null)}
        onSuccess={handleCodexReauthSuccess}
      />

      <Modal
        open={batchPriorityOpen}
        onClose={() => {
          if (!batchFieldsUpdating) setBatchPriorityOpen(false);
        }}
        closeDisabled={batchFieldsUpdating}
        title={t('auth_files.batch_priority_title')}
        width={420}
        footer={
          <div className={styles.batchPriorityFooter}>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setBatchPriorityOpen(false)}
              disabled={batchFieldsUpdating}
            >
              {t('common.cancel')}
            </Button>
            <Button
              size="sm"
              onClick={() => void handleBatchPrioritySave()}
              disabled={batchFieldsButtonsDisabled}
              loading={batchFieldsUpdating}
            >
              {t('common.confirm')}
            </Button>
          </div>
        }
      >
        <div className={styles.batchPriorityModal}>
          <Input
            label={t('auth_files.priority_label')}
            placeholder={t('auth_files.priority_placeholder')}
            hint={t('auth_files.priority_hint')}
            value={batchPriorityValue}
            onChange={(event) => setBatchPriorityValue(event.target.value)}
            disabled={disableControls || batchFieldsUpdating}
            inputMode="numeric"
            autoFocus
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || batchFieldsButtonsDisabled) return;
              void handleBatchPrioritySave();
            }}
          />
        </div>
      </Modal>

      {batchActionBarVisible && typeof document !== 'undefined'
        ? createPortal(
            <div className={styles.batchActionContainer} ref={floatingBatchActionsRef}>
              <div className={styles.batchActionBar}>
                <div className={styles.batchActionLeft}>
                  <span className={styles.batchSelectionText}>
                    {t('auth_files.batch_selected', { count: selectionCount })}
                  </span>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => selectAllVisible(pageItems)}
                    disabled={selectablePageItems.length === 0}
                  >
                    {t('auth_files.batch_select_page')}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => selectAllVisible(sorted)}
                    disabled={selectableFilteredItems.length === 0}
                  >
                    {t('auth_files.batch_select_filtered')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => invertVisibleSelection(pageItems)}
                    disabled={selectablePageItems.length === 0}
                  >
                    {t('auth_files.batch_invert_page')}
                  </Button>
                  <Button variant="ghost" size="sm" onClick={deselectAll}>
                    {t('auth_files.batch_deselect')}
                  </Button>
                </div>
                <div className={styles.batchActionRight}>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void batchDownload(selectedFileNames)}
                    disabled={disableControls || selectedFileNames.length === 0}
                  >
                    {t('auth_files.batch_download')}
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => void batchSetStatus(selectedPatchTargets, true)}
                    disabled={batchStatusButtonsDisabled}
                  >
                    {t('auth_files.batch_enable')}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void batchSetStatus(selectedPatchTargets, false)}
                    disabled={batchStatusButtonsDisabled}
                  >
                    {t('auth_files.batch_disable')}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={handleOpenBatchPriority}
                    disabled={batchFieldsButtonsDisabled}
                    loading={batchFieldsUpdating}
                  >
                    {t('auth_files.batch_priority_button')}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => handleBatchCodexWebsockets(true)}
                    disabled={batchCodexFieldsButtonsDisabled}
                    loading={batchFieldsUpdating}
                  >
                    {t('auth_files.batch_websockets_enable')}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => handleBatchCodexWebsockets(false)}
                    disabled={batchCodexFieldsButtonsDisabled}
                    loading={batchFieldsUpdating}
                  >
                    {t('auth_files.batch_websockets_disable')}
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => batchDelete(selectedTargetFiles)}
                    disabled={batchDeleteButtonsDisabled}
                  >
                    {t('common.delete')}
                  </Button>
                </div>
              </div>
            </div>,
            document.body
          )
        : null}
    </div>
  );
}
