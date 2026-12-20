import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { useAccountPrivacyStore } from '@/stores/useAccountPrivacyStore';
import type { MonitoringAccountRow } from '@/features/monitoring/hooks/useMonitoringData';
import type { AccountQuotaState } from './accountOverviewPresentation';
import { AccountExpandedDetails } from './AccountOverviewCard';

const t = ((key: string, options?: Record<string, unknown>) => `${key} ${JSON.stringify(options ?? {})}`) as TFunction;
const row: MonitoringAccountRow = {
  id: 'account', account: 'owner@example.test', displayAccount: 'private-note', accountMasked: 'ow***@example.test',
  authLabels: [], authIndices: [], channels: [], totalCalls: 0, successCalls: 0, failureCalls: 0, successRate: 1,
  inputTokens: 0, outputTokens: 0, cachedTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0,
  totalTokens: 0, totalCost: 0, averageLatencyMs: null, lastSeenAt: 0, recentPattern: [], models: [],
};
const entries = ['owner@example.test', 'another@example.test'].map((email, i) => ({
  key: `entry-${i}`, provider: 'codex' as const, providerLabel: 'Codex', authLabel: `private-note-${i}`,
  fileName: `codex-${email}.json`, planType: null, windows: [], error: `Quota unavailable for ${email}`,
}));
let renderer: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => { renderer?.unmount(); useAccountPrivacyStore.setState({ maskEmails: false }); });
  renderer = undefined;
});
const renderQuota = (variant: 'table' | 'card', quotaState: AccountQuotaState) => {
  act(() => {
    useAccountPrivacyStore.setState({ maskEmails: false });
    renderer = create(<AccountExpandedDetails row={row} hasPrices={false} locale="en" t={t} summaryMetrics={[]} quotaState={quotaState} onRefreshQuota={() => {}} variant={variant} />);
  });
};

describe('account quota screenshot privacy', () => {
  it.each(['table', 'card'] as const)('hides multi-file identity and error details reactively in %s view', variant => {
    renderQuota(variant, { status: 'success', targetKey: 'account', entries });
    const full = JSON.stringify(renderer!.toJSON());
    expect(full).toContain('codex-owner@example.test.json');
    expect(full).toContain('private-note-0');
    act(() => { useAccountPrivacyStore.setState({ maskEmails: true }); });
    const masked = JSON.stringify(renderer!.toJSON());
    for (const secret of ['owner@example.test', 'another@example.test', 'private-note-0', 'private-note-1']) expect(masked).not.toContain(secret);
    expect(masked).toContain('******');
    expect(masked).toContain('Codex');
    act(() => { useAccountPrivacyStore.setState({ maskEmails: false }); });
    expect(JSON.stringify(renderer!.toJSON())).toContain('codex-owner@example.test.json');
  });
  it('also hides a single-entry quota error', () => {
    renderQuota('table', { status: 'success', targetKey: 'account', entries: [entries[0]] });
    act(() => { useAccountPrivacyStore.setState({ maskEmails: true }); });
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('owner@example.test');
    expect(JSON.stringify(renderer!.toJSON())).toContain('******');
  });
});
