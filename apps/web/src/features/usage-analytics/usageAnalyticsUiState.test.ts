import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { USAGE_ANALYTICS_DEFAULT_FILTERS } from './usageAnalyticsModel';
import {
  USAGE_ANALYTICS_UI_STATE_STORAGE_KEY,
  buildUsageAnalyticsSearchParams,
  buildUsageAnalyticsUiStateFromSearchParams,
  getDefaultUsageAnalyticsUiState,
  normalizeUsageAnalyticsFilters,
  normalizeUsageAnalyticsUiState,
  readUsageAnalyticsUiState,
  writeUsageAnalyticsUiState,
} from './usageAnalyticsUiState';

type StorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
  clear: () => void;
};

const createMemoryStorage = (): StorageLike => {
  const store = new Map<string, string>();
  return {
    getItem: (key) => (store.has(key) ? (store.get(key) as string) : null),
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
};

const originalWindow = (globalThis as { window?: unknown }).window;

describe('usageAnalyticsUiState', () => {
  let storage: StorageLike;

  beforeEach(() => {
    storage = createMemoryStorage();
    (globalThis as { window?: unknown }).window = { localStorage: storage };
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it('uses the rolling 7d default when storage is empty', () => {
    expect(getDefaultUsageAnalyticsUiState()).toEqual({
      activeTab: 'overview',
      filters: USAGE_ANALYTICS_DEFAULT_FILTERS,
    });
    expect(readUsageAnalyticsUiState()).toEqual(getDefaultUsageAnalyticsUiState());
    // hybrid 版默认时间窗恢复为滚动 '7d'，不再强制 'today'。
    expect(readUsageAnalyticsUiState().filters.timeRange).toBe('7d');
  });

  it('keeps unified time ranges and migrates removed ones to the nearest kept preset', () => {
    const filters = normalizeUsageAnalyticsFilters({ timeRange: '30d' });
    expect(filters.timeRange).toBe('30d');
    expect(filters.customRange).toBeNull();
    expect(normalizeUsageAnalyticsFilters({ timeRange: 'all' }).timeRange).toBe('all');
    // 已下线档位就近迁移：1h/3h→24h、14d→30d、this_week→7d、this_month→30d。
    expect(normalizeUsageAnalyticsFilters({ timeRange: '1h' }).timeRange).toBe('24h');
    expect(normalizeUsageAnalyticsFilters({ timeRange: 'this_week' }).timeRange).toBe('7d');
    expect(normalizeUsageAnalyticsFilters({ timeRange: 'this_month' }).timeRange).toBe('30d');
    // 未知值回退默认(现为 '7d')。
    expect(normalizeUsageAnalyticsFilters({ timeRange: 'bogus' }).timeRange).toBe('7d');
  });

  it('normalizes persisted filters and ignores removed fields', () => {
    const filters = normalizeUsageAnalyticsFilters({
      timeRange: 'custom',
      customRange: { startMs: 1_000, endMs: 2_000 },
      granularity: 'day',
      model: ' gpt-4o ',
      apiKeyHash: ' hash ',
      provider: '',
      authFile: 'auth.json',
      status: 'failed',
      searchQuery: 'req-42',
      minLatencyMs: '10000',
      cacheStatus: 'hit',
      apiKeyKeyword: 'key',
      requestType: 'codex',
      projectId: 'project-a',
      excludeZeroToken: true,
    });

    expect(filters).toEqual({
      ...USAGE_ANALYTICS_DEFAULT_FILTERS,
      timeRange: 'custom',
      customRange: { startMs: 1_000, endMs: 2_000 },
      granularity: 'day',
      model: 'gpt-4o',
      apiKeyHash: 'hash',
      provider: 'all',
      authFile: 'auth.json',
      status: 'failed',
      searchQuery: 'req-42',
      minLatencyMs: '10000',
      cacheStatus: 'hit',
      apiKeyKeyword: 'key',
    });
    expect('requestType' in filters).toBe(false);
    expect('projectId' in filters).toBe(false);
    expect('excludeZeroToken' in filters).toBe(false);
  });

  it('falls back to safe defaults for dirty persisted values', () => {
    expect(
      normalizeUsageAnalyticsUiState({
        filters: {
          timeRange: 'custom',
          customRange: { startMs: 3_000, endMs: 2_000 },
          granularity: 'bad',
          status: 'bad',
          minLatencyMs: '1',
          cacheStatus: 'read',
          model: '',
          searchQuery: 42,
        },
      })
    ).toEqual({
      activeTab: 'overview',
      filters: {
        ...USAGE_ANALYTICS_DEFAULT_FILTERS,
        model: 'all',
      },
    });
  });

  it('persists and reads filters via localStorage', () => {
    writeUsageAnalyticsUiState({
      filters: {
        ...USAGE_ANALYTICS_DEFAULT_FILTERS,
        timeRange: '30d',
        model: 'gpt-4o',
        cacheStatus: 'miss',
      },
    });

    expect(JSON.parse(storage.getItem(USAGE_ANALYTICS_UI_STATE_STORAGE_KEY) ?? '{}')).toEqual({
      activeTab: 'overview',
      filters: {
        ...USAGE_ANALYTICS_DEFAULT_FILTERS,
        timeRange: '30d',
        model: 'gpt-4o',
        cacheStatus: 'miss',
      },
    });
    expect(readUsageAnalyticsUiState()).toEqual({
      activeTab: 'overview',
      filters: {
        ...USAGE_ANALYTICS_DEFAULT_FILTERS,
        timeRange: '30d',
        model: 'gpt-4o',
        cacheStatus: 'miss',
      },
    });
  });

  it('repairs a persisted Fast account scope after the user has left the Fast tab', () => {
    storage.setItem(
      USAGE_ANALYTICS_UI_STATE_STORAGE_KEY,
      JSON.stringify({
        activeTab: 'overview',
        filters: {
          ...USAGE_ANALYTICS_DEFAULT_FILTERS,
          authIndex: 'codex-prod',
          provider: 'codex',
          fastMetric: 'end_to_end_tps',
        },
      })
    );

    expect(readUsageAnalyticsUiState()).toEqual({
      activeTab: 'overview',
      filters: {
        ...USAGE_ANALYTICS_DEFAULT_FILTERS,
        authIndex: undefined,
        performanceView: undefined,
        fastMetric: 'end_to_end_tps',
      },
    });
  });

  it('returns defaults when stored payload is invalid JSON', () => {
    storage.setItem(USAGE_ANALYTICS_UI_STATE_STORAGE_KEY, '{not json');
    expect(readUsageAnalyticsUiState()).toEqual(getDefaultUsageAnalyticsUiState());
  });

  it('builds ui state from usage analytics query parameters', () => {
    const state = buildUsageAnalyticsUiStateFromSearchParams(
      new URLSearchParams(
        'tab=apiKeys&time_range=custom&from_ms=1000&to_ms=2000&granularity=day&model=gpt-4o&api_key_hash=ABC&provider=OpenAI&auth_file=auth.json&status=failed&search=req-42&min_latency_ms=10000&cache_status=hit&api_key_keyword=key'
      )
    );

    expect(state).toEqual({
      activeTab: 'apiKeys',
      filters: {
        ...USAGE_ANALYTICS_DEFAULT_FILTERS,
        timeRange: 'custom',
        customRange: { startMs: 1_000, endMs: 2_000 },
        granularity: 'day',
        model: 'gpt-4o',
        apiKeyHash: 'ABC',
        provider: 'OpenAI',
        authFile: 'auth.json',
        status: 'failed',
        searchQuery: 'req-42',
        minLatencyMs: '10000',
        cacheStatus: 'hit',
        apiKeyKeyword: 'key',
      },
    });
  });

  it('serializes non-default usage analytics state into query parameters', () => {
    const params = buildUsageAnalyticsSearchParams({
      activeTab: 'apiKeys',
      filters: {
        ...USAGE_ANALYTICS_DEFAULT_FILTERS,
        timeRange: 'custom',
        customRange: { startMs: 1_000, endMs: 2_000 },
        granularity: 'day',
        model: 'gpt-4o',
        apiKeyHash: 'ABC',
        provider: 'OpenAI',
        authFile: 'auth.json',
        status: 'failed',
        searchQuery: 'req-42',
        minLatencyMs: '10000',
        cacheStatus: 'hit',
        apiKeyKeyword: 'key',
      },
    });

    expect(params.get('tab')).toBe('apiKeys');
    expect(params.get('time_range')).toBe('custom');
    expect(params.get('from_ms')).toBe('1000');
    expect(params.get('to_ms')).toBe('2000');
    expect(params.get('granularity')).toBe('day');
    expect(params.get('model')).toBe('gpt-4o');
    expect(params.get('api_key_hash')).toBe('ABC');
    expect(params.get('provider')).toBe('OpenAI');
    expect(params.get('auth_file')).toBe('auth.json');
    expect(params.get('status')).toBe('failed');
    expect(params.get('search')).toBe('req-42');
    expect(params.get('min_latency_ms')).toBe('10000');
    expect(params.get('cache_status')).toBe('hit');
    expect(params.get('api_key_keyword')).toBe('key');
  });
});

describe('fast impact deep links', () => {
  it('restores the standalone usage tab with its selected account and comparison settings', () => {
    const state = buildUsageAnalyticsUiStateFromSearchParams(new URLSearchParams(
      'tab=codexFast&auth_index=codex-a&from_ms=1001&to_ms=9009&fast_metric=end_to_end_tps&fast_mode=transition'
    ));
    expect(state.activeTab).toBe('codexFast');
    expect(state.filters.authIndex).toBe('codex-a');
    expect(state.filters.customRange).toEqual({ startMs: 1001, endMs: 9009 });
    expect(state.filters.fastMode).toBe('tier');
    expect(state.filters.fastMetric).toBe('end_to_end_tps');
    expect(buildUsageAnalyticsSearchParams(state).has('fast_mode')).toBe(false);
    expect(buildUsageAnalyticsSearchParams(state).has('fast_metric')).toBe(false);
    expect(buildUsageAnalyticsUiStateFromSearchParams(buildUsageAnalyticsSearchParams(state))).toEqual(state);
  });

  it('drops a stale Fast account from ordinary usage tabs and their URLs', () => {
    const state = buildUsageAnalyticsUiStateFromSearchParams(
      new URLSearchParams('tab=models&auth_index=codex-a&provider=codex')
    );

    expect(state.activeTab).toBe('models');
    expect(state.filters.authIndex).toBeUndefined();
    expect(state.filters.provider).toBe('all');
    const params = buildUsageAnalyticsSearchParams({
      activeTab: 'models',
      filters: {
        ...USAGE_ANALYTICS_DEFAULT_FILTERS,
        authIndex: 'codex-a',
        provider: 'codex',
        fastMetric: 'end_to_end_tps',
      },
    });
    expect(params.get('auth_index')).toBeNull();
    expect(params.get('provider')).toBeNull();
    expect(params.get('fast_metric')).toBeNull();
  });

  it('overrides conflicting saved account/model filters and round-trips all comparison fields', () => {
    const state = buildUsageAnalyticsUiStateFromSearchParams(
      new URLSearchParams(
        'tab=performance&view=fast&auth_index=account-a&model=gpt-6-astra&from_ms=1000&to_ms=9000&fast_metric=end_to_end_tps&fast_mode=transition'
      ),
      {
        activeTab: 'overview',
        filters: {
          ...USAGE_ANALYTICS_DEFAULT_FILTERS,
          authFile: 'old.json',
          provider: 'claude',
          model: 'old-model',
        },
      }
    );
    expect(state.filters.authIndex).toBe('account-a');
    expect(state.filters.authFile).toBe('all');
    expect(state.filters.provider).toBe('all');
    expect(state.filters.model).toBe('gpt-6-astra');
    expect(
      buildUsageAnalyticsUiStateFromSearchParams(buildUsageAnalyticsSearchParams(state))
    ).toEqual(state);
  });
});
