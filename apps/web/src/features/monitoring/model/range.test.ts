import { describe, expect, it } from 'vitest';
import { getRangeBounds, shouldUseHourlyTimeline } from './range';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
// Local-time anchor so expected boundaries match the shared presets' local-day math
// regardless of the test runner timezone. 2026-08-28 is a Friday.
const NOW_MS = new Date(2026, 7, 28, 15, 30, 0, 0).getTime();

const localDayStart = (ms: number) => {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
};

const localWeekStart = (ms: number) => {
  const date = new Date(localDayStart(ms));
  const daysSinceMonday = (date.getDay() + 6) % 7;
  date.setDate(date.getDate() - daysSinceMonday);
  return date.getTime();
};

describe('getRangeBounds (monitoring, delegates to shared usage presets)', () => {
  it('computes local-midnight bounds for today/yesterday', () => {
    const todayStart = localDayStart(NOW_MS);
    expect(getRangeBounds('today', NOW_MS)).toEqual({ startMs: todayStart, endMs: NOW_MS });
    expect(getRangeBounds('yesterday', NOW_MS)).toEqual({
      startMs: todayStart - DAY_MS,
      endMs: todayStart,
    });
  });

  it('computes this_week bounds from Monday local midnight', () => {
    expect(getRangeBounds('this_week', NOW_MS)).toEqual({
      startMs: localWeekStart(NOW_MS),
      endMs: NOW_MS,
    });
  });

  it('computes this_month bounds from the first local day of the month', () => {
    expect(getRangeBounds('this_month', NOW_MS)).toEqual({
      startMs: new Date(2026, 7, 1, 0, 0, 0, 0).getTime(),
      endMs: NOW_MS,
    });
  });

  it('returns custom range bounds when valid, and null when invalid/missing', () => {
    expect(getRangeBounds('custom', NOW_MS, { startMs: 1, endMs: 2 })).toEqual({
      startMs: 1,
      endMs: 2,
    });
    expect(getRangeBounds('custom', NOW_MS, null)).toBeNull();
    expect(getRangeBounds('custom', NOW_MS, { startMs: 5, endMs: 1 })).toBeNull();
    // Degenerate (equal) ranges are no longer accepted.
    expect(getRangeBounds('custom', NOW_MS, { startMs: 3, endMs: 3 })).toBeNull();
  });
});

describe('shouldUseHourlyTimeline', () => {
  it('uses hourly granularity for calendar-day presets', () => {
    expect(shouldUseHourlyTimeline('today')).toBe(true);
    expect(shouldUseHourlyTimeline('yesterday')).toBe(true);
  });

  it('uses daily granularity for multi-day presets', () => {
    expect(shouldUseHourlyTimeline('this_week')).toBe(false);
    expect(shouldUseHourlyTimeline('this_month')).toBe(false);
  });

  it('uses hourly granularity for a custom range confined to a single local day', () => {
    const dayStart = localDayStart(NOW_MS);
    expect(shouldUseHourlyTimeline('custom', { startMs: dayStart, endMs: NOW_MS })).toBe(true);
  });

  it('uses hourly granularity for a custom range spanning no more than 24h', () => {
    expect(shouldUseHourlyTimeline('custom', { startMs: NOW_MS - 20 * HOUR_MS, endMs: NOW_MS })).toBe(
      true
    );
  });

  it('uses daily granularity for a custom range spanning multiple local days', () => {
    expect(shouldUseHourlyTimeline('custom', { startMs: NOW_MS - 3 * DAY_MS, endMs: NOW_MS })).toBe(
      false
    );
  });
});

describe('monitoring range', () => {
  it('uses the previous local calendar day for yesterday', () => {
    const nowMs = new Date(2026, 7, 28, 15, 30, 0, 0).getTime();
    expect(getRangeBounds('yesterday', nowMs)).toEqual({
      startMs: new Date(2026, 7, 27, 0, 0, 0, 0).getTime(),
      endMs: new Date(2026, 7, 28, 0, 0, 0, 0).getTime(),
    });
  });

  it('uses an hourly timeline for yesterday', () => {
    expect(shouldUseHourlyTimeline('yesterday')).toBe(true);
  });
});
