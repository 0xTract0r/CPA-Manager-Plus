import { TitleEditor, TitleImport, TitleLine } from './ConversationTitle';
import type { TitleUpdate } from '@/services/api/usageService';
import { RequestTracePanel } from '@/features/performance/RequestTracePanel';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import type { TFunction } from 'i18next';
import { Button } from '@/components/ui/Button';
import { DropdownMenu } from '@/components/ui/DropdownMenu';
import { AccountEmailReveal } from '@/components/ui/AccountIdentity';
import {
  IconArrowUpFromLine,
  IconChartLine,
  IconChevronDown,
  IconCopy,
  IconDownload,
  IconEye,
  IconEyeOff,
  IconFileText,
  IconFilter,
  IconInfo,
} from '@/components/ui/icons';
import {
  PaginationControls,
  RecentPattern,
} from '@/features/monitoring/components/MonitoringShared';
import { MonitoringPanel } from '@/features/monitoring/components/MonitoringPanel';
import { RequestLogViewer } from '@/features/monitoring/components/RequestLogViewer';
import { hasOverflowingContent } from '@/features/monitoring/components/contentTooltip';
import { formatPercent } from '@/features/monitoring/components/accountOverviewPresentation';
import { computeCacheHitRate, computeCacheTokenBreakdown } from '@/features/monitoring/model/monitoringCenterPageModel';
import { buildRealtimeSourceDisplay } from '@/features/monitoring/realtimeSourceDisplay';
import type { MonitoringEventRow } from '@/features/monitoring/hooks/useMonitoringData';
import type { AccountDisplayMode } from '@/features/monitoring/accountOverviewState';
import {
  isValidLowCacheHitRateThreshold,
  REALTIME_LOW_CACHE_HIT_RATE_THRESHOLD_PRESETS,
} from '@/features/monitoring/monitoringCenterUiState';
import { useNotificationStore } from '@/stores';
import { copyToClipboard } from '@/utils/clipboard';
import { CONTENT_REVEAL_OPEN_EVENT } from '@/utils/contentReveal';
import { downloadBlob } from '@/utils/download';
import { maskSensitiveText, truncateText } from '@/utils/format';
import { formatInUtc8 } from '@/utils/datetime';
import { maskAccountEmail, readEmailLike } from '@/utils/accountIdentity';
import { formatCompactNumber, formatUsd } from '@/utils/usage';
import {
  buildEventExportCsv,
  buildEventExportFilename,
  buildEventExportJson,
  EVENT_EXPORT_MIME,
  type EventExportFormat,
} from '@/features/monitoring/model/eventExport';
import styles from '../MonitoringCenterPage.module.scss';

type RealtimeLogRow = MonitoringEventRow & {
  requestCount: number;
  successRate: number;
  streamKey: string;
  recentPattern: boolean[];
};

type PaginationState<T> = {
  currentPage: number;
  totalPages: number;
  pageItems: T[];
  startItem: number;
  endItem: number;
};

type RealtimeEventsPanelProps = {
  maskedKeyLabel?: (hash: string) => string;
  embedded?: boolean;
  onSaveTitles?: (edit: TitleUpdate) => Promise<number>;
  onSelectConversation?: (id: string, title: string) => void;
  rows: RealtimeLogRow[];
  pagination: PaginationState<RealtimeLogRow>;
  pageSize: number;
  scopedFailureCount: number;
  failedOnlyActive: boolean;
  lowCacheHitRateOnly: boolean;
  lowCacheHitRateThreshold: number;
  eventsHasMore: boolean;
  eventsLoadingMore: boolean;
  eventsRetentionLimited: boolean;
  eventsTotalCount: number;
  eventsLoadedCount: number;
  overallLoading: boolean;
  hasPrices: boolean;
  accountDisplayMode: AccountDisplayMode;
  locale: string;
  emptyState: ReactNode;
  t: TFunction;
  onToggleFailedOnly: () => void;
  onToggleLowCacheHitRateOnly: () => void;
  onLowCacheHitRateThresholdChange: (threshold: number) => void;
  onAccountDisplayModeChange: (mode: AccountDisplayMode) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  onLoadMoreEvents: () => void;
};

export type RealtimeEventsPanelActionsProps = {
  rowCount: number;
  scopedFailureCount: number;
  failedOnlyActive: boolean;
  lowCacheHitRateOnly: boolean;
  lowCacheHitRateThreshold: number;
  accountDisplayMode: AccountDisplayMode;
  /** 当前已加载/筛选的事件行（buildRealtimeLogRows 的结果，1:1 对应事件），供客户端 CSV/JSON 导出。 */
  exportRows: MonitoringEventRow[];
  onSaveTitles?: RealtimeEventsPanelProps['onSaveTitles'];
  hasPrices: boolean;
  t: TFunction;
  onToggleFailedOnly: () => void;
  onToggleLowCacheHitRateOnly: () => void;
  onLowCacheHitRateThresholdChange: (threshold: number) => void;
  onAccountDisplayModeChange: (mode: AccountDisplayMode) => void;
};

const REALTIME_PAGE_SIZE_OPTIONS = [10, 50, 100, 150, 300] as const;
const FAILURE_TOOLTIP_VIEWPORT_MARGIN = 12;
const FAILURE_TOOLTIP_OFFSET = 8;
const FAILURE_TOOLTIP_MAX_WIDTH = 420;
const FAILURE_TOOLTIP_MAX_HEIGHT = 240;
const FAILURE_TOOLTIP_CLOSE_DELAY_MS = 120;
export const REALTIME_CONTENT_TOOLTIP_OPEN_DELAY_MS = 500;
const SOURCE_REVEAL_OPEN_DELAY_MS = 150;
const CONTENT_TOOLTIP_CLOSE_DELAY_MS = 220;
// "强度/等级"列缺值时的中性占位：只用一个 em dash 字符，不落成裸的 "-"（在等宽字体/
// 部分渲染环境下容易被读成叉号），也不是任何需要按语言翻译的文案。effort 与 tier
// 皆缺失时，整格只显这一个占位（第 2 行不渲染）。
const REASONING_TIER_PLACEHOLDER = '—';

type FailureTooltipPlacement = 'above' | 'below';

type FailureTooltipPosition = {
  placement: FailureTooltipPlacement;
  style: CSSProperties;
};

const formatOptionalText = (value: string | null | undefined) => {
  const trimmed = String(value || '').trim();
  return trimmed || '-';
};

const formatReadableText = (value: string | null | undefined) => {
  const trimmed = String(value || '').trim();
  return trimmed && trimmed !== '-' ? trimmed : '';
};

// 强度/等级单元格的原生 title 兜底：不管 effort/tier 是否被抑制展示，hover 都能看到
// 完整的两个值（含被隐藏的 auto/default）。故意用固定英文标签而非 i18n 文案——这是
// 面向排障的原始字段名提示，不是面向最终用户的翻译文案。
const buildReasoningTierNativeTitle = (row: MonitoringEventRow) => {
  const effort = formatReadableText(row.reasoningEffort) || REASONING_TIER_PLACEHOLDER;
  const tier = formatReadableText(row.serviceTier) || REASONING_TIER_PLACEHOLDER;
  return `Effort: ${effort} · Tier: ${tier}`;
};

type CodexFastDisplay = { label: string; title: string; blocked: boolean };

const buildCodexFastDisplay = (row: MonitoringEventRow, t: TFunction): CodexFastDisplay | null => {
  const context = row.telemetry?.fast_context;
  if (!context || context.request_kind !== 'serving') return null;
  const clientTier = String(context.client_service_tier || '')
    .trim()
    .toLowerCase();
  const upstreamTier = String(context.upstream_request_service_tier || '')
    .trim()
    .toLowerCase();
  const clientRequestedFast = clientTier === 'fast' || clientTier === 'priority';
  if (
    clientRequestedFast &&
    context.server_fast_enabled === false &&
    (upstreamTier === 'default' || upstreamTier === 'auto')
  ) {
    return {
      label: t('monitoring.codex_fast_blocked'),
      title: t('monitoring.codex_fast_blocked_hint'),
      blocked: true,
    };
  }
  if (upstreamTier === 'ultrafast') {
    return {
      label: t('monitoring.ultrafast_outbound'),
      title: t('monitoring.ultrafast_outbound_hint'),
      blocked: false,
    };
  }
  if (upstreamTier !== 'fast' && upstreamTier !== 'priority') return null;
  const source = ['client', 'account', 'both'].includes(context.tier_source)
    ? context.tier_source
    : 'unknown';
  return {
    label: t('monitoring.codex_fast_requested'),
    title: t('monitoring.codex_fast_outbound_hint', {
      source: t(`monitoring.codex_fast_outbound_${source}`),
    }),
    blocked: false,
  };
};

const shortLabel = (
  t: TFunction,
  shortKey: string,
  fallbackKey: string,
  fallbackDefault?: string
) => {
  const fallback = t(fallbackKey, fallbackDefault ? { defaultValue: fallbackDefault } : undefined);
  const label = t(shortKey, { defaultValue: fallback });
  return label === shortKey ? (fallbackDefault ?? fallback) : label;
};

const formatShortHash = (value: string | null | undefined) => {
  const trimmed = formatReadableText(value);
  return trimmed ? `#${trimmed.slice(0, 8)}` : '';
};

const clampNumber = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

const resolveFailureTooltipPosition = (
  anchor: HTMLElement,
  widthLimit = FAILURE_TOOLTIP_MAX_WIDTH
): FailureTooltipPosition | null => {
  if (typeof window === 'undefined') return null;

  const rect = anchor.getBoundingClientRect();
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const maxWidth = Math.min(
    widthLimit,
    Math.max(220, viewportWidth - FAILURE_TOOLTIP_VIEWPORT_MARGIN * 2)
  );
  const left = clampNumber(
    rect.left,
    FAILURE_TOOLTIP_VIEWPORT_MARGIN,
    Math.max(
      FAILURE_TOOLTIP_VIEWPORT_MARGIN,
      viewportWidth - maxWidth - FAILURE_TOOLTIP_VIEWPORT_MARGIN
    )
  );
  const spaceBelow =
    viewportHeight - rect.bottom - FAILURE_TOOLTIP_VIEWPORT_MARGIN - FAILURE_TOOLTIP_OFFSET;
  const spaceAbove = rect.top - FAILURE_TOOLTIP_VIEWPORT_MARGIN - FAILURE_TOOLTIP_OFFSET;
  const placement: FailureTooltipPlacement =
    spaceBelow >= FAILURE_TOOLTIP_MAX_HEIGHT || spaceBelow >= spaceAbove ? 'below' : 'above';
  const availableHeight = Math.max(0, placement === 'below' ? spaceBelow : spaceAbove);
  const maxHeight = Math.min(FAILURE_TOOLTIP_MAX_HEIGHT, availableHeight);
  const baseStyle: CSSProperties = {
    left,
    maxHeight,
    maxWidth,
  };

  return placement === 'below'
    ? {
        placement,
        style: {
          ...baseStyle,
          top: rect.bottom + FAILURE_TOOLTIP_OFFSET,
        },
      }
    : {
        placement,
        style: {
          ...baseStyle,
          bottom: viewportHeight - rect.top + FAILURE_TOOLTIP_OFFSET,
        },
      };
};

const buildRealtimeApiKeyDisplay = (row: MonitoringEventRow, t: TFunction) => {
  const label = formatReadableText(row.apiKeyLabel);
  const masked = formatReadableText(row.apiKeyMasked);
  const hash = formatReadableText(row.apiKeyHash);
  const shortHash = formatShortHash(hash);
  const display = label || masked || shortHash;

  if (!display) {
    return null;
  }

  // 自动生成的 SHA 标签（sha256:<12 位> 或完整哈希）只作 8 位短标识，前面由调用方补
  // 「API Key: 」标签，不用裸「#」以免被误读成对话 ID；备注、掩码值原样优先显示，
  // 完整哈希保留在浮层详情中。
  const compactDisplay =
    hash &&
    [hash.toLowerCase(), `sha256:${hash.slice(0, 12).toLowerCase()}`].includes(
      display.toLowerCase()
    )
      ? hash.slice(0, 8).toLowerCase()
      : display;

  const titleParts = [
    `${t('monitoring.realtime_api_key_label')}: ${display}`,
    masked && masked !== display ? `${t('monitoring.realtime_api_key_masked')}: ${masked}` : '',
    hash ? `${t('monitoring.realtime_api_key_hash')}: ${hash}` : '',
    formatReadableText(row.executorType)
      ? `${shortLabel(t, 'monitoring.executor_type_short', 'monitoring.executor_type')}: ${formatReadableText(row.executorType)}`
      : '',
  ].filter(Boolean);

  return {
    display,
    compactDisplay,
    title: titleParts.join('\n'),
    titleParts,
  };
};

