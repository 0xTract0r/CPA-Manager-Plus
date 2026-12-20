import type { TFunction } from 'i18next';
import type { MonitoringEventRow } from '@/features/monitoring/hooks/useMonitoringData';
import type { AccountDisplayMode } from '@/features/monitoring/accountOverviewState';
import { isGenericMonitoringProviderLabel } from '@/features/monitoring/model/sourceDisplay';
import { maskAccountEmail, readEmailLike } from '@/utils/accountIdentity';

const hasReadableRealtimeValue = (value: string | null | undefined) => {
  const trimmed = String(value || '').trim();
  return Boolean(trimmed) && trimmed !== '-';
};

const firstReadable = (...values: Array<string | null | undefined>) =>
  values.find(hasReadableRealtimeValue)?.trim() || '';

export const buildRealtimeSourceDisplay = (
  row: Pick<
    MonitoringEventRow,
    | 'account'
    | 'accountMasked'
    | 'accountNote'
    | 'authLabel'
    | 'channel'
    | 'channelHost'
    | 'provider'
    | 'source'
    | 'sourceMasked'
  >,
  t: TFunction,
  accountDisplayMode: AccountDisplayMode = 'masked'
) => {
  const channel = hasReadableRealtimeValue(row.channel) ? row.channel.trim() : '';
  const provider = hasReadableRealtimeValue(row.provider) ? row.provider.trim() : '';
  const host = hasReadableRealtimeValue(row.channelHost) ? row.channelHost.trim() : '';
  const rawNote = hasReadableRealtimeValue(row.accountNote) ? row.accountNote!.trim() : '';
  // 脱敏模式下账号备注属于自由文本身份信息：备注本身以及与备注相同的 source/authLabel
  // （authMeta.label 默认取备注）都从展示/title 中剔除；完整模式保持原文。
  const isMasked = accountDisplayMode !== 'full';
  const note = isMasked ? '' : rawNote;
  const hideNote = (value: string | null | undefined) =>
    isMasked && rawNote && String(value || '').trim() === rawNote ? '' : value;
  const fullAccount = firstReadable(row.account, hideNote(row.authLabel), row.accountMasked);
  const maskedAccountValue = firstReadable(row.accountMasked, row.account);
  const maskedAccount = readEmailLike(maskedAccountValue) && !maskedAccountValue.includes('*')
    ? maskAccountEmail(maskedAccountValue)
    : maskedAccountValue || '••••';
  const accountEmail = readEmailLike(fullAccount);
  const accountEmailMasked = accountEmail
    ? firstReadable(
        readEmailLike(maskedAccount) ? '' : maskedAccount,
        maskAccountEmail(accountEmail)
      )
    : '';
  const account = accountDisplayMode === 'full' ? fullAccount : maskedAccount;
  const fullSource = firstReadable(
    hideNote(row.source),
    row.account,
    hideNote(row.authLabel),
    hideNote(row.sourceMasked)
  );
  const maskedSource = firstReadable(
    hideNote(row.sourceMasked),
    row.accountMasked,
    hideNote(row.authLabel),
    hideNote(row.source)
  );
  const safeMaskedSource = readEmailLike(maskedSource) && !maskedSource.includes('*') ? maskAccountEmail(maskedSource) : maskedSource;
  const source = accountDisplayMode === 'full' ? fullSource : safeMaskedSource;
  const primary =
    firstReadable(
      note,
      hideNote(channel) && !isGenericMonitoringProviderLabel(channel) ? channel : '',
      hideNote(host),
      source,
      provider && !isGenericMonitoringProviderLabel(provider) ? provider : '',
      account || '',
      channel,
      provider
    ) || '-';
  const sourceEmail = readEmailLike(fullSource);
  const primaryRepresentsAccountEmail = Boolean(
    accountEmail &&
    ((sourceEmail &&
      sourceEmail.toLowerCase() === accountEmail.toLowerCase() &&
      primary === source) ||
      primary === account ||
      primary === fullAccount ||
      primary === maskedAccount)
  );
  const metaCandidate = [
    { value: provider, label: t('monitoring.filter_provider') },
    { value: host, label: t('monitoring.column_host') },
    { value: accountEmail ? '' : account, label: '' },
    { value: source, label: t('monitoring.source') },
  ].find((candidate) => candidate.value && candidate.value !== primary);
  const meta =
    metaCandidate && metaCandidate.label
      ? `${metaCandidate.label}: ${metaCandidate.value}`
      : metaCandidate?.value || '';
  // 脱敏模式 title 只含已脱敏值：不再把完整邮箱/备注塞进原生 title 旁路泄漏。
  const titleCandidates = isMasked
    ? [primary, meta, safeMaskedSource, maskedAccount, host, provider]
    : [primary, meta, fullSource, maskedSource, fullAccount, maskedAccount, host, provider];
  const title = Array.from(
    new Set(
      titleCandidates
        .map((value) => (isMasked && readEmailLike(value) && !value.includes('*') ? maskAccountEmail(value) : value))
        .filter(hasReadableRealtimeValue)
    )
  ).join(' · ');

  return {
    primary,
    meta,
    title,
    accountEmail: primaryRepresentsAccountEmail ? '' : accountEmail,
    accountEmailMasked,
  };
};
