import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import type { UseMonitoringDataReturn } from '../model/types';
import styles from '../MonitoringCenterPage.module.scss';

type Props = { overview: UseMonitoringDataReturn['overview']; stale: boolean };

export function MonitoringOverviewStatus({ overview, stale }: Props) {
  const { t } = useTranslation();
  const { loading, hasData, error, progress, cancelled, cancel, retry } = overview;
  // 同范围的短暂后台刷新保持静默。耗时较长时也要能取消。
  const busy = loading && progress && (stale || !hasData || progress.elapsed_ms >= 3000);
  if (!busy && !error && !cancelled) return null;

  const days = progress?.total ?? 0;
  const finishing = days > 0 && progress?.completed === days;
  const title = error
    ? t('usage_analytics.job_failed')
    : cancelled
      ? t('usage_analytics.job_cancelled')
      : progress?.stage === 'queued'
        ? t('usage_analytics.job_queued')
        : finishing
          ? t('monitoring.overview_finishing')
          : t('usage_analytics.job_running');

  return (
    <section className={styles.overviewStatus} data-testid="monitoring-overview-status">
      <div>
        <span role="status">
          {title}
          {busy && progress && (
            <>
              {days > 0 &&
                !finishing &&
                ` · ${progress.completed} / ${days} ${t('usage_analytics.job_days')}`}
              {' · '}
              {t('usage_analytics.job_elapsed', {
                seconds: Math.floor(progress.elapsed_ms / 1000),
              })}
            </>
          )}
        </span>
        {busy && (
          <progress
            aria-label={title}
            max={days || 1}
            value={days && !finishing ? progress?.completed : undefined}
          />
        )}
      </div>
      <Button type="button" size="sm" variant="secondary" onClick={busy ? cancel : retry}>
        {busy ? t('usage_analytics.job_cancel') : t('usage_analytics.job_retry')}
      </Button>
    </section>
  );
}
