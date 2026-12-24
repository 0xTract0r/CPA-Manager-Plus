import i18n from '@/i18n';
import { authFilesApi } from '@/services/api/authFiles';
import { apiClient } from '@/services/api/client';
import type { Config } from '@/types/config';
import { extractArrayPayload } from '../model/base';
import { normalizeOpenAIChannel } from '../model/authMeta';
import type { MonitoringChannelMeta, MonitoringMetaPayload } from '../model/types';

export const loadMonitoringMetaPayload = async (
  config: Config | null | undefined
): Promise<MonitoringMetaPayload> => {
  const [authResult, channelResult] = await Promise.allSettled([
    authFilesApi.list(),
    apiClient.get('/openai-compatibility'),
  ]);

  const authFiles =
    authResult.status === 'fulfilled' && Array.isArray(authResult.value.files)
      ? authResult.value.files
      : [];
  const authFilesLoaded =
    authResult.status === 'fulfilled' && Array.isArray(authResult.value.files);

  let channels: MonitoringChannelMeta[] = [];
  const channelsLoaded = channelResult.status === 'fulfilled';

  if (channelResult.status === 'fulfilled') {
    channels = extractArrayPayload(channelResult.value, 'openai-compatibility')
      .map((item, index) => normalizeOpenAIChannel(item, index))
      .filter(Boolean) as MonitoringChannelMeta[];
  } else if (config?.openaiCompatibility?.length) {
    channels = config.openaiCompatibility
      .map((item, index) =>
        normalizeOpenAIChannel(
          {
            ...item,
            'base-url': item.baseUrl,
            'api-key-entries': item.apiKeyEntries,
            models: item.models,
          },
          index
        )
      )
      .filter(Boolean) as MonitoringChannelMeta[];
  }

  const message = (result: PromiseSettledResult<unknown>, label: string) => {
    if (result.status === 'fulfilled') return '';
    const reason = result.reason instanceof Error ? result.reason.message : String(result.reason);
    const detail = /timeout of \d+ms exceeded/i.test(reason)
      ? i18n.t('monitoring.codex_inspection_timeout')
      : reason;
    return `${label} · ${detail}`;
  };
  const error = [
    message(authResult, i18n.t('monitoring.data_tab_accounts')),
    message(channelResult, i18n.t('monitoring.channel_table_title')),
  ].filter(Boolean).join('；');

  return {
    authFiles,
    authFilesLoaded,
    channels,
    channelsLoaded,
    error,
    authFailed: authResult.status === 'rejected',
    channelsFailed: channelResult.status === 'rejected',
  };
};