const formatTokensPerSecond = (
  value: number | null | undefined,
  locale: string,
  compact = false
) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '--';

  const absValue = Math.abs(value);
  const maximumFractionDigits = absValue < 1 ? 2 : absValue < (compact ? 100 : 10) ? 1 : 0;
  try {
    return new Intl.NumberFormat(locale, {
      maximumFractionDigits,
      minimumFractionDigits: 0,
    }).format(value);
  } catch {
    return value.toFixed(maximumFractionDigits);
  }
};

const formatRealtimeCompactDuration = (value: number | null | undefined, locale: string) => {
  if (value === null || value === undefined) return '--';

  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return '--';

  const formatNumber = (numberValue: number, maximumFractionDigits: number) => {
    try {
      return new Intl.NumberFormat(locale, {
        maximumFractionDigits,
        minimumFractionDigits: 0,
      }).format(numberValue);
    } catch {
      return numberValue.toFixed(maximumFractionDigits);
    }
  };

  if (parsed < 1000) return `${formatNumber(Math.round(parsed), 0)} ms`;

  const seconds = parsed / 1000;
  return `${formatNumber(seconds, seconds < 10 ? 2 : 1)} s`;
};

const getRealtimeDurationToneClass = (value: number | null | undefined) => {
  if (value === null || value === undefined) return undefined;

  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;

  if (parsed >= 30000) return styles.badText;
  if (parsed >= 15000) return styles.warnText;
  return styles.goodText;
};

// 首字取实际首响应时间。总耗时保留毫秒精度，TPS 沿用整次请求的平均输出速度。
function RealtimeTiming({ row, locale, t }: { row: RealtimeLogRow; locale: string; t: TFunction }) {
  const { ttftMs, latencyMs, tokensPerSecond, failed } = row;
  const seconds = (ms: number | null) =>
    ms && ms > 0 && Number.isFinite(ms)
      ? `${(ms / 1000).toLocaleString(locale, {
          minimumFractionDigits: 3,
          maximumFractionDigits: 3,
          useGrouping: false,
        })} s`
      : '--';
  const first = seconds(ttftMs);
  const total = seconds(latencyMs);
  const speed = formatTokensPerSecond(tokensPerSecond, locale, true);
  const firstTone = () => {
    if (failed || !ttftMs || ttftMs < 0 || !Number.isFinite(ttftMs)) return undefined;
    if (ttftMs < 5000) return styles.goodText;
    return ttftMs < 10000 ? styles.warnText : styles.badText;
  };
  return (
    <div className={styles.timingCell} data-testid="realtime-timing">
      <span>{t('monitoring.ttft_short')}</span>
      <b className={firstTone()}>{first}</b>
      <span>{t('monitoring.realtime_total_duration')}</span>
      <b className={!failed && total !== '--' ? styles.timingTotal : undefined}>{total}</b>
      <span>{t('monitoring.column_output_tps')}</span>
      <b className={!failed && speed !== '--' ? styles.timingSpeed : undefined}>{speed}</b>
    </div>
  );
}

const formatRealtimeDateParts = (timestampMs: number, locale: string) => ({
  // 标准数字格式 + 全局时区（date=YYYY-MM-DD，time=HH:mm:ss）；分列展示故不带时区标注。
  date: formatInUtc8(timestampMs, { dateStyle: 'medium' }, locale),
  time: formatInUtc8(timestampMs, { timeStyle: 'medium' }, locale),
});

const formatHeaderRecoverAt = (value: number | null | undefined, locale: string) => {
  if (!value || !Number.isFinite(value)) return '';
  return formatInUtc8(
    value,
    {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    },
    locale
  );
};

const buildHeaderDiagnosticParts = (
  row: MonitoringEventRow,
  t: TFunction,
  locale: string
): string[] => {
  const parts: string[] = [];
  const compactSignal = (label: string, value: string | number | null | undefined, limit = 42) => {
    const normalized =
      typeof value === 'number'
        ? Number.isFinite(value)
          ? String(value)
          : ''
        : formatReadableText(value);
    return normalized ? `${label} ${truncateText(normalized, limit)}` : '';
  };
  const errorCode = row.headerErrorCode || row.responseMetadata?.errors?.code || '';
  const errorKind = row.headerErrorKind || row.responseMetadata?.errors?.kind || '';
  if (errorCode || errorKind) {
    parts.push(
      `${t('monitoring.header_error')}: ${[errorKind, errorCode].filter(Boolean).join(' / ')}`
    );
  }
  const traceId = row.headerTraceId || row.responseMetadata?.trace?.primary_trace_id || '';
  if (traceId) {
    parts.push(`${t('monitoring.header_trace')}: ${truncateText(traceId, 42)}`);
  }
  const quotaParts: string[] = [];
  const planType =
    row.headerQuotaPlanType ||
    row.responseMetadata?.quota?.plan_type ||
    row.responseMetadata?.quota?.active_limit ||
    '';
  if (planType) quotaParts.push(planType);
  const usedPercent =
    row.headerQuotaUsedPercent ?? row.responseMetadata?.quota?.used_percent ?? null;
  if (typeof usedPercent === 'number' && Number.isFinite(usedPercent)) {
    quotaParts.push(formatPercent(usedPercent / 100));
  }
  const recoverAt = formatHeaderRecoverAt(
    row.headerQuotaRecoverAtMs ?? row.responseMetadata?.quota?.recover_at_ms,
    locale
  );
  if (recoverAt) {
    quotaParts.push(`${t('monitoring.header_recover_at')} ${recoverAt}`);
  }
  if (quotaParts.length > 0) {
    parts.push(`${t('monitoring.header_quota')}: ${quotaParts.join(' · ')}`);
  }
  const routing = row.responseMetadata?.routing;
  const routingParts = [
    compactSignal('server', routing?.server),
    compactSignal('via', routing?.via),
    compactSignal('cf', routing?.cf_cache_status),
    compactSignal('site', routing?.site_cache_status),
    compactSignal('mife', routing?.mife_upstream_status),
  ].filter(Boolean);
  if (routingParts.length > 0) {
    parts.push(
      `${t('monitoring.header_routing', { defaultValue: 'Routing' })}: ${routingParts.join(' · ')}`
    );
  }
  const providers = row.responseMetadata?.providers;
  const providerParts = [
    compactSignal('antigravity', providers?.antigravity_trace_id),
    compactSignal('oneapi', providers?.oneapi_request_id),
    compactSignal('cf-ray', providers?.cloudflare_ray),
    compactSignal('cf-cache', providers?.cloudflare_cache_status),
  ].filter(Boolean);
  if (providerParts.length > 0) {
    parts.push(
      `${t('monitoring.header_provider', { defaultValue: 'Provider' })}: ${providerParts.join(' · ')}`
    );
  }
  const response = row.responseMetadata?.response;
  const contentType = response?.content_type || '';
  const responseParts = [
    row.failed && contentType && !contentType.includes('event-stream')
      ? truncateText(contentType, 48)
      : '',
    compactSignal('len', response?.content_length, 16),
    compactSignal('timing', response?.server_timing, 64),
  ].filter(Boolean);
  if (responseParts.length > 0) {
    parts.push(`${t('monitoring.header_response')}: ${responseParts.join(' · ')}`);
  }
  return parts;
};

const buildFailureMetaText = (row: MonitoringEventRow, t: TFunction, locale: string) => {
  if (!row.failed) return '';
  const parts: string[] = [];
  if (row.failStatusCode) {
    parts.push(
      `${shortLabel(t, 'monitoring.fail_status_code_short', 'monitoring.fail_status_code')} ${row.failStatusCode}`
    );
  }
  const body = maskSensitiveText(row.failSummary || '');
  if (body) {
    parts.push(truncateText(body, 96));
  }
  parts.push(...buildHeaderDiagnosticParts(row, t, locale).map((part) => truncateText(part, 96)));
  return parts.join(' · ');
};

const buildFailureDetails = (row: MonitoringEventRow, t: TFunction, locale: string) => {
  if (!row.failed) return null;
  const summary = maskSensitiveText(row.failSummary || '');
  const diagnostics = buildHeaderDiagnosticParts(row, t, locale);
  if (!row.failStatusCode && !summary && diagnostics.length === 0) return null;
  const statusText = row.failStatusCode
    ? `${shortLabel(t, 'monitoring.fail_status_code_short', 'monitoring.fail_status_code')} ${row.failStatusCode}`
    : '';
  return {
    statusCode: row.failStatusCode,
    statusText,
    summary,
    diagnostics,
    label: buildFailureMetaText(row, t, locale),
    copyText: [statusText, summary, ...diagnostics].filter(Boolean).join('\n'),
  };
};

type RealtimeFailureDetails = NonNullable<ReturnType<typeof buildFailureDetails>>;

type RealtimeFailureStatusProps = {
  details: RealtimeFailureDetails;
  tooltipId: string;
  t: TFunction;
  onCopy: (text: string) => void;
};

const isNodeInside = (element: HTMLElement | null, target: EventTarget | null) => {
  if (!element || typeof Node === 'undefined' || !(target instanceof Node)) return false;
  return element.contains(target);
};

type ContentTooltipOptions = {
  requireOverflow?: boolean;
  contentKey?: string;
  openDelayMs?: number;
  widthLimit?: number;
};

