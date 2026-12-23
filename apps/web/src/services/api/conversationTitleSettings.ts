import { apiClient } from './client';

export type TitleTarget = { provider: string; model: string };
export type TitleProvider = { id: string; label: string; models: string[] };
export type TitlePolicy = {
  enabled: boolean;
  primary: TitleTarget;
  fallback: TitleTarget | null;
  fallback_enabled: boolean;
  interval_minutes: number;
};
export type TitleSettings = TitlePolicy & { providers: TitleProvider[] };

export class UnsupportedTitleSettings extends Error {}

const endpoint = '/conversation-title-settings';
const isTarget = (v: TitleTarget | null | undefined): v is TitleTarget =>
  typeof v?.provider === 'string' && typeof v.model === 'string';

// 旧版服务可能在未知路径返回 HTML。只在确认协议可用后允许编辑。
function parseSettings(data: TitleSettings): TitleSettings {
  if (
    typeof data?.enabled !== 'boolean' ||
    !isTarget(data.primary) ||
    (data.fallback != null && !isTarget(data.fallback)) ||
    typeof data.fallback_enabled !== 'boolean' ||
    !Number.isInteger(data.interval_minutes) ||
    !Array.isArray(data.providers) ||
    !data.providers.every(
      (p) =>
        typeof p?.id === 'string' &&
        typeof p.label === 'string' &&
        Array.isArray(p.models) &&
        p.models.every((m) => typeof m === 'string')
    )
  ) {
    throw new UnsupportedTitleSettings();
  }
  return { ...data, fallback: data.fallback ?? null };
}

const target = ({ provider, model }: TitleTarget): TitleTarget => ({ provider, model });

export const conversationTitleSettingsApi = {
  async get(signal?: AbortSignal) {
    return parseSettings(await apiClient.get<TitleSettings>(endpoint, { signal }));
  },

  async save(policy: TitlePolicy) {
    // 仅回传用户可编辑项，避免将供应商列表或未来增加的字段带入保存请求。
    const body: TitlePolicy = {
      enabled: policy.enabled,
      primary: target(policy.primary),
      fallback: policy.fallback ? target(policy.fallback) : null,
      fallback_enabled: Boolean(policy.fallback) && policy.fallback_enabled,
      interval_minutes: policy.interval_minutes,
    };
    return parseSettings(await apiClient.put<TitleSettings>(endpoint, body));
  },

  async test(selection: TitleTarget, signal?: AbortSignal) {
    // 探测正文由网关生成，前端只提供模型选择。
    const result = await apiClient.post<{ ok: boolean }>(endpoint + '/test', target(selection), {
      signal,
    });
    return result?.ok === true;
  },
};
