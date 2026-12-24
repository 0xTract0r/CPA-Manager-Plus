import type { AnalyticsObserver, AnalyticsProgress } from '@/services/api/analyticsJob';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  useRequestMonitoringAvailability,
  type RequestMonitoringUnavailableReason,
} from '@/hooks/useRequestMonitoringAvailability';
import {
  monitoringAnalyticsApi,
  type MonitoringAnalyticsEventsPageRequest,
  type MonitoringAnalyticsFilters,
  type MonitoringAnalyticsInclude,
  type MonitoringAnalyticsRequest,
  type MonitoringAnalyticsResponse,
} from '@/services/api/usageService';
import { useAuthStore } from '@/stores';

const DEFAULT_REFRESH_THROTTLE_MS = 5_000;

export interface UseMonitoringAnalyticsParams {
  allowStoredHistoryWhenPaused?: boolean;
  jobs?: boolean;
  fastImpactOptions?: MonitoringAnalyticsRequest['fast_impact_options'];
  fromMs?: number | null;
  toMs?: number | null;
  nowMs?: number;
  dataScopeKey?: string;
  searchQuery?: string;
  searchApiKeyHash?: string;
  filters?: MonitoringAnalyticsFilters;
  include?: MonitoringAnalyticsInclude;
  eventsPage?: MonitoringAnalyticsEventsPageRequest | null;
  throttleMs?: number;
  /** 覆盖单次请求超时；未传时使用 usageService 的默认超时。 */
  timeoutMs?: number;
}

export interface MonitoringAnalyticsRefreshOptions {
  force?: boolean;
  retry?: boolean;
}

export interface UseMonitoringAnalyticsReturn {
  progress?: AnalyticsProgress;
  session?: object;
  background?: boolean;
  cancelled?: boolean;
  cancel?: () => void;
  keepRunning?: () => void;
  dataBounds?: { fromMs: number; toMs: number };
  enabled: boolean;
  loading: boolean;
  error: string;
  data: MonitoringAnalyticsResponse | null;
  dataStale: boolean;
  lastRefreshedAt: Date | null;
  serviceBase: string;
  unavailableReason: RequestMonitoringUnavailableReason | '';
  refresh: (options?: MonitoringAnalyticsRefreshOptions) => Promise<void>;
}

const isFiniteTimestamp = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const stableJson = (value: unknown) => JSON.stringify(value ?? {});

const parseJson = <T>(value: string): T => JSON.parse(value) as T;

const getBrowserTimeZone = () => {
  if (typeof Intl === 'undefined') return '';
  return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
};

const buildInFlightRequestIdentityKey = (
  dataScopeKey: string | undefined,
  request: MonitoringAnalyticsRequest,
  requestKey: string
) => {
  if (!dataScopeKey) {
    return requestKey;
  }

  const eventsPage = request.include?.events_page;
  return stableJson({
    dataScopeKey,
    eventsPage: eventsPage
      ? {
          limit: eventsPage.limit ?? null,
          before_ms: eventsPage.before_ms ?? null,
          before_id: eventsPage.before_id ?? null,
        }
      : null,
  });
};