// 内容型浮层共享状态机：时间/模型/来源仅在真实 overflow 或 line-clamp 后开放；鼠标使用
// 与账号全文展开一致的 500ms intent delay，避免扫表时误触遮挡，键盘聚焦仍立即打开。浮层与 trigger 之间保留关闭
// 缓冲，并在鼠标进入 portal 浮层后取消关闭，使长邮箱/模型名可以滚动、选中和复制。
// 四类内容浮层统一只在真实溢出时开放，并通过窗口级事件保持互斥，避免多个浮层叠加遮挡。
function useContentTooltip<T extends HTMLElement>({
  requireOverflow = true,
  contentKey = '',
  openDelayMs = REALTIME_CONTENT_TOOLTIP_OPEN_DELAY_MS,
  widthLimit,
}: ContentTooltipOptions = {}) {
  const triggerRef = useRef<T | null>(null);
  const ownerId = useId();
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const tooltipHoveredRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<FailureTooltipPosition | null>(null);

  const clearOpenTimer = useCallback(() => {
    if (openTimerRef.current === null || typeof window === 'undefined') return;
    window.clearTimeout(openTimerRef.current);
    openTimerRef.current = null;
  }, []);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current === null || typeof window === 'undefined') return;
    window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
  }, []);

  const canShow = useCallback(() => {
    if (!triggerRef.current) return false;
    return !requireOverflow || hasOverflowingContent(triggerRef.current);
  }, [requireOverflow]);

  const refreshAvailability = useCallback(() => {
    const nextAvailable = canShow();
    triggerRef.current?.setAttribute('tabindex', nextAvailable ? '0' : '-1');
    return nextAvailable;
  }, [canShow]);

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    const nextPosition = resolveFailureTooltipPosition(triggerRef.current, widthLimit);
    if (nextPosition) setPosition(nextPosition);
  }, [widthLimit]);

  const schedulePositionUpdate = useCallback(() => {
    if (typeof window === 'undefined') return;
    if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      updatePosition();
    });
  }, [updatePosition]);

  const hideNow = useCallback(() => {
    clearOpenTimer();
    clearCloseTimer();
    setOpen(false);
  }, [clearCloseTimer, clearOpenTimer]);

  const showImmediately = useCallback(() => {
    clearOpenTimer();
    clearCloseTimer();
    if (!refreshAvailability()) {
      setOpen(false);
      return;
    }
    updatePosition();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent<string>(CONTENT_REVEAL_OPEN_EVENT, { detail: ownerId }));
    }
    setOpen(true);
  }, [clearCloseTimer, clearOpenTimer, ownerId, refreshAvailability, updatePosition]);

  const show = useCallback(() => {
    clearOpenTimer();
    clearCloseTimer();
    if (!refreshAvailability()) {
      setOpen(false);
      return;
    }
    if (typeof window === 'undefined') {
      showImmediately();
      return;
    }
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null;
      showImmediately();
    }, openDelayMs);
  }, [clearCloseTimer, clearOpenTimer, openDelayMs, refreshAvailability, showImmediately]);

  const requestHide = useCallback(() => {
    clearOpenTimer();
    clearCloseTimer();
    if (typeof window === 'undefined') {
      setOpen(false);
      return;
    }
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      if (!tooltipHoveredRef.current) setOpen(false);
    }, CONTENT_TOOLTIP_CLOSE_DELAY_MS);
  }, [clearCloseTimer, clearOpenTimer]);

  const handleBlur = useCallback(
    (event: FocusEvent<HTMLElement>) => {
      if (isNodeInside(triggerRef.current, event.relatedTarget) || tooltipHoveredRef.current)
        return;
      requestHide();
    },
    [requestHide]
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      hideNow();
    },
    [hideNow]
  );

  const handleTooltipMouseEnter = useCallback(() => {
    tooltipHoveredRef.current = true;
    clearCloseTimer();
  }, [clearCloseTimer]);

  const handleTooltipMouseLeave = useCallback(() => {
    tooltipHoveredRef.current = false;
    requestHide();
  }, [requestHide]);

  const handleTooltipMouseDown = useCallback(() => {
    tooltipHoveredRef.current = true;
    clearCloseTimer();
  }, [clearCloseTimer]);

  useLayoutEffect(() => {
    refreshAvailability();
  }, [contentKey, refreshAvailability]);

  useEffect(
    () => () => {
      clearOpenTimer();
      clearCloseTimer();
      if (rafRef.current !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    },
    [clearCloseTimer, clearOpenTimer]
  );

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleOtherTooltipOpen = (event: Event) => {
      if ((event as CustomEvent<string>).detail === ownerId) return;
      tooltipHoveredRef.current = false;
      hideNow();
    };
    window.addEventListener(CONTENT_REVEAL_OPEN_EVENT, handleOtherTooltipOpen);
    return () => {
      window.removeEventListener(CONTENT_REVEAL_OPEN_EVENT, handleOtherTooltipOpen);
    };
  }, [hideNow, ownerId]);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    const handleResize = () => {
      if (!refreshAvailability()) {
        hideNow();
        return;
      }
      schedulePositionUpdate();
    };
    const handleDocumentKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') hideNow();
    };

    schedulePositionUpdate();
    window.addEventListener('resize', handleResize);
    window.addEventListener('scroll', schedulePositionUpdate, true);
    document.addEventListener('keydown', handleDocumentKeyDown);
    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('scroll', schedulePositionUpdate, true);
      document.removeEventListener('keydown', handleDocumentKeyDown);
    };
  }, [hideNow, open, refreshAvailability, schedulePositionUpdate]);

  return {
    triggerRef,
    open,
    initialTabIndex: requireOverflow ? -1 : 0,
    position,
    show,
    showImmediately,
    requestHide,
    handleBlur,
    handleKeyDown,
    handleTooltipMouseEnter,
    handleTooltipMouseLeave,
    handleTooltipMouseDown,
  };
}

// 表头悬浮说明：与 RealtimeModelCell 同一套 portal + fixed 定位即时浮层手法，取代原生
// title=（浏览器原生 tooltip 延迟约 0.5-1s 且不可控，触屏点击也不触发）。浮层视觉复用
// .realtimeModelTooltip 系列样式（信息类提示，非失败态红色描边），不新增一套孤立类。
function TableHeaderInfo({ label, info }: { label: ReactNode; info: string }) {
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const tooltipId = useId();
  const [open, setOpen] = useState(false);
  const [tooltipPosition, setTooltipPosition] = useState<FailureTooltipPosition | null>(null);
  const isBrowser = typeof document !== 'undefined';

  const updateTooltipPosition = useCallback(() => {
    if (!triggerRef.current) return;
    const nextPosition = resolveFailureTooltipPosition(triggerRef.current);
    if (nextPosition) setTooltipPosition(nextPosition);
  }, []);

  const showTooltip = useCallback(() => {
    updateTooltipPosition();
    setOpen(true);
  }, [updateTooltipPosition]);

  const hideTooltip = useCallback(() => setOpen(false), []);

  const handleBlur = useCallback(
    (event: FocusEvent<HTMLElement>) => {
      if (isNodeInside(triggerRef.current, event.relatedTarget)) return;
      hideTooltip();
    },
    [hideTooltip]
  );

  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    updateTooltipPosition();
    window.addEventListener('resize', updateTooltipPosition);
    window.addEventListener('scroll', updateTooltipPosition, true);
    return () => {
      window.removeEventListener('resize', updateTooltipPosition);
      window.removeEventListener('scroll', updateTooltipPosition, true);
    };
  }, [open, updateTooltipPosition]);

  const placement = tooltipPosition?.placement ?? 'below';
  const tooltipClassName = [
    styles.realtimeModelTooltip,
    placement === 'above' ? styles.realtimeModelTooltipAbove : styles.realtimeModelTooltipBelow,
    open ? styles.realtimeModelTooltipOpen : '',
  ]
    .filter(Boolean)
    .join(' ');

  const tooltip = (
    <span
      id={tooltipId}
      role="tooltip"
      className={tooltipClassName}
      style={isBrowser ? tooltipPosition?.style : undefined}
    >
      {info}
    </span>
  );

  return (
    <span className={styles.tableHeaderWithInfo}>
      <span>{label}</span>
      <span
        ref={triggerRef}
        tabIndex={0}
        className={styles.tableHeaderInfoTrigger}
        aria-describedby={tooltipId}
        aria-label={info}
        onMouseEnter={showTooltip}
        onMouseLeave={hideTooltip}
        onFocus={showTooltip}
        onBlur={handleBlur}
      >
        <IconInfo size={13} className={styles.tableHeaderInfoIcon} />
      </span>
      {!isBrowser ? tooltip : null}
      {isBrowser && open ? createPortal(tooltip, document.body) : null}
    </span>
  );
}

function RealtimeFailureStatus({ details, tooltipId, t, onCopy }: RealtimeFailureStatusProps) {
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const tooltipRef = useRef<HTMLSpanElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [tooltipPosition, setTooltipPosition] = useState<FailureTooltipPosition | null>(null);
  const isBrowser = typeof document !== 'undefined';

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current === null || typeof window === 'undefined') return;
    window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
  }, []);

  const updateTooltipPosition = useCallback(() => {
    if (!triggerRef.current) return;
    const nextPosition = resolveFailureTooltipPosition(triggerRef.current);
    if (nextPosition) {
      setTooltipPosition(nextPosition);
    }
  }, []);

  const scheduleTooltipPositionUpdate = useCallback(() => {
    if (typeof window === 'undefined') return;
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
    }
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      updateTooltipPosition();
    });
  }, [updateTooltipPosition]);

  const showTooltip = useCallback(() => {
    clearCloseTimer();
    updateTooltipPosition();
    setOpen(true);
  }, [clearCloseTimer, updateTooltipPosition]);

  const requestHideTooltip = useCallback(() => {
    clearCloseTimer();
    if (typeof window === 'undefined') {
      setOpen(false);
      return;
    }
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setOpen(false);
    }, FAILURE_TOOLTIP_CLOSE_DELAY_MS);
  }, [clearCloseTimer]);

  const handleBlur = useCallback(
    (event: FocusEvent<HTMLElement>) => {
      const nextTarget = event.relatedTarget;
      if (
        isNodeInside(triggerRef.current, nextTarget) ||
        isNodeInside(tooltipRef.current, nextTarget)
      ) {
        return;
      }
      requestHideTooltip();
    },
    [requestHideTooltip]
  );

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLSpanElement>) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    setOpen(false);
  }, []);

  useEffect(() => {
    return () => {
      clearCloseTimer();
      if (rafRef.current !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [clearCloseTimer]);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;

    scheduleTooltipPositionUpdate();
    window.addEventListener('resize', scheduleTooltipPositionUpdate);
    window.addEventListener('scroll', scheduleTooltipPositionUpdate, true);

    return () => {
      window.removeEventListener('resize', scheduleTooltipPositionUpdate);
      window.removeEventListener('scroll', scheduleTooltipPositionUpdate, true);
    };
  }, [open, scheduleTooltipPositionUpdate]);

  const placement = tooltipPosition?.placement ?? 'below';
  const tooltipClassName = [
    styles.realtimeFailureTooltip,
    placement === 'above' ? styles.realtimeFailureTooltipAbove : styles.realtimeFailureTooltipBelow,
    open ? styles.realtimeFailureTooltipOpen : '',
  ]
    .filter(Boolean)
    .join(' ');
  const tooltip = (
    <span
      id={tooltipId}
      ref={tooltipRef}
      role="tooltip"
      className={tooltipClassName}
      style={isBrowser ? tooltipPosition?.style : undefined}
      onMouseEnter={clearCloseTimer}
      onMouseLeave={requestHideTooltip}
      onFocus={showTooltip}
      onBlur={handleBlur}
    >
      <button
        type="button"
        className={styles.realtimeFailureCopyButton}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onCopy(details.copyText);
        }}
        title={t('common.copy')}
        aria-label={t('common.copy')}
      >
        <IconCopy size={13} />
      </button>
      {details.statusCode ? (
        <span className={styles.realtimeFailureTooltipStatus}>{details.statusText}</span>
      ) : null}
      {details.summary ? (
        <span className={styles.realtimeFailureTooltipBody}>{details.summary}</span>
      ) : null}
      {details.diagnostics.map((item) => (
        <span key={item} className={styles.realtimeFailureTooltipBody}>
          {item}
        </span>
      ))}
    </span>
  );

  return (
    <span
      ref={triggerRef}
      className={styles.realtimeFailureStatus}
      tabIndex={0}
      aria-describedby={tooltipId}
      aria-label={details.label}
      onMouseEnter={showTooltip}
      onMouseLeave={requestHideTooltip}
      onFocus={showTooltip}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
    >
      <span className={`${styles.realtimeRequestStatus} ${styles.realtimeRequestStatusBad}`}>
        {t('monitoring.result_failed')}
      </span>
      {!isBrowser ? tooltip : null}
      {isBrowser && open ? createPortal(tooltip, document.body) : null}
    </span>
  );
}

type RealtimeModelCellProps = {
  model: string;
  resolvedModel?: string;
  provider?: string;
  tooltipId: string;
};

// 模型名单元格：portal + fixed 定位用来逃出 overflow 裁切祖先；是否开放浮层由
// useContentTooltip 对主行 line-clamp 和副行 ellipsis 做真实尺寸判断。
function RealtimeModelCell({ model, resolvedModel, provider, tooltipId }: RealtimeModelCellProps) {
  const {
    triggerRef,
    open,
    position,
    show,
    showImmediately,
    requestHide,
    handleBlur,
    handleKeyDown,
    handleTooltipMouseEnter,
    handleTooltipMouseLeave,
    handleTooltipMouseDown,
    initialTabIndex,
  } = useContentTooltip<HTMLDivElement>({
    contentKey: `${model}\u0000${resolvedModel ?? ''}\u0000${provider ?? ''}`,
  });
  const isBrowser = typeof document !== 'undefined';

  const placement = position?.placement ?? 'below';
  const tooltipClassName = [
    styles.realtimeModelTooltip,
    placement === 'above' ? styles.realtimeModelTooltipAbove : styles.realtimeModelTooltipBelow,
    open ? styles.realtimeModelTooltipOpen : '',
  ]
    .filter(Boolean)
    .join(' ');

  const tooltip = (
    <span
      id={tooltipId}
      role="tooltip"
      className={tooltipClassName}
      style={isBrowser ? position?.style : undefined}
      onMouseEnter={handleTooltipMouseEnter}
      onMouseLeave={handleTooltipMouseLeave}
      onMouseDown={handleTooltipMouseDown}
    >
      <span className={`${styles.realtimeModelTooltipPrimary} ${styles.monoCell}`}>{model}</span>
      {resolvedModel ? (
        <span className={`${styles.realtimeModelTooltipSecondary} ${styles.monoCell}`}>
          {resolvedModel}
        </span>
      ) : null}
      {provider ? <span className={styles.realtimeModelTooltipSecondary}>{provider}</span> : null}
    </span>
  );

  return (
    <div
      ref={triggerRef}
      className={`${styles.primaryCell} ${styles.realtimeModelCell}`}
      data-overflow-tooltip="model"
      tabIndex={initialTabIndex}
      aria-describedby={open ? tooltipId : undefined}
      onMouseEnter={show}
      onMouseLeave={requestHide}
      onFocus={showImmediately}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
    >
      {/* 主行 2 行限行换行(line-clamp)，取代旧的单行硬省略；副行(resolved model)继续沿用
          单行 nowrap 省略号，不受影响。超过 2 行/仍截断时由溢出感知浮层兜底看全名。 */}
      <span
        className={`${styles.monoCell} ${styles.realtimeModelText} ${styles.realtimeModelTextClamp}`}
        data-overflow-content="true"
      >
        {model}
      </span>
      {resolvedModel ? (
        <small
          className={`${styles.monoCell} ${styles.realtimeModelText}`}
          data-overflow-content="true"
        >
          {resolvedModel}
        </small>
      ) : null}
      {provider ? (
        <small
          className={styles.realtimeModelText}
          data-overflow-content="true"
          data-testid="realtime-provider"
        >
          {provider}
        </small>
      ) : null}
      {!isBrowser ? tooltip : null}
      {isBrowser && open ? createPortal(tooltip, document.body) : null}
    </div>
  );
}

