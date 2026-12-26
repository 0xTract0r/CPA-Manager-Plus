import { renderToStaticMarkup } from 'react-dom/server';
import type { TFunction } from 'i18next';
import { describe, expect, it, vi } from 'vitest';
import type { AccountDisplayMode } from '@/features/monitoring/accountOverviewState';
import type { MonitoringEventRow } from '@/features/monitoring/hooks/useMonitoringData';
import { formatInUtc8 } from '@/utils/datetime';
import { calculateCost, calculateCostIfPriced } from '@/utils/usage';
import styles from '../MonitoringCenterPage.module.scss';
import { hasOverflowingContent } from './contentTooltip';
import {
  REALTIME_CONTENT_TOOLTIP_OPEN_DELAY_MS,
  RealtimeEventsPanel,
  RealtimeEventsPanelActions,
} from './RealtimeEventsPanel';

const t = ((key: string, options?: Record<string, unknown>) => {
  const messages: Record<string, string> = {
    'common.loading': 'Loading',
    'common.copy': 'Copy',
    'monitoring.account_overview_account_display_masked': 'Masked',
    'monitoring.account_overview_account_display_full': 'Full',
    'monitoring.account_overview_show_full_accounts_hint': 'Show full accounts',
    'monitoring.account_overview_show_masked_accounts_hint': 'Show masked accounts',
    'monitoring.cached_tokens_short': 'Cached',
    'monitoring.cache_creation_tokens_short': 'Create',
    'monitoring.cache_read_tokens_short': 'Read',
    'monitoring.column_cache_hit_rate': 'Cache Hit Rate',
    'monitoring.column_cache_hit_rate_short': 'Cache Hit',
    'monitoring.column_latency': 'Latency',
    'monitoring.column_model': 'Model',
    'monitoring.column_output_tps': 'TPS',
    'monitoring.column_source_api_key': 'Source / API Key',
    'monitoring.column_source_conversation': 'Source / conversation',
    'monitoring.conversation': 'Conversation',
    'monitoring.source': 'Source',
    'monitoring.input_tokens': 'Input tokens',
    'monitoring.input_tokens_short': 'Input',
    'monitoring.output_tokens': 'Output tokens',
    'monitoring.output_tokens_short': 'Output',
    'monitoring.reasoning_tokens': 'Reasoning tokens',
    'monitoring.realtime_total_tokens_label': 'Total',
    'monitoring.realtime_cache_hit': 'Hit',
    'monitoring.realtime_cache_miss': 'Miss',
    'monitoring.realtime_input_total': 'Total input',
    'monitoring.realtime_raw_value': 'raw',
    'monitoring.realtime_first_response_short': 'First response',
    'monitoring.realtime_first_response_hint':
      'Measured first response-body bytes, not visible text.',
    'monitoring.column_success_rate': 'Success',
    'monitoring.column_time': 'Time',
    'monitoring.column_type': 'Type',
    'monitoring.filter_low_cache_hit_rate': 'Low Cache Hit Only',
    'monitoring.filter_low_cache_hit_rate_short': 'Low Cache Hit',
    'monitoring.filter_low_cache_hit_rate_hint':
      'Show only rows with a cache hit rate below {{threshold}}.',
    'monitoring.filter_low_cache_hit_rate_threshold_menu_label': 'Change low cache hit threshold',
    'monitoring.filter_low_cache_hit_rate_threshold_custom': 'Custom threshold',
    'monitoring.filter_low_cache_hit_rate_threshold_custom_invalid':
      'Enter a number between 0 and 100.',
    'monitoring.filter_low_cache_hit_rate_scope_hint':
      'Filters all data in the current time window by cache hit rate (server-side).',
    'common.confirm': 'Confirm',
    'monitoring.elapsed_short': 'Elapsed',
    'monitoring.executor_type_short': 'Executor',
    'monitoring.fail_status_code_short': 'HTTP',
    'monitoring.filter_account': 'Account',
    'monitoring.filter_status_failed': 'Failed only',
    'monitoring.filter_provider': 'Provider',
    'monitoring.load_more_events': 'Load more',
    'monitoring.log_rows': 'Rows',
    'monitoring.no_more_events': 'No more events',
    'monitoring.events_loaded_summary': 'Loaded {{loaded}} of {{total}} events',
    'monitoring.events_all_loaded': 'All {{total}} events loaded',
    'monitoring.events_retention_limited': 'Kept the newest {{loaded}} of {{total}} events',
    'monitoring.reasoning_service_short': 'Reasoning / Tier',
    'monitoring.realtime_reasoning_label': 'Reasoning',
    'monitoring.realtime_service_label': 'Service',
    'monitoring.ultrafast_outbound': 'Outbound Ultrafast',
    'monitoring.codex_fast_requested': 'Fast request',
    'monitoring.codex_fast_outbound_client': 'Client',
    'monitoring.codex_fast_outbound_account': 'Fast outbound · CPA',
    'monitoring.codex_fast_outbound_both': 'Fast outbound · Both',
    'monitoring.codex_fast_outbound_unknown': 'Fast outbound',
    'monitoring.codex_fast_outbound_hint':
      'Sent with priority tier. This does not guarantee faster output. Source: {{source}}.',
    'monitoring.codex_fast_blocked': 'Standard request',
    'monitoring.codex_fast_blocked_hint': 'Client Fast was changed to default.',
    'monitoring.reasoning_tier_hint':
      'Line 1, "Reasoning: xxx", is the reasoning effort; line 2, "Service: xxx", is the requested service tier. Missing values show as "—".',
    'monitoring.recent_failures': 'Failures',
    'monitoring.recent_status': 'Recent',
    'monitoring.realtime_api_key_hash': 'API Key hash',
    'monitoring.realtime_api_key_label': 'API Key',
    'monitoring.realtime_api_key_masked': 'Masked key',
    'monitoring.realtime_cache_hit_rate_hint':
      '(cachedTokens + cacheReadTokens) / (max(inputTokens, cachedTokens) + cacheReadTokens + cacheCreationTokens) for this single request. Shows “--” when there is no input-side token data.',
    'monitoring.realtime_request_log_action': 'View raw request',
    'monitoring.realtime_request_log_action_hint':
      'Fetch the raw request/response body for request_id {{id}}.',
    'monitoring.realtime_request_log_untraceable': 'Not traceable',
    'monitoring.realtime_request_log_untraceable_hint':
      'This row has no request_id, so the raw request log cannot be retrieved.',
    'monitoring.realtime_success_rate_hint':
      'Rolling success rate for this account + provider + model + channel combination, not the result of this single request.',
    'monitoring.realtime_usage_hint':
      'I = input tokens, O = output tokens, R = reasoning tokens; also shows cache read/write tokens when present.',
    'monitoring.request_status': 'Status',
    'monitoring.result_failed': 'Failed',
    'monitoring.result_success': 'Success',
    'monitoring.service_tier_short': 'Tier',
    'monitoring.this_call_cost': 'Cost',
    'monitoring.cost_unpriced': 'Unpriced',
    'monitoring.this_call_usage': 'Usage',
    'monitoring.ttft_short': 'TTFT',
    'monitoring.timing': 'Timing',
    'monitoring.realtime_total_duration': 'Total time',
    'monitoring.realtime_output_speed_hint': 'Output tokens per second including wait time.',
    'monitoring.realtime_compact_usage_hint': 'Input misses, cache hits and output.',
    'performance.traceTitle': 'Request trace and streaming',
    'monitoring.name_import': 'Import titles',
    'usage_analytics.export': 'Export',
    'usage_stats.export_csv': 'Export CSV',
    'usage_stats.export_json': 'Export JSON',
  };
  let message = messages[key] ?? key;
  if (options) {
    message = message.replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
      String((options as Record<string, unknown>)[name] ?? '')
    );
  }
  return message;
}) as unknown as TFunction;

const noop = vi.fn();

type PanelRow = MonitoringEventRow & {
  requestCount: number;
  successRate: number;
  streamKey: string;
  recentPattern: boolean[];
};

type PanelOverrides = {
  hasPrices?: boolean;
  accountDisplayMode?: AccountDisplayMode;
  eventsHasMore?: boolean;
  eventsLoadingMore?: boolean;
  eventsRetentionLimited?: boolean;
  eventsTotalCount?: number;
  eventsLoadedCount?: number;
  lowCacheHitRateOnly?: boolean;
  lowCacheHitRateThreshold?: number;
};

