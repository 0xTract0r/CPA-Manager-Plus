export type UsageVisibleTimeRange = 'today' | 'yesterday' | 'this_week' | 'this_month' | 'custom';

export type CustomQuickTimeRange = '24h' | '7d' | '30d' | '6m';

export type UsageTimeRangeBounds = {
  startMs: number;
  endMs: number;
};

export const VISIBLE_TIME_RANGES = [
  'today',
  'yesterday',
  'this_week',
  'this_month',
  'custom',
] as const;

export const CUSTOM_QUICK_TIME_RANGES = ['24h', '7d', '30d', '6m'] as const;

export const DEFAULT_VISIBLE_TIME_RANGE: UsageVisibleTimeRange = 'today';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const padTimeUnit = (value: number) => String(value).padStart(2, '0');

export const formatDateTimeLocalInput = (timestampMs: number) => {
  const date = new Date(timestampMs);
  return `${date.getFullYear()}-${padTimeUnit(date.getMonth() + 1)}-${padTimeUnit(date.getDate())}T${padTimeUnit(date.getHours())}:${padTimeUnit(date.getMinutes())}`;
};

export const parseDateTimeLocalInput = (value: string): number | null => {
  if (!value) return null;
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
};

export const getLocalDayStartMs = (nowMs: number) => {
  const date = new Date(nowMs);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
};

export const getPreviousLocalDayStartMs = (nowMs: number) => {
  const date = new Date(getLocalDayStartMs(nowMs));
  date.setDate(date.getDate() - 1);
  return date.getTime();
};

export const getLocalWeekStartMs = (nowMs: number) => {
  const date = new Date(getLocalDayStartMs(nowMs));
  const day = date.getDay();
  const daysSinceMonday = (day + 6) % 7;
  date.setDate(date.getDate() - daysSinceMonday);
  return date.getTime();
};

export const getLocalMonthStartMs = (nowMs: number) => {
  const date = new Date(nowMs);
  return new Date(date.getFullYear(), date.getMonth(), 1, 0, 0, 0, 0).getTime();
};

/** Subtracts calendar months while clamping the day to the target month's last day. */
export const subtractCalendarMonths = (nowMs: number, months: number) => {
  const date = new Date(nowMs);
  const targetMonthIndex = date.getMonth() - months;
  const targetYear = date.getFullYear() + Math.floor(targetMonthIndex / 12);
  const targetMonth = ((targetMonthIndex % 12) + 12) % 12;
  const lastDayOfTargetMonth = new Date(targetYear, targetMonth + 1, 0).getDate();
  return new Date(
    targetYear,
    targetMonth,
    Math.min(date.getDate(), lastDayOfTargetMonth),
    date.getHours(),
    date.getMinutes(),
    date.getSeconds(),
    date.getMilliseconds()
  ).getTime();
};

export const getCustomQuickRangeBounds = (
  preset: CustomQuickTimeRange,
  nowMs: number
): UsageTimeRangeBounds => {
  switch (preset) {
    case '24h':
      return { startMs: nowMs - DAY_MS, endMs: nowMs };
    case '7d':
      return { startMs: nowMs - 7 * DAY_MS, endMs: nowMs };
    case '30d':
      return { startMs: nowMs - 30 * DAY_MS, endMs: nowMs };
    case '6m':
    default:
      return { startMs: subtractCalendarMonths(nowMs, 6), endMs: nowMs };
  }
};

export const isVisibleTimeRange = (value: unknown): value is UsageVisibleTimeRange =>
  typeof value === 'string' && (VISIBLE_TIME_RANGES as readonly string[]).includes(value);

export const isValidUsageTimeRangeBounds = (
  bounds: UsageTimeRangeBounds | null | undefined
): bounds is UsageTimeRangeBounds =>
  Boolean(
    bounds &&
      Number.isFinite(bounds.startMs) &&
      Number.isFinite(bounds.endMs) &&
      bounds.startMs < bounds.endMs
  );