type RealtimeTimeCellProps = {
  dateText: string;
  timeText: string;
  tooltipId: string;
};

// 时间列只有 date/time 任一行真实出现省略号时才开放浮层；完整时间不再制造重复提示。
function RealtimeTimeCell({ dateText, timeText, tooltipId }: RealtimeTimeCellProps) {
  const {
    triggerRef,
    open,
    position,
    show,
    showImmediately,
    requestHide,
    handleBlur,
    handleKeyDown,
    handleTooltipMouseEnter,
    handleTooltipMouseLeave,
    handleTooltipMouseDown,
    initialTabIndex,
  } = useContentTooltip<HTMLDivElement>({ contentKey: `${dateText}\u0000${timeText}` });
  const isBrowser = typeof document !== 'undefined';

  const placement = position?.placement ?? 'below';
  const tooltipClassName = [
    styles.realtimeModelTooltip,
    placement === 'above' ? styles.realtimeModelTooltipAbove : styles.realtimeModelTooltipBelow,
    open ? styles.realtimeModelTooltipOpen : '',
  ]
    .filter(Boolean)
    .join(' ');

  const tooltip = (
    <span
      id={tooltipId}
      role="tooltip"
      className={tooltipClassName}
      style={isBrowser ? position?.style : undefined}
      onMouseEnter={handleTooltipMouseEnter}
      onMouseLeave={handleTooltipMouseLeave}
      onMouseDown={handleTooltipMouseDown}
    >
      <span className={`${styles.realtimeModelTooltipPrimary} ${styles.monoCell}`}>
        {`${dateText} ${timeText}`}
      </span>
    </span>
  );

  return (
    <div
      ref={triggerRef}
      className={styles.realtimeTimeCell}
      data-overflow-tooltip="time"
      tabIndex={initialTabIndex}
      aria-describedby={open ? tooltipId : undefined}
      onMouseEnter={show}
      onMouseLeave={requestHide}
      onFocus={showImmediately}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
    >
      <span className={styles.realtimeTimeLine} data-overflow-content="true">
        {dateText}
      </span>
      <span className={styles.realtimeTimeLine} data-overflow-content="true">
        {timeText}
      </span>
      {!isBrowser ? tooltip : null}
      {isBrowser && open ? createPortal(tooltip, document.body) : null}
    </div>
  );
}

type RealtimeTooltipBubbleProps = {
  tooltipId: string;
  placement: FailureTooltipPlacement;
  open: boolean;
  style?: CSSProperties;
  lines: string[];
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onMouseDown: () => void;
};

// 浮层气泡本体：来源主名 / API Key 值两处新增单元格共用，样式沿用 RealtimeModelCell 的
// .realtimeModelTooltip 系列 class（信息类提示，非失败态红色描边），不新增一套孤立样式。
// 首行走加粗主色（对应可见但被裁切的文案本身，未截断版本），其余行走弱化灰色（对应原先
// 塞进原生 title= 的补充信息，如掩码值/哈希/执行器类型），呈现方式与 RealtimeModelCell 的
// primary/secondary 两行一致。
function RealtimeTooltipBubble({
  tooltipId,
  placement,
  open,
  style,
  lines,
  onMouseEnter,
  onMouseLeave,
  onMouseDown,
}: RealtimeTooltipBubbleProps) {
  const tooltipClassName = [
    styles.realtimeModelTooltip,
    placement === 'above' ? styles.realtimeModelTooltipAbove : styles.realtimeModelTooltipBelow,
    open ? styles.realtimeModelTooltipOpen : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <span
      id={tooltipId}
      role="tooltip"
      className={tooltipClassName}
      style={style}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onMouseDown={onMouseDown}
    >
      {lines.map((line, index) => (
        <span
          key={`${tooltipId}-line-${index}`}
          className={
            index === 0 ? styles.realtimeModelTooltipPrimary : styles.realtimeModelTooltipSecondary
          }
        >
          {line}
        </span>
      ))}
    </span>
  );
}

type RealtimeTextCellProps = {
  kind?: 'source' | 'cost';
  onSelect?: () => void;
  text: string;
  tooltipId: string;
  className?: string;
  testId?: string;
  ariaLabel?: string;
  tooltipLines?: string[];
};

// 来源第 1 行溢出感知浮层：与 RealtimeModelCell/RealtimeTimeCell 同一套 portal + fixed
// 定位手法（见 useContentTooltip）。可见文案仍由 `.realtimeTable .logTypeCell
// .primaryCell > span` 的省略号裁切（未改动该 CSS），这里 hover/focus 用未裁切的完整
// 来源名按意图延迟展开；显式 title="" 覆盖祖先 .primaryCell 上的原生 title=(该 title 承载来源
// 单元格整体的补充信息，用于兜底 hover 到本组件未覆盖的空白/元数据区域)，避免 hover 到
// 本触发元素时浏览器原生 tooltip 与本组件的 portal tooltip 同时出现。
function RealtimeTextCell({
  kind = 'source',
  text,
  tooltipId,
  className,
  testId,
  ariaLabel,
  tooltipLines,
  onSelect,
}: RealtimeTextCellProps) {
  const {
    triggerRef,
    open,
    position,
    show,
    showImmediately,
    requestHide,
    handleBlur,
    handleKeyDown,
    handleTooltipMouseEnter,
    handleTooltipMouseLeave,
    handleTooltipMouseDown,
    initialTabIndex,
  } = useContentTooltip<HTMLSpanElement>({
    contentKey: `${text}\u0000${tooltipLines?.join('\u0000') || ''}`,
    requireOverflow: !tooltipLines?.length,
    // 最右列的短金额只占一行，按内容预留浮层，避免偏移到表格中部。
    widthLimit: kind === 'cost' ? 160 : undefined,
    openDelayMs: SOURCE_REVEAL_OPEN_DELAY_MS,
  });
  const isBrowser = typeof document !== 'undefined';

  const bubble = (
    <RealtimeTooltipBubble
      tooltipId={tooltipId}
      placement={position?.placement ?? 'below'}
      open={open}
      style={isBrowser ? position?.style : undefined}
      lines={tooltipLines || [text]}
      onMouseEnter={handleTooltipMouseEnter}
      onMouseLeave={handleTooltipMouseLeave}
      onMouseDown={handleTooltipMouseDown}
    />
  );

  return (
    <span
      ref={triggerRef}
      className={[kind === 'cost' ? styles.realtimeCostAmount : styles.realtimeSourcePrimary, className]
        .filter(Boolean)
        .join(' ')}
      role={onSelect ? 'button' : undefined}
      onClick={onSelect}
      aria-label={ariaLabel || text}
      data-testid={testId}
      title=""
      data-overflow-tooltip={kind}
      data-overflow-content="true"
      tabIndex={initialTabIndex}
      aria-describedby={open ? tooltipId : undefined}
      onMouseEnter={show}
      onMouseLeave={requestHide}
      onFocus={showImmediately}
      onBlur={handleBlur}
      onKeyDown={(event) => {
        if (onSelect && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          onSelect();
        } else handleKeyDown(event);
      }}
    >
      <span>{text}</span>
      {!isBrowser ? bubble : null}
      {isBrowser && open ? createPortal(bubble, document.body) : null}
    </span>
  );
}

// 首行有可见备注时只显示备注，Key 和对话名各占一行。
function RealtimeCompactSourceCell({
  row,
  source,
  accountDisplayMode,
  tooltipId,
  children,
}: {
  row: MonitoringEventRow;
  source: ReturnType<typeof buildRealtimeSourceDisplay>;
  accountDisplayMode: AccountDisplayMode;
  tooltipId: string;
  children: ReactNode;
}) {
  const hasVisibleNote = accountDisplayMode === 'full' && Boolean(formatReadableText(row.accountNote));
  const email = hasVisibleNote ? '' : readEmailLike(row.account);
  const maskedEmail = source.accountEmailMasked || (email ? maskAccountEmail(email) : '');
  const emailIsPrimary =
    source.primary === row.account ||
    source.primary === row.accountMasked ||
    source.primary === email ||
    source.primary === maskedEmail;
  // 无提供方时 meta 可能回退到邮箱，备注行的浮层也只保留备注。
  const secondary = hasVisibleNote ? '' : source.meta;
  const metadata = Array.from(new Set([source.primary, secondary].filter(Boolean)));
  const emailIsSecondary = email && !emailIsPrimary;
  const emailNode = (className: string) => (
    <AccountEmailReveal
      email={email}
      masked={maskedEmail}
      displayMode={accountDisplayMode}
      revealWhenMasked={false}
      openDelayMs={SOURCE_REVEAL_OPEN_DELAY_MS}
      className={className}
      testId={`${tooltipId}-account-email-${row.id}`}
    />
  );
  return (
    <div
      className={`${styles.primaryCell} ${styles.realtimeCompactSource}`}
      data-testid="compact-source"
    >
      <div className={styles.realtimeIdentityLine}>
        {emailIsPrimary && email ? (
          emailNode(styles.realtimeCompactSourcePrimary)
        ) : (
          <RealtimeTextCell
            text={source.primary}
            className={styles.realtimeCompactSourcePrimary}
            tooltipId={`${tooltipId}-source-detail-${row.id}`}
            tooltipLines={metadata}
            testId="realtime-source-name"
          />
        )}
        {(emailIsSecondary || secondary) && (
          <>
            <span aria-hidden="true">·</span>
            {emailIsSecondary ? (
              emailNode(styles.realtimeAccountEmail)
            ) : (
              <RealtimeTextCell
                text={secondary}
                className={styles.realtimeSourceMeta}
                tooltipId={`${tooltipId}-source-meta-${row.id}`}
                tooltipLines={metadata}
              />
            )}
          </>
        )}
      </div>
      {children}
    </div>
  );
}