const baseRow = (overrides: Partial<PanelRow> = {}): PanelRow => ({
  id: 'row-1',
  timestamp: '2026-04-25T00:00:00Z',
  timestampMs: Date.UTC(2026, 3, 25, 12, 34, 56),
  dayKey: '2026-04-25',
  hourLabel: '00:00',
  model: 'client-gpt',
  resolvedModel: 'gpt-5.4',
  endpoint: 'POST /v1/chat/completions',
  endpointMethod: 'POST',
  endpointPath: '/v1/chat/completions',
  sourceKey: 'source:user@example.com',
  source: 'user@example.com',
  sourceMasked: 'user@example.com',
  account: 'user@example.com',
  accountMasked: 'user@example.com',
  authIndex: '0',
  authIndexMasked: '0',
  authLabel: '0',
  projectId: '',
  apiKeyHash: '',
  apiKeyLabel: '-',
  apiKeyMasked: '-',
  provider: 'openai',
  planType: '-',
  channel: 'openai',
  channelHost: '-',
  channelDisabled: false,
  failed: false,
  statsIncluded: true,
  latencyMs: 1500,
  ttftMs: 500,
  tokensPerSecond: 20,
  inputTokens: 10,
  outputTokens: 20,
  reasoningTokens: 3,
  cachedTokens: 5,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  totalTokens: 33,
  totalCost: 0,
  taskKey: 'task-1',
  searchText: '',
  requestCount: 1,
  successRate: 1,
  streamKey: 'stream-1',
  recentPattern: [true],
  ...overrides,
});

const renderPanel = (row: PanelRow, overrides: PanelOverrides = {}) =>
  renderToStaticMarkup(
    <RealtimeEventsPanel
      embedded
      rows={[row]}
      pagination={{
        currentPage: 1,
        totalPages: 1,
        pageItems: [row],
        startItem: 1,
        endItem: 1,
      }}
      pageSize={10}
      scopedFailureCount={row.failed ? 1 : 0}
      failedOnlyActive={false}
      lowCacheHitRateOnly={overrides.lowCacheHitRateOnly ?? false}
      lowCacheHitRateThreshold={overrides.lowCacheHitRateThreshold ?? 0.3}
      eventsHasMore={overrides.eventsHasMore ?? false}
      eventsLoadingMore={overrides.eventsLoadingMore ?? false}
      eventsRetentionLimited={overrides.eventsRetentionLimited ?? false}
      eventsTotalCount={overrides.eventsTotalCount ?? 1}
      eventsLoadedCount={overrides.eventsLoadedCount ?? 1}
      overallLoading={false}
      hasPrices={overrides.hasPrices ?? false}
      accountDisplayMode={overrides.accountDisplayMode ?? 'masked'}
      locale="en-US"
      emptyState={<span>empty</span>}
      t={t}
      onToggleFailedOnly={noop}
      onToggleLowCacheHitRateOnly={noop}
      onLowCacheHitRateThresholdChange={noop}
      onAccountDisplayModeChange={noop}
      onPageChange={noop}
      onPageSizeChange={noop}
      onLoadMoreEvents={noop}
    />
  );

const renderActions = (
  overrides: {
    exportRows?: PanelRow[];
    hasPrices?: boolean;
    accountDisplayMode?: AccountDisplayMode;
  } = {}
) =>
  renderToStaticMarkup(
    <RealtimeEventsPanelActions
      rowCount={1}
      scopedFailureCount={0}
      failedOnlyActive={false}
      lowCacheHitRateOnly={false}
      lowCacheHitRateThreshold={0.3}
      accountDisplayMode={overrides.accountDisplayMode ?? 'masked'}
      exportRows={overrides.exportRows ?? [baseRow()]}
      onSaveTitles={noop}
      hasPrices={overrides.hasPrices ?? false}
      t={t}
      onToggleFailedOnly={noop}
      onToggleLowCacheHitRateOnly={noop}
      onLowCacheHitRateThresholdChange={noop}
      onAccountDisplayModeChange={noop}
    />
  );

