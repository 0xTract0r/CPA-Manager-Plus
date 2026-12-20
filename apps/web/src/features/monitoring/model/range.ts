import { formatDayAxisUtc8, getUtc8Parts } from '@/utils/datetime';
import {
  getAllTimeRangeBounds,
  getQuickRollingRangeBounds,
  getUsageVisibleRangeBounds,
  isQuickRollingRange,
} from '@/components/usage/timeRangePresets';
import type { MonitoringCustomTimeRange, MonitoringTimeRange } from './types';

export const padNumber = (value: number) => String(value).padStart(2, '0');

// 图表按「天」分桶的 key，走全局时区（默认 UTC+8），使分桶/日轴标签与全站展示一致，
// 不再跟随浏览器本地时区。格式仍为 `YYYY-MM-DD`（formatDayAxisUtc8 用 en-CA 保证顺序）。
export const buildLocalDayKey = (timestampMs: number) => formatDayAxisUtc8(timestampMs) || '';

// 小时轴标签 `HH:00`，走全局时区（默认 UTC+8），替换手工 getHours（读浏览器本地时区）。
export const buildHourLabel = (timestampMs: number) => {
  const parts = getUtc8Parts(timestampMs);
  return `${parts ? parts.hour : '00'}:00`;
};

export const buildDayLabel = (dayKey: string) => dayKey.slice(5).replace('-', '/');

const isValidCustomTimeRange = (
  range: MonitoringCustomTimeRange | null | undefined
): range is MonitoringCustomTimeRange =>
  Boolean(
    range &&
      Number.isFinite(range.startMs) &&
      Number.isFinite(range.endMs) &&
      range.startMs < range.endMs
  );

// 统一到共享的 hybrid 值空间后：custom 档沿用调用方传入的自定义范围（缺失/非法返回 null）；
// 一键滚动快捷档(1h/3h/24h/7d/14d/30d)走 getQuickRollingRangeBounds 的滚动语义
// [nowMs - N, nowMs]；其余日历预设委托 getUsageVisibleRangeBounds(today/yesterday/this_week/
// this_month)。返回值仍用监控页的 startMs/endMs 命名习惯。
export const getRangeBounds = (
  range: MonitoringTimeRange,
  nowMs: number,
  customRange?: MonitoringCustomTimeRange | null
) => {
  if (range === 'custom') {
    return isValidCustomTimeRange(customRange)
      ? { startMs: customRange.startMs, endMs: customRange.endMs }
      : null;
  }
  if (range === 'all') {
    // 'all'（全部时间）：[1ms, nowMs]。useMonitoringData 侧仍按 startMs>0 钳制，等价于不设下限。
    return getAllTimeRangeBounds(nowMs);
  }
  if (isQuickRollingRange(range)) {
    return getQuickRollingRangeBounds(range, nowMs);
  }
  return getUsageVisibleRangeBounds(range, nowMs);
};

const DAY_MS = 24 * 60 * 60 * 1000;

// 短窗(today/yesterday 及 1h/3h/24h 滚动档)走小时轴；custom 档在同一本地自然日内，或
// 跨度不超过 24h 时，也走小时轴，否则按天分桶。7d/14d/30d、this_week/this_month 跨多日，
// 默认按天分桶。
export const shouldUseHourlyTimeline = (
  range: MonitoringTimeRange,
  customRange?: MonitoringCustomTimeRange | null
) =>
  range === '1h' ||
  range === '3h' ||
  range === '24h' ||
  range === 'today' ||
  range === 'yesterday' ||
  (range === 'custom' &&
    isValidCustomTimeRange(customRange) &&
    (buildLocalDayKey(customRange.startMs) === buildLocalDayKey(customRange.endMs) ||
      customRange.endMs - customRange.startMs <= DAY_MS));
