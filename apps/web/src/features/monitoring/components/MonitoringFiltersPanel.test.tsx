import { renderToStaticMarkup } from 'react-dom/server';
import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';
import { MonitoringFiltersPanel } from './MonitoringFiltersPanel';

const t = ((key: string) => key) as TFunction;

describe('MonitoringFiltersPanel time ranges', () => {
  it('renders the shared unified time-range presets in order via UsageTimeRangeControl', () => {
    const markup = renderToStaticMarkup(
      <MonitoringFiltersPanel
        timeRange="today"
        quickPresets={[
          { value: '1h', label: 'monitoring.range_1h' },
          { value: '3h', label: 'monitoring.range_3h' },
          { value: '24h', label: 'monitoring.range_24h' },
          { value: '7d', label: 'monitoring.range_7d' },
          { value: '14d', label: 'monitoring.range_14d' },
          { value: '30d', label: 'monitoring.range_30d' },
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

    // The unified control exposes exactly five visible presets, today-first, custom-last.
    const rangeLabels = [
      'usage_time_range.today',
      'usage_time_range.yesterday',
      'usage_time_range.this_week',
      'usage_time_range.this_month',
      'usage_time_range.custom',
    ];
    const labelPositions = rangeLabels.map((label) => markup.indexOf(`>${label}<`));

    expect(labelPositions.every((position) => position >= 0)).toBe(true);
    expect(labelPositions).toEqual([...labelPositions].sort((left, right) => left - right));

    // hybrid 版：顶部一行一键滚动快捷档(1h/3h/24h/7d/14d/30d)应直接渲染，不必进自定义弹层。
    const shortcutLabels = [
      'monitoring.range_1h',
      'monitoring.range_3h',
      'monitoring.range_24h',
      'monitoring.range_7d',
      'monitoring.range_14d',
      'monitoring.range_30d',
    ];
    expect(shortcutLabels.every((label) => markup.includes(`>${label}<`))).toBe(true);
  });
});