export const getUsageVisibleRangeBounds = (
  range: Exclude<UsageVisibleTimeRange, 'custom'>,
  nowMs: number
): UsageTimeRangeBounds => {
  switch (range) {
    case 'yesterday': {
      const todayStartMs = getLocalDayStartMs(nowMs);
      return { startMs: getPreviousLocalDayStartMs(nowMs), endMs: todayStartMs };
    }
    case 'this_week':
      return { startMs: getLocalWeekStartMs(nowMs), endMs: nowMs };
    case 'this_month':
      return { startMs: getLocalMonthStartMs(nowMs), endMs: nowMs };
    case 'today':
    default:
      return { startMs: getLocalDayStartMs(nowMs), endMs: nowMs };
  }
};

// 顶部一键滚动快捷档（hybrid 时间范围控件）：监控页/用量分析页把这些常用滚动窗口做成
// 一行可点 chip，不必再进「自定义」弹层。语义是纯滚动 [nowMs - N, nowMs]，与
// shared/model/timeRange 的相对滚动档一致；选中后仍每次刷新按 nowMs 重新计算边界，
// 不是弹层里那种「点一次就冻结绝对边界」的 custom。
export type UsageQuickRollingRange = '1h' | '3h' | '24h' | '7d' | '14d' | '30d';

export const USAGE_QUICK_ROLLING_RANGES = ['1h', '3h', '24h', '7d', '14d', '30d'] as const;

// 控件对外暴露的「可选时间范围值」= 日历可见预设 ∪ 一键滚动快捷档 ∪ 'all'（全部时间）。
// 这是类型层的「超集」：历史持久化/URL 可能出现 1h/3h/14d/this_week/this_month 等值，边界
// 计算仍能处理；但实际展示给用户的档位由下方 UNIFIED_TIME_RANGE_VALUES（精简后的单组 7 档）决定。
export type UsageTimeRangeValue = UsageVisibleTimeRange | UsageQuickRollingRange | 'all';

const QUICK_ROLLING_RANGE_SET: ReadonlySet<string> = new Set(USAGE_QUICK_ROLLING_RANGES);

export const isQuickRollingRange = (value: unknown): value is UsageQuickRollingRange =>
  typeof value === 'string' && QUICK_ROLLING_RANGE_SET.has(value);

export const isUsageTimeRangeValue = (value: unknown): value is UsageTimeRangeValue =>
  isVisibleTimeRange(value) || isQuickRollingRange(value) || value === 'all';

// 精简后的统一时间范围档位：监控页/用量分析页原先是「顶部一行滚动快捷档 + 一行日历预设」
// 两组共 8~11 档，过载。现收敛为单组一行、滚动与日历混合的常用档（约 7 档），监控页与用量
// 分析页共用同一顺序，仅默认档不同（监控页 24h、用量页 7d）。去掉 1h/3h/14d/this_week/
// this_month，恢复 'all'（全部时间）为一等档位。
export const UNIFIED_TIME_RANGE_VALUES = [
  '24h',
  'today',
  'yesterday',
  '7d',
  '30d',
  'all',
  'custom',
] as const;

export type UnifiedTimeRangeValue = (typeof UNIFIED_TIME_RANGE_VALUES)[number];

const UNIFIED_TIME_RANGE_SET: ReadonlySet<string> = new Set(UNIFIED_TIME_RANGE_VALUES);

export const isUnifiedTimeRangeValue = (value: unknown): value is UnifiedTimeRangeValue =>
  typeof value === 'string' && UNIFIED_TIME_RANGE_SET.has(value);

