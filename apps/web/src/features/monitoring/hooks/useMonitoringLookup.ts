import { useCallback, useEffect, useRef } from 'react';
import { OVERVIEW_MIN_REFRESH_INTERVAL_MS } from '../model/overviewRefreshGate';

// 账号和额度是慢速辅助数据。自动刷新限频，同一请求没结束时复用，切换数据源后丢弃旧结果。
export function useMonitoringLookup<T>(
  load: () => Promise<T>,
  commit: (value: T) => void,
  enabled = true
) {
  const current = useRef<{ request?: Promise<void>; started: number }>({ started: -Infinity });
  const refresh = useCallback(
    (force = true): Promise<void> => {
      const slot = current.current;
      if (!enabled) return Promise.resolve();
      if (slot.request) return slot.request;
      const now = Date.now();
      if (!force && now - slot.started < OVERVIEW_MIN_REFRESH_INTERVAL_MS) return Promise.resolve();

      slot.started = now;
      slot.request = load()
        .then((value) => {
          if (current.current === slot) commit(value);
        })
        .finally(() => {
          slot.request = undefined;
        });
      return slot.request;
    },
    [commit, enabled, load]
  );

  useEffect(() => {
    void refresh().catch(() => {});
    return () => {
      current.current = { started: -Infinity };
    };
  }, [refresh]);
  return refresh;
}