describe('RealtimeEventsPanel', () => {
  it('uses a deliberate hover delay for content expansion tooltips', () => {
    expect(REALTIME_CONTENT_TOOLTIP_OPEN_DELAY_MS).toBe(500);
  });

  // 组件已迁到全局时区 + 标准格式渲染（date=YYYY-MM-DD via dateStyle:'medium'，
  // time=HH:mm:ss via timeStyle:'medium'）；预期值走与组件同款的 formatInUtc8 选项，
  // 标准数字格式与 locale/机器本地时区无关，避免断言写死某地区格式。
  const expectedDate = formatInUtc8(baseRow().timestampMs, { dateStyle: 'medium' }, 'en-US');
  const expectedTime = formatInUtc8(baseRow().timestampMs, { timeStyle: 'medium' }, 'en-US');

  it('detects only real single-line or line-clamp overflow for content tooltips', () => {
    const target = (
      clientWidth: number,
      scrollWidth: number,
      clientHeight: number,
      scrollHeight: number
    ) => ({ clientWidth, scrollWidth, clientHeight, scrollHeight }) as HTMLElement;
    const trigger = (targets: HTMLElement[]) =>
      ({ querySelectorAll: () => targets }) as unknown as HTMLElement;

    expect(hasOverflowingContent(trigger([target(96, 96, 34, 34)]))).toBe(false);
    expect(hasOverflowingContent(trigger([target(96, 140, 18, 18)]))).toBe(true);
    expect(hasOverflowingContent(trigger([target(120, 120, 36, 54)]))).toBe(true);
  });

  it('keeps an explicit monitoring privacy control for both account display modes', () => {
    const maskedMarkup = renderActions({ accountDisplayMode: 'masked' });
    const fullMarkup = renderActions({ accountDisplayMode: 'full' });

    expect(maskedMarkup).toContain('data-testid="monitoring-account-privacy-toggle"');
    expect(maskedMarkup).toContain('aria-pressed="true"');
    expect(maskedMarkup).toContain('<span>Masked</span>');
    expect(maskedMarkup).toContain('aria-label="Show full accounts"');
    expect(fullMarkup).toContain('aria-pressed="false"');
    expect(fullMarkup).toContain('<span>Full</span>');
    expect(fullMarkup).toContain('aria-label="Show masked accounts"');
  });

  it('renders CPA v7.1.18 usage details for failed rows', () => {
    const markup = renderPanel(
      baseRow({
        failed: true,
        successRate: 0,
        executorType: 'codex',
        reasoningEffort: 'medium',
        serviceTier: 'priority',
        cacheReadTokens: 4,
        cacheCreationTokens: 1,
        failStatusCode: 429,
        failSummary: 'rate limit exceeded',
      })
    );

    // 精确复刻上游默认：合并列表头文案是"推理/服务"(reasoning_service_short)，仍只有
    // 一个合并表头(挂 fork 特有的 tableHeaderWithInfo 即时浮层，上游没有)。
    expect(markup).toMatch(
      /<th><span class="[^"]*tableHeaderWithInfo[^"]*"><span>Reasoning \/ Tier<\/span>/
    );
    expect(markup).toContain('>TPS</th>');
    expect(markup).toContain('Source / API Key');
    expect(markup).not.toContain('>Executor: codex<');
    expect(markup).not.toContain('Executor: codex');
    // 两行都带标签、都恒显："思考: medium" / "服务: priority"（仿上游 formatOptionalText）。
    // 单元格原生 title 兜底仍显示 "Effort: x · Tier: y"(固定英文标签，与显示标签无关)。
    expect(markup).toContain('Reasoning: medium');
    expect(markup).toContain('Service: priority');
    expect(markup).not.toContain('tier=priority');
    expect(markup).toContain('title="Effort: medium · Tier: priority"');
    expect(markup).toMatch(
      /<span class="[^"]*realtimeReasoningValue[^"]*">Reasoning: medium<\/span>/
    );
    expect(markup).toMatch(
      /<span class="[^"]*realtimeServiceValue[^"]*">Service: priority<\/span>/
    );
    expect(markup).toContain('client-gpt');
    expect(markup).toContain('gpt-5.4');
    expect(markup).not.toContain('Resolved');
    expect(markup).not.toContain('POST /v1/chat/completions');
    expect(markup).toContain('Failed');
    expect(markup).toMatch(/First response[\s\S]*?Elapsed/);
    expect(markup).toContain('500 ms');
    expect(markup).toContain('Elapsed');
    expect(markup).toContain('1.5 s');
    expect(markup).toContain('20');
    // 用量渲染定稿（走查）：核心 token I/O 同排一行——I 首段无分隔、O 是 inline 段带前缀分隔
    // （前导不换行空格 U+00A0 + 中点，防被当作 inline-block 行首空白折叠裁掉）；推理 R 与缓存
    // 明细改为各自独立成行（realtimeUsageDetailLine）、行首不带分隔点，从根上消除换行露点。
    // 逐段校验并核对 DOM 顺序。
    expect(markup).toContain('>I 10<');
    expect(markup).toContain(`>\u00A0\u00B7 O 20<`);
    // R/Create/Read 各自 realtimeUsageDetailLine 独立成行、无前导点（走查定稿）
    expect(markup).toMatch(/realtimeUsageDetailLine[^"]*">R 3</);
    expect(markup).toMatch(/realtimeUsageDetailLine[^"]*">Create 1</);
    expect(markup).toMatch(/realtimeUsageDetailLine[^"]*">Read 4</);
    const usageOrder = ['I 10', 'O 20', 'R 3', 'Create 1', 'Read 4'].map((needle) =>
      markup.indexOf(needle)
    );
    expect(usageOrder).toEqual([...usageOrder].sort((a, b) => a - b));
    expect(markup).toContain('role="tooltip"');
    expect(markup).toContain(styles.realtimeFailureTooltip);
    expect(markup).toContain(styles.realtimeFailureTooltipBelow);
    expect(markup).toContain('aria-describedby=');
    expect(markup).toContain('aria-label="HTTP 429 · rate limit exceeded"');
    expect(markup).toContain('aria-label="Copy"');
    expect(markup).toContain('HTTP 429');
    expect(markup).toContain('rate limit exceeded');
  });

  it('renders a "view raw request" trigger in the status cell when the row carries a request_id', () => {
    const markup = renderPanel(baseRow({ requestId: 'req-trace-42' }));

    expect(markup).toContain('View raw request');
    expect(markup).toContain(styles.realtimeRequestLogTrigger);
    expect(markup).toContain(
      'title="Fetch the raw request/response body for request_id req-trace-42."'
    );
    // 有 request_id 时不应显示「不可溯源」占位。
    expect(markup).not.toContain('Not traceable');
    // 触发按钮嵌在 status 单元格里，不新增列(推理/服务合并为单列后共 13 列)。
    expect(markup.match(/<col\b/g)).toHaveLength(13);
  });

  it('marks the row as not traceable (not blank) when the request_id is missing', () => {
    const markup = renderPanel(baseRow({ requestId: undefined }));

    expect(markup).toContain('Not traceable');
    expect(markup).toContain(styles.realtimeRequestLogUntraceable);
    expect(markup).not.toContain('View raw request');
    expect(markup.match(/<col\b/g)).toHaveLength(13);
  });

  it('renders safe defaults when optional usage fields are missing', () => {
    const markup = renderPanel(baseRow({ reasoningTokens: 0 }));

    expect(markup).toContain('<colgroup>');
    expect(markup.match(/<col\b/g)).toHaveLength(13);
    expect(markup).toMatch(
      /<th><span class="[^"]*tableHeaderWithInfo[^"]*"><span>Reasoning \/ Tier<\/span>/
    );
    expect(markup).toContain('>TPS</th>');
    expect(markup).toContain('Success');
    // effort/tier 都缺失时，两行仍然都恒显（仿上游 formatOptionalText），只是各自显示
    // 中性占位 —；不再像旧版那样省略第 2 行。单元格原生 title 兜底显示两个占位值。
    expect(markup).toMatch(/<span class="[^"]*realtimeReasoningValue[^"]*">Reasoning: —<\/span>/);
    expect(markup).toMatch(/<span class="[^"]*realtimeServiceValue[^"]*">Service: —<\/span>/);
    expect(markup).toContain('title="Effort: — · Tier: —"');
    // 服务占位 span 紧跟 </div>，证明两行都渲染在同一个 primaryCell 容器内。
    expect(markup).toMatch(
      /<span class="[^"]*realtimeServiceValue[^"]*">Service: —<\/span><\/div>/
    );
    expect(markup).toMatch(/First response[\s\S]*?Elapsed/);
    expect(markup).toContain(expectedDate);
    expect(markup).toContain(expectedTime);
    // 细分缓存字段(cacheReadTokens/cacheCreationTokens)全为 0 但 legacy cachedTokens=5 时，
    // 用 "Cached 5" 兜底展示，不再输出语义空洞的裸 "C 5"。用量各段渲染为独立 span，
    // 因此逐段校验而非断言整段连续字符串。分隔符是"段前缀"（第一段除外，见走查修复
    // 说明），避免换行行尾残留悬挂 "·"，因此第一段无分隔符、后续段各自带前缀 " · "。
    expect(markup).toContain('>I 10<');
    expect(markup).toContain(`>\u00A0\u00B7 O 20<`);
    expect(markup).toMatch(/realtimeUsageDetailLine[^"]*">Cached 5</);
    const usageOrder = ['I 10', 'O 20', 'Cached 5'].map((needle) => markup.indexOf(needle));
    expect(usageOrder).toEqual([...usageOrder].sort((a, b) => a - b));
    expect(markup).not.toContain('R 0');
    expect(markup).not.toContain('Read 0');
    expect(markup).not.toContain('Create 0');
    // 成功行不渲染失败诊断浮层。失败浮层用 .realtimeFailureTooltip，与模型名内容浮层的
    // .realtimeModelTooltip 是两套机制；模型浮层带 role="tooltip" / aria-describedby 属正常，
    // 因此这里只针对失败态诊断做负向断言，不再笼统否定 role="tooltip" / aria-describedby。
    expect(markup).not.toContain(styles.realtimeFailureTooltip);
    expect(markup).not.toContain('HTTP');
  });

  it('renders API key alias inside the source cell without adding another column', () => {
    const markup = renderPanel(
      baseRow({
        apiKeyHash: '1234567890abcdef',
        apiKeyLabel: 'Team A',
        apiKeyMasked: 'sk-...cdef',
        executorType: 'codex',
      }),
      { accountDisplayMode: 'full' }
    );

    expect(markup).toContain('<th>Source / API Key</th>');
    expect(markup).toContain('API Key: Team A');
    expect(markup).not.toContain('#12345678');

    // API Key 值行只在真实截断时走意图延迟浮层展示完整补充信息（掩码值/哈希/执行器类型），
    // 未截断时保持非 focusable，不再依赖浏览器原生 title=。
    expect(markup).not.toContain('title="API Key: Team A');
    const tooltipMatch = markup.match(
      /<span id="([^"]*-apikey-tooltip-[^"]*)" role="tooltip"[^>]*realtimeModelTooltip[^>]*>/
    );
    expect(tooltipMatch).not.toBeNull();
    const tooltipId = tooltipMatch?.[1] ?? '';
    expect(tooltipId).toContain('apikey-tooltip');
    expect(markup).toContain('data-overflow-tooltip="api-key"');
    expect(markup).toMatch(/data-overflow-tooltip="api-key"[^>]*tabindex="-1"/);
    expect(markup).toMatch(/realtimeModelTooltipPrimary[^>]*>API Key: Team A<\/span>/);
    expect(markup).toMatch(/realtimeModelTooltipSecondary[^>]*>Masked key: sk-\.\.\.cdef<\/span>/);
    expect(markup).toMatch(
      /realtimeModelTooltipSecondary[^>]*>API Key hash: 1234567890abcdef<\/span>/
    );
    expect(markup).toMatch(/realtimeModelTooltipSecondary[^>]*>Executor: codex<\/span>/);
  });

  it('keeps note, account email, and API key in stable source-cell slots', () => {
    const row = baseRow({
      accountNote: '生产主账号',
      source: '生产主账号',
      sourceMasked: '生产主账号',
      account: 'operator.long@example.com',
      accountMasked: 'op***@example.com',
      authLabel: '生产主账号',
      apiKeyHash: '1234567890abcdef',
      apiKeyLabel: 'Team A',
      apiKeyMasked: 'sk-...cdef',
      provider: 'codex',
      channel: 'codex',
      requestId: 'req-stable-slots',
    });
    const maskedMarkup = renderPanel(row, { accountDisplayMode: 'masked' });
    const fullMarkup = renderPanel(row, { accountDisplayMode: 'full' });

    expect(maskedMarkup).not.toContain('生产主账号');
    expect(maskedMarkup).not.toContain('operator.long@example.com');
    expect(maskedMarkup).toContain('>op***@example.com</span>');
    expect(maskedMarkup).toContain('API Key: ******');
    expect(maskedMarkup).not.toContain('Team A');
    expect(fullMarkup).toContain('>operator.long@example.com</span>');
    expect(fullMarkup).toContain(styles.realtimeSourcePrimary);
    expect(fullMarkup).toContain(styles.realtimeSourceCell);
    expect(fullMarkup).toContain(styles.realtimeAccountEmail);
    expect(fullMarkup).toContain(styles.realtimeApiKeyLine);

    const noteIndex = fullMarkup.indexOf('生产主账号');
    const emailIndex = fullMarkup.indexOf('>operator.long@example.com</span>');
    const apiKeyIndex = fullMarkup.indexOf('API Key: Team A');
    const traceIndex = fullMarkup.indexOf('Request trace and streaming');
    const rawRequestIndex = fullMarkup.indexOf('View raw request');
    expect(noteIndex).toBeGreaterThan(-1);
    expect(noteIndex).toBeLessThan(emailIndex);
    expect(traceIndex).toBeLessThan(rawRequestIndex);
    expect(apiKeyIndex).toBeLessThan(traceIndex);
    expect(emailIndex).toBeLessThan(apiKeyIndex);
    expect(fullMarkup).toContain(styles.realtimeRequestActions);
    expect(fullMarkup).toContain('aria-label="Request trace and streaming"');
    expect(fullMarkup).toContain('aria-label="View raw request"');
  });

  it('keeps the original source identity, with conversation context under the model and diagnosis by status', () => {
    const markup = renderPanel(
      baseRow({ accountNote: '生产主账号', conversationTitle: '并发对话 A', requestId: 'req-a' }),
      { accountDisplayMode: 'full' }
    );
    const cells = markup.match(/<td(?: [^>]*)?>[\s\S]*?<\/td>/g) ?? [];
    expect(cells).toHaveLength(13);
    expect(cells[0]).toContain('生产主账号');
    expect(cells[0]).not.toContain('并发对话 A');
    expect(cells[2]).toContain('client-gpt');
    expect(cells[2]).toContain('Conversation: 并发对话 A');
    expect(cells[0]).not.toContain('<button');
    expect(cells[0]).not.toContain('request-trace');
    expect(cells[5]).toContain('Success');
    expect(cells[5]).toContain('aria-label="Request trace and streaming"');
    expect(cells[5]).toContain('aria-label="View raw request"');
  });

  it('matches prices per request, preserving explicit zero, aliases and built-in prices', () => {
    const detail = { __modelName: 'alias', __resolvedModel: 'resolved', tokens: { input_tokens: 1 } };
    const price = { prompt: 3, completion: 7, cache: 0 };
    const prices = { other: price };
    expect(calculateCostIfPriced(detail, prices)).toBeNull();
    expect(calculateCost(detail, prices)).toBe(0);
    expect(calculateCostIfPriced(detail, { alias: price })).toBeCloseTo(0.000003, 8);
    expect(calculateCostIfPriced(detail, {
      alias: price,
      resolved: { ...price, promptConfigured: true, prompt: 0 },
    })).toBe(0);
    const fallback = { ...detail, __resolvedModel: 'codex/gpt-5.6-terra' };
    expect(calculateCostIfPriced(fallback, {})).toBeCloseTo(0.0000025, 8);
  });

  it('distinguishes zero, sub-cent and unpriced rows and exposes six-digit details', () => {
    vi.stubGlobal('window', { location: { search: '' } });
    try {
      const cell = (totalCost: number, costPriced = true, hasPrices = false) =>
        renderPanel(baseRow({ totalCost, costPriced }), { hasPrices })
          .match(/<td(?: [^>]*)?>[\s\S]*?<\/td>/g)?.pop();
      expect(cell(0, false, true)).toContain('Unpriced');
      expect(cell(0, false, true)).not.toContain('$0.00');
      expect(cell(0)).toContain('>$0.00<');
      expect(cell(0.01)).toContain('>$0.01<');
      expect(cell(0.00811)).toContain('<span>$0.00811</span>');
      expect(cell(0.00811)).not.toContain('&lt;$0.01');
      expect(cell(0.009999)).toContain('<span>$0.009999</span>');
      expect(cell(0.000001)).toContain('<span>$0.000001</span>');
      expect(cell(0.0000001)).toContain('>&lt;$0.000001<');
      expect(cell(0.0000001)).not.toContain('>$0.00<');
      expect(cell(0.2443218)).toContain('>$0.24<');
      expect(cell(0.2443218)).toContain('>$0.244322<');
      expect(cell(0.2443218)).toMatch(/data-overflow-tooltip="cost"[^>]*tabindex="0"/);
      vi.stubGlobal('window', { location: { search: '?density_preview=classic' } });
      expect(cell(0.001, true, true)).toContain('title="$0.00">$0.00<');
      expect(cell(0.001)).toContain('>--<');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('groups first response, elapsed seconds and average TPS in the compact timing column', () => {
    vi.stubGlobal('window', { location: { search: '' } });
    try {
      const timing = (row: PanelRow) =>
        renderPanel(row).split('data-testid="realtime-timing">')[1].split('</div>')[0];
      const example = timing(baseRow({ ttftMs: 3483, latencyMs: 5224, tokensPerSecond: 196 / 5.224 }));
      expect(example).toMatch(/TTFT.*goodText.*3.483 s.*Total time.*5.224 s.*TPS.*37.5/);
      expect(timing(baseRow({ ttftMs: 5000 }))).toMatch(/warnText.*5.000 s/);
      expect(timing(baseRow({ ttftMs: 10000 }))).toMatch(/badText.*10.000 s/);
      const failed = timing(baseRow({ failed: true, ttftMs: null, latencyMs: 420, tokensPerSecond: null }));
      expect(failed).toMatch(/TTFT.*--.*Total time.*0.420 s.*TPS.*--/);
      expect(failed).not.toMatch(/goodText|warnText|badText|timingTotal|timingSpeed/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('uses disjoint unrounded token counts for the ruler and omits empty segments', () => {
    vi.stubGlobal('window', { location: { search: '' } });
    try {
      const usage = (row: PanelRow) =>
        renderPanel(row).split('data-testid="compact-usage">')[1].split('</div>')[0];
      const weights = (row: PanelRow) =>
        Array.from(usage(row).matchAll(/flex-grow:(\d+)/g), (match) => Number(match[1]));
      // Claude 的输入不含缓存，写入算未命中。推理量不再叠加到输出。
      const claude = baseRow({
        model: 'claude-sonnet', inputTokens: 100, cacheCreationTokens: 5,
        cacheReadTokens: 351440, cachedTokens: 351445, outputTokens: 1,
      });
      expect(weights(claude)).toEqual([105, 351440, 1]);
      expect(usage(claude)).toContain('351.4K');
      expect(weights(baseRow({ cachedTokens: 0 }))).toEqual([10, 20]);
      expect(weights(baseRow({ cachedTokens: 10 }))).toEqual([10, 20]);
      const empty = baseRow({
        failed: true, inputTokens: 0, cachedTokens: 0, outputTokens: 0, totalTokens: 0,
      });
      expect(usage(empty)).not.toContain('token-ruler');
      expect(renderPanel(empty, { lowCacheHitRateOnly: true })).toContain('colSpan="12"');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('defaults to compact identity and labeled cache totals on a remote host', () => {
    vi.stubGlobal('window', {
      location: { hostname: 'monitor.example.com', search: '' },
    });
    try {
      const markup = renderPanel(
        baseRow({
          accountNote: '生产主账号',
          provider: 'codex',
          conversationTitle: '并发对话 A',
          apiKeyLabel: 'Team A',
          apiKeyHash: 'abc123',
          inputTokens: 77460,
          outputTokens: 252,
          totalTokens: 77712,
          cachedTokens: 76800,
          cacheReadTokens: 76800,
        }),
        { accountDisplayMode: 'full' }
      );
      const cells = markup.match(/<td(?: [^>]*)?>[\s\S]*?<\/td>/g) ?? [];
      expect(cells).toHaveLength(12);
      // 紧凑列序：时间 → 来源/账号、Key 与对话 → 模型 → 其余指标。
      expect(cells[0]).toMatch(/\d{4}-\d{2}-\d{2}/);
      expect(cells[0]).not.toContain('生产主账号');
      expect(cells[1]).toContain('生产主账号');
      expect(cells[1]).not.toContain('user@example.com');
      expect(cells[1]).not.toContain('>·<');
      expect(cells[1]).toContain('API Key: Team A');
      expect(cells[1]).toContain('Conversation: 并发对话 A');
      expect(cells[1].indexOf('生产主账号')).toBeLessThan(cells[1].indexOf('API Key: Team A'));
      expect(cells[1].indexOf('API Key: Team A')).toBeLessThan(cells[1].indexOf('Conversation: 并发对话 A'));
      expect(cells[1]).not.toContain('codex');
      expect(cells[2]).toMatch(/client-gpt[\s\S]*gpt-5\.4[\s\S]*data-testid="realtime-provider"[^>]*>codex</);
      expect(cells[2]).not.toContain('并发对话 A');
      const headers = (markup.match(/<th(?: [^>]*)?>[\s\S]*?<\/th>/g) ?? []).map((cell) =>
        cell.replace(/<[^>]+>/g, '')
      );
      expect(headers).toHaveLength(12);
      expect(headers[0]).toContain('Time');
      expect(headers[1]).toContain('Source / API Key / Conversation');
      expect(headers[2]).toContain('Model');
      expect(markup.match(/<col\b/g)).toHaveLength(12);
      expect(headers[8]).toContain('Timing');
      expect(headers[9]).toMatch(/Token.*I Miss.*C Hit.*O Output/);
      expect(cells[8]).toContain('>TPS<');
      expect(cells[9]).toContain('Total 77.7K');
      expect(cells[9]).toContain('Input 77.5K');
      expect(cells[9]).toMatch(/>I<\/b>660.*>C<\/b>76,800.*>O<\/b>252/);
      expect(cells[9]).toMatch(/flex-grow:660.*flex-grow:76800.*flex-grow:252/);
      expect(cells[9]).toContain('I · Miss: 660');
      expect(cells[9]).toContain('C · Hit: 76,800');
      expect(cells[9]).toContain('O · Output tokens: 252');
      expect(cells[9]).toContain('Reasoning tokens: 3');
      expect(cells[9]).toContain('Create: 0');
      expect(cells[9]).toContain('77,712');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(['', '?density_preview=classic'])('hides note-only account aliases in %s', (search) => {
    vi.stubGlobal('window', { location: { search } });
    try {
      const alias = 'private-account-alias';
      const row = baseRow({
        accountNote: alias, authLabel: alias, account: alias, accountMasked: alias,
        source: alias, sourceMasked: alias, provider: 'codex', channel: 'codex',
      });
      expect(renderPanel(row, { accountDisplayMode: 'masked' })).not.toContain(alias);
      expect(renderPanel(row, { accountDisplayMode: 'full' })).toContain(alias);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('uses the account email only as a fallback for a visible note in compact rows', () => {
    vi.stubGlobal('window', {
      location: { hostname: '127.0.0.1', search: '?density_preview=compact' },
    });
    try {
      const sourceCell = (accountNote: string, accountDisplayMode: 'full' | 'masked') => {
        const html = renderPanel(baseRow({ accountNote, provider: '-' }), { accountDisplayMode });
        return html.match(/<td data-testid="realtime-caller-cell">[\s\S]*?<\/td>/)?.[0] ?? '';
      };
      const named = sourceCell('生产主账号', 'full');
      expect(named).toContain('生产主账号');
      expect(named).not.toContain('user@example.com');
      expect(named).not.toContain('>·<');
      for (const note of ['', '  ', '-']) {
        const fallback = sourceCell(note, 'full');
        expect(fallback).toContain('>user@example.com</span>');
        expect(fallback).not.toContain('>·<');
      }
      const masked = sourceCell('生产主账号', 'masked');
      expect(masked).not.toContain('生产主账号');
      expect(masked).not.toContain('user@example.com');
      expect(masked).toContain('data-email-visibility="masked"');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps a masked email on its own line when the channel is also the provider', () => {
    vi.stubGlobal('window', { location: { search: '' } });
    try {
      const row = baseRow({
        channel: 'compute-cheap', provider: 'compute-cheap',
        account: 'monitor@example.com', accountMasked: 'mo***@example.com',
        accountNote: 'private-note', conversationTitle: 'private-title', apiKeyLabel: 'private-key',
      });
      const html = renderPanel(row, { accountDisplayMode: 'masked' });
      const cells = html.match(/<td(?: [^>]*)?>[\s\S]*?<\/td>/g) ?? [];
      expect(cells[1]).toContain('>mo***@example.com</span>');
      expect(cells[1]).not.toMatch(/compute-cheap|>·<|monitor@example\.com|private-(note|title|key)/);
      expect(cells[1]).toContain('API Key: ******');
      expect(cells[1]).toContain('Conversation: ******');
      expect(cells[2]).toMatch(/data-testid="realtime-provider"[^>]*>compute-cheap<\/small>/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shortens generated key hashes in compact rows while keeping full details and named keys', () => {
    vi.stubGlobal('window', {
      location: { hostname: '127.0.0.1', search: '?density_preview=compact' },
    });
    try {
      const hash = 'c0119cd9128a000000000000000000000000000000000000000000000000000000';
      const markup = renderPanel(
        baseRow({
          apiKeyHash: hash,
          apiKeyLabel: 'sha256:c0119cd9128a',
          conversationTitle: '并发对话 A',
        }),
        { accountDisplayMode: 'full' }
      );
      // 旧版写法「API Key: 值」，自动哈希只留 8 位，不带裸 #，不还原长 sha256 标签。
      expect(markup).toMatch(
        /data-testid="realtime-api-key"[^>]*><span>API Key: c0119cd9<\/span>/
      );
      expect(markup).not.toMatch(/data-testid="realtime-api-key"[^>]*><span>[^<]*#/);
      expect(markup).not.toMatch(/data-testid="realtime-api-key"[^>]*><span>[^<]*sha256:/);
      // 完整哈希仍在浮层详情中可达；浮层首行与单元格一致，不出现长 sha256 标签。
      expect(markup).toContain(`API Key hash: ${hash}`);
      expect(markup).not.toContain('sha256:c0119cd9128a');
      // Key 行与对话行使用同一个常规样式类，不再有单独加粗的 Key 样式。
      const keyClass = markup.match(/class="([^"]*)"[^>]*data-testid="realtime-api-key"/)?.[1];
      const conversationClass = markup.match(
        /class="([^"]*)"[^>]*data-testid="realtime-conversation-title"/
      )?.[1];
      expect(keyClass).toBeTruthy();
      expect(keyClass).toBe(conversationClass);
      expect(keyClass).toContain(styles.realtimeConversationName);
      const named = renderPanel(
        baseRow({ apiKeyHash: hash, apiKeyLabel: 'Team A', apiKeyMasked: 'sk-...cdef' }),
        { accountDisplayMode: 'full' }
      );
      expect(named).toMatch(/data-testid="realtime-api-key"[^>]*><span>API Key: Team A<\/span>/);
      // 无备注时显示掩码值。
      const masked = renderPanel(
        baseRow({ apiKeyHash: hash, apiKeyLabel: 'sk-...cdef', apiKeyMasked: 'sk-...cdef' }),
        { accountDisplayMode: 'full' }
      );
      expect(masked).toMatch(
        /data-testid="realtime-api-key"[^>]*><span>API Key: sk-\.\.\.cdef<\/span>/
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([false, true])('masks key metadata and conversation without mounting raw tooltips (compact=%s)', (compact) => {
    vi.stubGlobal('window', { location: { hostname: '127.0.0.1', search: compact ? '' : '?density_preview=classic' } });
    try {
      const secrets = ['private-key-note', 'sk-private-masked-value', 'd'.repeat(64), 'private-conversation-name'];
      const row = baseRow({ apiKeyLabel: secrets[0], apiKeyMasked: secrets[1], apiKeyHash: secrets[2], conversationTitle: secrets[3], sessionId: '12345678-1234-1234-1234-123456789012' });
      const hidden = renderPanel(row, { accountDisplayMode: 'masked' });
      for (const secret of secrets) expect(hidden).not.toContain(secret);
      expect(hidden).toContain('API Key: ******');
      expect(hidden).toContain('Conversation: ******');
      expect(hidden).not.toContain('caller-key-tooltip');
      expect(hidden).not.toContain('conversation-tooltip');
      expect(hidden).not.toContain('apikey-tooltip-');
      const cells = hidden.match(/<td(?: [^>]*)?>[\s\S]*?<\/td>/g) ?? [];
      if (compact) {
        expect(cells[1]).not.toContain('openai');
        expect(cells[1]).not.toContain('>·<');
        expect(cells[2]).toContain('>openai</small>');
      } else {
        expect(cells[0]).toContain('Provider: openai');
        expect(cells[2]).not.toContain('realtime-provider');
      }
      const full = renderPanel(row, { accountDisplayMode: 'full' });
      for (const secret of secrets) expect(full).toContain(secret);
      // 仅紧凑布局的明文标题可以撑宽来源列。
      const tableClass = (markup: string) => markup.match(/<table class="([^"]*)"/)?.[1] ?? '';
      expect(tableClass(hidden)).not.toContain(styles.realtimeCompactWithTitle);
      expect(tableClass(hidden).includes(styles.realtimeCompactTable)).toBe(compact);
      expect(tableClass(full).includes(styles.realtimeCompactWithTitle)).toBe(compact);
    } finally { vi.unstubAllGlobals(); }
  });

  it.each(['', 'codex:pending'])('keeps the source narrow without a title (session=%s)', (sessionId) => {
    vi.stubGlobal('window', { location: { search: '' } });
    try {
      const markup = renderPanel(baseRow({ sessionId }), { accountDisplayMode: 'full' });
      expect(markup).toContain(styles.realtimeCompactTable);
      expect(markup).not.toContain(styles.realtimeCompactWithTitle);
      expect(markup).toContain(
        sessionId ? 'monitoring.conversation_pending_hint' : 'monitoring.conversation_no_session_hint'
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps a long realtime source name constrained and exposes the full name via an overflow tooltip', () => {
    const longSource =
      'very-long-channel-identifier-for-realtime-monitoring-source-column-overflow-check';
    const markup = renderPanel(baseRow({ channel: longSource }));

    // 来源主名不再依赖浏览器原生 title（父级 .primaryCell 上仍保留原有的组合信息 title=
    // 作为其它区域的兜底，但主名触发元素自身用 title="" 显式屏蔽继承，避免与内容浮层重复）。
    const tooltipMatch = markup.match(
      /<span id="([^"]*-source-tooltip-[^"]*)" role="tooltip"[^>]*realtimeModelTooltip[^>]*>/
    );
    expect(tooltipMatch).not.toBeNull();
    const tooltipId = tooltipMatch?.[1] ?? '';
    expect(tooltipId).toContain('source-tooltip');
    expect(markup).toContain('data-overflow-tooltip="source"');
    expect(markup).toContain('data-overflow-content="true"');
    expect(markup).toMatch(new RegExp(`realtimeModelTooltipPrimary[^>]*>${longSource}</span>`));
  });

  it('keeps long realtime model names constrained and exposes the full name via an overflow tooltip', () => {
    const longModel =
      'claude-opus-4-6-thinking-with-a-very-long-provider-routing-suffix-for-realtime-monitoring';
    const markup = renderPanel(baseRow({ model: longModel, resolvedModel: longModel }));

    // 长模型名主行改为 2 行 line-clamp(取代旧的单行硬省略)，仍被 .realtimeModelCell 约束展示。
    expect(markup).toMatch(/class="[^"]*realtimeModelCell[^"]*"/);
    expect(markup).toMatch(/class="[^"]*realtimeModelText[^"]*"/);
    expect(markup).toMatch(/class="[^"]*realtimeModelTextClamp[^"]*"/);
    // 全名不再依赖浏览器原生 title；浮层仍通过 portal 独立渲染，但浏览器端只有真实
    // line-clamp/ellipsis 后才打开，并且 aria-describedby 只在打开期间挂载。
    expect(markup).not.toContain(`title="${longModel}"`);

    // .realtimeModelTooltip 视觉样式现在也被表头 TableHeaderInfo 浮层复用(见下方
    // "renders the cache hit rate column with header tooltips..." 用例)，因此不能再假定
    // 该 class 在整页只出现一次；改为直接按 id 命名规则(`-model-tooltip-`)定位模型浮层。
    const tooltipMatch = markup.match(
      /<span id="([^"]*-model-tooltip-[^"]*)" role="tooltip"[^>]*realtimeModelTooltip[^>]*>/
    );
    expect(tooltipMatch).not.toBeNull();
    const tooltipId = tooltipMatch?.[1] ?? '';
    expect(tooltipId).toContain('model-tooltip');
    expect(markup).toContain('data-overflow-tooltip="model"');
    // 浮层主槽内含完整模型全名文案。
    expect(markup).toMatch(new RegExp(`realtimeModelTooltipPrimary[^>]*>${longModel}</span>`));
  });

  it('shows the default "auto" service tier as an always-visible labeled row instead of suppressing it', () => {
    const markup = renderPanel(baseRow({ reasoningEffort: 'high', serviceTier: 'auto' }));

    // 两行都恒显、都带标签；default 值 auto 照常显示，不再靠隐藏消歧，改靠 "服务:" 标签消歧。
    expect(markup).toMatch(
      /<span class="[^"]*realtimeReasoningValue[^"]*">Reasoning: high<\/span>/
    );
    expect(markup).toMatch(/<span class="[^"]*realtimeServiceValue[^"]*">Service: auto<\/span>/);
    expect(markup).toContain('title="Effort: high · Tier: auto"');
  });

  it('renders any service tier value verbatim with the label prefix (e.g. "DEFAULT")', () => {
    const markup = renderPanel(baseRow({ reasoningEffort: 'low', serviceTier: 'DEFAULT' }));

    expect(markup).toMatch(/<span class="[^"]*realtimeServiceValue[^"]*">Service: DEFAULT<\/span>/);
    expect(markup).toContain('title="Effort: low · Tier: DEFAULT"');
  });

  it('shows the final outbound Fast tier and whether the client or CPA enabled it', () => {
    const markup = renderPanel(
      baseRow({
        provider: 'codex',
        serviceTier: 'priority',
        telemetry: {
          version: 2,
          attempt_id: 'attempt-fast',
          started_at_ms: 1,
          ended_at_ms: 2,
          transport: 'http',
          observation_kind: 'http_body',
          observed_stages: ['executor'],
          fast_context: {
            schema_version: 1,
            client_service_tier: 'priority',
            upstream_request_service_tier: 'priority',
            server_fast_enabled: false,
            tier_source: 'client',
            request_kind: 'serving',
          },
        },
      })
    );
    expect(markup).toContain('Fast request');
    expect(markup).toContain('This does not guarantee faster output. Source: Client.');
  });

  it('shows account-selected Ultrafast alongside a legacy client’s auto tier', () => {
    const markup = renderPanel(baseRow({
      provider: 'codex', serviceTier: 'auto',
      telemetry: {
        version: 2, attempt_id: 'account-ultrafast', started_at_ms: 1, ended_at_ms: 2,
        transport: 'websocket', observation_kind: 'http_body', observed_stages: ['executor'],
        fast_context: {schema_version: 1, upstream_request_service_tier: 'ultrafast',
          server_fast_enabled: true, tier_source: 'account', request_kind: 'serving'},
      },
    }));
    expect(markup).toContain('Service: auto');
    expect(markup).toContain('Outbound Ultrafast');
  });

  it('shows when CPA blocks a client Fast request', () => {
    const markup = renderPanel(
      baseRow({
        provider: 'codex',
        serviceTier: 'priority',
        telemetry: {
          version: 2,
          attempt_id: 'attempt-blocked',
          started_at_ms: 1,
          ended_at_ms: 2,
          transport: 'http',
          observation_kind: 'http_body',
          observed_stages: ['executor'],
          fast_context: {
            schema_version: 1,
            client_service_tier: 'priority',
            upstream_request_service_tier: 'default',
            server_fast_enabled: false,
            tier_source: 'default',
            request_kind: 'serving',
          },
        },
      })
    );
    expect(markup).toContain('Standard request');
    expect(markup).toContain('Client Fast was changed to default.');
  });

  it('shows the reasoning placeholder alongside a labeled tier value when effort is missing but tier is "auto"', () => {
    const markup = renderPanel(baseRow({ reasoningEffort: undefined, serviceTier: 'auto' }));

    expect(markup).toMatch(/<span class="[^"]*realtimeReasoningValue[^"]*">Reasoning: —<\/span>/);
    expect(markup).toMatch(/<span class="[^"]*realtimeServiceValue[^"]*">Service: auto<\/span>/);
    expect(markup).toContain('title="Effort: — · Tier: auto"');
  });

  it('still renders a non-default service tier like "flex" alongside the reasoning placeholder when effort is missing', () => {
    const markup = renderPanel(baseRow({ reasoningEffort: undefined, serviceTier: 'flex' }));

    expect(markup).toMatch(/<span class="[^"]*realtimeReasoningValue[^"]*">Reasoning: —<\/span>/);
    expect(markup).toMatch(/<span class="[^"]*realtimeServiceValue[^"]*">Service: flex<\/span>/);
    expect(markup).toContain('title="Effort: — · Tier: flex"');
  });

  it('still shows the labeled service row with a placeholder when the service tier is missing (both rows always render)', () => {
    const markup = renderPanel(baseRow({ reasoningEffort: 'medium', serviceTier: undefined }));

    expect(markup).toMatch(
      /<span class="[^"]*realtimeReasoningValue[^"]*">Reasoning: medium<\/span>/
    );
    expect(markup).toMatch(
      /<span class="[^"]*realtimeServiceValue[^"]*">Service: —<\/span><\/div>/
    );
    expect(markup).toContain('title="Effort: medium · Tier: —"');
  });

  it('keeps source first, moves time to the second column, and right-aligns numeric columns', () => {
    const markup = renderPanel(baseRow());

    // 来源/账号是首列扫描锚点，时间作为辅助上下文放在较窄的第 2 列。
    const timeHeaderIdx = markup.indexOf('<th>Time</th>');
    const sourceHeaderIdx = markup.indexOf('<th>Source / API Key</th>');
    expect(sourceHeaderIdx).toBeGreaterThanOrEqual(0);
    expect(timeHeaderIdx).toBeGreaterThan(sourceHeaderIdx);
    // 数据行保持同序：来源容器在时间容器之前。
    const timeCellIdx = markup.indexOf(styles.realtimeTimeCell);
    const sourceCellIdx = markup.indexOf(styles.logTypeCell);
    expect(sourceCellIdx).toBeGreaterThanOrEqual(0);
    expect(timeCellIdx).toBeGreaterThan(sourceCellIdx);
    // 列总数不变(仍是 13 列)。
    expect(markup.match(/<col\b/g)).toHaveLength(13);
    // 成功率/调用/TPS/缓存命中率/花费 5 个数字列统一右对齐：单行渲染下表头 + 数据格
    // 各贡献一次，共 10 次命中。
    expect(markup.match(new RegExp(styles.realtimeNumericColumn, 'g'))?.length).toBe(10);
  });

  it('switches realtime source labels between masked and full display', () => {
    const row = baseRow({
      source: 'very-long-user@example.com',
      sourceMasked: 'ver***@example.com',
      account: 'very-long-user@example.com',
      accountMasked: 'ver***@example.com',
      authLabel: '',
      channel: 'openai',
      channelHost: '-',
      provider: 'openai',
    });
    const maskedMarkup = renderPanel(row);
    const fullMarkup = renderPanel(row, { accountDisplayMode: 'full' });

    expect(maskedMarkup).toContain('>ver***@example.com</span>');
    expect(maskedMarkup).not.toContain('very-long-user@example.com');
    expect(fullMarkup).toContain('>very-long-user@example.com</span>');
    expect(fullMarkup).toContain('title="very-long-user@example.com · Provider: openai');
  });

  it('switches the primary source text instead of adding an account metadata line', () => {
    const row = baseRow({
      source: 'visible-user@example.com',
      sourceMasked: 'vis***@example.com',
      account: 'visible-user@example.com',
      accountMasked: 'vis***@example.com',
      authLabel: '',
      channel: 'openai',
      channelHost: '-',
      provider: 'openai',
    });
    const maskedMarkup = renderPanel(row);
    const fullMarkup = renderPanel(row, { accountDisplayMode: 'full' });

    expect(maskedMarkup).toContain('>vis***@example.com</span>');
    expect(maskedMarkup).not.toContain('<small>Account: vis***@example.com</small>');
    expect(fullMarkup).toContain('>visible-user@example.com</span>');
    expect(fullMarkup).not.toContain('<small>Account: visible-user@example.com</small>');
  });

  it('renders a ttft placeholder when ttft is missing', () => {
    const markup = renderPanel(baseRow({ ttftMs: null }));

    expect(markup).toContain('>TPS</th>');
    expect(markup).toMatch(/First response[\s\S]*?Elapsed/);
    expect(markup).not.toContain('500 ms');
    expect(markup).toContain('1.5 s');
    expect(markup).toMatch(
      /--<\/span><span class="[^"]+">｜<\/span><span class="[^"]*realtimeMetricText[^"]*realtimeMetricRight[^"]*">1\.5 s<\/span>/
    );
  });

  it('keeps latency warning and error tone classes on plain text metrics', () => {
    const warningMarkup = renderPanel(baseRow({ latencyMs: 20_000, ttftMs: 1_000 }));
    const errorMarkup = renderPanel(baseRow({ latencyMs: 35_000, ttftMs: 1_000 }));

    expect(warningMarkup).toMatch(/class="[^"]*realtimeMetricText[^"]*warnText[^"]*"/);
    expect(errorMarkup).toMatch(/class="[^"]*realtimeMetricText[^"]*badText[^"]*"/);
  });

  it('colors normal millisecond and second metrics green for both ttft and elapsed time', () => {
    const markup = renderPanel(baseRow({ latencyMs: 470, ttftMs: 120 }));

    expect(markup).toMatch(
      /class="[^"]*realtimeMetricText[^"]*realtimeMetricLeft[^"]*goodText[^"]*">120 ms/
    );
    expect(markup).toMatch(
      /class="[^"]*realtimeMetricText[^"]*realtimeMetricRight[^"]*goodText[^"]*">470 ms/
    );
  });

  it('omits the semantically empty legacy "C" token once cache read/creation are broken out', () => {
    const markup = renderPanel(
      baseRow({
        cachedTokens: 4,
        cacheReadTokens: 4,
        cacheCreationTokens: 1,
      })
    );

    expect(markup).not.toContain('C 4');
    expect(markup).not.toContain('Cached 4');
    expect(markup).toContain('Read 4');
    expect(markup).toContain('Create 1');
  });

  it('shows the loaded vs total summary with a load-more action when more pages exist', () => {
    const markup = renderPanel(baseRow(), {
      eventsHasMore: true,
      eventsLoadedCount: 500,
      eventsTotalCount: 8000,
    });

    expect(markup).toContain('Loaded 500 of 8000 events');
    expect(markup).toContain('Load more');
    expect(markup).not.toContain('Loaded 8000 of 8000');
  });

  it('shows the all-loaded summary without a load-more action once fully loaded', () => {
    const markup = renderPanel(baseRow(), {
      eventsHasMore: false,
      eventsLoadedCount: 8000,
      eventsTotalCount: 8000,
    });

    expect(markup).toContain('All 8000 events loaded');
    expect(markup).not.toContain('Load more');
  });

  it('shows the retention limit without a load-more action at the memory cap', () => {
    const markup = renderPanel(baseRow(), {
      eventsHasMore: false,
      eventsRetentionLimited: true,
      eventsLoadedCount: 2000,
      eventsTotalCount: 8000,
    });

    expect(markup).toContain('Kept the newest 2000 of 8000 events');
    expect(markup).not.toContain('Load more');
  });

  it('falls back to the loaded count when the backend omits a larger total', () => {
    const markup = renderPanel(baseRow(), {
      eventsHasMore: true,
      eventsLoadedCount: 500,
      eventsTotalCount: 500,
    });

    expect(markup).toContain('Loaded 500 of 500 events');
    expect(markup).toContain('Load more');
  });

  it('renders the cache hit rate column with header tooltips right after the usage column', () => {
    const markup = renderPanel(
      baseRow({
        inputTokens: 10,
        cachedTokens: 5,
        cacheReadTokens: 3,
        cacheCreationTokens: 2,
      })
    );

    // 新口径（非 Anthropic model）：分子取 cacheReadTokens 优先；
    // 分母 = max(inputTokens, cacheReadTokens) + cacheCreationTokens = max(10, 3) + 2 = 12；
    // 3 / 12 = 25.0%
    expect(markup).toContain('Cache Hit');
    expect(markup).toContain('25.0%');
    // 表头信息浮层改用 TableHeaderInfo 即时浮层(见 RealtimeModelCell 同款 portal 手法)，
    // 不再依赖浏览器原生 title=(约 0.5-1s 不可控延迟、触屏点击不触发)；信息图标的可访问名
    // 落在可聚焦 trigger 的 aria-label 上。
    expect(markup).not.toContain(
      'title="Rolling success rate for this account + provider + model + channel combination, not the result of this single request."'
    );
    expect(markup).toContain(
      'aria-label="Rolling success rate for this account + provider + model + channel combination, not the result of this single request."'
    );
    expect(markup).toContain(
      'aria-label="I = input tokens, O = output tokens, R = reasoning tokens; also shows cache read/write tokens when present."'
    );
    expect(markup).toContain(
      'aria-label="(cachedTokens + cacheReadTokens) / (max(inputTokens, cachedTokens) + cacheReadTokens + cacheCreationTokens) for this single request. Shows “--” when there is no input-side token data."'
    );
    // 推理/服务合并为单列后只有一个合并表头挂信息图标，浮层说明两行都恒显、都带标签
    // (Reasoning: xxx / Service: xxx)；不再有独立的 Service tier 表头浮层。
    expect(markup).toContain(
      'aria-label="Line 1, &quot;Reasoning: xxx&quot;, is the reasoning effort; line 2, &quot;Service: xxx&quot;, is the requested service tier.'
    );
    expect(markup).not.toContain(
      'aria-label="Service tier requested by the client for this call."'
    );
    // 信息图标的即时浮层 trigger 存在(可聚焦、承担 aria-describedby)：Reasoning/Tier(合并) /
    // Success / First response / Usage / Cache Hit 共 5 个。
    expect(markup.match(new RegExp(styles.tableHeaderInfoTrigger, 'g'))?.length).toBe(5);
    // 列顺序：本次用量(Usage) -> 缓存命中率(Cache Hit) -> 花费(Cost)。
    const usageIdx = markup.indexOf('Usage');
    const cacheHitHeaderIdx = markup.indexOf('Cache Hit');
    const costIdx = markup.indexOf('>Cost<');
    expect(usageIdx).toBeGreaterThanOrEqual(0);
    expect(cacheHitHeaderIdx).toBeGreaterThan(usageIdx);
    expect(costIdx).toBeGreaterThan(cacheHitHeaderIdx);
  });

  it('renders both filter chips side by side in the masthead actions toolbar', () => {
    const markup = renderActions();

    // "仅显示失败" 与 "仅显示低命中率" chip 在同一行工具条内并排渲染。
    const failedIdx = markup.indexOf('Failed only');
    const lowCacheIdx = markup.indexOf('Low Cache Hit');
    expect(failedIdx).toBeGreaterThanOrEqual(0);
    expect(lowCacheIdx).toBeGreaterThan(failedIdx);
  });

  it('offers a single export menu and disables it without loaded rows', () => {
    const markup = renderActions();
    expect(markup).toMatch(/<button[^>]+aria-haspopup="menu"[^>]+aria-label="Export"/);
    expect(markup).not.toContain('Export CSV');
    expect(markup).not.toContain('Export JSON');
    expect(markup).not.toContain('disabled=""');
    expect(renderActions({ exportRows: [] })).toMatch(/<button[^>]+aria-label="Export"[^>]+disabled/);
  });

  it('keeps import beside export only for the unmasked compact toolbar', () => {
    vi.stubGlobal('window', { location: { search: '' } });
    try {
      const markup = renderActions({ accountDisplayMode: 'full' });
      expect(markup).toContain('Import titles');
      expect(markup.indexOf('Import titles')).toBeLessThan(markup.indexOf('aria-label="Export"'));
      expect(renderActions()).not.toContain('Import titles');
      vi.stubGlobal('window', { location: { search: '?density_preview=classic' } });
      expect(renderActions({ accountDisplayMode: 'full' })).not.toContain('Import titles');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('filters displayed rows to low cache hit rate when the chip is active', () => {
    const highHitRow = baseRow({
      id: 'high',
      inputTokens: 10,
      cachedTokens: 10,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
    });

    const activeMarkup = renderPanel(highHitRow, { lowCacheHitRateOnly: true });
    const inactiveMarkup = renderPanel(highHitRow, { lowCacheHitRateOnly: false });

    // 100% 命中率的行在开启低命中率过滤后应被隐藏（fallback 到空态），关闭时正常展示。
    expect(inactiveMarkup).toContain('100.0%');
    expect(activeMarkup).not.toContain('100.0%');
    expect(activeMarkup).toContain('empty');
  });

  it('shows the current threshold on the chip label and lets a lower threshold pass through more rows', () => {
    const markup = renderActions();
    // chip 文案带当前阈值(如 "Low Cache Hit <30%")，用户无需猜测筛选口径。
    expect(markup).toContain('Low Cache Hit &lt;30%');
  });

  it('filters displayed rows using the configured threshold, not a hardcoded 30%', () => {
    // 命中率 40%：在默认阈值(<30%)下不算低命中率，但把阈值配置成 <50% 后应被筛出。
    const midHitRow = baseRow({
      id: 'mid',
      inputTokens: 10,
      cachedTokens: 4,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
    });

    const defaultThresholdMarkup = renderPanel(midHitRow, {
      lowCacheHitRateOnly: true,
      lowCacheHitRateThreshold: 0.3,
    });
    const widerThresholdMarkup = renderPanel(midHitRow, {
      lowCacheHitRateOnly: true,
      lowCacheHitRateThreshold: 0.5,
    });

    expect(defaultThresholdMarkup).toContain('empty');
    expect(widerThresholdMarkup).not.toContain('empty');
    expect(widerThresholdMarkup).toContain('40.0%');
  });

  it('shows "--" for cache hit rate when there is no input-side token data', () => {
    const markup = renderPanel(
      baseRow({
        inputTokens: 0,
        cachedTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
      })
    );

    expect(markup).toContain('--');
  });

  it('colors the cache hit rate cell using the low/mid/high thresholds independent of success rate', () => {
    const goodMarkup = renderPanel(
      baseRow({ inputTokens: 10, cachedTokens: 10, cacheReadTokens: 0, cacheCreationTokens: 0 })
    );
    const warnMarkup = renderPanel(
      baseRow({ inputTokens: 10, cachedTokens: 4, cacheReadTokens: 0, cacheCreationTokens: 0 })
    );
    const badMarkup = renderPanel(
      baseRow({ inputTokens: 10, cachedTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0 })
    );

    expect(goodMarkup).toMatch(/class="[^"]*goodText[^"]*">100\.0%/);
    expect(warnMarkup).toMatch(/class="[^"]*warnText[^"]*">40\.0%/);
    expect(badMarkup).toMatch(/class="[^"]*badText[^"]*">10\.0%/);
  });
});
