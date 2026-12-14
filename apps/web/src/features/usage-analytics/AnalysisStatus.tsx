import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { IconRefreshCw, IconShield } from '@/components/ui/icons';
import type { useUsageAnalytics } from './useUsageAnalytics';
import styles from './UsageAnalyticsPage.module.scss';

export function AnalysisStatus({ usage }: { usage: ReturnType<typeof useUsageAnalytics> }) {
  const { t, i18n } = useTranslation();
  const progress = usage.progress;
  const busy = usage.loading;
  const failed = Boolean(usage.error);
  const old = usage.previousBounds;
  if (!busy && !failed && !usage.cancelled && !usage.selectorError) return null;
  const current = progress?.stage === 'current' && progress.total > 0;
  const percent = current ? Math.floor((100 * progress.completed) / progress.total) : 0;
  const date = (ms: number) =>
    new Date(ms).toLocaleString(i18n.language, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  const title = failed
    ? t('usage_analytics.error_title')
    : usage.cancelled
      ? t('usage_analytics.job_cancelled')
      : progress?.partial
        ? t('usage_analytics.job_compare')
        : progress?.stage === 'queued'
          ? t('usage_analytics.job_queued')
          : t('usage_analytics.job_running');
  return (
    <>
      {(busy || failed || usage.cancelled) && (
        <section data-testid="usage-job" className={styles.jobPanel} aria-label={title}>
          <div className={styles.jobRow}>
            <div className={styles.jobText}>
              <div className={styles.jobTitle} role="status">
                {failed ? <IconShield size={17} /> : busy && <IconRefreshCw size={16} />}
                <strong>{title}</strong>
                {busy && current && (
                  <span>
                    {progress.completed} / {progress.total} {t('usage_analytics.job_days')} ·{' '}
                    {percent}%
                  </span>
                )}
                {busy && progress && (
                  <span>
                    {t('usage_analytics.job_elapsed', {
                      seconds: Math.floor((progress.elapsed_ms ?? 0) / 1000),
                    })}
                  </span>
                )}
              </div>
              {busy && current && progress.processed_calls !== undefined && (
                <span>
                  {t('usage_analytics.job_processed', {
                    calls: progress.processed_calls.toLocaleString(i18n.language),
                    tokens: (progress.processed_tokens ?? 0).toLocaleString(i18n.language),
                  })}
                </span>
              )}
              {failed && (
                <span role="alert">
                  {progress?.error === 'analytics_deadline'
                    ? t('usage_analytics.job_deadline')
                    : progress?.error
                      ? t('usage_analytics.job_failed')
                      : usage.error}
                </span>
              )}
              {old && (
                <span>
                  {t('usage_analytics.job_previous', {
                    start: date(old.fromMs),
                    end: date(old.toMs),
                  })}
                </span>
              )}
              {busy && usage.background && <span>{t('usage_analytics.job_detached')}</span>}
              {failed && progress?.partial && <span>{t('usage_analytics.job_partial')}</span>}
            </div>
            <div className={styles.jobActions}>
              {busy ? (
                <>
                  {progress && !usage.background && (
                    <Button size="sm" variant="secondary" onClick={usage.keepRunning}>
                      {t('usage_analytics.job_background')}
                    </Button>
                  )}
                  <Button size="sm" variant="secondary" onClick={usage.cancelAnalysis}>
                    {t('usage_analytics.job_cancel')}
                  </Button>
                </>
              ) : (
                <Button size="sm" variant="secondary" onClick={usage.retryAnalysis}>
                  {progress?.partial
                    ? t('usage_analytics.job_retry_compare')
                    : t('usage_analytics.job_retry')}
                </Button>
              )}
            </div>
          </div>
          {busy && (
            <progress
              className={styles.jobTrack}
              aria-label={title}
              max={current ? progress.total : 1}
              value={current ? progress.completed : undefined}
            />
          )}
        </section>
      )}
      {usage.selectorError && (
        <section className={styles.jobPanel}>
          <div className={styles.jobRow}>
            <span role="alert">{t('usage_analytics.job_filters_failed')}</span>
            <Button size="sm" variant="secondary" onClick={usage.retrySelectors}>
              {t('usage_analytics.job_retry_filters')}
            </Button>
          </div>
        </section>
      )}
    </>
  );
}
