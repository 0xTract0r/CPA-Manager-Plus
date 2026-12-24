import type { TFunction } from 'i18next';
import type { MonitoringEventRow } from '@/features/monitoring/hooks/useMonitoringData';
import type { AccountDisplayMode } from '@/features/monitoring/accountOverviewState';
import { maskAccountEmail, readEmailLike } from '@/utils/accountIdentity';
import {
  isGenericMonitoringProviderLabel,
  isKeyDisambiguatedLabel,
  isProviderLikeMonitoringLabel,
  isRedundantMonitoringLabel,
} from '@/features/monitoring/model/sourceDisplay';
import { isOpaqueUsageSourceId } from '@/utils/usage';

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
  > &
    Partial<
      Pick<
        MonitoringEventRow,
        | 'clientIp'
        | 'userAgent'
        | 'xForwardedFor'
        | 'sessionId'
        | 'parentSessionId'
        | 'generate'
        | 'stream'
      >
    >,
  t: TFunction,
  accountDisplayMode: AccountDisplayMode = 'masked'
) => {
  const rawNote = hasReadableRealtimeValue(row.accountNote) ? row.accountNote!.trim() : '';
  // 脱敏模式下账号备注属于自由文本身份信息：备注本身以及与备注相同的 source/authLabel
  // （authMeta.label 默认取备注）都从展示/title 中剔除；完整模式保持原文。
  const isMasked = accountDisplayMode !== 'full';
  const note = isMasked ? '' : rawNote;
  const hideNote = (value: string | null | undefined) =>
    isMasked && rawNote && String(value || '').trim() === rawNote ? '' : value;
  const channel = firstReadable(hideNote(row.channel));
  const provider = firstReadable(hideNote(row.provider));
  const host = firstReadable(hideNote(row.channelHost));
  // 缺邮箱时 account 与 accountMasked 也可能从 authLabel 回填为同一条备注。
  const fullAccount = firstReadable(hideNote(row.account), hideNote(row.authLabel), hideNote(row.accountMasked));
  const maskedAccountValue = firstReadable(hideNote(row.accountMasked), hideNote(row.account));
  // 脱敏模式下邮箱账号走安全脱敏；非邮箱账号保留原值但不注入 •••• 占位，
  // 以免占位符挤占 HEAD 的 opaque-id(#781)/unknown-provider(#686) 回退优先级。
  const maskedAccount = readEmailLike(maskedAccountValue) && !maskedAccountValue.includes('*')
    ? maskAccountEmail(maskedAccountValue)
    : maskedAccountValue;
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
    hideNote(row.account),
    hideNote(row.authLabel),
    hideNote(row.sourceMasked)
  );
  const maskedSource = firstReadable(
    hideNote(row.sourceMasked),
    hideNote(row.accountMasked),
    hideNote(row.authLabel),
    hideNote(row.source)
  );
  // 脱敏模式下 source 走邮箱安全脱敏，避免把完整邮箱泄漏进展示/title。
  const safeMaskedSource =
    readEmailLike(maskedSource) && !maskedSource.includes('*')
      ? maskAccountEmail(maskedSource)
      : maskedSource;
  const source = accountDisplayMode === 'full' ? fullSource : safeMaskedSource;
  const nonGenericChannel =
    channel && !isProviderLikeMonitoringLabel(channel, provider) ? channel : '';
  const nonGenericSource = source && !isProviderLikeMonitoringLabel(source, provider) ? source : '';
  const readableNonGenericSource =
    nonGenericSource && !isOpaqueUsageSourceId(nonGenericSource) ? nonGenericSource : '';
  const readableAccount = account && !isOpaqueUsageSourceId(account) ? account : '';
  const keyDisambiguatedSource =
    readableNonGenericSource &&
    (isKeyDisambiguatedLabel(readableNonGenericSource, channel) ||
      isKeyDisambiguatedLabel(readableNonGenericSource, host) ||
      isKeyDisambiguatedLabel(readableNonGenericSource, readableAccount))
      ? readableNonGenericSource
      : '';
  const opaqueSource = isOpaqueUsageSourceId(source)
    ? source
    : isOpaqueUsageSourceId(row.source)
      ? row.source
      : isOpaqueUsageSourceId(account)
        ? account
        : '';
  const primary =
    firstReadable(
      note,
      keyDisambiguatedSource,
      nonGenericChannel,
      host,
      readableNonGenericSource,
      readableAccount,
      provider && !isGenericMonitoringProviderLabel(provider) ? provider : '',
      channel,
      provider,
      opaqueSource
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
  const metaCandidate = provider
    ? { value: provider, label: t('monitoring.filter_provider') }
    : [
        { value: host, label: t('monitoring.column_host') },
        { value: accountEmail ? '' : readableAccount, label: '' },
        { value: readableNonGenericSource, label: t('monitoring.source') },
        { value: opaqueSource, label: t('monitoring.source') },
      ].find(
        (candidate) => candidate.value && !isRedundantMonitoringLabel(candidate.value, primary)
      );
  const meta =
    metaCandidate && metaCandidate.label
      ? `${metaCandidate.label}: ${metaCandidate.value}`
      : metaCandidate?.value || '';
  const clientIp = row.clientIp?.trim() || '';
  const xForwardedFor = row.xForwardedFor?.trim() || '';
  const userAgent = row.userAgent?.trim() || '';
  const sessionId = row.sessionId?.trim() || '';
  const parentSessionId = row.parentSessionId?.trim() || '';
  const generateText =
    typeof row.generate === 'boolean' ? t(row.generate ? 'common.yes' : 'common.no') : '';
  const streamText =
    typeof row.stream === 'boolean' ? t(row.stream ? 'common.yes' : 'common.no') : '';
  const requestMetadata =
    accountDisplayMode === 'full'
      ? [
          hasReadableRealtimeValue(clientIp) ? `${t('monitoring.client_ip')}: ${clientIp}` : '',
          hasReadableRealtimeValue(xForwardedFor)
            ? `${t('monitoring.x_forwarded_for_unverified')}: ${xForwardedFor}`
            : '',
          hasReadableRealtimeValue(userAgent) ? `${t('monitoring.user_agent')}: ${userAgent}` : '',
          hasReadableRealtimeValue(sessionId) ? `${t('monitoring.session_id')}: ${sessionId}` : '',
          hasReadableRealtimeValue(parentSessionId)
            ? `${t('monitoring.parent_session_id')}: ${parentSessionId}`
            : '',
          hasReadableRealtimeValue(generateText)
            ? `${t('monitoring.generate')}: ${generateText}`
            : '',
          hasReadableRealtimeValue(streamText) ? `${t('monitoring.stream')}: ${streamText}` : '',
        ]
      : [];
  const requestMetadataTitle = requestMetadata.filter(hasReadableRealtimeValue).join('\n');
  // 脱敏模式 title 只含已脱敏值：不再把完整邮箱/备注塞进原生 title 旁路泄漏；
  // 完整模式额外附加请求元数据（client IP / UA / session 等）。
  const titleCandidates = isMasked
    ? [primary, meta, safeMaskedSource, maskedAccount, host, provider]
    : [
        primary,
        meta,
        fullSource,
        maskedSource,
        fullAccount,
        maskedAccount,
        host,
        provider,
        ...requestMetadata,
      ];
  const title = Array.from(
    new Set(
      titleCandidates
        .map((value) =>
          isMasked && readEmailLike(value) && !value.includes('*') ? maskAccountEmail(value) : value
        )
        .filter(hasReadableRealtimeValue)
    )
  ).join(' · ');

  return {
    primary,
    meta,
    title,
    accountEmail: primaryRepresentsAccountEmail ? '' : accountEmail,
    accountEmailMasked,
    requestMetadataTitle,
  };
};
