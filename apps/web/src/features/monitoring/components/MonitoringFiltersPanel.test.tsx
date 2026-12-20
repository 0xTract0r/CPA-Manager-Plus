import { renderToStaticMarkup } from 'react-dom/server';
import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';
import { MonitoringFiltersPanel } from './MonitoringFiltersPanel';

const t = ((key: string) => key) as TFunction;

describe('MonitoringFiltersPanel time ranges', () => {
  it('renders the shared unified single-group presets in order via UsageTimeRangeControl', () => {
    const markup = renderToStaticMarkup(
      <MonitoringFiltersPanel
        timeRange="24h"
        presets={[
          { value: '24h', label: 'monitoring.range_24h' },
          { value: 'today', label: 'monitoring.range_today' },
          { value: 'yesterday', label: 'monitoring.range_yesterday' },
          { value: '7d', label: 'monitoring.range_7d' },
          { value: '30d', label: 'monitoring.range_30d' },
          { value: 'all', label: 'monitoring.range_all' },
          { value: 'custom', label: 'monitoring.range_custom' },
        ]}
        customRange={null}
        autoRefreshMs="30000"
        selectedAccount="all"
        selectedProvider="all"
        selectedModel="all"
        selectedChannel="all"
        selectedApiKeyHash="all"
        selectedStatus="all"
        searchInput=""
        accountOptions={[]}
        providerOptions={[]}
        modelOptions={[]}
        channelOptions={[]}
        apiKeyOptions={[]}
        statusOptions={[]}
        combinedError={null}
        staleDataNotice={null}
        usageStatisticsEnabled
        overallLoading={false}
        t={t}
        onTimeRangeChange={() => {}}
        onCustomRangeApply={() => {}}
        onAutoRefreshChange={() => {}}
        onRefreshAll={() => {}}
        onAccountFilterChange={() => {}}
        onProviderChange={() => {}}
        onModelChange={() => {}}
        onChannelChange={() => {}}
        onApiKeyChange={() => {}}
        onStatusChange={() => {}}
        onSearchChange={() => {}}
        onClearFilters={() => {}}
      />
    );

    // 精简后：单组一行 7 档，顺序为 24h/today/yesterday/7d/30d/all/custom（滚动与日历混合）。
    const rangeLabels = [
      'monitoring.range_24h',
      'monitoring.range_today',
      'monitoring.range_yesterday',
      'monitoring.range_7d',
      'monitoring.range_30d',
      'monitoring.range_all',
      'monitoring.range_custom',
    ];
    const labelPositions = rangeLabels.map((label) => markup.indexOf(`>${label}<`));

    expect(labelPositions.every((position) => position >= 0)).toBe(true);
    expect(labelPositions).toEqual([...labelPositions].sort((left, right) => left - right));

    // 精简后不再有「最近 1/3 小时」「最近 14 天」等已下线快捷档。
    const removedLabels = [
      'monitoring.range_1h',
      'monitoring.range_3h',
      'monitoring.range_14d',
    ];
    expect(removedLabels.some((label) => markup.includes(`>${label}<`))).toBe(false);
  });
});
