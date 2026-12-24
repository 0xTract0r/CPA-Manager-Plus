import { useId, useState } from 'react';
import type { TFunction } from 'i18next';
import { MonitoringSearchInput } from './MonitoringShared';
import { Select, type SelectOption } from '@/components/ui/Select';
import {
  IconChevronDown,
  IconRefreshCw,
  IconSlidersHorizontal,
  IconTimer,
  IconX,
} from '@/components/ui/icons';
import { MonitoringPanel } from '@/features/monitoring/components/MonitoringPanel';
import {
  UsageTimeRangeControl,
  type UsageTimeRangePreset,
} from '@/components/usage/UsageTimeRangeControl';
import type {
  UsageTimeRangeBounds,
  UsageTimeRangeValue,
} from '@/components/usage/timeRangePresets';
import type { MonitoringCustomTimeRange } from '@/features/monitoring/model/types';
import styles from '../MonitoringCenterPage.module.scss';

type MonitoringFiltersPanelProps = {
  masked?: boolean;
  hasDrilldown?: boolean;
  conversation?: { title: string; onClear: () => void };
  timeRange: UsageTimeRangeValue;
  // 单组一行时间范围档位（24h/today/yesterday/7d/30d/all/custom），已在上层本地化好标签。
  presets: ReadonlyArray<UsageTimeRangePreset>;
  // 当前自定义范围边界，传给共享的 UsageTimeRangeControl 以便复现弹层内的开始/结束时间。
  customRange: MonitoringCustomTimeRange | null;
  autoRefreshMs: string;
  selectedAccount: string;
  selectedProvider: string;
  selectedModel: string;
  selectedChannel: string;
  selectedApiKeyHash: string;
  selectedStatus: string;
  searchInput: string;
  accountOptions: ReadonlyArray<SelectOption>;
  providerOptions: ReadonlyArray<SelectOption>;
  modelOptions: ReadonlyArray<SelectOption>;
  channelOptions: ReadonlyArray<SelectOption>;
  apiKeyOptions: ReadonlyArray<SelectOption>;
  statusOptions: ReadonlyArray<SelectOption>;
  combinedError: string | null;
  /**
   * 非空时表示：本次刷新失败，当前展示的仍是上一次成功范围的数据（stale-on-error）。
   * 必须与 combinedError 分开渲染，让用户明确知道"看到的不是当前筛选条件的最新结果"，
   * 而不是让旧数据静默地看起来像是最新的。
   */
  staleDataNotice: string | null;
  usageStatisticsEnabled: boolean;
  overallLoading: boolean;
  t: TFunction;
  onTimeRangeChange: (value: Exclude<UsageTimeRangeValue, 'custom'>) => void;
  onCustomRangeApply: (range: UsageTimeRangeBounds) => void;
  onAutoRefreshChange: (value: string) => void;
  onRefreshAll: () => void | Promise<void>;
  onAccountFilterChange: (value: string) => void;
  onProviderChange: (value: string) => void;
  onModelChange: (value: string) => void;
  onChannelChange: (value: string) => void;
  onApiKeyChange: (value: string) => void;
  onStatusChange: (value: string) => void;
  onSearchChange: (value: string) => void;
  onClearFilters: () => void;
};

const AUTO_REFRESH_OPTIONS = [
  { value: '0', labelKey: 'monitoring.auto_refresh_off' },
  { value: '5000', labelKey: 'monitoring.auto_refresh_5s' },
  { value: '10000', labelKey: 'monitoring.auto_refresh_10s' },
  { value: '30000', labelKey: 'monitoring.auto_refresh_30s' },
  { value: '60000', labelKey: 'monitoring.auto_refresh_60s' },
  { value: '300000', labelKey: 'monitoring.auto_refresh_5m' },
];

const shortLabel = (t: TFunction, shortKey: string, fallbackKey: string) => {
  const fallback = t(fallbackKey);
  const label = t(shortKey, { defaultValue: fallback });
  return label === shortKey ? fallback : label;
};

