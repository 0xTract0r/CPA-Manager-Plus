import type { AuthFileItem } from '@/types';
import { resolveAuthFileAccountIdentity } from '@/utils/accountIdentity';
import { normalizeCodexMemberSnapshot } from '@/utils/authFileCredentialIdentity';
import {
  readAuthFileStatusAccountId,
  readAuthFileStatusCodexMember,
  readAuthFileStatusProvider,
  readAuthFileStatusRuntimeId,
} from '@/utils/authFileStatusMutation';

export type CodexReauthReconciliationCode =
  | 'identity_changed'
  | 'identity_ambiguous'
  | 'identity_unconfirmed';

export class CodexReauthReconciliationError extends Error {
  readonly code: CodexReauthReconciliationCode;

  constructor(code: CodexReauthReconciliationCode, message: string) {
    super(message);
    this.code = code;
    Object.defineProperty(this, 'name', {
      value: 'CodexReauthReconciliationError',
      enumerable: false,
      configurable: true,
    });
  }
}

export const isCodexReauthReconciliationError = (
  error: unknown
): error is CodexReauthReconciliationError => error instanceof CodexReauthReconciliationError;

export type CodexReauthTarget = {
  account: string;
  note?: string;
  email?: string;
  fileName: string;
  runtimeId?: string | null;
  provider?: string | null;
  authIndex?: string | number | null;
  accountId?: string | null;
  accountSnapshot?: string | null;
};

const readStringField = (source: Record<string, unknown>, keys: string[]): string => {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
};

export const createCodexReauthTargetFromAuthFile = (file: AuthFileItem): CodexReauthTarget => {
  const record = file as Record<string, unknown>;
  const identity = resolveAuthFileAccountIdentity(file);
  const account =
    identity.email ||
    readStringField(record, [
      'email',
      'account',
      'displayAccount',
      'display_account',
      'accountEmail',
      'account_email',
      'user',
      'username',
    ]) ||
    file.name;
  const accountId = readAuthFileStatusAccountId(file) || null;
  return {
    account,
    note: identity.note || undefined,
    email: identity.email || undefined,
    fileName: file.name,
    runtimeId: readAuthFileStatusRuntimeId(file) || null,
    provider: readAuthFileStatusProvider(file) || null,
    authIndex: (record.authIndex ?? record.auth_index ?? null) as string | number | null,
    accountId,
    accountSnapshot: readAuthFileStatusCodexMember(file) || null,
  };
};

export const findCodexReauthTargetForInspection = (
  record: Pick<CodexReauthTarget, 'accountId' | 'accountSnapshot' | 'authIndex' | 'runtimeId'>,
  credentials: readonly AuthFileItem[]
): CodexReauthTarget | null => {
  const member = normalizeCodexMemberSnapshot(record.accountSnapshot);
  const candidates = credentials
    .map(createCodexReauthTargetFromAuthFile)
    .filter(
      (target) =>
        target.provider === 'codex' &&
        target.fileName.trim() &&
        (!record.accountId || target.accountId === record.accountId) &&
        (!member || normalizeCodexMemberSnapshot(target.accountSnapshot) === member)
    );
  const indexed = candidates.filter(
    (target) =>
      (record.authIndex != null && target.authIndex != null &&
        String(record.authIndex) === String(target.authIndex)) ||
      (record.runtimeId && target.runtimeId === record.runtimeId)
  );
  if (indexed.length > 0) return indexed.length === 1 ? indexed[0] : null;
  return record.accountId && candidates.length === 1 ? candidates[0] : null;
};
