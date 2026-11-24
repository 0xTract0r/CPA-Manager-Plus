import { MemoryRouter } from 'react-router-dom';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { QuotaPage } from './QuotaPage';
import type { CoreQuotaSnapshotLookup } from '@/utils/quota/coreQuotaSnapshots';

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  post: vi.fn(),
  t: (key: string) => key,
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: mocks.t }) }));
vi.mock('@/hooks/useTimezone', () => ({ useTimezone: () => undefined }));
vi.mock('@/hooks/useHeaderRefresh', () => ({ useHeaderRefresh: () => undefined }));
vi.mock('@/hooks/usePanelFeatureAvailability', () => ({
  usePanelFeatureAvailability: () => ({ managerServiceBase: '' }),
}));
vi.mock('@/stores', () => ({
  useAuthStore: (select: (state: { connectionStatus: string; managementKey: string }) => unknown) =>
    select({ connectionStatus: 'connected', managementKey: 'fixture' }),
}));
vi.mock('@/services/api', () => ({
  authFilesApi: { list: async () => ({ files: [] }) },
  configFileApi: { fetchConfigYaml: async () => '' },
}));
vi.mock('@/services/api/quotaSnapshots', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/services/api/quotaSnapshots')>(),
  quotaSnapshotsApi: { getSnapshots: mocks.read, refresh: mocks.post },
}));
vi.mock('@/components/quota', () => ({
  QuotaSection: ({ coreQuotaSnapshotLookup }: { coreQuotaSnapshotLookup?: CoreQuotaSnapshotLookup }) =>
    <div data-testid="fixture-snapshot">{JSON.stringify(coreQuotaSnapshotLookup?.byAuthId.get('fixture.json')?.snapshot ?? {})}</div>,
  ANTIGRAVITY_CONFIG: {}, CLAUDE_CONFIG: {}, CODEX_CONFIG: {},
  GEMINI_CLI_CONFIG: {}, KIMI_CONFIG: {}, XAI_CONFIG: {},
}));
vi.mock('@/features/oauth/CodexReauthDialog', () => ({ CodexReauthDialog: () => null }));
vi.mock('@/utils/format', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/utils/format')>(),
  formatInUtc8: (date: Date) => date.toISOString(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('reloads saved snapshots and retains the last observation when reading fails', async () => {
  const observedAt = '2026-11-19T03:25:00.000Z';
  const entries = [{ auth_id: 'fixture.json', provider: 'claude', last_refreshed_at: observedAt, snapshot: { usage: { five_hour: { utilization: 27 } } } }];
  mocks.read
    .mockResolvedValueOnce({ generated_at: '2026-11-20T00:00:00Z', entries })
    .mockResolvedValueOnce({ generated_at: '2026-11-24T00:00:00Z', entries })
    .mockRejectedValueOnce(new Error('Saved snapshots unavailable'));
  let renderer: ReactTestRenderer | undefined;
  try {
    await act(async () => {
      renderer = create(<MemoryRouter><QuotaPage /></MemoryRouter>);
    });
    const root = renderer!.root;
    const lastObserved = () => root.findByProps({ 'data-testid': 'quota-auto-refresh-last' }).findAllByType('span')[1].children;
    const reload = () => root.findAllByType('button').find((node) => node.props['data-testid'] === 'quota-refresh-now')!.props.onClick();
    expect(lastObserved()).toEqual([observedAt]);
    await act(async () => reload());
    expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(lastObserved()).toEqual([observedAt]);
    await act(async () => reload());
    expect(mocks.read).toHaveBeenCalledTimes(3);
    expect(mocks.post).not.toHaveBeenCalled();
    expect(lastObserved()).toEqual([observedAt]);
    expect(root.findAllByProps({ 'data-testid': 'fixture-snapshot' })
      .some((node) => node.children.includes('{"usage":{"five_hour":{"utilization":27}}}'))).toBe(true);
    expect(root.findAllByType('div').some((node) => node.children.includes('Saved snapshots unavailable'))).toBe(true);
  } finally {
    await act(async () => renderer?.unmount());
  }
});