export function MonitoringFiltersPanel({
  masked = false,
  hasDrilldown = false,
  conversation,
  timeRange,
  presets,
  customRange,
  autoRefreshMs,
  selectedAccount,
  selectedProvider,
  selectedModel,
  selectedChannel,
  selectedApiKeyHash,
  selectedStatus,
  searchInput,
  accountOptions,
  providerOptions,
  modelOptions,
  channelOptions,
  apiKeyOptions,
  statusOptions,
  combinedError,
  staleDataNotice,
  usageStatisticsEnabled,
  overallLoading,
  t,
  onTimeRangeChange,
  onCustomRangeApply,
  onAutoRefreshChange,
  onRefreshAll,
  onAccountFilterChange,
  onProviderChange,
  onModelChange,
  onChannelChange,
  onApiKeyChange,
  onStatusChange,
  onSearchChange,
  onClearFilters,
}: MonitoringFiltersPanelProps) {
  const autoRefreshLabel = shortLabel(
    t,
    'monitoring.auto_refresh_short',
    'monitoring.auto_refresh'
  );
  const clearFiltersLabel = shortLabel(
    t,
    'monitoring.clear_filters_short',
    'monitoring.clear_filters'
  );

  const [expanded, setExpanded] = useState(false);
  const filtersId = useId();
  const active = [
    [selectedAccount, accountOptions],
    [selectedProvider, providerOptions],
    [selectedModel, modelOptions],
    [selectedChannel, channelOptions],
    [selectedApiKeyHash, apiKeyOptions],
    [selectedStatus, statusOptions],
  ] as const;
  const activeLabels = active.flatMap(([value, options]) =>
    value && value !== 'all' ? [options.find((o) => o.value === value)?.label ?? '…'] : []
  );
  if (hasDrilldown) activeLabels.push(t('monitoring.drilldown_active'));
  const scopeTitle = masked ? '******' : conversation?.title;

  return (
    <MonitoringPanel className={styles.toolbarPanel}>
      <div className={styles.controlBar}>
        <div className={styles.controlTimeRange}>
          <UsageTimeRangeControl
            value={timeRange}
            presets={presets}
            customRange={customRange}
            t={t}
            ariaLabel={t('monitoring.filter_time_range')}
            onPresetChange={onTimeRangeChange}
            onCustomRangeApply={onCustomRangeApply}
          />
        </div>

        <div className={styles.controlBarSecondaryRow}>
          <div
            className={styles.filterSearchInputWrap}
            data-scoped={conversation ? 'true' : undefined}
          >
            {conversation && (
              <button
                type="button"
                className={styles.conversationScope}
                aria-label={t('monitoring.name_remove')}
                title={masked ? undefined : scopeTitle}
                onClick={conversation.onClear}
              >
                <span>{t('monitoring.conversation')} · {scopeTitle}</span>
                <IconX size={13} aria-hidden="true" />
              </button>
            )}
            <MonitoringSearchInput
              masked={masked}
              value={searchInput}
              onChange={onSearchChange}
              placeholder={conversation ? t('monitoring.name_continue') : t('monitoring.search_placeholder')}
              className={styles.filterSearchInput}
            />
          </div>

          <div className={styles.refreshControls}>
            <button
              type="button"
              className={styles.filterToggleChip}
              aria-expanded={expanded}
              aria-controls={filtersId}
              data-testid="monitoring-filters-toggle"
              onClick={() => setExpanded((value) => !value)}
            >
              <IconSlidersHorizontal size={15} />
              {t('monitoring.more_filters')}
              {activeLabels.length > 0 && <b>{activeLabels.length}</b>}
              <IconChevronDown size={14} />
            </button>
            <div className={styles.autoRefreshField}>
              <span className={styles.autoRefreshLabel} title={t('monitoring.auto_refresh')}>
                <IconTimer size={16} />
                {autoRefreshLabel}
              </span>
              <Select
                className={styles.autoRefreshSelect}
                triggerClassName={styles.autoRefreshSelectTrigger}
                value={autoRefreshMs}
                options={AUTO_REFRESH_OPTIONS.map((option) => ({
                  value: option.value,
                  label: t(option.labelKey),
                }))}
                onChange={onAutoRefreshChange}
                ariaLabel={t('monitoring.auto_refresh')}
                fullWidth={false}
              />
            </div>

            <button
              type="button"
              aria-label={t('usage_stats.refresh')}
              className={styles.refreshButton}
              onClick={() => void onRefreshAll()}
              disabled={overallLoading}
            >
              <IconRefreshCw
                size={16}
                className={overallLoading ? styles.refreshIconSpinning : styles.refreshIcon}
              />
              <span className={styles.refreshButtonLabel}>{t('usage_stats.refresh')}</span>
            </button>

            <button
              type="button"
              className={styles.clearButton}
              onClick={onClearFilters}
              title={t('monitoring.clear_filters')}
              aria-label={t('monitoring.clear_filters')}
            >
              <span>{clearFiltersLabel}</span>
            </button>
          </div>
        </div>
      </div>

      {!expanded && activeLabels.length > 0 && (
        <div className={styles.activeFilterLabels}>{activeLabels.join(' · ')}</div>
      )}
      <div className={styles.filterBar} id={filtersId} hidden={!expanded}>
        <div className={styles.filterGrid}>
          <div className={styles.filterAccountStack}>
            <Select
              value={selectedAccount}
              options={accountOptions}
              onChange={onAccountFilterChange}
              ariaLabel={t('monitoring.filter_account')}
              triggerClassName={styles.filterSelectTrigger}
            />
          </div>
          <Select
            value={selectedProvider}
            options={providerOptions}
            onChange={onProviderChange}
            ariaLabel={t('monitoring.filter_provider')}
            triggerClassName={styles.filterSelectTrigger}
          />
          <Select
            value={selectedModel}
            options={modelOptions}
            onChange={onModelChange}
            ariaLabel={t('monitoring.filter_model')}
            triggerClassName={styles.filterSelectTrigger}
          />
          <Select
            value={selectedChannel}
            options={channelOptions}
            onChange={onChannelChange}
            ariaLabel={t('monitoring.filter_channel')}
            triggerClassName={styles.filterSelectTrigger}
          />
          <Select
            value={selectedApiKeyHash}
            options={apiKeyOptions}
            onChange={onApiKeyChange}
            ariaLabel={t('monitoring.filter_api_key')}
            triggerClassName={styles.filterSelectTrigger}
          />
          <Select
            value={selectedStatus}
            options={statusOptions}
            onChange={onStatusChange}
            ariaLabel={t('monitoring.filter_status')}
            triggerClassName={styles.filterSelectTrigger}
          />
        </div>
      </div>

      {combinedError ? <div className={styles.errorBox}>{combinedError}</div> : null}
      {staleDataNotice ? (
        <div className={styles.errorBox} role="status">
          {staleDataNotice}
        </div>
      ) : null}
      {!usageStatisticsEnabled ? (
        <div className={styles.callout}>
          <strong>{t('monitoring.usage_disabled_title')}</strong>
          <span>{t('monitoring.usage_disabled_body')}</span>
        </div>
      ) : null}
    </MonitoringPanel>
  );
}
