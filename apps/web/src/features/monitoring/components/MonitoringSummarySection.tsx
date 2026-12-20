import { useId, useState } from 'react';
import { IconBinary, IconChevronDown, IconDatabaseZap } from '@/components/ui/icons';
import { Skeleton } from '@/components/ui/Skeleton';
import { UpdatingOverlay } from '@/components/ui/UpdatingOverlay';
import {
  SummaryCard,
  SummaryValue,
  type SummaryCardProps,
} from '@/features/monitoring/components/MonitoringShared';
import type { TokenSummary } from '../model/monitoringCenterPageModel';
import styles from '../MonitoringCenterPage.module.scss';

type MonitoringSummarySectionProps = {
  primaryCards: SummaryCardProps[];
  tokenSummary?: TokenSummary;
  scopeText?: string;
  detailsLabel?: string;
  /** 有旧数据、正在 refetch：变暗 + 「更新中」遮罩，旧卡片内容保留在原位。 */
  updating?: boolean;
  /** 首屏还没有任何展示快照：渲染骨架占位，而不是渲染空/零值卡片。 */
  firstLoad?: boolean;
};

type TokenLine = TokenSummary['total'] & {
  key: string;
  fraction?: number;
  share?: string | null;
  shortLabel?: string;
  extra?: string;
};

function TokenCard({
  metric,
  lines,
  cache = false,
}: {
  metric: TokenSummary['total'] | TokenSummary['rate'];
  lines: TokenLine[];
  cache?: boolean;
}) {
  const Icon = cache ? IconDatabaseZap : IconBinary;
  const accent = cache ? styles.summaryAccentTeal : styles.summaryAccentIndigo;
  return (
    <div
      className={`card ${styles.summaryCard} ${styles.tokenCard} ${accent}`}
      role="group"
      aria-label={metric.label}
      data-testid={cache ? 'cache-summary' : 'token-summary'}
    >
      <div className={styles.tokenHeadline}>
        <div className={styles.summaryCardHeader}>
          <span className={styles.summaryIcon}>
            <Icon size={16} aria-hidden="true" />
          </span>
          <span className={styles.summaryLabel}>{metric.label}</span>
        </div>
        <SummaryValue {...metric} />
        {lines.some((line) => line.fraction) && (
          <div className={styles.tokenBar} aria-hidden="true">
            {lines.map(({ key, fraction }) =>
              fraction ? (
                <span key={key} data-bucket={key} style={{ width: `${fraction * 100}%` }} />
              ) : null
            )}
          </div>
        )}
      </div>
      <dl className={styles.tokenBreakdown}>
        {lines.map(({ key, label, shortLabel, value, valueTitle, extra, share }) => (
          <div key={key} data-bucket={key}>
            <dt>
              {shortLabel ? (
                <>
                  <span className={styles.tokenFullLabel}>{label}</span>
                  <span className={styles.tokenShortLabel} title={label}>
                    {shortLabel}
                  </span>
                </>
              ) : (
                <span>{label}</span>
              )}
              {share && <span className={styles.tokenShare}>{share}</span>}
            </dt>
            <dd>
              <SummaryValue label={label} value={value} valueTitle={valueTitle} extra={extra} />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function TokenUsage({ tokens }: { tokens: TokenSummary }) {
  const { total, input, output, cached, parts, rate, reasoning } = tokens;
  const cacheDetail =
    cached.value === cached.valueTitle
      ? `${cached.label} ${cached.value}`
      : `${cached.label} ${cached.value} (${cached.valueTitle})`;
  const usage = [
    { ...input, key: 'input', extra: cacheDetail },
    { ...output, key: 'output' },
    { ...reasoning, key: 'reasoning' },
  ];

  return (
    <div className={styles.tokenUsage} data-testid="token-usage">
      <TokenCard metric={total} lines={usage} />
      <TokenCard metric={rate} lines={parts} cache />
    </div>
  );
}

export function MonitoringSummarySection({
  primaryCards,
  tokenSummary,
  scopeText,
  detailsLabel,
  updating = false,
  firstLoad = false,
}: MonitoringSummarySectionProps) {
  const [expanded, setExpanded] = useState(true);
  const gridId = useId();
  const compact = Boolean(detailsLabel && tokenSummary && !expanded);
  const cards: SummaryCardProps[] =
    compact && tokenSummary
      ? [
          ...primaryCards,
          { ...tokenSummary.total, meta: '', icon: 'tokens', accent: 'indigo' },
          { ...tokenSummary.rate, meta: '', icon: 'cache', accent: 'teal' },
        ]
      : primaryCards;
  const showUsage = tokenSummary && !compact;
  const gridClass = `${styles.summaryGrid} ${compact ? '' : styles.summaryPrimaryGrid}`;

  return (
    <section className={styles.summarySection}>
      <div className={styles.summaryBar}>
        {scopeText && <p className={styles.summaryScopeCaption}>{scopeText}</p>}
        {detailsLabel && tokenSummary && (
          <button
            type="button"
            className={styles.summaryToggle}
            data-testid="monitoring-summary-toggle"
            aria-expanded={expanded}
            aria-controls={gridId}
            onClick={() => setExpanded((value) => !value)}
          >
            {detailsLabel} <IconChevronDown size={14} />
          </button>
        )}
      </div>
      <div id={gridId} className={compact ? styles.summaryCompact : undefined}>
        {firstLoad ? (
          <div className={gridClass} aria-hidden="true">
            {cards.length > 0
              ? cards.map((card, index) => (
                  <Skeleton key={card.label || index} height={compact ? 46 : 112} />
                ))
              : Array.from({ length: 4 }, (_, index) => <Skeleton key={index} height={112} />)}
            {showUsage && (
              <div className={styles.tokenUsage}>
                <Skeleton height={112} />
                <Skeleton height={112} />
              </div>
            )}
          </div>
        ) : (
          <UpdatingOverlay active={updating} label="更新中">
            <div className={gridClass}>
              {cards.map((card) => (
                <SummaryCard key={card.label} {...card} />
              ))}
              {showUsage && <TokenUsage tokens={tokenSummary} />}
            </div>
          </UpdatingOverlay>
        )}
      </div>
    </section>
  );
}
