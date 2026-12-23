import type {
  TitlePolicy,
  TitleProvider,
  TitleTarget,
} from '@/services/api/conversationTitleSettings';

export const isListed = (providers: TitleProvider[], target: TitleTarget | null) =>
  !!target && providers.some((p) => p.id === target.provider && p.models.includes(target.model));

export const sameTarget = (a: TitleTarget | null, b: TitleTarget | null) =>
  a?.provider === b?.provider && a?.model === b?.model;

export function changeTarget(
  policy: TitlePolicy,
  role: 'primary' | 'fallback',
  target: TitleTarget
): TitlePolicy {
  const next = role === 'fallback' && !target.provider ? null : target;
  if (sameTarget(policy[role], next)) return policy;
  // 对旧的主备组合授予的自动切换许可不能转给新的模型。
  return { ...policy, [role]: next, fallback_enabled: false };
}

export function validatePolicy(policy: TitlePolicy, providers: TitleProvider[]) {
  const minutes = policy.interval_minutes;
  if (!Number.isInteger(minutes) || minutes < 30 || minutes > 1440) return 'intervalError';
  if (!policy.primary.model || (policy.fallback && !policy.fallback.model)) return 'incomplete';
  if (sameTarget(policy.primary, policy.fallback)) return 'duplicate';
  if (policy.fallback_enabled && !isListed(providers, policy.fallback)) return 'unavailable';
  return null;
}
