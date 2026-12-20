import { describe, expect, it } from 'vitest';
import {
  DEFAULT_VISIBLE_TIME_RANGE,
  formatDateTimeLocalInput,
  getCustomQuickRangeBounds,
  getLocalMonthStartMs,
  getLocalWeekStartMs,
  getUsageVisibleRangeBounds,
  migrateLegacyUsageTimeRange,
  parseDateTimeLocalInput,
  subtractCalendarMonths,
  validateCustomRangeInputs,
} from './timeRangePresets';

describe('timeRangePresets', () => {
  it('defaults to today', () => {
    expect(DEFAULT_VISIBLE_TIME_RANGE).toBe('today');
  });

  it('computes today and yesterday boundaries in local time', () => {
    const nowMs = new Date(2026, 7, 28, 15, 30, 0, 0).getTime();
    const todayStart = new Date(2026, 7, 28, 0, 0, 0, 0).getTime();
    expect(getUsageVisibleRangeBounds('today', nowMs)).toEqual({
      startMs: todayStart,
      endMs: nowMs,
    });
    expect(getUsageVisibleRangeBounds('yesterday', nowMs)).toEqual({
      startMs: new Date(2026, 7, 27, 0, 0, 0, 0).getTime(),
      endMs: todayStart,
    });
  });

  it('starts this_week on Monday, including on Sunday', () => {
    const wednesday = new Date(2026, 7, 26, 10, 0, 0, 0).getTime();
    expect(getLocalWeekStartMs(wednesday)).toBe(new Date(2026, 7, 24, 0, 0, 0, 0).getTime());

    // 2026-08-30 is a Sunday: ISO week starts Monday 2026-08-24.
    const sunday = new Date(2026, 7, 30, 23, 59, 0, 0).getTime();
    expect(getUsageVisibleRangeBounds('this_week', sunday)).toEqual({
      startMs: new Date(2026, 7, 24, 0, 0, 0, 0).getTime(),
      endMs: sunday,
    });

    const monday = new Date(2026, 7, 24, 8, 0, 0, 0).getTime();
    expect(getLocalWeekStartMs(monday)).toBe(new Date(2026, 7, 24, 0, 0, 0, 0).getTime());
  });

  it('starts this_month on the first local day of the month', () => {
    const nowMs = new Date(2026, 7, 28, 15, 30, 0, 0).getTime();
    expect(getLocalMonthStartMs(nowMs)).toBe(new Date(2026, 7, 1, 0, 0, 0, 0).getTime());
    expect(getUsageVisibleRangeBounds('this_month', nowMs)).toEqual({
      startMs: new Date(2026, 7, 1, 0, 0, 0, 0).getTime(),
      endMs: nowMs,
    });
  });

  it('computes rolling quick-select bounds', () => {
    const nowMs = new Date(2026, 7, 28, 15, 30, 0, 0).getTime();
    const dayMs = 24 * 60 * 60 * 1000;
    expect(getCustomQuickRangeBounds('24h', nowMs)).toEqual({ startMs: nowMs - dayMs, endMs: nowMs });
    expect(getCustomQuickRangeBounds('7d', nowMs)).toEqual({
      startMs: nowMs - 7 * dayMs,
      endMs: nowMs,
    });
    expect(getCustomQuickRangeBounds('30d', nowMs)).toEqual({
      startMs: nowMs - 30 * dayMs,
      endMs: nowMs,
    });
  });

  it('clamps 6m month-end day to the target month last day', () => {
    const aug31 = new Date(2026, 7, 31, 9, 15, 30, 250).getTime();
    const result = subtractCalendarMonths(aug31, 6);
    expect(new Date(result)).toEqual(new Date(2026, 1, 28, 9, 15, 30, 250));

    const aug31LeapTarget = new Date(2027, 7, 31, 9, 15, 0, 0).getTime();
    expect(new Date(subtractCalendarMonths(aug31LeapTarget, 6))).toEqual(
      new Date(2027, 1, 28, 9, 15, 0, 0)
    );

    const may31 = new Date(2028, 4, 31, 12, 0, 0, 0).getTime();
    expect(new Date(subtractCalendarMonths(may31, 6))).toEqual(
      new Date(2027, 10, 30, 12, 0, 0, 0)
    );
  });

  it('formats and parses datetime-local values', () => {
    const timestamp = new Date(2026, 0, 5, 7, 8, 0, 0).getTime();
    expect(formatDateTimeLocalInput(timestamp)).toBe('2026-01-05T07:08');
    expect(parseDateTimeLocalInput('2026-01-05T07:08')).toBe(timestamp);
    expect(parseDateTimeLocalInput('')).toBeNull();
    expect(parseDateTimeLocalInput('not-a-date')).toBeNull();
  });

  it('validates required and ordered custom inputs', () => {
    expect(validateCustomRangeInputs('', '2026-01-05T07:08')).toBe('required');
    expect(validateCustomRangeInputs('2026-01-05T07:08', '')).toBe('required');
    expect(validateCustomRangeInputs('2026-01-05T07:08', '2026-01-05T07:08')).toBe('invalid');
    expect(validateCustomRangeInputs('2026-01-05T07:08', '2026-01-05T06:08')).toBe('invalid');
    expect(validateCustomRangeInputs('2026-01-05T07:08', '2026-01-05T08:08')).toBeNull();
  });

  it('migrates legacy persisted and URL time range values onto the simplified set', () => {
    const nowMs = new Date(2026, 7, 28, 15, 30, 0, 0).getTime();
    // 保留档位原样透传（不带 customRange）。
    expect(migrateLegacyUsageTimeRange('24h', nowMs)).toEqual({ timeRange: '24h', customRange: null });
    expect(migrateLegacyUsageTimeRange('7d', nowMs)).toEqual({ timeRange: '7d', customRange: null });
    expect(migrateLegacyUsageTimeRange('30d', nowMs)).toEqual({ timeRange: '30d', customRange: null });
    expect(migrateLegacyUsageTimeRange('today', nowMs)).toEqual({
      timeRange: 'today',
      customRange: null,
    });
    // 'all' 现在是一等档位，原样透传。
    expect(migrateLegacyUsageTimeRange('all', nowMs)).toEqual({ timeRange: 'all', customRange: null });
    // 已下线档位就近映射到保留档：1h/3h→24h、14d→30d、this_week→7d、this_month→30d。
    expect(migrateLegacyUsageTimeRange('1h', nowMs)).toEqual({ timeRange: '24h', customRange: null });
    expect(migrateLegacyUsageTimeRange('3h', nowMs)).toEqual({ timeRange: '24h', customRange: null });
    expect(migrateLegacyUsageTimeRange('14d', nowMs)).toEqual({ timeRange: '30d', customRange: null });
    expect(migrateLegacyUsageTimeRange('this_week', nowMs)).toEqual({
      timeRange: '7d',
      customRange: null,
    });
    expect(migrateLegacyUsageTimeRange('this_month', nowMs)).toEqual({
      timeRange: '30d',
      customRange: null,
    });
    expect(migrateLegacyUsageTimeRange('bogus', nowMs)).toBeNull();
  });
});