const preciseUsd = new Intl.NumberFormat(undefined, {
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

function RealtimeCompactCost({
  row,
  t,
  tooltipId,
}: {
  row: MonitoringEventRow;
  t: TFunction;
  tooltipId: string;
}) {
  const amount = row.totalCost;
  const priced = row.costPriced ?? (amount > 0);
  if (!priced || !Number.isFinite(amount) || amount < 0) {
    return <span className={styles.realtimeCostUnpriced}>{t('monitoring.cost_unpriced')}</span>;
  }
  const display = amount > 0 && amount < 0.01 ? `<${formatUsd(0.01)}` : formatUsd(amount);
  const detail = amount > 0 && amount < 0.000001
    ? `<$${preciseUsd.format(0.000001)}`
    : `$${preciseUsd.format(amount)}`;
  return (
    <RealtimeTextCell
      kind="cost"
      text={display}
      ariaLabel={detail}
      tooltipId={tooltipId}
      tooltipLines={[detail]}
      testId="compact-cost"
    />
  );
}

function RealtimeCompactUsageCell({
  row,
  t,
  locale,
  tooltipId,
}: {
  row: MonitoringEventRow;
  t: TFunction;
  locale: string;
  tooltipId: string;
}) {
  const number = (value: number) => value.toLocaleString(locale);
  const cache = computeCacheTokenBreakdown(row);
  // I 和 C 共同构成输入合计。用未舍入的值画刻度，避免将缓存或推理再次计入。
  const parts = [
    { key: 'I', value: cache.missTokens, color: styles.tokenMiss },
    { key: 'C', value: cache.hitTokens, color: styles.tokenHit },
    { key: 'O', value: row.outputTokens, color: styles.tokenOutput },
  ];
  const lines = [
    `${t('monitoring.realtime_total_tokens_label')}: ${number(row.totalTokens)}`,
    `${t('monitoring.realtime_input_total')}: ${number(cache.inputSideTokens)}`,
    `${t('monitoring.input_tokens')} (${t('monitoring.realtime_raw_value')}): ${number(row.inputTokens)}`,
    `I · ${t('monitoring.realtime_cache_miss')}: ${number(cache.missTokens)}`,
    `C · ${t('monitoring.realtime_cache_hit')}: ${number(cache.hitTokens)}`,
    `O · ${t('monitoring.output_tokens')}: ${number(row.outputTokens)}`,
    `${t('monitoring.reasoning_tokens')}: ${number(row.reasoningTokens)}`,
    `${t('monitoring.cached_tokens_short')}: ${number(row.cachedTokens)}`,
    `${t('monitoring.cache_read_tokens_short')}: ${number(row.cacheReadTokens)}`,
    `${t('monitoring.cache_creation_tokens_short')}: ${number(row.cacheCreationTokens)}`,
  ];
  const {
    triggerRef,
    open,
    position,
    show,
    showImmediately,
    requestHide,
    handleBlur,
    handleKeyDown,
    handleTooltipMouseEnter,
    handleTooltipMouseLeave,
    handleTooltipMouseDown,
  } = useContentTooltip<HTMLDivElement>({
    requireOverflow: false,
    contentKey: lines.join('\u0000'),
    openDelayMs: SOURCE_REVEAL_OPEN_DELAY_MS,
  });
  const bubble = (
    <RealtimeTooltipBubble
      tooltipId={tooltipId}
      placement={position?.placement || 'below'}
      open={open}
      style={position?.style}
      lines={lines}
      onMouseEnter={handleTooltipMouseEnter}
      onMouseLeave={handleTooltipMouseLeave}
      onMouseDown={handleTooltipMouseDown}
    />
  );
  return (
    <div
      ref={triggerRef}
      className={`${styles.primaryCell} ${styles.realtimeCompactUsage}`}
      tabIndex={0}
      aria-label={lines.join(' · ')}
      aria-describedby={open ? tooltipId : undefined}
      onMouseEnter={show}
      onMouseLeave={requestHide}
      onFocus={showImmediately}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
      data-testid="compact-usage"
    >
      <span className={styles.tokenValues} data-testid="realtime-cache-breakdown">
        {parts.map(({ key, value, color }) => (
          <span key={key}>
            <b className={color}>{key}</b>
            {value >= 100_000 ? formatCompactNumber(value) : number(value)}
          </span>
        ))}
      </span>
      {parts.some(({ value }) => value > 0) && (
        <span className={styles.tokenRuler} aria-hidden="true" data-testid="token-ruler">
          {parts.map(({ key, value, color }) =>
            value > 0 ? <span key={key} className={color} style={{ flexGrow: value }} /> : null
          )}
        </span>
      )}
      <span className={styles.tokenTotals}>
        <span>{`${t('monitoring.input_tokens_short')} ${formatCompactNumber(cache.inputSideTokens)}`}</span>
        <span>{`${t('monitoring.realtime_total_tokens_label')} ${formatCompactNumber(row.totalTokens)}`}</span>
      </span>
      {typeof document === 'undefined'
        ? bubble
        : open
          ? createPortal(bubble, document.body)
          : null}
    </div>
  );
}

type RealtimeApiKeyValueCellProps = {
  text: string;
  tooltipLines: string[];
  tooltipId: string;
};

// API Key 值补充信息浮层：仅在可见值真实截断时，使用同款意图延迟 portal 浮层展示完整值与
// 掩码/哈希/executor 补充信息；未截断时不制造重复浮层。显式 title="" 覆盖祖先
// .primaryCell 上的原生 title，理由同 RealtimeTextCell。
function RealtimeApiKeyValueCell({ text, tooltipLines, tooltipId }: RealtimeApiKeyValueCellProps) {
  const {
    triggerRef,
    open,
    position,
    show,
    showImmediately,
    requestHide,
    handleBlur,
    handleKeyDown,
    handleTooltipMouseEnter,
    handleTooltipMouseLeave,
    handleTooltipMouseDown,
    initialTabIndex,
  } = useContentTooltip<HTMLElement>({
    contentKey: `${text}\u0000${tooltipLines.join('\u0000')}`,
    openDelayMs: SOURCE_REVEAL_OPEN_DELAY_MS,
  });
  const isBrowser = typeof document !== 'undefined';

  const bubble = (
    <RealtimeTooltipBubble
      tooltipId={tooltipId}
      placement={position?.placement ?? 'below'}
      open={open}
      style={isBrowser ? position?.style : undefined}
      lines={tooltipLines}
      onMouseEnter={handleTooltipMouseEnter}
      onMouseLeave={handleTooltipMouseLeave}
      onMouseDown={handleTooltipMouseDown}
    />
  );

  return (
    <small
      ref={triggerRef}
      className={styles.realtimeApiKeyLine}
      title=""
      data-overflow-tooltip="api-key"
      data-overflow-content="true"
      tabIndex={initialTabIndex}
      aria-describedby={open ? tooltipId : undefined}
      onMouseEnter={show}
      onMouseLeave={requestHide}
      onFocus={showImmediately}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
    >
      {text}
      {!isBrowser ? bubble : null}
      {isBrowser && open ? createPortal(bubble, document.body) : null}
    </small>
  );
}

// 每个 "标签 数值" 段必须作为不可断整体渲染（见下方 realtimeUsageSegment 样式），
// 否则窄列 + word-break:break-word 会把紧凑数字（如 "200.0K"）从中间断行。
// 段落之间允许换行，换行点落在相邻两个 .realtimeUsageSegment（inline-block）之间。
//
// 走查迭代：段间分隔点曾在"后缀"（行尾悬挂 "·"）与"前缀"（换行时点落到下一行段首，
// 如缓存明细行首 "· 缓存读取 140"）之间反复——二者都是"一行点串 + 换行"的固有毛病。
// 定稿：核心 token（I/O）保持 inline-block + 前缀点分隔、同排一行；明细段（推理 R /
// 缓存创建 / 缓存读取）改为各自独立成行、行首不带点（见 realtimeUsageDetailLine），
// 从根上避免换行处露出前导/悬挂点。
const buildRealtimeTokenSummary = (row: MonitoringEventRow, t: TFunction): ReactNode => {
  // 核心 token：输入/输出，inline-block、段间用前缀点连一行（窄用量列也放得下这两段）。
  const inlineParts = [
    `I ${formatCompactNumber(row.inputTokens)}`,
    `O ${formatCompactNumber(row.outputTokens)}`,
  ];
  // 明细段（推理/缓存）：各自独立成行、行首不带分隔点。走查确认核心诉求是"换行处不露点"——
  // 一行点串在窄用量列必然换行、把前缀点甩到行首（推理 R、缓存明细都会），故次要明细一律逐行、无点。
  const detailLines: string[] = [];
  if (row.reasoningTokens > 0) {
    detailLines.push(`R ${formatCompactNumber(row.reasoningTokens)}`);
  }
  // 细分缓存字段（读/写）齐全时，裸 "C"（legacy CompatibleCachedTokens）语义空洞且常为 0，不再展示；
  // 只有细分字段全为 0 而 legacy cachedTokens > 0（旧数据未拆分）时才用 "缓存 X" 兜底，避免信息丢失。
  const hasCacheBreakdown = row.cacheCreationTokens > 0 || row.cacheReadTokens > 0;
  if (!hasCacheBreakdown && row.cachedTokens > 0) {
    detailLines.push(
      `${shortLabel(t, 'monitoring.cached_tokens_short', 'monitoring.cached_tokens', 'Cached')} ${formatCompactNumber(row.cachedTokens)}`
    );
  }
  if (row.cacheCreationTokens > 0) {
    detailLines.push(
      `${shortLabel(t, 'monitoring.cache_creation_tokens_short', 'monitoring.cache_creation_tokens', 'Cache create')} ${formatCompactNumber(row.cacheCreationTokens)}`
    );
  }
  if (row.cacheReadTokens > 0) {
    detailLines.push(
      `${shortLabel(t, 'monitoring.cache_read_tokens_short', 'monitoring.cache_read_tokens', 'Cache read')} ${formatCompactNumber(row.cacheReadTokens)}`
    );
  }
  // 分隔符前导字符用不换行空格（U+00A0），而非普通空格：普通空格恰好落在
  // 本段（.realtimeUsageSegment，inline-block）自身内容的最前面，会被当成该
  // inline-block 自身内部的行首空白，被 CSS 空白折叠规则裁掉（真机走查坐实会
  // 渲染成无间距的 "620\u00b7 O 210"）；U+00A0 不参与折叠，原样保留可见间距。
  const usageSegmentSeparator = '\u00A0\u00B7 ';

  return (
    <>
      {inlineParts.map((part, index) => (
        <span key={`inline-${index}-${part}`} className={styles.realtimeUsageSegment}>
          {`${index > 0 ? usageSegmentSeparator : ''}${part}`}
        </span>
      ))}
      {detailLines.map((line, index) => (
        <span key={`detail-${index}-${line}`} className={styles.realtimeUsageDetailLine}>
          {line}
        </span>
      ))}
    </>
  );
};

// 单请求缓存命中率染色阈值：与成功率三档样式复用同一套 goodText/warnText/badText，
// 但阈值口径独立（缓存命中率天然低于成功率，不能共用 95%/85% 判定）。
// 注意：这套染色阈值(黄/红分界)与下方"仅显示低命中率" chip 的筛选阈值已解耦——
// 筛选阈值现在由用户可配置(见 lowCacheHitRateThreshold prop)，染色阈值保持固定，
// 避免用户改筛选档位时表格单元格颜色跟着意外重染色。
const REALTIME_CACHE_HIT_RATE_GOOD_THRESHOLD = 0.6;
const REALTIME_CACHE_HIT_RATE_WARN_THRESHOLD = 0.3;

const getRealtimeCacheHitRateToneClass = (rate: number | null) => {
  if (rate === null) return undefined;
  if (rate >= REALTIME_CACHE_HIT_RATE_GOOD_THRESHOLD) return styles.goodText;
  if (rate >= REALTIME_CACHE_HIT_RATE_WARN_THRESHOLD) return styles.warnText;
  return styles.badText;
};

// 阈值 0.3 -> "30%"，仅用于 UI 展示，不参与计算精度。
const formatThresholdPercentLabel = (threshold: number) => `${Math.round(threshold * 100)}%`;

type LowCacheHitRateFilterControlProps = {
  active: boolean;
  threshold: number;
  t: TFunction;
  onToggleActive: () => void;
  onThresholdChange: (threshold: number) => void;
};

// "仅显示低命中率" 筛选控件：chip 主体点击=开关筛选；chip 右侧 caret 打开阈值菜单，
// 让用户在预设档位(<50%/<30%/<10%)之间切换，或输入 0-100 之间的自定义百分比。
// 阈值本身可见（chip 文案带当前阈值），解决"不知道低于多少算低命中率"的问题。
function LowCacheHitRateFilterControl({
  active,
  threshold,
  t,
  onToggleActive,
  onThresholdChange,
}: LowCacheHitRateFilterControlProps) {
  const menuId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [customDraft, setCustomDraft] = useState('');
  const [customError, setCustomError] = useState(false);
  const isPreset = (REALTIME_LOW_CACHE_HIT_RATE_THRESHOLD_PRESETS as readonly number[]).includes(
    threshold
  );

  const lowCacheHitRateLabel = shortLabel(
    t,
    'monitoring.filter_low_cache_hit_rate_short',
    'monitoring.filter_low_cache_hit_rate'
  );
  const chipLabel = `${lowCacheHitRateLabel} <${formatThresholdPercentLabel(threshold)}`;
  const menuLabel = t('monitoring.filter_low_cache_hit_rate_threshold_menu_label');

  const closeMenu = useCallback(() => {
    setMenuOpen(false);
    setCustomError(false);
  }, []);

  useEffect(() => {
    if (!menuOpen || typeof document === 'undefined') return undefined;
    const handlePointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        closeMenu();
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeMenu();
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [closeMenu, menuOpen]);

  const handleToggleMenu = () => {
    setMenuOpen((previous) => {
      const next = !previous;
      if (next) {
        setCustomDraft(isPreset ? '' : formatThresholdPercentLabel(threshold).replace('%', ''));
        setCustomError(false);
      }
      return next;
    });
  };

  const handleSelectPreset = (preset: number) => {
    onThresholdChange(preset);
    closeMenu();
  };

  const handleCustomSubmit = () => {
    const parsedFraction = Number(customDraft) / 100;
    if (!isValidLowCacheHitRateThreshold(parsedFraction)) {
      setCustomError(true);
      return;
    }
    onThresholdChange(parsedFraction);
    closeMenu();
  };

  return (
    <div className={styles.lowCacheHitRateFilterControl} ref={containerRef}>
      <button
        type="button"
        className={[styles.filterToggleChip, active ? styles.filterToggleChipActive : '']
          .filter(Boolean)
          .join(' ')}
        onClick={onToggleActive}
        title={t('monitoring.filter_low_cache_hit_rate_hint', {
          threshold: formatThresholdPercentLabel(threshold),
        })}
      >
        <IconFilter size={14} aria-hidden="true" />
        {chipLabel}
      </button>
      <button
        type="button"
        className={[
          styles.lowCacheHitRateThresholdTrigger,
          active ? styles.filterToggleChipActive : '',
        ]
          .filter(Boolean)
          .join(' ')}
        onClick={handleToggleMenu}
        title={menuLabel}
        aria-label={menuLabel}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-controls={menuOpen ? menuId : undefined}
      >
        <IconChevronDown size={13} aria-hidden="true" />
      </button>
      {menuOpen ? (
        <div id={menuId} role="menu" className={styles.lowCacheHitRateThresholdMenu}>
          {REALTIME_LOW_CACHE_HIT_RATE_THRESHOLD_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              role="menuitemradio"
              aria-checked={preset === threshold}
              className={[
                styles.lowCacheHitRateThresholdMenuItem,
                preset === threshold ? styles.lowCacheHitRateThresholdMenuItemActive : '',
              ]
                .filter(Boolean)
                .join(' ')}
              onClick={() => handleSelectPreset(preset)}
            >
              {`<${formatThresholdPercentLabel(preset)}`}
            </button>
          ))}
          <div className={styles.lowCacheHitRateThresholdMenuCustom}>
            <label htmlFor={`${menuId}-custom`}>
              {t('monitoring.filter_low_cache_hit_rate_threshold_custom')}
            </label>
            <div className={styles.lowCacheHitRateThresholdMenuCustomInputRow}>
              <input
                id={`${menuId}-custom`}
                type="number"
                min={0}
                max={100}
                step={1}
                inputMode="numeric"
                value={customDraft}
                placeholder="30"
                className={[
                  styles.lowCacheHitRateThresholdMenuCustomInput,
                  customError ? styles.lowCacheHitRateThresholdMenuCustomInputError : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                onChange={(event) => {
                  setCustomDraft(event.target.value);
                  setCustomError(false);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    handleCustomSubmit();
                  }
                }}
              />
              <span>%</span>
              <button
                type="button"
                className={styles.lowCacheHitRateThresholdMenuCustomApply}
                onClick={handleCustomSubmit}
              >
                {t('common.confirm')}
              </button>
            </div>
            {customError ? (
              <span className={styles.lowCacheHitRateThresholdMenuCustomError}>
                {t('monitoring.filter_low_cache_hit_rate_threshold_custom_invalid')}
              </span>
            ) : null}
          </div>
          <p className={styles.lowCacheHitRateThresholdMenuHint}>
            {t('monitoring.filter_low_cache_hit_rate_scope_hint')}
          </p>
        </div>
      ) : null}
    </div>
  );
}

const isCompactLayout = () =>
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('density_preview') !== 'classic';

function TitleImportButton({
  rows,
  save,
  label,
}: {
  rows: MonitoringEventRow[];
  save: NonNullable<RealtimeEventsPanelProps['onSaveTitles']>;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <IconArrowUpFromLine size={14} aria-hidden="true" />
        {label}
      </Button>
      {open && <TitleImport rows={rows} save={save} close={close} />}
    </>
  );
}

export function RealtimeEventsPanelActions({
  rowCount,
  scopedFailureCount,
  failedOnlyActive,
  lowCacheHitRateOnly,
  lowCacheHitRateThreshold,
  accountDisplayMode,
  exportRows,
  onSaveTitles,
  hasPrices,
  t,
  onToggleFailedOnly,
  onToggleLowCacheHitRateOnly,
  onLowCacheHitRateThresholdChange,
  onAccountDisplayModeChange,
}: RealtimeEventsPanelActionsProps) {
  // 客户端导出「当前已加载/筛选的事件行」：纯前端生成 CSV/JSON Blob 后触发下载，不打服务端。
  // 说明：failedOnly 等筛选走服务端已落进 exportRows；实时表内「仅显示低命中率」是页内当前页视觉
  // 过滤，不改变 exportRows，因此导出的是完整筛选/加载结果（与旧版导出 filteredRows 全集口径一致）。
  const handleExport = (format: EventExportFormat) => {
    if (exportRows.length === 0) return;
    const content =
      format === 'csv'
        ? buildEventExportCsv(exportRows, { hasPrices })
        : buildEventExportJson(exportRows, { hasPrices });
    downloadBlob({
      filename: buildEventExportFilename(format),
      blob: new Blob([content], { type: EVENT_EXPORT_MIME[format] }),
    });
  };
  const exportDisabled = exportRows.length === 0;
  const nextAccountDisplayMode: AccountDisplayMode =
    accountDisplayMode === 'masked' ? 'full' : 'masked';
  const AccountDisplayIcon = accountDisplayMode === 'masked' ? IconEyeOff : IconEye;
  const logRowsLabel = shortLabel(t, 'monitoring.log_rows_short', 'monitoring.log_rows');
  const recentFailuresLabel = shortLabel(
    t,
    'monitoring.recent_failures_short',
    'monitoring.recent_failures'
  );
  const failedOnlyLabel = shortLabel(
    t,
    'monitoring.filter_status_failed_short',
    'monitoring.filter_status_failed'
  );
  const accountDisplayHint = t(
    accountDisplayMode === 'masked'
      ? 'monitoring.account_overview_show_full_accounts_hint'
      : 'monitoring.account_overview_show_masked_accounts_hint'
  );

  return (
    <div className={`${styles.inlineMetrics} ${styles.realtimeHeaderActions}`}>
      <span title={t('monitoring.log_rows')}>{`${logRowsLabel}: ${rowCount}`}</span>
      <span title={t('monitoring.recent_failures')}>
        {`${recentFailuresLabel}: ${scopedFailureCount}`}
      </span>
      <button
        type="button"
        className={[
          styles.accountOverviewToolButton,
          accountDisplayMode === 'masked' ? styles.accountDisplayModeButtonActive : '',
        ]
          .filter(Boolean)
          .join(' ')}
        onClick={() => onAccountDisplayModeChange(nextAccountDisplayMode)}
        title={accountDisplayHint}
        aria-label={accountDisplayHint}
        aria-pressed={accountDisplayMode === 'masked'}
        data-testid="monitoring-account-privacy-toggle"
      >
        <AccountDisplayIcon size={15} aria-hidden="true" />
        <span>
          {t(
            accountDisplayMode === 'masked'
              ? 'monitoring.account_overview_account_display_masked'
              : 'monitoring.account_overview_account_display_full'
          )}
        </span>
      </button>
      <button
        type="button"
        className={[
          styles.filterToggleChip,
          failedOnlyActive ? styles.filterToggleChipDangerActive : '',
        ]
          .filter(Boolean)
          .join(' ')}
        onClick={onToggleFailedOnly}
        title={t('monitoring.filter_status_failed')}
      >
        <IconFilter size={14} aria-hidden="true" />
        {failedOnlyLabel}
      </button>
      {/* "仅显示低命中率" chip 与 "仅显示失败" chip 并排在同一 inlineMetrics 行内。
          筛选状态提升到页面级(MonitoringCenterPage)统一持有，两处 chip 共享同一状态；
          阈值本身也提升到页面级并持久化，chip 旁的 caret 打开菜单可切换预设/自定义阈值。 */}
      <LowCacheHitRateFilterControl
        active={lowCacheHitRateOnly}
        threshold={lowCacheHitRateThreshold}
        t={t}
        onToggleActive={onToggleLowCacheHitRateOnly}
        onThresholdChange={onLowCacheHitRateThresholdChange}
      />
      {isCompactLayout() && accountDisplayMode === 'full' && onSaveTitles && (
        <TitleImportButton
          rows={exportRows}
          save={onSaveTitles}
          label={t('monitoring.name_import')}
        />
      )}
      <DropdownMenu
        ariaLabel={t('usage_analytics.export')}
        triggerClassName="btn btn-secondary btn-sm"
        menuClassName={styles.realtimeExportMenu}
        triggerIcon={<IconDownload size={14} aria-hidden="true" />}
        triggerLabel={
          <>
            {t('usage_analytics.export')}
            <IconChevronDown size={13} aria-hidden="true" />
          </>
        }
        disabled={exportDisabled}
        items={[
          { key: 'csv', label: t('usage_stats.export_csv'), onClick: () => handleExport('csv') },
          { key: 'json', label: t('usage_stats.export_json'), onClick: () => handleExport('json') },
        ]}
      />
    </div>
  );
}

export function RealtimeEventsPanel({
  maskedKeyLabel,
  embedded = false,
  rows,
  pagination,
  pageSize,
  scopedFailureCount,
  failedOnlyActive,
  lowCacheHitRateOnly,
  lowCacheHitRateThreshold,
  eventsHasMore,
  eventsLoadingMore,
  eventsRetentionLimited,
  eventsTotalCount,
  eventsLoadedCount,
  overallLoading,
  hasPrices,
  accountDisplayMode,
  locale,
  emptyState,
  t,
  onToggleFailedOnly,
  onToggleLowCacheHitRateOnly,
  onLowCacheHitRateThresholdChange,
  onAccountDisplayModeChange,
  onPageChange,
  onPageSizeChange,
  onLoadMoreEvents,
  onSelectConversation,
  onSaveTitles,
}: RealtimeEventsPanelProps) {
  const [editor, setEditor] = useState<MonitoringEventRow | null>(null);
  const closeEditor = useCallback(() => setEditor(null), []);
  const canEditTitles = accountDisplayMode === 'full' && onSaveTitles;

  const tooltipIdPrefix = useId();
  const compactLayout = isCompactLayout();
  const columnCount = compactLayout ? 12 : 13;
  const showNotification = useNotificationStore((state) => state.showNotification);
  // 「查看原始请求」：以行的 core request_id 打开页内查看器 RequestLogViewer，
  // 由查看器命中 GET /request-log-by-id/{id} 取回原始 .log 文本并在网页端直接渲染 + 检索，
  // 顶部提供关键词高亮与上一处/下一处导航，底部保留「下载」。三态：无 request_id→不显示按钮
  // (下方 fallback 显示「不可溯源」)；加载中→占位；404/缺失/过保留期→查看器内报错且不登出。
  const [traceRow, setTraceRow] = useState<MonitoringEventRow | null>(null);
  const [requestLogId, setRequestLogId] = useState<string | null>(null);
  const closeRequestLogViewer = useCallback(() => {
    setRequestLogId(null);
  }, []);
  // 来源身份仍按既有优先级计算；对话属于单次请求的辅助上下文。
  const sourceApiKeyLabel = t('monitoring.column_source_api_key');
  // 精确复刻上游 seakee 默认：列头文案从"强度"改为"推理/服务"（i18n key 与上游一致，
  // 不走 shortLabel 兜底——上游同样直接 t()，因为这个 key 我们已在 4 个 locale 全部补齐）；
  // 但保留 fork 特有的 TableHeaderInfo 即时浮层（上游没有，用户要求保留）。
  const reasoningServiceLabel = t('monitoring.reasoning_service_short');
  // 单元格两行各自的标签（"思考" / "服务"），同样照抄上游 key 名与文案，用于拼出
  // "{标签}: {值}" 格式的恒显文本（见下方 tbody 渲染）。
  const realtimeReasoningLabel = t('monitoring.realtime_reasoning_label');
  const realtimeServiceLabel = t('monitoring.realtime_service_label');
  const recentStatusLabel = shortLabel(
    t,
    'monitoring.recent_status_short',
    'monitoring.recent_status'
  );
  const requestStatusLabel = shortLabel(
    t,
    'monitoring.request_status_short',
    'monitoring.request_status'
  );
  const successRateLabel = shortLabel(
    t,
    'monitoring.column_success_rate_short',
    'monitoring.column_success_rate'
  );
  const totalCallsLabel = shortLabel(
    t,
    'monitoring.total_calls_short',
    'monitoring.total_calls',
    'Calls'
  );
  const usageLabel = shortLabel(
    t,
    'monitoring.this_call_usage_short',
    'monitoring.this_call_usage'
  );
  const costLabel = shortLabel(t, 'monitoring.this_call_cost_short', 'monitoring.this_call_cost');
  const cacheHitRateLabel = shortLabel(
    t,
    'monitoring.column_cache_hit_rate_short',
    'monitoring.column_cache_hit_rate'
  );
  const handleCopyFailureDetails = async (text: string) => {
    const copied = await copyToClipboard(text);
    showNotification(
      t(copied ? 'notification.link_copied' : 'notification.copy_failed'),
      copied ? 'success' : 'error'
    );
  };
  // 全量筛选和分页总数由后端计算。本地复核仅用于旧服务仍返回未筛选行时的兼容。
  const displayedRows = lowCacheHitRateOnly
    ? pagination.pageItems.filter((row) => {
        const rate = computeCacheHitRate(row);
        return rate !== null && rate < lowCacheHitRateThreshold;
      })
    : pagination.pageItems;
  // 按当前页实际展示的标题分配列宽，避免未命名、待同步和脱敏行预留标题空间。
  const showConversationTitles =
    compactLayout &&
    accountDisplayMode === 'full' &&
    rows.some((row) => Boolean(row.conversationTitle?.trim()));
  const actions = (
    <RealtimeEventsPanelActions
      rowCount={rows.length}
      scopedFailureCount={scopedFailureCount}
      failedOnlyActive={failedOnlyActive}
      lowCacheHitRateOnly={lowCacheHitRateOnly}
      lowCacheHitRateThreshold={lowCacheHitRateThreshold}
      accountDisplayMode={accountDisplayMode}
      exportRows={rows}
      onSaveTitles={onSaveTitles}
      hasPrices={hasPrices}
      t={t}
      onToggleFailedOnly={onToggleFailedOnly}
      onToggleLowCacheHitRateOnly={onToggleLowCacheHitRateOnly}
      onLowCacheHitRateThresholdChange={onLowCacheHitRateThresholdChange}
      onAccountDisplayModeChange={onAccountDisplayModeChange}
    />
  );
  const streamHeaders = (
    <>
      <th className={styles.realtimeNumericColumn}>
        <TableHeaderInfo
          label={successRateLabel}
          info={t('monitoring.realtime_success_rate_hint')}
        />
      </th>
      <th className={styles.realtimeNumericColumn}>{totalCallsLabel}</th>
    </>
  );
  const content = (
    <>
      {/* 筛选 chip("仅显示失败" + "仅显示低命中率")统一由 masthead 工具条承载：
          embedded 模式下 MonitoringCenterPage 在页面级 masthead 渲染 RealtimeEventsPanelActions；
          非 embedded 模式(下方 MonitoringPanel)通过 `extra={actions}` 渲染同一份工具条。
          content 内不再单独放工具条，避免与 masthead 重复。 */}
      {compactLayout && canEditTitles && editor && (
        <TitleEditor row={editor} save={canEditTitles} close={closeEditor} />
      )}
      <div
        className={`${styles.tableWrapper} ${compactLayout ? styles.realtimeCompactScroll : ''}`}
        role={compactLayout ? 'region' : undefined}
        aria-label={compactLayout ? t('monitoring.log_rows') : undefined}
        aria-description={compactLayout ? t('monitoring.realtime_scroll_hint') : undefined}
        tabIndex={compactLayout ? 0 : undefined}
      >
        <table
          className={[
            styles.table,
            styles.realtimeTable,
            compactLayout ? styles.realtimeCompactTable : '',
            showConversationTitles ? styles.realtimeCompactWithTitle : '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          <colgroup>
            {Array.from({ length: columnCount }, (_, index) => (
              <col key={index} />
            ))}
          </colgroup>
          <thead>
            <tr>
              {/* 预览将时间放在首列，来源、Key 和对话在同一格。 */}
              {!compactLayout && <th>{sourceApiKeyLabel}</th>}
              <th>{t('monitoring.column_time')}</th>
              {compactLayout && (
                <th>{`${sourceApiKeyLabel} / ${t('monitoring.conversation')}`}</th>
              )}
              <th>
                {compactLayout
                  ? t('monitoring.column_model')
                  : `${t('monitoring.column_model')} / ${t('monitoring.conversation')}`}
              </th>
              <th>
                <TableHeaderInfo
                  label={reasoningServiceLabel}
                  info={t('monitoring.reasoning_tier_hint')}
                />
              </th>
              <th title={t('monitoring.recent_pattern_hint')}>{recentStatusLabel}</th>
              <th>{requestStatusLabel}</th>
              {streamHeaders}
              {!compactLayout && (
                <th className={styles.realtimeNumericColumn}>{t('monitoring.column_output_tps')}</th>
              )}
              <th className={styles.realtimeLatencyColumn}>
                {compactLayout ? (
                  <TableHeaderInfo
                    label={t('monitoring.timing')}
                    info={[
                      t('monitoring.realtime_first_response_hint'),
                      t('monitoring.timing_hint'),
                      t('monitoring.realtime_output_speed_hint'),
                    ].join(' ')}
                  />
                ) : (
                <span className={styles.realtimeLatencyHeader}>
                  <span className={styles.realtimeMetricLeft}>
                    <TableHeaderInfo
                      label={t('monitoring.realtime_first_response_short')}
                      info={t('monitoring.realtime_first_response_hint')}
                    />
                  </span>
                  <span className={styles.realtimeMetricSeparator}>｜</span>
                  <span className={styles.realtimeMetricRight}>
                    {t('monitoring.elapsed_short')}
                  </span>
                </span>
                )}
              </th>
              <th>
                {compactLayout ? (
                  <span className={styles.tokenHeader}>
                    <TableHeaderInfo
                      label="Token"
                      info={t('monitoring.realtime_compact_usage_hint')}
                    />
                    <span>
                      <b className={styles.tokenMiss}>I</b> {t('monitoring.realtime_cache_miss')}
                    </span>
                    <span>
                      <b className={styles.tokenHit}>C</b> {t('monitoring.realtime_cache_hit')}
                    </span>
                    <span>
                      <b className={styles.tokenOutput}>O</b> {t('monitoring.output_tokens_short')}
                    </span>
                  </span>
                ) : (
                  <TableHeaderInfo label={usageLabel} info={t('monitoring.realtime_usage_hint')} />
                )}
              </th>
              {/* 缓存命中率紧跟"本次用量"列：命中率由该列 token 派生，相邻语义最贴近。 */}
              <th className={styles.realtimeNumericColumn}>
                <TableHeaderInfo
                  label={cacheHitRateLabel}
                  info={t('monitoring.realtime_cache_hit_rate_hint')}
                />
              </th>
              <th className={`${styles.realtimeNumericColumn} ${styles.realtimeCostCell}`}>
                {costLabel}
              </th>
            </tr>
          </thead>
          <tbody>
            {displayedRows.map((row) => {
              const source = buildRealtimeSourceDisplay(row, t, accountDisplayMode);
              // 脱敏时只显示安全邮箱。渠道名可能和提供方同名，不能再占掉邮箱的空间。
              const maskedEmail = compactLayout && accountDisplayMode === 'masked'
                ? maskAccountEmail(readEmailLike(row.account))
                : '';
              const sourceDisplay = maskedEmail
                ? { ...source, primary: maskedEmail, accountEmailMasked: maskedEmail, meta: '' }
                : source;
              // 提供方已作为来源主名称兜底时，不在模型下重复展示。
              const provider = compactLayout ? formatReadableText(row.provider) : '';
              const modelProvider = provider && provider !== sourceDisplay.primary ? provider : undefined;
              const apiKeyDisplay = buildRealtimeApiKeyDisplay(row, t);
              const accountMeta = sourceDisplay.accountEmail ? (
                <AccountEmailReveal
                  email={sourceDisplay.accountEmail}
                  masked={sourceDisplay.accountEmailMasked}
                  displayMode={accountDisplayMode}
                  revealWhenMasked={false}
                  openDelayMs={SOURCE_REVEAL_OPEN_DELAY_MS}
                  className={styles.realtimeAccountEmail}
                  testId={`${tooltipIdPrefix}-account-email-${row.id}`}
                />
              ) : sourceDisplay.meta ? (
                <small>{sourceDisplay.meta}</small>
              ) : null;
              const anonymousKey = maskedKeyLabel?.(row.apiKeyHash) ?? `${t('monitoring.realtime_api_key_label')}: ******`;
              const apiKeyMeta = apiKeyDisplay ? accountDisplayMode === 'masked' ? (
                <small className={styles.realtimeApiKeyLine}>{anonymousKey}</small>
              ) : (
                <RealtimeApiKeyValueCell
                  text={`${t('monitoring.realtime_api_key_label')}: ${apiKeyDisplay.display}`}
                  tooltipLines={apiKeyDisplay.titleParts}
                  tooltipId={`${tooltipIdPrefix}-apikey-tooltip-${row.id}`}
                />
              ) : null;
              const showResolvedModel =
                row.resolvedModel &&
                row.resolvedModel.trim() &&
                row.resolvedModel.trim() !== row.model;
              const reasoningEffort = formatOptionalText(row.reasoningEffort);
              const serviceTier = formatOptionalText(row.serviceTier);
              const codexFastDisplay = buildCodexFastDisplay(row, t);
              const failureDetails = buildFailureDetails(row, t, locale);
              const failureTooltipId = failureDetails
                ? `${tooltipIdPrefix}-failure-tooltip-${row.id}`
                : undefined;
              const timeParts = formatRealtimeDateParts(row.timestampMs, locale);
              const recent = row.recentPattern.slice(-5);
              const recentLabel = t('monitoring.recent_pattern_summary', {
                total: recent.length, failed: recent.filter((success) => !success).length,
              });
              const hasTtftMs = row.ttftMs !== null && row.ttftMs !== undefined;
              const ttftToneClass = getRealtimeDurationToneClass(row.ttftMs);
              const latencyToneClass = getRealtimeDurationToneClass(row.latencyMs);
              const cacheHitRate = computeCacheHitRate(row);
              const cacheHitRateToneClass = getRealtimeCacheHitRateToneClass(cacheHitRate);
              const text = row.conversationTitle || t(row.sessionId?.startsWith('claude:')
                ? 'monitoring.claude_title_pending' : 'monitoring.conversation_pending');
              const conversationMeta = compactLayout && canEditTitles && row.sessionId &&
                /^(?:codex|claude):[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(row.sessionId) ? (
                <TitleLine row={row} edit={() => setEditor(row)}>
                  <RealtimeTextCell
                    text={text}
                    className={styles.realtimeConversationName}
                    tooltipId={`${tooltipIdPrefix}-conversation-tooltip-${row.id}`}
                    tooltipLines={[text, t('monitoring.name_filter')]}
                    ariaLabel={text + ' · ' + t('monitoring.name_filter')}
                    onSelect={() => { if (row.sessionId) onSelectConversation?.(row.sessionId, text); }}
                    testId="realtime-conversation-title"
                  />
                </TitleLine>
              ) : (accountDisplayMode === 'masked' && (row.conversationTitle || row.sessionId) ? (
                <span className={styles.realtimeConversationName} data-testid="realtime-conversation-title">
                  {`${t('monitoring.conversation')}: ******`}
                </span>
              ) : row.conversationTitle ? (
                <RealtimeTextCell
                  text={`${t('monitoring.conversation')}: ${row.conversationTitle}`}
                  className={styles.realtimeConversationName}
                  tooltipId={`${tooltipIdPrefix}-conversation-tooltip-${row.id}`}
                  tooltipLines={[`${t('monitoring.conversation')}: ${row.conversationTitle}`]}
                  testId="realtime-conversation-title"
                />
              ) : row.sessionId ? (
                <small title={t('monitoring.conversation_pending_hint')}>
                  {t('monitoring.conversation_pending')}
                </small>
              ) : null);
              const compactKeyText = `${t('monitoring.realtime_api_key_label')}: ${apiKeyDisplay?.compactDisplay || '—'}`;
              const sourceCell = compactLayout ? (
                <td data-testid="realtime-caller-cell">
                  <RealtimeCompactSourceCell
                    row={row}
                    source={modelProvider ? { ...sourceDisplay, meta: '' } : sourceDisplay}
                    accountDisplayMode={accountDisplayMode}
                    tooltipId={tooltipIdPrefix}
                  >
                    {accountDisplayMode === 'masked' ? (
                      <span className={styles.realtimeConversationName} data-testid="realtime-api-key">
                        {anonymousKey}
                      </span>
                    ) : (
                      <RealtimeTextCell
                        text={compactKeyText}
                        className={styles.realtimeConversationName}
                        tooltipId={`${tooltipIdPrefix}-caller-key-tooltip-${row.id}`}
                        tooltipLines={[compactKeyText, ...(apiKeyDisplay?.titleParts.slice(1) ?? [])]}
                        testId="realtime-api-key"
                      />
                    )}
                    {conversationMeta || (
                      <RealtimeTextCell
                        text={`${t('monitoring.conversation')}: —`}
                        className={styles.realtimeConversationName}
                        tooltipId={`${tooltipIdPrefix}-no-session-${row.id}`}
                        tooltipLines={[t('monitoring.conversation_no_session_hint')]}
                      />
                    )}
                  </RealtimeCompactSourceCell>
                </td>
              ) : (
                <td>
                  <div className={styles.logTypeCell}>
                    <div
                      className={`${styles.primaryCell} ${styles.realtimeSourceCell}`}
                      title={sourceDisplay.title}
                    >
                      <RealtimeTextCell
                        text={sourceDisplay.primary}
                        tooltipId={`${tooltipIdPrefix}-source-tooltip-${row.id}`}
                      />
                      {accountMeta}
                      {apiKeyMeta}
                    </div>
                  </div>
                </td>
              );
              // 时间保留完整日期/时刻；hover/focus 用溢出感知浮层展示完整时间戳。
              const streamMetrics = (
                <>
                  <td
                    className={[
                      styles.realtimeNumericColumn,
                      row.successRate >= 0.95
                        ? styles.goodText
                        : row.successRate >= 0.85
                          ? styles.warnText
                          : styles.badText,
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    {formatPercent(row.successRate)}
                  </td>
                  <td className={styles.realtimeNumericColumn}>
                    {formatCompactNumber(row.requestCount)}
                  </td>
                </>
              );
              const timeCell = (
                <td>
                  <RealtimeTimeCell
                    dateText={timeParts.date}
                    timeText={timeParts.time}
                    tooltipId={`${tooltipIdPrefix}-time-tooltip-${row.id}`}
                  />
                </td>
              );
              return (
                <tr key={row.id} className={row.failed ? styles.logRowFailed : undefined}>
                  {compactLayout ? (
                    <>
                      {timeCell}
                      {sourceCell}
                    </>
                  ) : (
                    <>
                      {sourceCell}
                      {timeCell}
                    </>
                  )}
                  <td>
                    {/* 模型名较长时被 .realtimeModelText 的 12% 列宽 nowrap 省略号截断；
                        全名展示改走溢出感知浮层(见 RealtimeModelCell)，不再用原生 title=
                        (浏览器原生 tooltip 有 ~0.5-1s 不可控延迟)。 */}
                    <div className={styles.primaryCell}>
                      <RealtimeModelCell
                        model={row.model}
                        resolvedModel={showResolvedModel ? row.resolvedModel : undefined}
                        provider={modelProvider}
                        tooltipId={`${tooltipIdPrefix}-model-tooltip-${row.id}`}
                      />
                      {!compactLayout ? conversationMeta : null}
                    </div>
                  </td>
                  <td title={buildReasoningTierNativeTitle(row)}>
                    {/* 前两行恒定显示客户端请求的思考强度和服务档位；Codex 有
                        fast_context 时追加 core 最终出站极速来源或拦截结果徽标。 */}
                    <div className={styles.primaryCell}>
                      <span className={styles.realtimeReasoningValue}>
                        {`${realtimeReasoningLabel}: ${reasoningEffort !== '-' ? reasoningEffort : REASONING_TIER_PLACEHOLDER}`}
                      </span>
                      <span className={styles.realtimeServiceValue}>
                        {`${realtimeServiceLabel}: ${serviceTier !== '-' ? serviceTier : REASONING_TIER_PLACEHOLDER}`}
                      </span>
                      {codexFastDisplay ? (
                        <span
                          className={`${styles.realtimeFastBadge} ${
                            codexFastDisplay.blocked ? styles.realtimeFastBadgeBlocked : ''
                          }`}
                          title={codexFastDisplay.title}
                        >
                          {codexFastDisplay.label}
                        </span>
                      ) : null}
                    </div>
                  </td>
                  <td>
                    <div className={styles.recentStatusCell} role="img" aria-label={recentLabel} title={recentLabel}>
                      {recent.length ? <RecentPattern pattern={recent} variant="plain" /> : '--'}
                    </div>
                  </td>
                  <td>
                    <div
                      className={`${styles.primaryCell} ${compactLayout ? styles.realtimeCompactStatus : ''}`}
                    >
                      {failureDetails ? (
                        <RealtimeFailureStatus
                          details={failureDetails}
                          tooltipId={failureTooltipId ?? `${tooltipIdPrefix}-failure-tooltip`}
                          t={t}
                          onCopy={handleCopyFailureDetails}
                        />
                      ) : (
                        <span
                          className={[
                            styles.realtimeRequestStatus,
                            row.failed
                              ? styles.realtimeRequestStatusBad
                              : styles.realtimeRequestStatusGood,
                          ]
                            .filter(Boolean)
                            .join(' ')}
                        >
                          {row.failed
                            ? t('monitoring.result_failed')
                            : t('monitoring.result_success')}
                        </span>
                      )}
                      <div className={styles.realtimeRequestActions}>
                        <button
                          type="button"
                          className={styles.realtimeRequestLogTrigger}
                          onClick={() => setTraceRow(row)}
                          aria-label={t('performance.traceTitle')}
                          title={t('performance.traceTitle')}
                          data-testid={`${tooltipIdPrefix}-request-trace-${row.id}`}
                        >
                          <IconChartLine size={14} aria-hidden="true" />
                        </button>
                        {row.requestId ? (
                          <button
                            type="button"
                            className={styles.realtimeRequestLogTrigger}
                            onClick={() => setRequestLogId(row.requestId ?? null)}
                            aria-label={t('monitoring.realtime_request_log_action')}
                            title={t('monitoring.realtime_request_log_action_hint', {
                              id: row.requestId,
                            })}
                            data-testid={`${tooltipIdPrefix}-request-raw-${row.id}`}
                          >
                            <IconFileText size={14} aria-hidden="true" />
                          </button>
                        ) : (
                          <span
                            className={styles.realtimeRequestLogUntraceable}
                            role="img"
                            aria-label={t('monitoring.realtime_request_log_untraceable')}
                            title={t('monitoring.realtime_request_log_untraceable_hint')}
                          >
                            <IconFileText size={14} aria-hidden="true" />
                          </span>
                        )}
                      </div>
                    </div>
                  </td>
                  {streamMetrics}
                  {!compactLayout && (
                    <td className={styles.realtimeNumericColumn}>
                      <span className={styles.realtimeTpsCell}>
                        {formatTokensPerSecond(row.tokensPerSecond, locale)}
                      </span>
                    </td>
                  )}
                  <td className={styles.realtimeLatencyColumn}>
                    {compactLayout ? (
                      <RealtimeTiming row={row} locale={locale} t={t} />
                    ) : (
                    <div className={styles.realtimeMetricCell}>
                      <span
                        className={[
                          styles.realtimeMetricText,
                          styles.realtimeMetricLeft,
                          ttftToneClass,
                        ]
                          .filter(Boolean)
                          .join(' ')}
                      >
                        {hasTtftMs ? formatRealtimeCompactDuration(row.ttftMs, locale) : '--'}
                      </span>
                      <span className={styles.realtimeMetricSeparator}>｜</span>
                      <span
                        className={[
                          styles.realtimeMetricText,
                          styles.realtimeMetricRight,
                          latencyToneClass,
                        ]
                          .filter(Boolean)
                          .join(' ')}
                      >
                        {formatRealtimeCompactDuration(row.latencyMs, locale)}
                      </span>
                    </div>
                    )}
                  </td>
                  <td>
                    {compactLayout ? (
                      <RealtimeCompactUsageCell
                        row={row}
                        locale={locale}
                        t={t}
                        tooltipId={`${tooltipIdPrefix}-usage-${row.id}`}
                      />
                    ) : (
                      <div className={styles.primaryCell}>
                        <span>{formatCompactNumber(row.totalTokens)}</span>
                        <small>{buildRealtimeTokenSummary(row, t)}</small>
                      </div>
                    )}
                  </td>
                  <td
                    className={[styles.realtimeNumericColumn, cacheHitRateToneClass]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    {cacheHitRate === null ? '--' : formatPercent(cacheHitRate)}
                  </td>
                  <td
                    className={`${styles.realtimeNumericColumn} ${styles.realtimeCostCell}`}
                    title={!compactLayout && hasPrices ? formatUsd(row.totalCost) : undefined}
                  >
                    {compactLayout ? (
                      <RealtimeCompactCost
                        row={row}
                        t={t}
                        tooltipId={`${tooltipIdPrefix}-cost-tooltip-${row.id}`}
                      />
                    ) : hasPrices ? formatUsd(row.totalCost) : '--'}
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 ? (
              <tr>
                <td colSpan={columnCount}>{emptyState}</td>
              </tr>
            ) : null}
            {rows.length > 0 && displayedRows.length === 0 ? (
              <tr>
                <td colSpan={columnCount}>{emptyState}</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      <PaginationControls
        count={rows.length}
        currentPage={pagination.currentPage}
        totalPages={pagination.totalPages}
        startItem={pagination.startItem}
        endItem={pagination.endItem}
        pageSize={pageSize}
        pageSizeOptions={REALTIME_PAGE_SIZE_OPTIONS}
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
        t={t}
      />
      {rows.length > 0 ? (
        <div className={styles.loadMoreEventsBar}>
          <span className={styles.loadMoreEventsSummary}>
            {eventsRetentionLimited
              ? t('monitoring.events_retention_limited', {
                  loaded: eventsLoadedCount,
                  total: eventsTotalCount,
                })
              : eventsHasMore
                ? t('monitoring.events_loaded_summary', {
                    loaded: eventsLoadedCount,
                    total: eventsTotalCount,
                  })
                : t('monitoring.events_all_loaded', { total: eventsTotalCount })}
          </span>
          {eventsHasMore ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={onLoadMoreEvents}
              disabled={eventsLoadingMore || overallLoading}
            >
              {eventsLoadingMore ? t('common.loading') : t('monitoring.load_more_events')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {traceRow ? <RequestTracePanel row={traceRow} onClose={() => setTraceRow(null)} /> : null}
      <RequestLogViewer
        open={Boolean(requestLogId)}
        requestId={requestLogId}
        t={t}
        onClose={closeRequestLogViewer}
        onNotify={showNotification}
      />
    </>
  );

  if (embedded) {
    return content;
  }

  return (
    <MonitoringPanel
      title={t('monitoring.realtime_table_title')}
      subtitle={t('monitoring.realtime_table_desc')}
      className={styles.realtimePanel}
      extra={actions}
    >
      {content}
    </MonitoringPanel>
  );
}
