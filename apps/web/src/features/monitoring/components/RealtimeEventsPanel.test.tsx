import { renderToStaticMarkup } from 'react-dom/server';
import type { TFunction } from 'i18next';
import { describe, expect, it, vi } from 'vitest';
import type { AccountDisplayMode } from '@/features/monitoring/accountOverviewState';
import type { MonitoringEventRow } from '@/features/monitoring/hooks/useMonitoringData';
import { formatInUtc8 } from '@/utils/datetime';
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
    'common.yes': 'Yes (i18n)',
    'common.no': 'No (i18n)',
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
    'monitoring.column_success_rate': 'Success',
    'monitoring.column_success_rate_short': 'Success Rate',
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
    'monitoring.header_should_retry': 'Should retry',
    'monitoring.filter_account': 'Account',
    'monitoring.filter_status_failed': 'Failed only',
    'monitoring.filter_provider': 'Provider',
    'monitoring.client_ip': 'Client IP',
    'monitoring.x_forwarded_for_unverified': 'Forwarded chain (unverified)',
    'monitoring.user_agent': 'User-Agent',
    'monitoring.request_metadata': 'Request metadata',
    'monitoring.cached_tokens': 'Cached Tokens',
    'monitoring.cache_read_tokens': 'Cache Read Tokens',
    'monitoring.cache_creation_tokens': 'Cache Creation Tokens',
    'monitoring.realtime_usage_total_label': 'Total',
    'monitoring.realtime_usage_input_label': 'Input',
    'monitoring.realtime_usage_output_label': 'Output',
    'monitoring.realtime_usage_reasoning_label': 'Reasoning',
    'monitoring.realtime_usage_cached_label': 'Cached',
    'monitoring.realtime_usage_cache_read_label': 'Cache Read',
    'monitoring.realtime_usage_cache_creation_label': 'Cache Creation',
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
    'monitoring.recent_status_short': 'Recent Status',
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
    'monitoring.provider_usage_xai_exhausted': 'xAI included free usage exhausted',
    'monitoring.provider_usage_remaining': 'Remaining',
    'monitoring.provider_usage_overage': 'Overage',
    'monitoring.provider_usage_rolling_24h': 'Rolling 24-hour window',
    'monitoring.provider_usage_estimated_recovery': 'Estimated recovery',
    'monitoring.provider_rate_limit': 'API rate limit',
    'monitoring.provider_rate_limit_requests': 'Requests',
    'monitoring.provider_rate_limit_tokens': 'Tokens',
    'monitoring.provider_data_policy': 'Data policy',
    'monitoring.provider_zero_retention': 'Zero retention',
    'monitoring.service_tier_short': 'Tier',
    'monitoring.request_service_tier_short': 'Requested tier',
    'monitoring.response_service_tier_short': 'Reported tier',
    'monitoring.this_call_cost': 'Cost',
    'monitoring.this_call_usage': 'Usage',
    'monitoring.ttft_short': 'TTFT',
    'performance.traceTitle': 'Request trace and streaming',
    'usage_stats.export_csv': 'Export CSV',
    'usage_stats.export_json': 'Export JSON',
    'monitoring.model_mismatch': 'Model mismatch',
    'monitoring.requested_model': 'Requested model',
    'monitoring.resolved_model': 'Routed model',
    'monitoring.response_model': 'Response model',
    'monitoring.session_id': 'Session ID (i18n)',
    'monitoring.parent_session_id': 'Parent session ID (i18n)',
    'monitoring.generate': 'Generate (i18n)',
    'monitoring.stream': 'Stream (i18n)',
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
  tokensPerSecond: 13.3,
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
        requestServiceTier: 'priority',
        responseServiceTier: 'default',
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
    expect(markup).toContain(styles.realtimeNumericColumn);
    expect(markup).toContain(styles.realtimeLatencyColumn);
    expect(markup).toContain(styles.realtimeTimeColumn);
    expect(markup.match(new RegExp(styles.realtimeNumericColumn, 'g'))).toHaveLength(10);
    expect(markup).not.toContain(styles.realtimeSettingsColumn);
    expect(markup).toContain('>Recent Status</th>');
    expect(markup).toContain('Success Rate');
    expect(markup).toContain(styles.tableHeaderWithInfo);
    expect(markup).toContain('Source / API Key');
    expect(markup).not.toContain('<small>Executor: codex</small>');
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
    expect(markup).toContain('Elapsed');
    expect(markup).toContain('>TTFT</th>');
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

  it('renders a "view raw request" trigger in the source cell when the row carries a request_id', () => {
    const markup = renderPanel(baseRow({ requestId: 'req-trace-42' }));

    expect(markup).toContain('View raw request');
    expect(markup).toContain(styles.realtimeRequestLogTrigger);
    expect(markup).toContain(
      'title="Fetch the raw request/response body for request_id req-trace-42."'
    );
    // 有 request_id 时不应显示「不可溯源」占位。
    expect(markup).not.toContain('Not traceable');
    // 触发按钮嵌在 source 单元格里，使用原有来源列（全表共 14 列）。
    expect(markup.match(/<col\b/g)).toHaveLength(14);
  });

  it('marks the row as not traceable (not blank) when the request_id is missing', () => {
    const markup = renderPanel(baseRow({ requestId: undefined }));

    expect(markup).toContain('Not traceable');
    expect(markup).toContain(styles.realtimeRequestLogUntraceable);
    expect(markup).not.toContain('View raw request');
    expect(markup.match(/<col\b/g)).toHaveLength(14);
  });

  it('renders safe defaults when optional usage fields are missing', () => {
    const markup = renderPanel(baseRow({ reasoningTokens: 0 }));

    expect(markup).toContain('<colgroup>');
    expect(markup.match(/<col\b/g)).toHaveLength(14);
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
    expect(markup).toMatch(/>TTFT<\/th><th[^>]+>Elapsed<\/th>/);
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

  it('keeps realtime request estimated cost at three decimal places', () => {
    const markup = renderPanel(baseRow({ totalCost: 0.1264 }), { hasPrices: true });

    expect(markup).toContain('$0.126');
  });

  it('renders API key alias inside the source cell without adding another column', () => {
    const markup = renderPanel(
      baseRow({
        apiKeyHash: '1234567890abcdef',
        apiKeyLabel: 'Team A',
        apiKeyMasked: 'sk-...cdef',
        executorType: 'codex',
      })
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

    expect(maskedMarkup).toContain('>生产主账号</span>');
    expect(maskedMarkup).toContain('>op***@example.com</span>');
    expect(maskedMarkup).toContain('API Key: Team A');
    expect(fullMarkup).toContain('>operator.long@example.com</span>');
    expect(fullMarkup).toContain(styles.realtimeSourcePrimary);
    expect(fullMarkup).toContain(styles.realtimeSourceCell);
    expect(fullMarkup).toContain(styles.realtimeAccountEmail);
    expect(fullMarkup).toContain(styles.realtimeApiKeyLine);

    const noteIndex = fullMarkup.indexOf('生产主账号');
    const emailIndex = fullMarkup.indexOf('operator.long@example.com');
    const apiKeyIndex = fullMarkup.indexOf('API Key: Team A');
    const traceIndex = fullMarkup.indexOf('Request trace and streaming');
    const rawRequestIndex = fullMarkup.indexOf('View raw request');
    expect(noteIndex).toBeGreaterThan(-1);
    expect(noteIndex).toBeLessThan(emailIndex);
    expect(emailIndex).toBeLessThan(apiKeyIndex);
    expect(apiKeyIndex).toBeLessThan(traceIndex);
    expect(traceIndex).toBeLessThan(rawRequestIndex);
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
    const timeHeaderIdx = markup.indexOf('>Time</th>');
    const sourceHeaderIdx = markup.indexOf('<th>Source / API Key</th>');
    expect(sourceHeaderIdx).toBeGreaterThanOrEqual(0);
    expect(timeHeaderIdx).toBeGreaterThan(sourceHeaderIdx);
    // 数据行保持同序：来源容器在时间容器之前。
    const timeCellIdx = markup.indexOf(styles.realtimeTimeCell);
    const sourceCellIdx = markup.indexOf(styles.logTypeCell);
    expect(sourceCellIdx).toBeGreaterThanOrEqual(0);
    expect(timeCellIdx).toBeGreaterThan(sourceCellIdx);
    expect(markup.match(/<col\b/g)).toHaveLength(14);
    // 成功率/调用/TPS/缓存命中率/花费 5 个数字列统一右对齐：单行渲染下表头 + 数据格
    // 各贡献一次，共 10 次命中。
    expect(markup.match(new RegExp(styles.realtimeNumericColumn, 'g'))?.length).toBe(10);
  });

  it('renders the requested model first and the upstream resolved model second', () => {
    const markup = renderPanel(
      baseRow({
        model: 'deepseek-v4-flash',
        requestedModel: 'deepseek-v4-flash(max)',
        resolvedModel: 'resolved-deepseek-v4-flash',
      })
    );

    expect(markup).toContain(
      'aria-label="Requested model: deepseek-v4-flash(max)\nRouted model: resolved-deepseek-v4-flash"'
    );
    expect(markup.indexOf('>deepseek-v4-flash(max)</span>')).toBeLessThan(
      markup.indexOf('>→ resolved-deepseek-v4-flash</small>')
    );
    expect(markup).not.toContain('>deepseek-v4-flash</span>');
  });

  it('does not duplicate an unchanged requested and resolved model', () => {
    const model = 'deepseek-chat(region-us)';
    const markup = renderPanel(
      baseRow({
        model,
        requestedModel: model,
        resolvedModel: model,
      })
    );

    expect(markup).toContain(`aria-label="Requested model: ${model}"`);
    expect(markup).toContain(`>${model}</span>`);
    expect(markup).not.toContain('realtimeModelRoutedText');
  });

  describe('model column presentation states (Section 31 & Case A-D)', () => {
    it('State 1 / Case A: requested == resolved == response', () => {
      const markup = renderPanel(
        baseRow({
          model: 'gpt-4o',
          requestedModel: 'gpt-4o',
          resolvedModel: 'gpt-4o',
          responseModel: 'gpt-4o',
        })
      );
      expect(markup).toContain('aria-label="Requested model: gpt-4o"');
      expect(markup).toContain('>gpt-4o</span>');
      expect(markup).not.toContain('realtimeModelRoutedText');
      expect(markup).not.toContain('realtimeModelResponseLine');
      expect(markup).not.toContain('realtimeModelMismatchBadge');
      expect(markup).not.toContain('Model mismatch');
    });

    it('State 2: requested and resolved model differ, responseModel empty', () => {
      const markup = renderPanel(
        baseRow({
          model: 'gpt-4o',
          requestedModel: 'gpt-4o',
          resolvedModel: 'gpt-4o-2024-08-06',
        })
      );
      expect(markup).toContain(
        'aria-label="Requested model: gpt-4o\nRouted model: gpt-4o-2024-08-06"'
      );
      expect(markup).toContain('>gpt-4o</span>');
      expect(markup).toContain('>→ gpt-4o-2024-08-06</small>');
      expect(markup).not.toContain('realtimeModelResponseLine');
      expect(markup).not.toContain('realtimeModelMismatchBadge');
    });

    it('State 3 / Case C: all three models differ (requested != resolved != response)', () => {
      const markup = renderPanel(
        baseRow({
          model: 'gpt-4o',
          requestedModel: 'gpt-4o',
          resolvedModel: 'gpt-4o-2024-08-06',
          responseModel: 'gpt-4o-mini',
        })
      );
      expect(markup).toContain(
        'aria-label="Requested model: gpt-4o\nRouted model: gpt-4o-2024-08-06\nResponse model: gpt-4o-mini\nModel mismatch"'
      );
      expect(markup).toContain('>gpt-4o</span>');
      expect(markup).toContain('>→ gpt-4o-2024-08-06</small>');
      expect(markup).toContain('>↳ gpt-4o-mini</small>');
      expect(markup).toContain('realtimeModelMismatchBadge');
      expect(markup).toContain('Model mismatch');
    });

    it('State 4: requested == resolved, but responseModel differs (mismatch without routed line)', () => {
      const markup = renderPanel(
        baseRow({
          model: 'claude-3-5-sonnet',
          requestedModel: 'claude-3-5-sonnet',
          resolvedModel: 'claude-3-5-sonnet',
          responseModel: 'claude-3-haiku',
        })
      );
      expect(markup).toContain(
        'aria-label="Requested model: claude-3-5-sonnet\nResponse model: claude-3-haiku\nModel mismatch"'
      );
      expect(markup).toContain('>claude-3-5-sonnet</span>');
      expect(markup).not.toContain('realtimeModelRoutedText');
      expect(markup).toContain('>↳ claude-3-haiku</small>');
      expect(markup).toContain('realtimeModelMismatchBadge');
    });

    it('State 5 / Case B: requested != resolved, but responseModel matches resolved (no mismatch)', () => {
      const markup = renderPanel(
        baseRow({
          model: 'gpt-4o',
          requestedModel: 'gpt-4o',
          resolvedModel: 'gpt-4o-2024-08-06',
          responseModel: 'gpt-4o-2024-08-06',
        })
      );
      expect(markup).toContain(
        'aria-label="Requested model: gpt-4o\nRouted model: gpt-4o-2024-08-06"'
      );
      expect(markup).toContain('>gpt-4o</span>');
      expect(markup).toContain('>→ gpt-4o-2024-08-06</small>');
      expect(markup).not.toContain('realtimeModelResponseLine');
      expect(markup).not.toContain('realtimeModelMismatchBadge');
      expect(markup).not.toContain('Model mismatch');
    });

    it('State 6: requested == responseModel != resolved (resolved diverted, response reverted)', () => {
      const markup = renderPanel(
        baseRow({
          model: 'gpt-4o',
          requestedModel: 'gpt-4o',
          resolvedModel: 'gpt-4o-azure',
          responseModel: 'gpt-4o',
        })
      );
      expect(markup).toContain(
        'aria-label="Requested model: gpt-4o\nRouted model: gpt-4o-azure\nResponse model: gpt-4o\nModel mismatch"'
      );
      expect(markup).toContain('>gpt-4o</span>');
      expect(markup).toContain('>→ gpt-4o-azure</small>');
      expect(markup).toContain('>↳ gpt-4o</small>');
      expect(markup).toContain('realtimeModelMismatchBadge');
    });

    it('State 7: failed request orthogonal styling with model mismatch badge', () => {
      const markup = renderPanel(
        baseRow({
          model: 'deepseek-chat',
          requestedModel: 'deepseek-chat',
          resolvedModel: 'deepseek-v3',
          responseModel: 'deepseek-v2.5',
          failed: true,
        })
      );
      expect(markup).toContain('logRowFailed');
      expect(markup).toContain('realtimeModelMismatchBadge');
      expect(markup).toContain('>↳ deepseek-v2.5</small>');
      expect(markup).toContain(
        'aria-label="Requested model: deepseek-chat\nRouted model: deepseek-v3\nResponse model: deepseek-v2.5\nModel mismatch"'
      );
    });

    it('State 8: legacy payload with missing responseModel degrades cleanly', () => {
      const markup = renderPanel(
        baseRow({
          model: 'gpt-3.5-turbo',
          requestedModel: 'gpt-3.5-turbo',
          resolvedModel: 'gpt-3.5-turbo-0125',
          responseModel: undefined,
        })
      );
      expect(markup).toContain(
        'aria-label="Requested model: gpt-3.5-turbo\nRouted model: gpt-3.5-turbo-0125"'
      );
      expect(markup).toContain('>gpt-3.5-turbo</span>');
      expect(markup).toContain('>→ gpt-3.5-turbo-0125</small>');
      expect(markup).not.toContain('realtimeModelResponseLine');
      expect(markup).not.toContain('realtimeModelMismatchBadge');
    });

    it('Case D: resolved is empty and response is present (diagnostic response in tooltip, no mismatch)', () => {
      const markup = renderPanel(
        baseRow({
          model: 'gpt-5.6-sol',
          requestedModel: 'gpt-5.6-sol',
          resolvedModel: '',
          responseModel: 'gpt-5.6-sol',
        })
      );
      expect(markup).toContain(
        'aria-label="Requested model: gpt-5.6-sol\nResponse model: gpt-5.6-sol"'
      );
      expect(markup).toContain('>gpt-5.6-sol</span>');
      expect(markup).not.toContain('realtimeModelRoutedText');
      expect(markup).not.toContain('realtimeModelResponseLine');
      expect(markup).not.toContain('realtimeModelMismatchBadge');
      expect(markup).not.toContain('Model mismatch');
    });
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
    expect(maskedMarkup).toContain(
      'title="ver***@example.com · Provider: openai · very-long-user@example.com'
    );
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

  it('exposes request metadata through a keyboard-expandable disclosure only in full mode', () => {
    const row = baseRow({
      clientIp: '192.0.2.10',
      xForwardedFor: '203.0.113.5, 198.51.100.8',
      userAgent: 'test-client/1.0',
    });
    const maskedMarkup = renderPanel(row);
    const fullMarkup = renderPanel(row, { accountDisplayMode: 'full' });

    for (const value of ['192.0.2.10', '203.0.113.5', 'test-client/1.0']) {
      expect(maskedMarkup).not.toContain(value);
      expect(fullMarkup).toContain(value);
    }
    expect(maskedMarkup).not.toContain('Request metadata');
    expect(fullMarkup).toContain(`<details class="${styles.realtimeRequestMetadata}">`);
    expect(fullMarkup).toContain('<summary>Request metadata</summary>');
    expect(fullMarkup).toContain('Client IP: 192.0.2.10');
    expect(fullMarkup).toContain('Forwarded chain (unverified): 203.0.113.5, 198.51.100.8');
    expect(fullMarkup).toContain('User-Agent: test-client/1.0');
  });

  it('formats request metadata fields using i18n translation functions in full mode', () => {
    const row = baseRow({
      clientIp: '192.0.2.10',
      sessionId: 'sess-98765',
      parentSessionId: 'parent-sess-43210',
      generate: true,
      stream: false,
    });
    const maskedMarkup = renderPanel(row);
    const fullMarkup = renderPanel(row, { accountDisplayMode: 'full' });

    expect(maskedMarkup).not.toContain('sess-98765');
    expect(maskedMarkup).not.toContain('parent-sess-43210');

    expect(fullMarkup).toContain('Session ID (i18n): sess-98765');
    expect(fullMarkup).toContain('Parent session ID (i18n): parent-sess-43210');
    expect(fullMarkup).toContain('Generate (i18n): Yes (i18n)');
    expect(fullMarkup).toContain('Stream (i18n): No (i18n)');
  });

  it('renders a ttft placeholder when ttft is missing', () => {
    const markup = renderPanel(baseRow({ ttftMs: null }));

    expect(markup).toContain('>TPS</th>');
    expect(markup).toContain('Elapsed');
    expect(markup).not.toContain('500 ms');
    expect(markup).toContain('1.5 s');
    expect(markup).toContain('>TTFT</th>');
    expect(markup).toContain('>--</span>');
    expect(markup).toContain('>Elapsed</th>');
    expect(markup).toContain('>1.5 s</span>');
  });

  it.each([
    ['missing', null, '--'],
    ['zero', 0, '0 ms'],
    ['measured', 500, '500 ms'],
  ])('renders %s TTFT in its own column beside elapsed', (_case, ttftMs, value) => {
    const markup = renderPanel(baseRow({ ttftMs }));
    const headers = Array.from(markup.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g), ([, header]) => header);
    const row = markup.match(/<tbody><tr[^>]*>([\s\S]*?)<\/tr>/)?.[1] ?? '';
    const cells = Array.from(row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g), ([, cell]) => cell);

    expect(headers).toHaveLength(14);
    expect(cells).toHaveLength(headers.length);
    expect(headers.slice(9, 11)).toEqual(['TTFT', 'Elapsed']);
    expect(cells[9]).toMatch(new RegExp(`>${value}</span>$`));
    expect(cells[10]).toContain('>1.5 s</span>');
  });

  it('keeps latency warning and error tone classes on plain text metrics', () => {
    const warningMarkup = renderPanel(baseRow({ latencyMs: 20_000, ttftMs: 1_000 }));
    const errorMarkup = renderPanel(baseRow({ latencyMs: 35_000, ttftMs: 1_000 }));

    expect(warningMarkup).toMatch(/class="[^"]*realtimeMetricText[^"]*warnText[^"]*"/);
    expect(errorMarkup).toMatch(/class="[^"]*realtimeMetricText[^"]*badText[^"]*"/);
  });

  it('colors normal millisecond and second metrics green for both ttft and elapsed time', () => {
    const markup = renderPanel(baseRow({ latencyMs: 470, ttftMs: 120 }));

    expect(markup).toMatch(/class="[^"]*realtimeMetricText[^"]*goodText[^"]*">120 ms/);
    expect(markup).toMatch(/class="[^"]*realtimeMetricText[^"]*goodText[^"]*">470 ms/);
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
    // Success / Usage / Cache Hit 共 4 个。
    expect(markup.match(new RegExp(styles.tableHeaderInfoTrigger, 'g'))?.length).toBe(4);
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

  it('renders enabled CSV/JSON export buttons in the actions toolbar when rows are loaded', () => {
    const markup = renderActions();

    expect(markup).toContain('Export CSV');
    expect(markup).toContain('Export JSON');
    // 有数据时导出按钮不应被禁用。
    expect(markup).not.toContain('disabled=""');
  });

  it('disables the export buttons when there are no loaded event rows', () => {
    const markup = renderActions({ exportRows: [] });

    expect(markup).toContain('Export CSV');
    expect(markup).toContain('Export JSON');
    expect(markup).toContain('disabled=""');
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
    expect(activeMarkup).toContain('<td colSpan="14"><span>empty</span></td>');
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