// 'all'（全部时间）的边界：起点固定为 1ms（epoch 之后，保证有限且 > 0，兼容监控页 startMs>0
// 钳制与用量分析页请求层 isFiniteTimestamp/fromMs>0 的前置校验），终点为 nowMs。等价于「不设
// 下限」，但避免 -Infinity 破坏 JSON 请求体或被请求层直接丢弃。
export const getAllTimeRangeBounds = (nowMs: number): UsageTimeRangeBounds => ({
  startMs: 1,
  endMs: nowMs,
});

// 滚动快捷档的边界：[nowMs - N, nowMs]。调用方按数据刷新时间戳传入 nowMs，保证同一次
// 渲染内所有时间计算基于同一锚点、可测试、可重放。
export const getQuickRollingRangeBounds = (
  preset: UsageQuickRollingRange,
  nowMs: number
): UsageTimeRangeBounds => {
  switch (preset) {
    case '1h':
      return { startMs: nowMs - HOUR_MS, endMs: nowMs };
    case '3h':
      return { startMs: nowMs - 3 * HOUR_MS, endMs: nowMs };
    case '24h':
      return { startMs: nowMs - DAY_MS, endMs: nowMs };
    case '7d':
      return { startMs: nowMs - 7 * DAY_MS, endMs: nowMs };
    case '14d':
      return { startMs: nowMs - 14 * DAY_MS, endMs: nowMs };
    case '30d':
    default:
      return { startMs: nowMs - 30 * DAY_MS, endMs: nowMs };
  }
};

export type LegacyCustomTimeRangeKey = '24h' | '7d' | '30d';

export const LEGACY_CUSTOM_TIME_RANGE_PRESETS: readonly LegacyCustomTimeRangeKey[] = [
  '24h',
  '7d',
  '30d',
] as const;

export const isLegacyCustomTimeRange = (value: unknown): value is LegacyCustomTimeRangeKey =>
  typeof value === 'string' &&
  (LEGACY_CUSTOM_TIME_RANGE_PRESETS as readonly string[]).includes(value);

export type LegacyUsageTimeRangeMigration = {
  timeRange: UsageTimeRangeValue;
  customRange: UsageTimeRangeBounds | null;
};

// 已下线档位 → 精简后保留档位的就近映射。精简把 1h/3h/14d/this_week/this_month 移出展示，
// 持久化/URL 里的旧值不该直接回退到默认，而是映射到语义最接近的保留档，避免用户的选择被粗暴清零。
const REMOVED_TIME_RANGE_ALIASES: Record<string, UnifiedTimeRangeValue> = {
  '1h': '24h',
  '3h': '24h',
  '14d': '30d',
  this_week: '7d',
  this_month: '30d',
};

/**
 * Migrates persisted or URL time range values onto the simplified single-group value space
 * (`24h`/`today`/`yesterday`/`7d`/`30d`/`all`/`custom`). Retired presets map to the nearest
 * kept preset (`1h`/`3h`→`24h`, `14d`→`30d`, `this_week`→`7d`, `this_month`→`30d`); `all` is
 * now first-class. Unknown values return `null` so the caller falls back to its own default.
 * `nowMs` is retained for signature stability and future rolling migrations.
 */
export const migrateLegacyUsageTimeRange = (
  value: unknown,
  _nowMs: number
): LegacyUsageTimeRangeMigration | null => {
  if (isUnifiedTimeRangeValue(value)) {
    return { timeRange: value, customRange: null };
  }
  if (typeof value === 'string' && value in REMOVED_TIME_RANGE_ALIASES) {
    return { timeRange: REMOVED_TIME_RANGE_ALIASES[value], customRange: null };
  }
  return null;
};

export type CustomRangeValidationError = 'required' | 'invalid' | null;

export const validateCustomRangeInputs = (
  startInput: string,
  endInput: string
): CustomRangeValidationError => {
  const startMs = parseDateTimeLocalInput(startInput);
  const endMs = parseDateTimeLocalInput(endInput);
  if (startMs === null || endMs === null) return 'required';
  if (startMs >= endMs) return 'invalid';
  return null;
};