export function useMonitoringAnalytics({
  allowStoredHistoryWhenPaused = false,
  jobs = false,
  fastImpactOptions,
  fromMs,
  toMs,
  nowMs,
  dataScopeKey,
  searchQuery,
  searchApiKeyHash,
  filters,
  include,
  eventsPage,
  throttleMs = DEFAULT_REFRESH_THROTTLE_MS,
  timeoutMs,
}: UseMonitoringAnalyticsParams): UseMonitoringAnalyticsReturn {
  const managementKey = useAuthStore((state) => state.managementKey);
  const apiBase = useAuthStore((state) => state.apiBase);
  const availability = useRequestMonitoringAvailability();
  const [data, setData] = useState<MonitoringAnalyticsResponse | null>(null);
  const [dataScopeStateKey, setDataScopeStateKey] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [lastRefreshedAt, setLastRefreshedAt] = useState<Date | null>(null);
  const requestIdRef = useRef(0);
  const [progress, setProgress] = useState<AnalyticsProgress>();
  const [background, setBackground] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [dataBounds, setDataBounds] = useState<{ fromMs: number; toMs: number }>();
  const observerRef = useRef<AnalyticsObserver | null>(null);
  const latestProgress = useRef<AnalyticsProgress | undefined>(undefined);
  const cancel = useCallback(() => {
    if (!abortControllerRef.current) return;
    if (observerRef.current) observerRef.current.background = false;
    requestIdRef.current++;
    abortControllerRef.current.abort();
    abortControllerRef.current = null;
    inFlightRequestIdentityKeyRef.current = '';
    inFlightRequestIdRef.current = 0;
    latestProgress.current = undefined;
    setProgress(undefined);
    setLoading(false);
    setBackground(false);
    setCancelled(true);
  }, []);
  const keepRunning = useCallback(() => {
    if (observerRef.current) {
      observerRef.current.background = true;
      setBackground(true);
    }
  }, []);
  const lastStartedAtRef = useRef(0);
  const lastRequestKeyRef = useRef('');
  const inFlightRequestIdentityKeyRef = useRef('');
  const inFlightRequestIdRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  const filtersKey = useMemo(() => stableJson(filters), [filters]);
  const includeKey = useMemo(() => stableJson(include), [include]);
  const eventsPageKey = useMemo(() => JSON.stringify(eventsPage ?? null), [eventsPage]);

  const fastOptionsKey = JSON.stringify(fastImpactOptions);
  const request = useMemo<MonitoringAnalyticsRequest | null>(() => {
    if (!isFiniteTimestamp(fromMs) || !isFiniteTimestamp(toMs) || fromMs <= 0 || fromMs >= toMs) {
      return null;
    }

    const nextFilters = parseJson<MonitoringAnalyticsFilters>(filtersKey);
    const nextInclude = parseJson<MonitoringAnalyticsInclude>(includeKey);
    const nextEventsPage = parseJson<MonitoringAnalyticsEventsPageRequest | null>(eventsPageKey);
    if (nextEventsPage) {
      nextInclude.events_page = nextEventsPage;
    }

    const payload: MonitoringAnalyticsRequest = {
      ...(fastOptionsKey ? { fast_impact_options: JSON.parse(fastOptionsKey) } : {}),
      from_ms: fromMs,
      to_ms: toMs,
    };
    const timeZone = getBrowserTimeZone();
    if (timeZone) {
      payload.time_zone = timeZone;
    }
    if (isFiniteTimestamp(nowMs)) {
      payload.now_ms = nowMs;
    }

    const normalizedSearchQuery = searchQuery?.trim();
    if (normalizedSearchQuery) {
      payload.search_query = normalizedSearchQuery;
    }

    const normalizedApiKeyHash = searchApiKeyHash?.trim();
    if (normalizedApiKeyHash) {
      payload.search_api_key_hash = normalizedApiKeyHash;
    }

    if (Object.keys(nextFilters).length > 0) {
      payload.filters = nextFilters;
    }
    if (Object.keys(nextInclude).length > 0) {
      payload.include = nextInclude;
    }
    return payload;
  }, [
    fastOptionsKey,
    eventsPageKey,
    filtersKey,
    fromMs,
    includeKey,
    nowMs,
    searchApiKeyHash,
    searchQuery,
    toMs,
  ]);

  const requestKey = useMemo(() => (request ? stableJson(request) : ''), [request]);
  const inFlightRequestIdentityKey = useMemo(
    () => (request ? buildInFlightRequestIdentityKey(dataScopeKey, request, requestKey) : ''),
    [dataScopeKey, request, requestKey]
  );
  const activeDataScopeKey = dataScopeKey || requestKey;
  const serviceBase = availability.serviceBase;
  const canReadAnalytics =
    availability.available ||
    (allowStoredHistoryWhenPaused && availability.reason === 'monitoring_disabled');
  const enabled = canReadAnalytics && Boolean(serviceBase) && Boolean(request);
  // 用对象标识认证会话，避免在范围键或日志中拼接凭据；apiBase 也纳入身份，
  // 切换连接（含 apiBase）时整组分析状态会重置。
  const session = useMemo(
    () => ({ apiBase, base: serviceBase, key: managementKey, identity: {} }),
    [apiBase, serviceBase, managementKey]
  );
  const lastSession = useRef(session);
  const [owner, setOwner] = useState(session);
  if (owner !== session) {
    setOwner(session);
    setData(null);
    setProgress(undefined);
    setDataBounds(undefined);
    setLastRefreshedAt(null);
    setError('');
  }

  const refresh = useCallback(
    async (options: MonitoringAnalyticsRefreshOptions = {}) => {
      if (lastSession.current !== session) {
        lastSession.current = session;
        inFlightRequestIdentityKeyRef.current = '';
        latestProgress.current = undefined;
      }
      if (!enabled || !request || !serviceBase) {
        if (observerRef.current) observerRef.current.background = false;
        setProgress(undefined);
        setCancelled(false);
        setBackground(false);
        setError('');
        abortControllerRef.current?.abort();
        abortControllerRef.current = null;
        requestIdRef.current += 1;
        inFlightRequestIdentityKeyRef.current = '';
        inFlightRequestIdRef.current = 0;
        setData(null);
        setDataScopeStateKey('');
        setLastRefreshedAt(null);
        setLoading(false);
        return;
      }

      if (inFlightRequestIdentityKeyRef.current === inFlightRequestIdentityKey) {
        return;
      }

      const startedAt = Date.now();
      const isSameRequest = lastRequestKeyRef.current === requestKey;
      if (
        !options.force &&
        isSameRequest &&
        startedAt - lastStartedAtRef.current < Math.max(0, throttleMs)
      ) {
        return;
      }

      const requestId = requestIdRef.current + 1;
      if (observerRef.current) observerRef.current.background = false;
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      requestIdRef.current = requestId;
      lastStartedAtRef.current = startedAt;
      lastRequestKeyRef.current = requestKey;
      inFlightRequestIdentityKeyRef.current = inFlightRequestIdentityKey;
      inFlightRequestIdRef.current = requestId;
      const retry = options.retry ? latestProgress.current : undefined;
      latestProgress.current = retry;
      setProgress(retry?.partial ? retry : undefined);
      setBackground(false);
      setCancelled(false);
      const observer: AnalyticsObserver | undefined =
        jobs && request.to_ms - request.from_ms > 86400000
          ? {
              background: false,
              retry,
              onProgress: (view) => {
                if (requestIdRef.current !== requestId || controller.signal.aborted) return;
                setBackground(Boolean(observerRef.current?.background));
                latestProgress.current = view;
                setProgress(view);
              },
            }
          : undefined;
      observerRef.current = observer ?? null;
      setLoading(true);
      setError('');

      try {
        const response = await monitoringAnalyticsApi.getAnalytics(
          serviceBase,
          managementKey,
          request,
          controller.signal,
          timeoutMs,
          observer
        );
        if (requestIdRef.current !== requestId) return;
        setProgress(undefined);
        latestProgress.current = undefined;
        setBackground(false);
        setDataBounds({ fromMs: request.from_ms, toMs: request.to_ms });
        setData(response);
        setDataScopeStateKey(activeDataScopeKey);
        setLastRefreshedAt(new Date());
      } catch (err) {
        if (controller.signal.aborted) return;
        if (requestIdRef.current !== requestId) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (inFlightRequestIdRef.current === requestId) {
          inFlightRequestIdentityKeyRef.current = '';
          inFlightRequestIdRef.current = 0;
        }
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        if (requestIdRef.current === requestId) {
          setLoading(false);
        }
      }
    },
    [
      activeDataScopeKey,
      jobs,
      session,
      enabled,
      inFlightRequestIdentityKey,
      managementKey,
      request,
      requestKey,
      serviceBase,
      throttleMs,
      timeoutMs,
    ]
  );

  useEffect(() => {
    if (availability.checking) {
      return;
    }
    void refresh({ force: true });
  }, [availability.checking, refresh]);

  useEffect(
    () => () => {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      // StrictMode remount must be allowed to start a replacement request.
      requestIdRef.current += 1;
      inFlightRequestIdentityKeyRef.current = '';
      inFlightRequestIdRef.current = 0;
    },
    []
  );

  const dataStale = Boolean(dataScopeKey && data && dataScopeStateKey !== activeDataScopeKey);
  const scopedData = dataScopeKey || dataScopeStateKey === activeDataScopeKey ? data : null;

  return useMemo(
    () => ({
      enabled,
      session: session.identity,
      progress,
      background,
      cancelled,
      cancel,
      keepRunning,
      dataBounds,
      loading: availability.checking || loading,
      error,
      data: scopedData,
      dataStale,
      lastRefreshedAt,
      serviceBase,
      unavailableReason: availability.reason,
      refresh,
    }),
    [
      session,
      progress,
      background,
      cancelled,
      cancel,
      keepRunning,
      dataBounds,
      availability.checking,
      availability.reason,
      enabled,
      error,
      dataStale,
      lastRefreshedAt,
      loading,
      refresh,
      scopedData,
      serviceBase,
    ]
  );
}
