/**
 * 账号设置(身份隔离)弹窗。
 *
 * 迁移自旧版 fork `apps/web/src/features/authFiles/components/AuthFilesPrefixProxyEditorModal.tsx`
 * （旧版同名弹窗语义 = 结构化账号设置 + 身份隔离；与 cpamp 现有的
 * `AuthFilesPrefixProxyEditorModal.tsx`——那是「编辑整份 auth 文件原始 JSON」的
 * cpamp 原生弹窗——完全不同，二者并存，互不替代）。
 *
 * 三大分区：
 *  1. 可编辑账号设置（白名单 PATCH：proxy_url / note / disabled / refresh_enabled /
 *     extra_headers / transport_profile / tls_profile）
 *  2. 只读身份模型（synthetic_device_id / managed_header_state 当前投影 /
 *     Claude 客户端版本观测 / 运行时 TLS 身份 / warnings）
 *  3. 只读身份变更审计（managed_header_state.history，按「身份模型变更」vs
 *     「例行版本刷新」分类展示）
 */
import { useTranslation } from 'react-i18next';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { json } from '@codemirror/lang-json';
import { search, searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { keymap } from '@codemirror/view';
import { JsonView } from 'react-json-view-lite';
import 'react-json-view-lite/dist/index.css';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { Input } from '@/components/ui/Input';
import { ToggleSwitch } from '@/components/ui/ToggleSwitch';
import type {
  AccountSettingsEditorField,
  AccountSettingsEditorFieldValue,
  AccountSettingsEditorState,
  AccountSettingsSaveOptions,
} from '@/features/authFiles/hooks/useAuthFilesAccountSettings';
import type { ProxyDuplicateUsage } from '@/utils/proxyPreflight';
import { formatProxyDuplicateWarning } from '@/utils/proxyInlineValidation';
import type {
  AuthFileClientVersionObservation,
  AuthFileHeaderMap,
  AuthFileManagedHeaderHistoryEntry,
} from '@/types/authFile';
import { useNotificationStore, useThemeStore } from '@/stores';
import { formatInUtc8 } from '@/utils/format';
import {
  canViewAuthFileAuditHistory,
  supportsAuthFileWebsockets,
} from '@/features/authFiles/constants';
// §2（farm-proxy-rotation）换代理二次确认门禁：账号是「已纳入农场的 Claude 账号」
// 且本次保存实际改动了 proxy_url 时，确认后调 POST /api/farm/rotate-proxy。
import { useFarmRotateProxy } from '@/features/farm/hooks/useFarmRotateProxy';
import type { FarmEnv } from '@/types/farm';
import { AccountFastImpactPanel } from './AccountFastImpactPanel';
import { AccountWarmupSummary } from './AccountWarmupSummary';
import { AuthFilesReauthHistoryPanel } from './AuthFilesReauthHistoryPanel';
import { AuthFilesStatusHistoryPanel } from './AuthFilesStatusHistoryPanel';
import styles from './AuthFilesAccountSettingsModal.module.scss';

/**
 * 审计时间戳 `recorded_at` 是后端原样 UTC 串（带 T/Z）。展示时统一转换为
 * `Asia/Shanghai`（UTC+8）；无法解析时回退原串，空值显示 '-'。
 * 复用共享 `utils/format` 的 `formatInUtc8`，与旧版 `utils/datetime` 口径一致，
 * 不再在本文件内维护私有格式化逻辑。
 */
function formatAuditRecordedAt(value: string | undefined): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '-';
  return formatInUtc8(
    raw,
    { dateStyle: 'medium', timeStyle: 'medium', withZoneLabel: true },
    undefined,
    raw
  );
}

/**
 * 客户端版本观测的 `last_seen_at` / `first_seen_at` 是后端原样 UTC 串（带 T/Z）。
 * 与审计区、账号 modtime 保持同一 UTC+8 展示口径，避免同弹窗内出现裸 UTC 串与
 * UTC+8 混排；无法解析时回退原串，空值显示 '-'。
 */
function formatObservationSeenAt(value: string | undefined): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '-';
  return formatInUtc8(
    raw,
    { dateStyle: 'medium', timeStyle: 'medium', withZoneLabel: true },
    undefined,
    raw
  );
}

/**
 * 从 `editor.originalSerializedRequest`（PATCH 基线序列化 JSON，顶层含
 * `proxy_url` 字段，定义见 useAuthFilesAccountSettings.ts normalizeSettings /
 * buildPatchRequest）解析出「本次编辑前」的 proxy_url 基线，用于 §2 判断本次
 * 保存是否真的改动了 proxy_url（而非只改了 note/disabled 等其它白名单字段），
 * 避免误触发换代理二次确认。
 *
 * 返回 `undefined` 表示解析失败（理论上不会发生，防御式兜底）——调用方按
 * fail-closed 处理：宁可多问一次换代理确认，也不要因为解析异常静默漏掉。
 */
function parseOriginalProxyUrl(
  originalSerializedRequest: string | undefined
): string | null | undefined {
  if (!originalSerializedRequest) return undefined;
  try {
    const parsed = JSON.parse(originalSerializedRequest) as { proxy_url?: unknown };
    return typeof parsed.proxy_url === 'string' ? parsed.proxy_url : null;
  } catch {
    return undefined;
  }
}

export type AuthFilesAccountSettingsModalProps = {
  disableControls: boolean;
  editor: AccountSettingsEditorState | null;
  updatedText: string;
  dirty: boolean;
  /** 身份变更审计面板（reauth / status 历史）的重载键；账号设置保存等操作后由页面 bump。 */
  auditReloadKey?: number;
  onClose: () => void;
  onCopyText: (text: string) => void | Promise<void>;
  onSave: (options?: AccountSettingsSaveOptions) => void;
  onChange: (field: AccountSettingsEditorField, value: AccountSettingsEditorFieldValue) => void;
  /**
   * 当前编辑中的 proxy_url 被同类型其它账号占用的情况（软提醒，来自 hook）。
   * 农场换代理确认框据此一并展示占用提醒，确认后保存不再重复弹占用确认。
   */
  proxyDuplicate?: ProxyDuplicateUsage;
  /** 代理输入框失焦（blur）时触发的内联实时校验（格式→查重→连通性探针 + 就地展示）。 */
  onProxyBlur?: () => void;
  /** 进入独立账号策略窗口；基础设置有未保存修改时禁止跳转。 */
  onOpenLimits?: () => void;
};

type ManagedHeaderHistoryDiffRow = {
  field: string;
  previous?: unknown;
  next?: unknown;
};

type TranslateFn = (key: string, options?: Record<string, unknown>) => string;

const VERSIONED_CAPABILITIES_FIELD = 'versioned_capabilities';
const expandReadablePreview = (level: number) => level < 2;

/**
 * 纯「版本高水位」字段：这些字段单独变化属于例行 UA/版本刷新，
 * 不属于身份模型级变更。匹配时大小写不敏感并去掉 map 前缀。
 */
const ROUTINE_VERSION_FIELDS = new Set([
  'user-agent',
  'version',
  'x-stainless-package-version',
  'x-stainless-runtime-version',
  VERSIONED_CAPABILITIES_FIELD,
]);

const ROUTINE_REASONS = new Set(['managed-header-refresh', 'observed-client-profile']);

function stripHistoryFieldPrefix(field: string): string {
  return field.replace(/^(versioned_capabilities|summary_headers|managed_headers|headers)\./, '');
}

function headerMapsDiffer(
  previous: AuthFileHeaderMap | undefined,
  next: AuthFileHeaderMap | undefined
): boolean {
  const keys = new Set([...Object.keys(previous || {}), ...Object.keys(next || {})]);
  for (const key of keys) {
    if ((previous?.[key] || '').trim() !== (next?.[key] || '').trim()) {
      return true;
    }
  }
  return false;
}

type IdentityAuditClass = 'significant' | 'routine';

/**
 * 审计分类：A 类/运行时指纹快照有 diff、或 changed_fields 含非版本字段的，
 * 视为「身份模型变更」突出展示；纯 UA/版本高水位刷新归为例行流水折叠。
 */
function classifyIdentityAuditEntry(entry: AuthFileManagedHeaderHistoryEntry): IdentityAuditClass {
  if (headerMapsDiffer(entry.previous_stable_identity, entry.next_stable_identity)) {
    return 'significant';
  }
  if (headerMapsDiffer(entry.previous_runtime_fingerprint, entry.next_runtime_fingerprint)) {
    return 'significant';
  }
  const changedFields = (entry.changed_fields || []).filter(Boolean);
  if (changedFields.length > 0) {
    return changedFields.every((field) =>
      ROUTINE_VERSION_FIELDS.has(stripHistoryFieldPrefix(field).toLowerCase())
    )
      ? 'routine'
      : 'significant';
  }
  // 没有字段级 diff 时按 reason 兜底：已知例行刷新归例行，未知原因突出展示。
  return ROUTINE_REASONS.has((entry.reason || '').trim().toLowerCase()) ? 'routine' : 'significant';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function ReadOnlyCodeViewer({
  value,
  minRows = 4,
  testId,
  label,
  onCopyText,
}: {
  value: string;
  minRows?: number;
  testId?: string;
  label: string;
  onCopyText?: (text: string) => void | Promise<void>;
}) {
  const trimmed = value.trim();
  let parsed: unknown = null;
  let isJson = false;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      parsed = JSON.parse(trimmed) as unknown;
      isJson = Boolean(parsed) && typeof parsed === 'object';
    } catch {
      isJson = false;
    }
  }

  return (
    <div
      className={styles.readOnlyViewer}
      data-testid={testId}
      data-readonly-label={label}
      style={{ minHeight: `${Math.max(3, minRows) * 20 + 24}px` }}
      tabIndex={0}
    >
      <div className={styles.readOnlyToolbar}>
        <span className={styles.readOnlyBadge}>{label}</span>
        {isJson && (
          <span className={styles.readOnlyBadge} data-testid="account-settings-json-viewer-badge">
            JSON tree
          </span>
        )}
        {onCopyText && value && (
          <button
            type="button"
            className={styles.readOnlyCopyButton}
            data-testid="account-settings-json-viewer-copy"
            onClick={() => void onCopyText(value)}
          >
            Copy
          </button>
        )}
      </div>
      {isJson ? (
        <div className={styles.jsonTree} data-testid="account-settings-json-tree">
          <JsonView
            data={parsed as object}
            shouldExpandNode={expandReadablePreview}
            clickToExpandNode
            compactTopLevel
            style={{
              container: styles.jsonTreeContainer,
              childFieldsContainer: styles.jsonTreeChildFields,
              basicChildStyle: styles.jsonTreeChild,
              label: styles.jsonTreeLabel,
              clickableLabel: styles.jsonTreeClickableLabel,
              nullValue: styles.jsonTreeNull,
              undefinedValue: styles.jsonTreeNull,
              numberValue: styles.jsonTreeNumber,
              stringValue: styles.jsonTreeString,
              booleanValue: styles.jsonTreeBoolean,
              otherValue: styles.jsonTreeOther,
              punctuation: styles.jsonTreePunctuation,
              expandIcon: styles.jsonTreeExpandIcon,
              collapseIcon: styles.jsonTreeCollapseIcon,
              collapsedContent: styles.jsonTreeCollapsedContent,
              quotesForFieldNames: true,
              stringifyStringValues: true,
            }}
          />
        </div>
      ) : (
        <pre className={styles.readOnlyCode}>
          <code>{value || '-'}</code>
        </pre>
      )}
    </div>
  );
}

function ManagedHeadersPanel({ entries, t }: { entries: [string, string][]; t: TranslateFn }) {
  return (
    <div className="form-group">
      <label>
        {t('auth_files.account_settings_managed_headers', {
          defaultValue: 'Core-managed request headers',
        })}
      </label>
      <div
        className={styles.managedHeaderPanel}
        data-testid="account-settings-managed-headers-panel"
      >
        <div className={styles.managedHeaderPlainHeader}>
          <span>
            {t('auth_files.account_settings_managed_headers_runtime_title', {
              defaultValue: 'Actually applied by runtime',
            })}
          </span>
          <span className={styles.managedHeaderMeta}>
            {t('auth_files.account_settings_managed_headers_count', {
              count: entries.length,
              defaultValue: '{{count}} headers',
            })}
          </span>
        </div>
        {entries.length > 0 ? (
          <table className={styles.managedHeaderTable}>
            <thead>
              <tr>
                <th>
                  {t('auth_files.account_settings_managed_headers_table_name', {
                    defaultValue: 'Header',
                  })}
                </th>
                <th>
                  {t('auth_files.account_settings_managed_headers_table_value', {
                    defaultValue: 'Runtime value',
                  })}
                </th>
              </tr>
            </thead>
            <tbody>
              {entries.map(([name, value]) => (
                <tr data-testid="account-settings-managed-header-row" key={name}>
                  <th scope="row" className={styles.managedHeaderKey}>
                    {name}
                  </th>
                  <td
                    data-label={t('auth_files.account_settings_managed_headers_table_value', {
                      defaultValue: 'Runtime value',
                    })}
                  >
                    <code className={styles.managedHeaderValue} title={value}>
                      {value}
                    </code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className={styles.managedHeaderEmpty}>
            {t('auth_files.account_settings_managed_headers_empty', {
              defaultValue: 'No core-managed headers for this provider.',
            })}
          </div>
        )}
      </div>
      <div className="hint">
        {t('auth_files.account_settings_managed_headers_hint', {
          defaultValue:
            'Read-only. These are the headers core will merge into the runtime request. Use Extra headers only for user-owned additions.',
        })}
      </div>
    </div>
  );
}

function ClaudeHeaderStrategyPanel({ t }: { t: TranslateFn }) {
  const rows = [
    ['User-Agent', 'auth_files.account_settings_claude_header_strategy_client_version'],
    [
      'X-Stainless-Package-Version',
      'auth_files.account_settings_claude_header_strategy_client_version',
    ],
    [
      'X-Stainless-Runtime-Version',
      'auth_files.account_settings_claude_header_strategy_client_runtime',
    ],
    [
      'X-Stainless-Os / X-Stainless-Arch',
      'auth_files.account_settings_claude_header_strategy_platform',
    ],
    ['X-App', 'auth_files.account_settings_claude_header_strategy_stable'],
  ] as const;

  return (
    <div className="form-group">
      <label>
        {t('auth_files.account_settings_claude_header_strategy', {
          defaultValue: 'Claude request header strategy',
        })}
      </label>
      <div
        className={styles.managedHeaderPanel}
        data-testid="account-settings-claude-header-strategy-panel"
      >
        <div className={styles.managedHeaderPlainHeader}>
          <span>
            {t('auth_files.account_settings_claude_header_strategy_runtime_title', {
              defaultValue: 'Resolved per incoming Claude CLI request',
            })}
          </span>
          <span className={styles.managedHeaderMeta}>Claude only</span>
        </div>
        <table className={styles.managedHeaderTable}>
          <thead>
            <tr>
              <th>
                {t('auth_files.account_settings_managed_headers_table_name', {
                  defaultValue: 'Header',
                })}
              </th>
              <th>
                {t('auth_files.account_settings_claude_header_strategy_source', {
                  defaultValue: 'Source',
                })}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([name, sourceKey]) => (
              <tr data-testid="account-settings-claude-header-strategy-row" key={name}>
                <th scope="row" className={styles.managedHeaderKey}>
                  {name}
                </th>
                <td
                  data-label={t('auth_files.account_settings_claude_header_strategy_source', {
                    defaultValue: 'Source',
                  })}
                >
                  <span className={styles.managedHeaderValue}>
                    {t(sourceKey, {
                      defaultValue:
                        'From the real incoming Claude CLI request; account fallback is used only before this core observes a compatible client.',
                    })}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="hint">
        {t('auth_files.account_settings_claude_header_strategy_hint', {
          defaultValue:
            "Claude does not pin one managed version on the account page. Concrete versions are shown below as this account's recent observations, with a shared baseline used only before this account has one of its own.",
        })}
      </div>
    </div>
  );
}

/**
 * 大小写不敏感地在若干 header map 里解析某个 header 的字面值。
 * 优先取先给出的 map（managedHeaders 优先于 summary_headers）；命中空串视为未透出。
 */
function resolveHeaderLiteral(maps: (AuthFileHeaderMap | undefined)[], name: string): string {
  const target = name.toLowerCase();
  for (const map of maps) {
    if (!map) continue;
    for (const [key, value] of Object.entries(map)) {
      if (key.toLowerCase() === target) {
        const literal = String(value ?? '').trim();
        if (literal) return literal;
      }
    }
  }
  return '';
}

/**
 * 最终出站指纹 header（实际值）表——Claude/农场号专用。
 * 与上方 ClaudeHeaderStrategyPanel（header→来源，无值）并列：这里渲染 core 已投影的
 * 真实字面值，数据来自 editor.managedHeaders / managed_header_state.current
 * （summary_headers + runtime_fingerprint），不新增数据获取。
 *  - 版本/客户端类 header 取 managedHeaders → summary_headers。
 *  - X-Stainless-Os / X-Stainless-Arch 取 runtime_fingerprint（裸农场号可能未透出）。
 * device_id 不是 header，不在此表（另有合成 device_id 区展示）。
 */
function ClaudeOutboundFingerprintPanel({
  managedHeaders,
  summaryHeaders,
  runtimeFingerprint,
  t,
}: {
  managedHeaders: AuthFileHeaderMap;
  summaryHeaders: AuthFileHeaderMap | undefined;
  runtimeFingerprint: AuthFileHeaderMap | undefined;
  t: TranslateFn;
}) {
  const headerMaps: (AuthFileHeaderMap | undefined)[] = [managedHeaders, summaryHeaders];
  const runtimePlaceholder = t('auth_files.account_settings_outbound_fingerprint_not_surfaced', {
    defaultValue: 'Not surfaced (PATCH account settings metadata to expose)',
  });
  const rows: { name: string; value: string; missingPlaceholder: string; isRuntime: boolean }[] = [
    ...[
      'User-Agent',
      'X-App',
      'X-Stainless-Package-Version',
      'X-Stainless-Runtime-Version',
      'X-Stainless-Timeout',
    ].map((name) => ({
      name,
      value: resolveHeaderLiteral(headerMaps, name),
      missingPlaceholder: '-',
      isRuntime: false,
    })),
    ...['X-Stainless-Os', 'X-Stainless-Arch'].map((name) => ({
      name,
      value: resolveHeaderLiteral([runtimeFingerprint], name),
      missingPlaceholder: runtimePlaceholder,
      isRuntime: true,
    })),
  ];

  return (
    <div className="form-group">
      <label>
        {t('auth_files.account_settings_outbound_fingerprint', {
          defaultValue: 'Final outbound fingerprint headers (actual values)',
        })}
      </label>
      <div
        className={styles.managedHeaderPanel}
        data-testid="account-settings-outbound-fingerprint-panel"
      >
        <div className={styles.managedHeaderPlainHeader}>
          <span>
            {t('auth_files.account_settings_outbound_fingerprint_runtime_title', {
              defaultValue: 'Concrete values core merges into the outbound request',
            })}
          </span>
          <span className={styles.managedHeaderMeta}>Claude only</span>
        </div>
        <table className={styles.managedHeaderTable}>
          <thead>
            <tr>
              <th>
                {t('auth_files.account_settings_managed_headers_table_name', {
                  defaultValue: 'Header',
                })}
              </th>
              <th>
                {t('auth_files.account_settings_managed_headers_table_value', {
                  defaultValue: 'Runtime value',
                })}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr data-testid="account-settings-outbound-fingerprint-row" key={row.name}>
                <th scope="row" className={styles.managedHeaderKey}>
                  {row.name}
                </th>
                <td
                  data-label={t('auth_files.account_settings_managed_headers_table_value', {
                    defaultValue: 'Runtime value',
                  })}
                >
                  {row.value ? (
                    <code className={styles.managedHeaderValue} title={row.value}>
                      {row.value}
                    </code>
                  ) : (
                    <span
                      className={styles.outboundFingerprintMissing}
                      data-testid={
                        row.isRuntime ? 'account-settings-outbound-fingerprint-missing' : undefined
                      }
                    >
                      {row.missingPlaceholder}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="hint">
        {t('auth_files.account_settings_outbound_fingerprint_hint', {
          defaultValue:
            'Read-only. These are the concrete header values core will send on the wire for this account. Platform rows (Os/Arch) come from the runtime fingerprint; a bare farm account that has not surfaced them yet shows a placeholder instead of a fabricated value.',
        })}
      </div>
    </div>
  );
}

function ClaudeClientVersionObservationsPanel({
  observations,
  t,
}: {
  observations: AuthFileClientVersionObservation[];
  t: TranslateFn;
}) {
  const rows = observations.slice(0, 8);
  const sourceLabel = (source: AuthFileClientVersionObservation['source']) => {
    if (typeof source === 'string') return source;
    if (source && typeof source === 'object') {
      const value = source.source;
      return typeof value === 'string' ? value : '';
    }
    return '';
  };
  const userAgentContext = (userAgent?: string) => {
    const value = userAgent?.trim() || '';
    const match = value.match(/\(([^)]+)\)\s*$/);
    return match?.[1] || '';
  };

  return (
    <div className="form-group">
      <label>
        {t('auth_files.account_settings_claude_client_observations', {
          defaultValue: 'Recent Claude client observations',
        })}
      </label>
      <div
        className={styles.managedHeaderPanel}
        data-testid="account-settings-claude-client-observations-panel"
      >
        <div className={styles.managedHeaderPlainHeader}>
          <span>
            {t('auth_files.account_settings_claude_client_observations_runtime_title', {
              defaultValue: 'Observed for this account (falls back to a shared baseline)',
            })}
          </span>
          <span className={styles.managedHeaderMeta}>
            {t('auth_files.account_settings_claude_client_observations_count', {
              count: rows.length,
              defaultValue: '{{count}} versions',
            })}
          </span>
        </div>
        {rows.length > 0 ? (
          <table className={`${styles.managedHeaderTable} ${styles.clientObservationTable}`}>
            <thead>
              <tr>
                <th>
                  {t('auth_files.account_settings_claude_client_version', {
                    defaultValue: 'Version',
                  })}
                </th>
                <th>
                  {t('auth_files.account_settings_claude_client_user_agent', {
                    defaultValue: 'User-Agent',
                  })}
                </th>
                <th>
                  {t('auth_files.account_settings_claude_client_last_seen', {
                    defaultValue: 'Last seen',
                  })}
                </th>
                <th>
                  {t('auth_files.account_settings_claude_client_requests', {
                    defaultValue: 'Requests',
                  })}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((observation, index) => (
                <tr
                  data-testid="account-settings-claude-client-observation-row"
                  key={`${observation.version || 'unknown'}-${observation.user_agent || index}`}
                >
                  <th scope="row" className={styles.managedHeaderKey}>
                    {observation.version || '-'}
                    <span className={styles.clientObservationSubtext}>
                      {[observation.package_version, observation.runtime_version]
                        .filter(Boolean)
                        .join(' · ') || '-'}
                    </span>
                  </th>
                  <td
                    data-label={t('auth_files.account_settings_claude_client_user_agent', {
                      defaultValue: 'User-Agent',
                    })}
                  >
                    <code
                      className={`${styles.managedHeaderValue} ${styles.clientObservationUserAgent}`}
                      data-testid="account-settings-claude-client-user-agent"
                      title={observation.user_agent}
                      aria-label={observation.user_agent || undefined}
                      tabIndex={0}
                    >
                      {observation.user_agent || '-'}
                    </code>
                    <span className={styles.clientObservationSubtext}>
                      {[
                        userAgentContext(observation.user_agent),
                        observation.os,
                        observation.arch,
                        sourceLabel(observation.source),
                      ]
                        .filter(Boolean)
                        .join(' · ') || '-'}
                    </span>
                  </td>
                  <td
                    data-label={t('auth_files.account_settings_claude_client_last_seen', {
                      defaultValue: 'Last seen',
                    })}
                  >
                    <code
                      className={styles.managedHeaderValue}
                      title={observation.last_seen_at || observation.first_seen_at}
                    >
                      {formatObservationSeenAt(
                        observation.last_seen_at || observation.first_seen_at
                      )}
                    </code>
                  </td>
                  <td
                    data-label={t('auth_files.account_settings_claude_client_requests', {
                      defaultValue: 'Requests',
                    })}
                  >
                    <code className={styles.managedHeaderValue}>
                      {String(observation.request_count || 0)}
                    </code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div
            className={styles.managedHeaderEmpty}
            data-testid="account-settings-claude-client-observations-empty"
          >
            {t('auth_files.account_settings_claude_client_observations_empty', {
              defaultValue:
                'No real Claude CLI request has been observed for this account yet, and no shared baseline is available.',
            })}
          </div>
        )}
      </div>
      <div className="hint">
        {t('auth_files.account_settings_claude_client_observations_hint', {
          defaultValue:
            "Claude runtime resolves version markers from real incoming Claude CLI requests first, and records observations separately per account. This list shows this account's own observations by default; it only falls back to a shared cross-account baseline when this account has no observation of its own yet — which is why different accounts can show the same entry before either has a real request, switching to the account's own data as soon as one arrives. It is not a fixed managed version, and not a complete audit log of every client.",
        })}
      </div>
    </div>
  );
}

function EditableJsonCodeField({
  value,
  placeholder,
  disabled,
  invalid,
  testId,
  theme,
  onChange,
}: {
  value: string;
  placeholder: string;
  disabled: boolean;
  invalid: boolean;
  testId: string;
  theme: 'light' | 'dark';
  onChange: (value: string) => void;
}) {
  const extensions = useMemo(
    () => [json(), search(), highlightSelectionMatches(), keymap.of(searchKeymap)],
    []
  );

  return (
    <div
      className={`${styles.jsonEditor} ${invalid ? styles.jsonEditorInvalid : ''}`}
      data-testid={`${testId}-wrapper`}
    >
      <CodeMirror
        value={value}
        onChange={onChange}
        extensions={extensions}
        theme={theme}
        editable={!disabled}
        placeholder={placeholder}
        minHeight="112px"
        data-testid={testId}
        basicSetup={{
          lineNumbers: true,
          highlightActiveLineGutter: true,
          highlightActiveLine: true,
          foldGutter: true,
          dropCursor: true,
          allowMultipleSelections: true,
          indentOnInput: true,
          bracketMatching: true,
          closeBrackets: true,
          autocompletion: false,
          rectangularSelection: true,
          crosshairCursor: false,
          highlightSelectionMatches: true,
          closeBracketsKeymap: true,
          searchKeymap: true,
          foldKeymap: true,
          completionKeymap: false,
          lintKeymap: true,
        }}
      />
    </div>
  );
}

function parseRecordText(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readString(record: Record<string, unknown> | null, key: string): string {
  const value = record?.[key];
  return typeof value === 'string' && value.trim() ? value : '-';
}

function readBooleanLabel(record: Record<string, unknown> | null, key: string): string {
  const value = record?.[key];
  if (value === true) return 'Yes';
  if (value === false) return 'No';
  return '-';
}

function RuntimeTlsSummary({
  runtimeProfileText,
  runtimeIdentityText,
}: {
  runtimeProfileText: string;
  runtimeIdentityText: string;
}) {
  const runtimeProfile = parseRecordText(runtimeProfileText);
  const runtimeIdentity = parseRecordText(runtimeIdentityText);
  const identityCurrent = isRecord(runtimeIdentity?.current) ? runtimeIdentity.current : null;
  const provider = readString(runtimeProfile, 'provider');
  const tlsStatus = readString(runtimeProfile, 'tls_status');
  const transportStatus = readString(runtimeProfile, 'transport_status');
  const tlsFamily = readString(runtimeProfile, 'tls_family');
  const transportKind = readString(runtimeProfile, 'transport_kind');
  const isClaude = provider.toLowerCase() === 'claude';
  const isCodex = provider.toLowerCase() === 'codex';

  if (!runtimeProfile && !identityCurrent) {
    return null;
  }

  return (
    <div className={styles.runtimeTlsSummaryPanel} data-testid="account-settings-tls-summary-panel">
      <div className={styles.runtimeTlsSummaryHeader}>
        <strong>Current runtime identity</strong>
        <div className={styles.runtimeTlsSummaryBadges}>
          {runtimeProfile?.core_managed === true && <span>Core managed</span>}
          <span>{readString(runtimeProfile, 'profile_id')}</span>
          <span>{readString(runtimeProfile, 'tls_profile_id')}</span>
          {transportKind !== '-' && <span>{transportKind}</span>}
          {tlsFamily !== '-' && <span>{tlsFamily}</span>}
        </div>
      </div>
      <div className={styles.runtimeTlsSummaryGrid}>
        <div>
          <span>Provider</span>
          <strong>{provider}</strong>
        </div>
        <div>
          <span>Identity revision</span>
          <strong>{String(identityCurrent?.revision ?? '-')}</strong>
        </div>
        <div>
          <span>Host</span>
          <strong>{readString(identityCurrent, 'base_url_host')}</strong>
        </div>
        <div>
          <span>Source</span>
          <strong>{readString(runtimeProfile, 'source')}</strong>
        </div>
        <div>
          <span>TLS family</span>
          <strong>{readString(runtimeProfile, 'tls_family')}</strong>
        </div>
        <div>
          <span>Runtime enforced</span>
          <strong>{readBooleanLabel(runtimeProfile, 'tls_configured')}</strong>
        </div>
      </div>
      <div className={styles.runtimeTlsSummaryText}>
        {isClaude && (
          <p>
            Claude default TLS is <strong>claude_cli_clienthello_v1</strong>: a uTLS HelloCustom
            replicating the real claude-cli Node/OpenSSL ClientHello (target JA3 e97f5146, ALPN
            http/1.1 only). Legacy reqwest/rustls and Chrome-like uTLS aliases are explicit opt-in
            only.
          </p>
        )}
        {isCodex && (
          <p>
            Codex default TLS is <strong>codex_rustls_native_v1</strong>: a uTLS profile replicating
            the real codex-rs rustls ClientHello (target JA3 e4d448cd), with core-managed headers
            and account-isolated transport.
          </p>
        )}
        <p>{tlsStatus}</p>
        <p>{transportStatus}</p>
      </div>
    </div>
  );
}

function formatHistoryValue(value: unknown): string {
  if (value === undefined) return '-';
  if (value === null) return 'null';
  if (typeof value === 'string') return value || '""';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);

  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function getHistoryMapValue(map: Record<string, unknown> | undefined, field: string): unknown {
  if (!map) return undefined;

  const fieldVariants = [
    field,
    stripHistoryFieldPrefix(field),
    field.replace(/^stable_identity\./, ''),
    field.replace(/^runtime_fingerprint\./, ''),
  ];

  for (const variant of fieldVariants) {
    if (Object.prototype.hasOwnProperty.call(map, variant)) {
      return map[variant];
    }
  }

  return undefined;
}

function historySideMaps(
  entry: AuthFileManagedHeaderHistoryEntry,
  side: 'previous' | 'next'
): (AuthFileHeaderMap | undefined)[] {
  return side === 'previous'
    ? [
        entry.previous_versioned_capabilities,
        entry.previous_stable_identity,
        entry.previous_runtime_fingerprint,
        entry.previous_summary_headers,
      ]
    : [
        entry.next_versioned_capabilities,
        entry.next_stable_identity,
        entry.next_runtime_fingerprint,
        entry.next_summary_headers,
      ];
}

function getHistoryValue(
  entry: AuthFileManagedHeaderHistoryEntry,
  field: string,
  side: 'previous' | 'next'
): unknown {
  for (const map of historySideMaps(entry, side)) {
    const value = getHistoryMapValue(map, field);
    if (value !== undefined) return value;
  }

  const genericMap = entry[side];
  return getHistoryMapValue(isRecord(genericMap) ? genericMap : undefined, field);
}

function buildHistoryDiffRows(
  entry: AuthFileManagedHeaderHistoryEntry
): ManagedHeaderHistoryDiffRow[] {
  const mapBackedFields = [
    ...historySideMaps(entry, 'previous'),
    ...historySideMaps(entry, 'next'),
  ].flatMap((map) => Object.keys(map || {}));
  const changedFields = entry.changed_fields || [];
  const shouldPreferMapFields =
    mapBackedFields.length > 0 &&
    changedFields.some((field) => field === VERSIONED_CAPABILITIES_FIELD);
  const fields = Array.from(
    new Set(
      [
        ...mapBackedFields,
        ...changedFields.filter(
          (field) => !(shouldPreferMapFields && field === VERSIONED_CAPABILITIES_FIELD)
        ),
      ].filter(Boolean)
    )
  ).sort();

  return fields
    .map((field) => ({
      field,
      previous: getHistoryValue(entry, field, 'previous'),
      next: getHistoryValue(entry, field, 'next'),
    }))
    .filter(
      (row) =>
        (row.previous !== undefined || row.next !== undefined) &&
        formatHistoryValue(row.previous) !== formatHistoryValue(row.next)
    );
}

function identityAuditReasonLabel(reason: string | undefined, t: TranslateFn): string {
  switch ((reason || '').trim().toLowerCase()) {
    case 'managed-header-refresh':
      return t('auth_files.account_settings_identity_audit_reason_managed_refresh', {
        defaultValue: 'Managed header refresh',
      });
    case 'observed-client-profile':
      return t('auth_files.account_settings_identity_audit_reason_observed', {
        defaultValue: 'Observed client profile',
      });
    case 'runtime-identity-refresh':
      return t('auth_files.account_settings_identity_audit_reason_runtime_identity', {
        defaultValue: 'Runtime identity refresh',
      });
    default:
      return reason || 'identity-change';
  }
}

/**
 * 版本来源（core `managed_header_state` 的 Source）人类可读标签。
 * core 取值：
 *  - `observed:first_party` 真实客户端请求观测
 *  - `online:npm`           在线 npm 最新版本
 *  - `community:codex-proxy` 社区 codex-proxy 策略
 *  - `default`              内置默认基线
 */
function identityAuditSourceLabel(source: string | undefined, t: TranslateFn): string {
  const normalized = (source || '').trim().toLowerCase();
  switch (normalized) {
    case 'observed:first_party':
      return t('auth_files.account_settings_identity_audit_source_observed', {
        defaultValue: 'Real client observed',
      });
    case 'online:npm':
      return t('auth_files.account_settings_identity_audit_source_online_npm', {
        defaultValue: 'Online npm',
      });
    case 'community:codex-proxy':
      return t('auth_files.account_settings_identity_audit_source_codex_proxy', {
        defaultValue: 'Community codex-proxy',
      });
    case 'default':
      return t('auth_files.account_settings_identity_audit_source_default', {
        defaultValue: 'Default baseline',
      });
    default:
      return source?.trim() || '';
  }
}

/**
 * 选取该条审计记录「当前版本依据」的 Source 原始值。
 * 优先 `next_source`（这版变更后的来源），回退 `source`，再回退 `previous_source`。
 */
function identityAuditEntrySource(entry: AuthFileManagedHeaderHistoryEntry): string {
  return (
    (entry.next_source || '').trim() ||
    (entry.source || '').trim() ||
    (entry.previous_source || '').trim()
  );
}

function IdentityAuditEntry({
  entry,
  variant,
  formatFieldList,
  t,
}: {
  entry: AuthFileManagedHeaderHistoryEntry;
  variant: IdentityAuditClass;
  formatFieldList: (fields: string[]) => string;
  t: TranslateFn;
}) {
  const diffRows = buildHistoryDiffRows(entry);
  const entryClassName =
    variant === 'significant'
      ? `${styles.managedHeaderHistoryEntry} ${styles.identityAuditEntrySignificant}`
      : styles.managedHeaderHistoryEntry;

  const rawSource = identityAuditEntrySource(entry);
  const sourceLabel = identityAuditSourceLabel(rawSource, t);
  const sourceUrl = (entry.next_source_url || entry.source_url || '').trim();

  return (
    <div
      className={entryClassName}
      data-testid={`account-settings-identity-audit-entry-${variant}`}
    >
      <div className={styles.managedHeaderHistorySummary}>
        <div className={styles.managedHeaderHistoryMeta}>
          <strong>{formatAuditRecordedAt(entry.recorded_at)}</strong>
          <span>{identityAuditReasonLabel(entry.reason, t)}</span>
          {sourceLabel && (
            <span
              className={styles.identityAuditSourceTag}
              data-testid="account-settings-identity-audit-source"
              title={sourceUrl || rawSource}
            >
              {t('auth_files.account_settings_identity_audit_source_inline', {
                defaultValue: 'Source: {{source}}',
                source: sourceLabel,
              })}
            </span>
          )}
        </div>
        <div className={styles.managedHeaderChips}>
          <span
            className={
              variant === 'significant'
                ? `${styles.managedHeaderChip} ${styles.identityAuditChipSignificant}`
                : `${styles.managedHeaderChip} ${styles.identityAuditChipRoutine}`
            }
          >
            {variant === 'significant'
              ? t('auth_files.account_settings_identity_audit_significant_chip', {
                  defaultValue: 'Identity model change',
                })
              : t('auth_files.account_settings_identity_audit_routine_chip', {
                  defaultValue: 'UA/version refresh',
                })}
          </span>
          {(entry.changed_fields || []).length > 0 ? (
            (entry.changed_fields || []).map((field) => (
              <span className={styles.managedHeaderChip} key={field} title={field}>
                {field}
              </span>
            ))
          ) : (
            <span className={styles.managedHeaderChip}>
              {t('auth_files.account_settings_managed_header_history_no_diff', {
                defaultValue: 'No field-level diff recorded',
              })}
            </span>
          )}
        </div>
      </div>
      <details
        className={styles.managedHeaderHistoryDetails}
        data-testid="account-settings-identity-audit-details"
      >
        <summary
          className={styles.managedHeaderHistoryToggle}
          data-testid="account-settings-identity-audit-details-toggle"
        >
          {t('auth_files.account_settings_managed_header_history_view_changes', {
            defaultValue: 'View changes',
          })}
        </summary>
        <div className={styles.managedHeaderHistoryDetailGrid}>
          <div className={styles.managedHeaderHistoryDetailItem}>
            <span>
              {t('auth_files.account_settings_managed_header_history_recorded_at', {
                defaultValue: 'Recorded at',
              })}
            </span>
            <strong>{formatAuditRecordedAt(entry.recorded_at)}</strong>
          </div>
          <div className={styles.managedHeaderHistoryDetailItem}>
            <span>
              {t('auth_files.account_settings_managed_header_history_reason', {
                defaultValue: 'Reason',
              })}
            </span>
            <strong>{entry.reason || 'identity-change'}</strong>
          </div>
          <div className={styles.managedHeaderHistoryDetailItem}>
            <span>
              {t('auth_files.account_settings_identity_audit_source_basis', {
                defaultValue: 'Version source',
              })}
            </span>
            <strong>{sourceLabel || '-'}</strong>
          </div>
          <div className={styles.managedHeaderHistoryDetailItem}>
            <span>
              {t('auth_files.account_settings_managed_header_history_source', {
                defaultValue: 'Source',
              })}
            </span>
            <strong>{[rawSource, sourceUrl].filter(Boolean).join(' · ') || '-'}</strong>
          </div>
          <div
            className={`${styles.managedHeaderHistoryDetailItem} ${styles.managedHeaderHistoryDetailItemWide}`}
          >
            <span>
              {t('auth_files.account_settings_managed_header_history_changed_fields', {
                defaultValue: 'Changed fields',
              })}
            </span>
            <strong>{formatFieldList(entry.changed_fields || [])}</strong>
          </div>
        </div>
        {diffRows.length > 0 ? (
          <div
            className={styles.managedHeaderHistoryDiffTable}
            data-testid="account-settings-identity-audit-diff-table"
          >
            <div className={styles.managedHeaderHistoryDiffHead}>
              {t('auth_files.account_settings_managed_header_history_field', {
                defaultValue: 'Field',
              })}
            </div>
            <div className={styles.managedHeaderHistoryDiffHead}>
              {t('auth_files.account_settings_managed_header_history_previous', {
                defaultValue: 'Previous',
              })}
            </div>
            <div className={styles.managedHeaderHistoryDiffHead}>
              {t('auth_files.account_settings_managed_header_history_next', {
                defaultValue: 'Next',
              })}
            </div>
            {diffRows.map((row) => (
              <div className={styles.managedHeaderHistoryDiffRow} key={row.field}>
                <span>{row.field}</span>
                <code title={formatHistoryValue(row.previous)}>
                  {formatHistoryValue(row.previous)}
                </code>
                <code title={formatHistoryValue(row.next)}>{formatHistoryValue(row.next)}</code>
              </div>
            ))}
          </div>
        ) : (
          <div
            className={styles.managedHeaderHistoryNoDiff}
            data-testid="account-settings-identity-audit-no-diff"
          >
            {t('auth_files.account_settings_managed_header_history_no_diff', {
              defaultValue: 'No field-level diff recorded',
            })}
          </div>
        )}
      </details>
    </div>
  );
}

export function AuthFilesAccountSettingsModal(props: AuthFilesAccountSettingsModalProps) {
  const { t } = useTranslation();
  const resolvedTheme = useThemeStore((state) => state.resolvedTheme);
  const showConfirmation = useNotificationStore((state) => state.showConfirmation);
  // §2（farm-proxy-rotation）换代理二次确认门禁；hook 本身不含确认弹窗（确认文案
  // 挂在本组件），只负责已确认后发起 POST /api/farm/rotate-proxy + toast 结果。
  const { rotateProxy } = useFarmRotateProxy();
  const {
    disableControls,
    editor,
    updatedText,
    dirty,
    auditReloadKey = 0,
    onClose,
    onCopyText,
    onSave,
    onChange,
    onProxyBlur,
    onOpenLimits,
    proxyDuplicate,
  } = props;
  // 列表轮询会换父回调；稳定Modal回调，避免重新渲染取消350ms关闭动画。
  const closeRef = useRef(onClose);
  useLayoutEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);
  const handleModalClose = useCallback(() => closeRef.current(), []);

  // 原始 auth JSON 含明文 access_token，属敏感暴露面。native <details> 折叠时仍会把
  // 子节点保留在 DOM（只是 UA display:none 视觉隐藏），access_token 仍可被 devtools /
  // view-source 直接读到。这里改为完全受控折叠 + 展开态条件挂载：默认收起、收起时不挂
  // 载编辑器，确保 DOM 中不出现 access_token；切换账号时重置回收起（默认折叠 per 账号）。
  const [rawJsonExpanded, setRawJsonExpanded] = useState(false);
  const [rawJsonExpandedFor, setRawJsonExpandedFor] = useState<string | undefined>(
    editor?.fileName
  );
  if (editor?.fileName !== rawJsonExpandedFor) {
    setRawJsonExpandedFor(editor?.fileName);
    setRawJsonExpanded(false);
  }

  const managedHeaderState = editor?.managedHeaderState || null;
  // 旧 payload 仍可能带 policy_version；仅用于推断 provider，不再作为「自动升级策略版本」展示。
  const managedHeaderPolicy = managedHeaderState?.policy_version || '';
  const managedHeaderPolicyMatch = managedHeaderPolicy.match(/^([a-z0-9_-]+)-managed\/v(\d+)$/i);
  const managedHeaderPolicyProvider = (managedHeaderPolicyMatch?.[1] || '').toLowerCase();
  const editorProvider = (editor?.provider || '').toLowerCase();
  const isClaudeProvider = editorProvider === 'claude' || managedHeaderPolicyProvider === 'claude';
  const isCodexProvider = editorProvider === 'codex' || managedHeaderPolicyProvider === 'codex';
  // codex `fast` 开关：关→开有额度权衡（约 2.2x 周额度换约 1.5x 速度），复用全局
  // 确认弹窗（useNotificationStore.showConfirmation），确认后才真正写入 fast=true；
  // 关闭不需要确认，直接写 fast=false。
  const handleFastToggle = (nextEnabled: boolean) => {
    if (!nextEnabled) {
      onChange('fast', false);
      return;
    }
    if (editor?.fast) return;
    showConfirmation({
      title: t('auth_files.account_settings_fast_confirm_title', {
        defaultValue: 'Enable fast mode?',
      }),
      message: t('auth_files.account_settings_fast_confirm_message', {
        defaultValue:
          'Enabling fast mode consumes this account’s weekly quota about 2.2x faster in exchange for about 1.5x faster generation and quicker first-token response. Enable it?',
      }),
      confirmText: t('auth_files.account_settings_fast_confirm_ok', {
        defaultValue: 'Enable fast mode',
      }),
      cancelText: t('common.cancel'),
      variant: 'primary',
      onConfirm: () => onChange('fast', true),
    });
  };
  const isClaudeManagedPolicy =
    isClaudeProvider || (editor?.clientVersionObservations || []).length > 0;
  // 农场契约字段消费（后端 AG1 同步实现中）：device_id 卡按绑定态区分展示——
  // 已绑定容器显「容器同步」而非「合成假名」；未绑定 Claude 显红警「未绑定·不可
  // 出站」；字段缺失（undefined）时防御式回退旧的「合成假名 / 尚未派生」展示。
  const farmBound = editor?.farmBound;
  const deviceIdSource = editor?.deviceIdSource;
  const isFarmContainerSynced = farmBound === true || deviceIdSource === 'container_synced';
  const isFarmUnprovisionedClaude = farmBound === false && isClaudeProvider;
  // §2 硬 gate：只对「已纳入农场的 Claude 账号」拦换代理保存——必须是
  // isClaudeProvider && farmBound===true，**不是** isClaudeManagedPolicy（那个对
  // 无 clientVersionObservations 的 codex 号也可能为 false-negative/正，边界不精确）。
  // codex、非农场（farmBound 为 false/undefined）一律不拦，proxy_url 照常直接保存。
  const isFarmRotateGated = isClaudeProvider && farmBound === true;
  // 本次编辑是否真的改了 proxy_url（不是 note/disabled 等其它字段单独改动）。
  // 解析失败（parseOriginalProxyUrl 返回 undefined）按已改动处理，fail-closed。
  const originalProxyUrl = editor
    ? parseOriginalProxyUrl(editor.originalSerializedRequest)
    : undefined;
  const normalizedProxyUrl = editor ? editor.proxyUrl.trim() || null : null;
  const proxyUrlChanged =
    Boolean(editor) && (originalProxyUrl === undefined || normalizedProxyUrl !== originalProxyUrl);
  const identityModelStrategy = isClaudeManagedPolicy
    ? t('auth_files.account_settings_identity_strategy_claude', {
        defaultValue: 'Claude per-account identity binding',
      })
    : isCodexProvider
      ? t('auth_files.account_settings_identity_strategy_codex', {
          defaultValue: 'Codex per-account identity binding',
        })
      : t('auth_files.account_settings_identity_strategy_generic', {
          defaultValue: 'Per-account identity binding',
        });
  const identityModelRule = isClaudeManagedPolicy
    ? t('auth_files.account_settings_identity_rule_claude', {
        defaultValue:
          'Class A (platform OS/Arch/X-App) is pinned per account; Class B (CLI/package/runtime version) tracks a high-water mark resolved from real incoming Claude CLI requests and never downgrades.',
      })
    : isCodexProvider
      ? t('auth_files.account_settings_identity_rule_codex', {
          defaultValue:
            'Class A platform identity is pinned per account; Class B version markers use a source-backed high-water mark and never downgrade.',
        })
      : t('auth_files.account_settings_identity_rule_generic', {
          defaultValue:
            'Class A stable identity fields are pinned per account; Class B version-sensitive fields use a high-water mark that only moves forward.',
        });
  const pickProviderText = (
    claudeKey: string,
    claudeDefault: string,
    codexKey: string,
    codexDefault: string,
    genericKey: string,
    genericDefault: string
  ): string => {
    if (isCodexProvider) {
      return t(codexKey, { defaultValue: codexDefault });
    }
    if (isClaudeProvider) {
      return t(claudeKey, { defaultValue: claudeDefault });
    }
    return t(genericKey, { defaultValue: genericDefault });
  };
  const transportProfilePlaceholder = isCodexProvider
    ? 'Leave empty for core default transport.\nCodex example:\n{\n  "preset": "codex_rustls_native_v1"\n}'
    : isClaudeProvider
      ? 'Leave empty for core default transport.\nClaude CLI example:\n{\n  "preset": "claude_cli_clienthello_v1"\n}'
      : 'Leave empty for core default transport.';
  const tlsProfilePlaceholder = isCodexProvider
    ? 'Leave empty for core default TLS.\nCodex example:\n{\n  "preset": "codex_rustls_native_v1"\n}'
    : isClaudeProvider
      ? 'Leave empty for core default TLS.\nClaude CLI example:\n{\n  "preset": "claude_cli_clienthello_v1"\n}'
      : 'Leave empty for core default TLS.';
  const transportProfileHint = pickProviderText(
    'auth_files.account_settings_transport_profile_hint_claude',
    'Leave empty for the core default transport. Claude defaults to claude_cli_clienthello_v1, replicating the real claude-cli Node/OpenSSL ClientHello (target JA3 e97f5146, ALPN http/1.1 only); legacy reqwest/rustls and Chrome-like uTLS presets such as claude_utls_chrome_133 are explicit opt-in only.',
    'auth_files.account_settings_transport_profile_hint_codex',
    'Leave empty for the core default transport. Codex defaults to codex_rustls_native_v1, a uTLS replica of the real codex-rs rustls ClientHello (target JA3 e4d448cd), with core-managed headers and account-isolated transport.',
    'auth_files.account_settings_transport_profile_hint_generic',
    'Leave empty for the core default transport. The core resolves the transport profile for this account.'
  );
  const tlsProfileHint = pickProviderText(
    'auth_files.account_settings_tls_profile_hint_claude',
    'Leave empty for the core default TLS behavior. Claude default TLS is claude_cli_clienthello_v1, a uTLS HelloCustom replicating the real claude-cli Node/OpenSSL ClientHello (target JA3 e97f5146, ALPN http/1.1 only); legacy reqwest/rustls and old Chrome-like aliases remain explicit opt-in only.',
    'auth_files.account_settings_tls_profile_hint_codex',
    'Leave empty for the core default TLS behavior. Codex default TLS is codex_rustls_native_v1, a uTLS replica of the real codex-rs rustls ClientHello (target JA3 e4d448cd), with core-managed headers and account-isolated transport.',
    'auth_files.account_settings_tls_profile_hint_generic',
    'Leave empty for the core default TLS behavior. The core resolves the TLS profile for this account.'
  );
  const runtimeProfileHint = pickProviderText(
    'auth_files.account_settings_runtime_profile_hint_claude',
    'Resolved by the core for this account. Claude defaults to claude_cli_clienthello_v1 (real claude-cli Node/OpenSSL ClientHello, ALPN http/1.1 only); legacy reqwest/rustls and Chrome-like uTLS remain explicit opt-in only.',
    'auth_files.account_settings_runtime_profile_hint_codex',
    'Resolved by the core for this account. Codex defaults to codex_rustls_native_v1, a uTLS replica of the real codex-rs rustls ClientHello (target JA3 e4d448cd), with core-managed headers and account-isolated transport.',
    'auth_files.account_settings_runtime_profile_hint_generic',
    'Resolved by the core for this account.'
  );
  const managedHeaderEntries = Object.entries(editor?.managedHeaders || {}).sort(
    ([left], [right]) => left.localeCompare(right)
  );
  const managedHeaderCurrent = managedHeaderState?.current || null;
  // 出站指纹「实际值」表数据源（点③）：summary_headers（版本/客户端类 header 的
  // 字面值）+ runtime_fingerprint（Os/Arch）。不新增数据获取，只消费已有投影。
  const managedHeaderSummaryHeaders = managedHeaderState?.current?.summary_headers;
  const managedHeaderRuntimeFingerprint = managedHeaderState?.current?.runtime_fingerprint;
  const managedHeaderGeneratedAt = managedHeaderState?.current?.generated_at || '';
  const managedHeaderSource = managedHeaderCurrent?.source || '';
  const managedHeaderSourceUrl = managedHeaderCurrent?.source_url || '';
  const managedHeaderCheckedAt = managedHeaderCurrent?.checked_at || '';
  const managedHeaderCompleteness = managedHeaderCurrent?.completeness || '';
  const managedHeaderSourceLabel = (() => {
    if (
      managedHeaderSource === 'community:codex-proxy' &&
      managedHeaderCompleteness === 'online-coherent-bundle'
    ) {
      return t('auth_files.account_settings_managed_header_source_codex_proxy_online', {
        defaultValue: 'Online coherent bundle from codex-proxy',
      });
    }
    if (managedHeaderSource === 'community:codex-proxy') {
      return t('auth_files.account_settings_managed_header_source_codex_proxy', {
        defaultValue: 'Community codex-proxy strategy',
      });
    }
    if (
      managedHeaderSource === 'online:npm' &&
      managedHeaderCompleteness === 'partial-cli-version-only'
    ) {
      return t('auth_files.account_settings_managed_header_source_online_npm_partial', {
        defaultValue: 'Online npm version only',
      });
    }
    if (managedHeaderSource === 'online:npm') {
      return t('auth_files.account_settings_managed_header_source_online_npm', {
        defaultValue: 'Online verified via npm registry',
      });
    }
    if (managedHeaderSource === 'observed:first_party') {
      return t('auth_files.account_settings_managed_header_source_observed', {
        defaultValue: 'Observed from a real client request',
      });
    }
    if (managedHeaderSource === 'default') {
      return t('auth_files.account_settings_managed_header_source_default', {
        defaultValue: 'Default strategy, not online-verified',
      });
    }
    return managedHeaderSource || '-';
  })();
  const managedVersionedFields = Object.keys(
    managedHeaderState?.current?.versioned_capabilities || {}
  ).sort();
  const managedStableFields = Object.keys(
    managedHeaderState?.current?.stable_identity || {}
  ).sort();
  const managedRuntimeFields = Object.keys(
    managedHeaderState?.current?.runtime_fingerprint || {}
  ).sort();
  const managedStableEntries = Object.entries(
    managedHeaderState?.current?.stable_identity || {}
  ).sort(([left], [right]) => left.localeCompare(right));
  const managedVersionedEntries = Object.entries(
    managedHeaderState?.current?.versioned_capabilities || {}
  ).sort(([left], [right]) => left.localeCompare(right));
  const hasIdentityProjection =
    managedStableEntries.length > 0 ||
    managedVersionedEntries.length > 0 ||
    managedRuntimeFields.length > 0;
  // 审计数据源：managed_header_state.history。按 reason/changed_fields 分类，
  // 例行 UA/版本刷新折叠为次要流水，身份模型级变更突出展示；最新在前。
  const managedHistory = managedHeaderState?.history || [];
  const classifiedHistory = managedHistory
    .map((entry, index) => ({
      entry,
      index,
      auditClass: classifyIdentityAuditEntry(entry),
    }))
    .reverse();
  const significantHistory = classifiedHistory.filter((item) => item.auditClass === 'significant');
  const routineHistory = classifiedHistory.filter((item) => item.auditClass === 'routine');
  const formatFieldList = (fields: string[]) =>
    fields.length > 0
      ? fields.join(', ')
      : t('auth_files.account_settings_managed_header_none', {
          defaultValue: 'None',
        });
  const readonlyBadge = t('common.readonly', { defaultValue: 'Read only' });

  // 代理状态行：只消费已有结构化信号，不在前端做 status_message 自由文本匹配。
  //  - core 账号视图 warnings 里命中 proxy_url 关键字（machine 真源）→ unavailable
  //  - 现有 proxy_url 校验：empty → missing，invalid → unavailable
  //  - 否则视为 healthy
  const proxyWarningFromCore = (editor?.warnings || []).some((warning) =>
    typeof warning === 'string' ? warning.toLowerCase().includes('proxy_url') : false
  );
  const proxyStatus: 'missing' | 'unavailable' | 'healthy' = (() => {
    if (editor?.proxyUrlError === 'empty') return 'missing';
    if (editor?.proxyUrlError === 'invalid') return 'unavailable';
    if (proxyWarningFromCore) return 'unavailable';
    return 'healthy';
  })();
  const proxyStatusLabel =
    proxyStatus === 'missing'
      ? t('auth_files.account_settings_proxy_status_missing', {
          defaultValue: 'Missing proxy_url',
        })
      : proxyStatus === 'unavailable'
        ? t('auth_files.account_settings_proxy_status_unavailable', {
            defaultValue: 'Proxy unavailable',
          })
        : t('auth_files.account_settings_proxy_status_healthy', {
            defaultValue: 'Proxy configured',
          });

  // 编排器当前只服务 farm env=test（同 FarmAccountsPanel.tsx 既有做法：
  // 「环境（test/prod）对本部署无意义——编排器当前只服务 test，生产账号不会出现
  // 在这个列表里」），账号设置弹窗尚无独立的 env 选择维度，固定 'test' 与既有
  // 农场页保持一致；农场编排器支持生产 env 后需同步补上真实来源。
  const farmRotateEnv: FarmEnv = 'test';

  /**
   * §2：换代理二次确认门禁。仅当账号命中 isFarmRotateGated（已纳入农场的
   * Claude 账号）且本次保存实际改动了 proxy_url 时才拦截：先弹二次确认说明
   * 会新建容器 + 新 device_id + 旧容器退役（superseded）+ 短暂 fail-closed
   * 窗口 + 保卷宽限；确认后显式带上编辑框里的新 proxy_url 调用
   * POST /api/farm/rotate-proxy（confirm:true，不依赖账号设置 PATCH 先落库到
   * CPA 的时序——显式传值直接被后端采用为新容器代理），轮换成功后才继续走
   * 原有 onSave() 把 proxy_url 等字段真正 PATCH 进 CPA account-settings；
   * 轮换失败则不保存，避免 CPA 侧 proxy_url 与农场容器实际出口不一致。
   * 非 Claude / 非农场 / codex 账号，或本次没有实际改动 proxy_url，一律不弹
   * 此确认，直接走原有 onSave()，不触发任何容器动作。
   *
   * 代理已被其它账号占用（软提醒）时：普通保存由 hook 在探针通过后弹占用确认框；
   * 走换代理确认的农场账号则把占用提醒并入这一个确认框，确认后以
   * proxyDuplicateConfirmed 调 onSave，避免「确认了还要再确认一次」。
   */
  const handleSaveClick = () => {
    // 内联校验未结算前不放行（保存按钮通常已因此 disabled，这里对竞态再兜底一层）：
    // 正在校验 / 校验失败 → 不进入保存与换代理确认，交由已就地展示的状态区提示用户。
    if (editor?.proxyInline?.phase === 'checking' || editor?.proxyInline?.phase === 'invalid') {
      return;
    }
    if (!editor || !isFarmRotateGated || !proxyUrlChanged) {
      onSave();
      return;
    }
    const accountId = editor.fileName;
    const nextProxyUrl = editor.proxyUrl.trim();
    const hasProxyDuplicate = (proxyDuplicate?.count ?? 0) > 0;
    showConfirmation({
      title: t('farm.rotate.title'),
      message: (
        <div data-testid="account-settings-rotate-proxy-confirm">
          {hasProxyDuplicate && proxyDuplicate && (
            <p
              className="warning-box"
              style={{ margin: '0 0 12px' }}
              data-testid="account-settings-rotate-proxy-duplicate-warning"
            >
              {formatProxyDuplicateWarning(t, proxyDuplicate)}
            </p>
          )}
          <p>{t('farm.rotate.body')}</p>
          <ul style={{ margin: '8px 0 0', paddingLeft: '20px' }}>
            <li>{t('farm.rotate.consequenceNewContainer')}</li>
            <li>{t('farm.rotate.consequenceNewDeviceId')}</li>
            <li>{t('farm.rotate.consequenceOldSuperseded')}</li>
            <li>{t('farm.rotate.consequenceFailClosedWindow')}</li>
            <li>{t('farm.rotate.consequenceVolumeGrace')}</li>
          </ul>
        </div>
      ),
      confirmText: t('farm.rotate.confirmLabel'),
      cancelText: t('farm.rotate.cancelLabel'),
      variant: 'primary',
      onConfirm: async () => {
        const result = await rotateProxy({
          account_id: accountId,
          env: farmRotateEnv,
          proxy_url: nextProxyUrl,
        });
        if (result) {
          // 占用提醒已在本确认框里展示并被确认，保存时不再重复弹占用确认框。
          onSave(hasProxyDuplicate ? { proxyDuplicateConfirmed: true } : undefined);
        }
      },
    });
  };

  const routingFields = editor && (editor.rawJsonAvailable && (
                  <div className={styles.fieldsGrid} data-testid="account-settings-routing-fields">
                    <Input
                      label={t('auth_files.prefix_label', { defaultValue: 'Prefix (prefix)' })}
                      value={editor.prefix}
                      hint={t('auth_files.account_settings_prefix_hint', {
                        defaultValue:
                          'Optional model-name prefix stored in the raw auth file for this account.',
                      })}
                      disabled={disableControls || editor.saving}
                      data-testid="account-settings-prefix-input"
                      onChange={(e) => onChange('prefix', e.target.value)}
                    />
                    <Input
                      label={t('auth_files.priority_label', {
                        defaultValue: 'Priority (priority)',
                      })}
                      value={editor.priority}
                      placeholder={t('auth_files.priority_placeholder', {
                        defaultValue: 'e.g. 10 or -1',
                      })}
                      hint={t('auth_files.priority_hint', {
                        defaultValue:
                          'Integers only. Invalid values are ignored. Larger value means higher priority.',
                      })}
                      disabled={disableControls || editor.saving}
                      data-testid="account-settings-priority-input"
                      onChange={(e) => onChange('priority', e.target.value)}
                    />
                    {supportsAuthFileWebsockets(editor.providerKey) && (
                      <div className="form-group" data-testid="account-settings-websockets-field">
                        <label>
                          {t('auth_files.websockets_label', { defaultValue: 'WebSockets' })}
                        </label>
                        <ToggleSwitch
                          checked={Boolean(editor.websockets)}
                          onChange={(value) => onChange('websockets', value)}
                          disabled={disableControls || editor.saving}
                          ariaLabel={t('auth_files.websockets_label', {
                            defaultValue: 'WebSockets',
                          })}
                        />
                        <div className="hint">
                          {t('auth_files.websockets_hint', {
                            defaultValue: 'Enable WebSocket transport for this login file.',
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                ));

  if (editor?.editableFields) {
    const disabled = disableControls || editor.loading || editor.saving;
    return (
      <Modal
        open
        onClose={handleModalClose}
        closeDisabled={editor.saving}
        title={t('auth_files.account_settings_modal_title', { name: editor.fileName })}
        footer={
          <>
            <Button variant="secondary" onClick={onClose} disabled={editor.saving}>
              {dirty ? t('common.cancel') : t('common.close')}
            </Button>
            <Button onClick={() => onSave()} loading={editor.saving}
              disabled={disabled || !dirty || Boolean(editor.error)}>
              {t('common.save')}
            </Button>
          </>
        }
      >
        <div className={styles.accountSettingsEditor}>
          {editor.error && <div role="alert">{editor.error}</div>}
          {editor.editableFields.includes('disabled') && (
            <div className="form-group">
              <ToggleSwitch checked={!editor.disabled} disabled={disabled}
                label={t('auth_files.status_toggle_label')}
                ariaLabel={t('auth_files.status_toggle_label')}
                onChange={(enabled) => onChange('disabled', !enabled)} />
            </div>
          )}
          {editor.editableFields.includes('refresh_enabled') && (
            <div className="form-group">
              <ToggleSwitch
                checked={editor.refreshEnabled} disabled={disabled}
                label={t('auth_files.account_settings_refresh_enabled')}
                ariaLabel={t('auth_files.account_settings_refresh_enabled')}
                onChange={(enabled) => onChange('refreshEnabled', enabled)}
              />
            </div>
          )}
          {editor.editableFields.includes('note') && (
            <Input label={t('auth_files.note_label')} value={editor.note}
              disabled={disabled} data-testid="account-settings-note-input"
              onChange={(event) => onChange('note', event.target.value)} />
          )}
          {routingFields}
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      open={Boolean(editor)}
      onClose={handleModalClose}
      closeDisabled={editor?.saving === true}
      // 加宽桌面态弹窗（P1）：身份模型 / TLS / 审计三区信息密集，840px 过窄会把
      // 关键区挤到折叠线以下并触发超长内部滚动。用 min(1080px, 96vw) 让桌面更宽、
      // 窄屏仍受 96vw + Modal 自带 maxWidth:100% 约束不溢出。
      width="min(1080px, 96vw)"
      className={styles.accountSettingsModal}
      title={
        editor?.fileName
          ? t('auth_files.account_settings_modal_title', {
              name: editor.fileName,
              defaultValue: `Account settings · ${editor.fileName}`,
            })
          : t('auth_files.account_settings_button', { defaultValue: 'Account settings' })
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={editor?.saving === true}>
            {dirty ? t('common.cancel') : t('common.close')}
          </Button>
          <Button
            variant="secondary"
            onClick={() => {
              if (!updatedText) return;
              void onCopyText(updatedText);
            }}
            disabled={editor?.saving === true || !updatedText}
          >
            {t('common.copy')}
          </Button>
          <Button
            onClick={handleSaveClick}
            loading={editor?.saving === true}
            disabled={
              disableControls ||
              editor?.saving === true ||
              !dirty ||
              Boolean(editor?.proxyUrlError) ||
              // 内联校验中 / 校验失败 → 拦住保存（坏代理在换代理 rotate 之前就被拦下）。
              // 代理被其它账号占用只是软提醒，不禁用保存（保存时弹框确认）。
              editor?.proxyInline?.phase === 'checking' ||
              editor?.proxyInline?.phase === 'invalid' ||
              Boolean(editor?.extraHeadersError) ||
              Boolean(editor?.transportProfileError) ||
              Boolean(editor?.tlsProfileError) ||
              Boolean(editor?.rawJsonError)
            }
          >
            {t('common.save')}
          </Button>
        </>
      }
    >
      {editor && (
        <div className={styles.accountSettingsEditor}>
          {editor.loading ? (
            <div className={styles.accountSettingsLoading}>
              <LoadingSpinner size={14} />
              <span>
                {t('auth_files.prefix_proxy_loading', {
                  defaultValue: 'Loading account settings…',
                })}
              </span>
            </div>
          ) : (
            <>
              {editor.error && <div className={styles.accountSettingsError}>{editor.error}</div>}

              {/* 第 1 区：可编辑账号设置（proxy_url / note / disabled / refresh / 3 个 JSON 覆盖） */}
              <section
                className={`${styles.section} ${styles.sectionEditable}`}
                data-testid="account-settings-section-editable"
              >
                <header className={styles.sectionHeader}>
                  <div>
                    <strong>
                      {t('auth_files.account_settings_section_editable', {
                        defaultValue: 'Editable account settings',
                      })}
                    </strong>
                    <p>
                      {t('auth_files.account_settings_section_editable_desc', {
                        defaultValue:
                          'Only the fields in this section are written by Save (per-account PATCH).',
                      })}
                    </p>
                  </div>
                  <span className={styles.sectionBadge}>
                    {t('auth_files.account_settings_section_editable_badge', {
                      defaultValue: 'Editable',
                    })}
                  </span>
                </header>

                <div className={styles.toggleGrid}>
                  <div className={styles.toggleCard}>
                    <div className={styles.toggleCardTop}>
                      <label>
                        {t('auth_files.status_toggle_label', { defaultValue: 'Enabled' })}
                      </label>
                      <ToggleSwitch
                        checked={!editor.disabled}
                        disabled={disableControls || editor.saving}
                        ariaLabel={t('auth_files.status_toggle_label', {
                          defaultValue: 'Enabled',
                        })}
                        onChange={(enabled) => onChange('disabled', !enabled)}
                      />
                    </div>
                    <div className="hint">
                      {t('auth_files.account_settings_enabled_hint', {
                        defaultValue:
                          'On means this account can be selected by runtime. Turning it off writes disabled=true without deleting data.',
                      })}
                    </div>
                  </div>

                  <div className={styles.toggleCard}>
                    <div className={styles.toggleCardTop}>
                      <label>
                        {t('auth_files.account_settings_refresh_enabled', {
                          defaultValue: 'Automatic token refresh',
                        })}
                      </label>
                      <ToggleSwitch
                        checked={editor.refreshEnabled}
                        disabled={disableControls || editor.saving}
                        ariaLabel={t('auth_files.account_settings_refresh_enabled', {
                          defaultValue: 'Automatic token refresh',
                        })}
                        onChange={(value) => onChange('refreshEnabled', value)}
                      />
                    </div>
                    <div className="hint">
                      {t('auth_files.account_settings_refresh_enabled_hint', {
                        defaultValue:
                          'Keep enabled for normal accounts. Turn it off only for access-token-only testing or controlled migration so this core will not use a refresh token held by another runtime.',
                      })}
                    </div>
                  </div>

                  {/* codex `fast`（service_tier=priority）开关：仅对 codex 账号渲染。 */}
                  {isCodexProvider && (
                    <>
                      <div className={styles.toggleCard} data-testid="account-settings-fast-card">
                        <div className={styles.toggleCardTop}>
                          <label>
                            {t('auth_files.account_settings_fast_label', {
                              defaultValue: 'Fast mode',
                            })}
                          </label>
                          <ToggleSwitch
                            checked={editor.fast}
                            disabled={disableControls || editor.saving}
                            ariaLabel={t('auth_files.account_settings_fast_label', {
                              defaultValue: 'Fast mode',
                            })}
                            onChange={handleFastToggle}
                          />
                        </div>
                        <div className="hint">
                          {t('auth_files.account_settings_fast_hint', {
                            defaultValue:
                              'Priority requests may consume more quota. Speed gains depend on the model and workload; review the per-model comparison.',
                          })}
                        </div>
                      </div>
                      {editor.ultrafastEligible && (
                        <div className={styles.toggleCard} data-testid="account-settings-ultrafast-card">
                          <div className={styles.toggleCardTop}>
                            <label>Ultrafast</label>
                            <ToggleSwitch
                              checked={editor.ultrafast === true}
                              disabled={disableControls || editor.saving}
                              ariaLabel="Ultrafast"
                              onChange={(enabled) => {
                                if (!enabled) {
                                  onChange('ultrafast', false);
                                  return;
                                }
                                showConfirmation({
                                  title: t('auth_files.ultrafast_confirm'),
                                  message: t('auth_files.ultrafast_hint'),
                                  variant: 'primary',
                                  onConfirm: () => onChange('ultrafast', true),
                                });
                              }}
                            />
                          </div>
                          <div className="hint">{t('auth_files.ultrafast_hint')}</div>
                        </div>
                      )}
                      <AccountFastImpactPanel
                        accountName={editor.fileName}
                        authIndex={editor.authIndex}
                        enabled={!editor.loading}
                        onOpenAnalysis={onClose}
                      />
                    </>
                  )}

                  {/* TR8：账号级农场纳管开关（farm_enrolled）。农场是 Claude 专属能力，
                      仅对 provider=claude 账号渲染（codex 等非 Claude 账号不显示）。
                      老号默认 false（未纳管·免疫农场治理，不受咬合门/自动供给/平台
                      分流管辖），operator 显式开启后才纳入管辖。仿 refreshEnabled 同款
                      PATCH account-settings 调用，不新增独立保存路径。 */}
                  {isClaudeProvider && (
                    <div
                      className={`${styles.toggleCard} ${styles.toggleCardWide}`}
                      data-testid="account-settings-farm-enrolled-card"
                    >
                      <div className={styles.toggleCardTop}>
                        <label>
                          {t('auth_files.account_settings_farm_enrolled', {
                            defaultValue: 'Farm enrollment',
                          })}
                        </label>
                        <ToggleSwitch
                          checked={editor.farmEnrolled}
                          disabled={disableControls || editor.saving}
                          ariaLabel={t('auth_files.account_settings_farm_enrolled', {
                            defaultValue: 'Farm enrollment',
                          })}
                          onChange={(value) => onChange('farmEnrolled', value)}
                        />
                      </div>
                      <div
                        className={styles.farmEnrolledStatusRow}
                        data-testid="account-settings-farm-enrolled-status"
                      >
                        <span
                          className={`status-badge ${editor.farmEnrolled ? 'success' : 'muted'}`}
                          data-testid="account-settings-farm-enrolled-status-badge"
                        >
                          {editor.farmEnrolled
                            ? t('auth_files.account_settings_farm_enrolled_on_badge', {
                                defaultValue: 'Enrolled',
                              })
                            : t('auth_files.account_settings_farm_enrolled_off_badge', {
                                defaultValue: 'Not enrolled · immune to farm governance',
                              })}
                        </span>
                      </div>
                      <div className="hint">
                        {t('auth_files.account_settings_farm_enrolled_hint', {
                          defaultValue:
                            'Legacy accounts default to not enrolled and stay immune to farm governance (bite gate, auto-provisioning, platform routing). Turning this on subjects the account to those rules.',
                        })}
                      </div>
                    </div>
                  )}

                  {/* 基础设置只保留摘要，策略编辑统一到独立窗口。 */}
                  {isClaudeProvider && (
                    <AccountWarmupSummary
                      view={editor.file?.account_scheduling}
                      compact
                      action={
                        <span>
                          <Button
                            variant="ghost"
                            size="sm"
                            data-testid="account-settings-open-limits"
                            disabled={disableControls || editor.saving || dirty || !onOpenLimits}
                            onClick={onOpenLimits}
                          >
                            {t('auth_files.pacing.limits_title')}
                          </Button>
                          {dirty && <small>{t('auth_files.pacing.save_before_navigation')}</small>}
                        </span>
                      }
                    />
                  )}
                </div>

                <Input
                  label={t('auth_files.proxy_url_required_label', {
                    defaultValue: 'Proxy URL (proxy_url) *',
                  })}
                  value={editor.proxyUrl}
                  placeholder={t('auth_files.proxy_url_placeholder')}
                  hint={t('auth_files.proxy_url_required_hint', {
                    defaultValue:
                      'Required. Each account must route outbound traffic through its own residential proxy (http/https/socks5). Leaving it empty would expose your real IP, so core rejects empty/invalid proxy_url.',
                  })}
                  error={
                    editor.proxyUrlError
                      ? editor.proxyUrlError === 'empty'
                        ? t('auth_files.proxy_url_required_error', {
                            defaultValue: 'Proxy URL is required. Enter a residential proxy URL.',
                          })
                        : t('auth_files.proxy_url_invalid_error', {
                            defaultValue:
                              'Invalid proxy URL. Use a full URL such as socks5://user:pass@host:port.',
                          })
                      : // 连通性探针失败（无法连通 / 超时）承载在内联校验状态里，就地标红。
                        editor.proxyInline?.phase === 'invalid'
                        ? editor.proxyInline.message
                        : undefined
                  }
                  // 代理被其它账号占用只是软提醒：黄色警告（含占用账号数 + 账号名），不标红、不禁用保存。
                  // 失焦校验结果优先；未经失焦直接保存时由保存流程写入 proxyUrlDuplicateWarning。
                  warning={
                    (editor.proxyInline?.checkedValue === editor.proxyUrl.trim()
                      ? editor.proxyInline?.warning
                      : undefined) ||
                    editor.proxyUrlDuplicateWarning ||
                    undefined
                  }
                  warningTestId="account-settings-proxy-duplicate-warning"
                  disabled={
                    disableControls || editor.saving || editor.proxyInline?.phase === 'checking'
                  }
                  data-testid="account-settings-proxy-url-input"
                  onChange={(e) => onChange('proxyUrl', e.target.value)}
                  onBlur={() => onProxyBlur?.()}
                />

                {/* 代理内联校验状态区：紧邻输入框就地展示「验证中 / 已连通(出口 IP)」；
                    失败文案走上方 Input 自身的 error 红框（不重复展示）。 */}
                {editor.proxyInline?.phase === 'checking' && (
                  <div
                    className="status-badge muted"
                    data-testid="account-settings-proxy-inline-status"
                    data-proxy-phase="checking"
                  >
                    <LoadingSpinner size={12} />
                    {editor.proxyInline.stage === 'dedup'
                      ? t('proxy_preflight.checking_dedup', { defaultValue: '正在查重代理…' })
                      : t('proxy_preflight.probing', {
                          defaultValue: '正在探测代理连通性…',
                        })}
                  </div>
                )}
                {editor.proxyInline?.phase === 'ok' && (
                  <div
                    className="status-badge success"
                    data-testid="account-settings-proxy-inline-status"
                    data-proxy-phase="ok"
                  >
                    {editor.proxyInline.exitIp
                      ? `✓ ${t('proxy_preflight.connected_with_ip', {
                          ip: editor.proxyInline.exitIp,
                        })}`
                      : `✓ ${t('proxy_preflight.connected', { defaultValue: '连通正常' })}`}
                  </div>
                )}

                {/* 代理状态行：紧贴 Proxy URL 之后，留在可编辑区内。 */}
                <div
                  className={styles.proxyStatusRow}
                  data-testid="account-settings-proxy-status-row"
                >
                  <span className={styles.proxyStatusLabel}>
                    {t('auth_files.account_settings_proxy_status_label', {
                      defaultValue: 'Proxy status',
                    })}
                  </span>
                  <span
                    className={`${styles.proxyStatusPill} ${
                      proxyStatus === 'healthy'
                        ? styles.proxyStatusHealthy
                        : styles.proxyStatusWarning
                    }`}
                    data-testid="account-settings-proxy-status-pill"
                    data-proxy-status={proxyStatus}
                  >
                    {proxyStatusLabel}
                  </span>
                </div>

                <Input
                  label={t('auth_files.note_label')}
                  value={editor.note}
                  placeholder={t('auth_files.note_placeholder')}
                  hint={t('auth_files.note_hint')}
                  disabled={disableControls || editor.saving}
                  data-testid="account-settings-note-input"
                  onChange={(e) => onChange('note', e.target.value)}
                />

                {/* 基础路由配置（迁移自旧「登录文件详情」弹窗）：prefix / priority /
                    websockets 直接写原始 auth JSON（走 /auth-files/fields）。仅当成功
                    加载到可结构化编辑的原始 JSON 时渲染。 */}
                {routingFields}

                <details
                  className={styles.advancedDetails}
                  data-testid="account-settings-editable-advanced-details"
                >
                  <summary>
                    {t('auth_files.account_settings_editable_advanced', {
                      defaultValue: 'Advanced overrides (JSON)',
                    })}
                  </summary>
                  <div className={styles.advancedBody}>
                    <div className="hint">
                      {t('auth_files.account_settings_editable_advanced_hint', {
                        defaultValue:
                          'Optional power-user overrides. Most accounts only need Enabled, Automatic token refresh, Proxy URL and Note above; leave these collapsed unless you know you need them.',
                      })}
                    </div>

                    <div className="form-group">
                      <label>
                        {t('auth_files.account_settings_extra_headers', {
                          defaultValue: 'Extra headers (advanced)',
                        })}
                      </label>
                      <EditableJsonCodeField
                        value={editor.extraHeadersText}
                        placeholder={`{\n  "X-Team": "core"\n}`}
                        invalid={Boolean(editor.extraHeadersError)}
                        disabled={disableControls || editor.saving}
                        testId="account-settings-extra-headers-editor"
                        theme={resolvedTheme}
                        onChange={(value) => onChange('extraHeadersText', value)}
                      />
                      {editor.extraHeadersError && (
                        <div className="error-box">{editor.extraHeadersError}</div>
                      )}
                      <div
                        className={styles.jsonExample}
                        data-testid="account-settings-extra-headers-example"
                      >
                        <span>
                          {t('auth_files.account_settings_extra_headers_example_label', {
                            defaultValue: 'Example',
                          })}
                        </span>
                        <code>{'{ "X-Team": "core" }'}</code>
                      </div>
                      <div className="hint">
                        {t('auth_files.account_settings_extra_headers_hint', {
                          defaultValue:
                            'Editable JSON for user-owned additive headers only. Do not copy core-managed provider/version headers here; conflicts with managed or protocol-reserved headers are rejected by the core API.',
                        })}
                      </div>
                    </div>

                    <div className="form-group">
                      <label>
                        {t('auth_files.account_settings_transport_profile', {
                          defaultValue: 'Transport profile',
                        })}
                      </label>
                      <EditableJsonCodeField
                        value={editor.transportProfileText}
                        placeholder={transportProfilePlaceholder}
                        invalid={Boolean(editor.transportProfileError)}
                        disabled={disableControls || editor.saving}
                        testId="account-settings-transport-profile-editor"
                        theme={resolvedTheme}
                        onChange={(value) => onChange('transportProfileText', value)}
                      />
                      {editor.transportProfileError && (
                        <div className="error-box">{editor.transportProfileError}</div>
                      )}
                      <div className="hint">{transportProfileHint}</div>
                    </div>

                    <div className="form-group">
                      <label>
                        {t('auth_files.account_settings_tls_profile', {
                          defaultValue: 'TLS profile',
                        })}
                      </label>
                      <EditableJsonCodeField
                        value={editor.tlsProfileText}
                        placeholder={tlsProfilePlaceholder}
                        invalid={Boolean(editor.tlsProfileError)}
                        disabled={disableControls || editor.saving}
                        testId="account-settings-tls-profile-editor"
                        theme={resolvedTheme}
                        onChange={(value) => onChange('tlsProfileText', value)}
                      />
                      {editor.tlsProfileError && (
                        <div className="error-box">{editor.tlsProfileError}</div>
                      )}
                      <div className="hint">{tlsProfileHint}</div>
                    </div>
                  </div>
                </details>
              </section>

              {/* 第 2 区：只读身份模型（device_id、A/B 投影、header 策略、运行时身份） */}
              <section className={styles.section} data-testid="account-settings-section-identity">
                <header className={styles.sectionHeader}>
                  <div>
                    <strong>
                      {t('auth_files.account_settings_section_identity', {
                        defaultValue: 'Identity model',
                      })}
                    </strong>
                    <p>
                      {t('auth_files.account_settings_section_identity_desc', {
                        defaultValue:
                          'Core-derived per-account identity: pinned platform identity (Class A), high-water software fingerprint (Class B) and runtime TLS identity. Not editable.',
                      })}
                    </p>
                  </div>
                  <span className={`${styles.sectionBadge} ${styles.sectionBadgeReadonly}`}>
                    {readonlyBadge}
                  </span>
                </header>

                {isClaudeManagedPolicy && (
                  <div className="form-group">
                    <label>
                      {t('auth_files.account_settings_synthetic_device_id', {
                        defaultValue: 'Synthetic device ID',
                      })}
                    </label>
                    <div
                      className={styles.managedHeaderPanel}
                      data-testid="account-settings-synthetic-device-id-panel"
                    >
                      <div className={styles.managedHeaderPolicyGrid}>
                        <div
                          className={`${styles.managedHeaderPolicyItem} ${styles.managedHeaderPolicyItemWide}`}
                          data-testid="account-settings-synthetic-device-id-value"
                        >
                          <span>
                            {t('auth_files.account_settings_synthetic_device_id_masked', {
                              defaultValue: 'Masked device ID',
                            })}
                          </span>
                          {editor.syntheticDeviceId ? (
                            <strong>
                              <code
                                className={styles.managedHeaderValue}
                                title={editor.syntheticDeviceId}
                              >
                                {editor.syntheticDeviceId}
                              </code>{' '}
                              {isFarmContainerSynced ? (
                                // 已绑定容器：device_id 是容器写入的真实值，标「容器同步」而非合成。
                                <span
                                  className="status-badge success"
                                  data-testid="account-settings-device-id-container-synced-badge"
                                >
                                  {t(
                                    'auth_files.account_settings_device_id_source_container_synced',
                                    {
                                      defaultValue: 'Container-synced',
                                    }
                                  )}
                                </span>
                              ) : (
                                <span className={styles.managedHeaderChip}>
                                  {t(
                                    'auth_files.account_settings_synthetic_device_id_synthetic_badge',
                                    {
                                      defaultValue: 'Synthetic pseudonym',
                                    }
                                  )}
                                </span>
                              )}
                            </strong>
                          ) : (
                            <strong data-testid="account-settings-synthetic-device-id-placeholder">
                              {t('auth_files.account_settings_synthetic_device_id_pending', {
                                defaultValue: 'Not derived yet',
                              })}
                            </strong>
                          )}
                        </div>
                      </div>
                      {isFarmUnprovisionedClaude ? (
                        // 未绑定容器的 Claude 账号（FC1b 校正文案）：出站是否安全取决于本账号
                        // 有无住宅代理——有代理仍安全经代理出站，无代理才 fail-closed 不出站；
                        // 未绑定的确定影响只是遥测 device_id 未经容器对齐、暂用合成假名。
                        // 徽标沿用 error 样式属「未纳管」提示级别，其严重度口径归 #45 弹框重设计再收敛。
                        <div
                          className={`status-badge error ${styles.deviceIdUnprovisionedWarning}`}
                          data-testid="account-settings-device-id-unprovisioned-warning"
                          role="alert"
                        >
                          {t('auth_files.account_settings_device_id_unprovisioned_warning', {
                            defaultValue:
                              '未绑定容器：若本账号已配住宅代理，出站仍安全经该代理；未配代理则 fail-closed 不出站。遥测 device_id 未经容器对齐，暂用合成假名（接入农场后转真）。',
                          })}
                        </div>
                      ) : null}
                    </div>
                    <div className="hint">
                      {t('auth_files.account_settings_synthetic_device_id_hint', {
                        defaultValue:
                          'Read-only. A stable per-account synthetic pseudonym derived by core; only the first 16 hex characters are shown and the real value is never exposed. Empty means core has not derived one yet.',
                      })}
                    </div>
                  </div>
                )}

                {hasIdentityProjection && (
                  <div className="form-group">
                    <label>
                      {t('auth_files.account_settings_identity_model', {
                        defaultValue: 'Per-account identity model',
                      })}
                    </label>
                    <div
                      className={styles.managedHeaderPanel}
                      data-testid="account-settings-identity-model-panel"
                    >
                      <div className={styles.managedHeaderPolicyGrid}>
                        <div className={styles.managedHeaderPolicyItem}>
                          <span>
                            {t('auth_files.account_settings_identity_strategy_label', {
                              defaultValue: 'Identity binding',
                            })}
                          </span>
                          <strong>{identityModelStrategy}</strong>
                        </div>
                        {managedHeaderGeneratedAt ? (
                          <div className={styles.managedHeaderPolicyItem}>
                            <span>
                              {t('auth_files.account_settings_managed_header_generated_at', {
                                defaultValue: 'Generated at',
                              })}
                            </span>
                            <strong>{managedHeaderGeneratedAt}</strong>
                          </div>
                        ) : (
                          <div className={styles.managedHeaderPolicyItem}>
                            <span>
                              {t('auth_files.account_settings_identity_audit_count', {
                                defaultValue: 'Recorded identity changes',
                              })}
                            </span>
                            <strong>
                              {t('auth_files.account_settings_identity_audit_count_value', {
                                count: managedHistory.length,
                                defaultValue: '{{count}} entries',
                              })}
                            </strong>
                          </div>
                        )}
                        <div
                          className={`${styles.managedHeaderPolicyItem} ${styles.managedHeaderPolicyItemWide}`}
                          data-testid="account-settings-identity-rule"
                        >
                          <span>
                            {t('auth_files.account_settings_identity_rule', {
                              defaultValue: 'How identity is resolved',
                            })}
                          </span>
                          <strong>{identityModelRule}</strong>
                        </div>
                        <div
                          className={`${styles.managedHeaderPolicyItem} ${styles.managedHeaderPolicyItemWide} ${styles.identityClassCard}`}
                          data-testid="account-settings-identity-class-a"
                        >
                          <span>
                            {t('auth_files.account_settings_identity_class_a', {
                              defaultValue: 'Class A · pinned platform identity',
                            })}
                          </span>
                          {managedStableEntries.length > 0 ? (
                            <div className={styles.identityClassEntries}>
                              {managedStableEntries.map(([name, value]) => (
                                <div className={styles.identityClassEntry} key={name}>
                                  <span title={name}>{name}</span>
                                  <code title={value}>{value}</code>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <strong>{formatFieldList(managedStableFields)}</strong>
                          )}
                        </div>
                        <div
                          className={`${styles.managedHeaderPolicyItem} ${styles.managedHeaderPolicyItemWide} ${styles.identityClassCard}`}
                          data-testid="account-settings-identity-class-b"
                        >
                          <span>
                            {t('auth_files.account_settings_identity_class_b', {
                              defaultValue: 'Class B · high-water software fingerprint',
                            })}
                          </span>
                          {managedVersionedEntries.length > 0 ? (
                            <div className={styles.identityClassEntries}>
                              {managedVersionedEntries.map(([name, value]) => (
                                <div className={styles.identityClassEntry} key={name}>
                                  <span title={name}>{name}</span>
                                  <code title={value}>{value}</code>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <strong>{formatFieldList(managedVersionedFields)}</strong>
                          )}
                        </div>
                        <div className={styles.managedHeaderPolicyItem}>
                          <span>
                            {t('auth_files.account_settings_managed_header_runtime', {
                              defaultValue: 'Runtime environment signals',
                            })}
                          </span>
                          <strong>{formatFieldList(managedRuntimeFields)}</strong>
                        </div>
                        {(managedHeaderSource ||
                          managedHeaderCheckedAt ||
                          managedHeaderSourceUrl ||
                          managedHeaderCompleteness) && (
                          <div
                            className={styles.managedHeaderPolicyItem}
                            data-testid="account-settings-managed-source"
                          >
                            <span>
                              {t('auth_files.account_settings_managed_header_source', {
                                defaultValue: 'Version source',
                              })}
                            </span>
                            <strong>
                              {[
                                managedHeaderSourceLabel,
                                managedHeaderCheckedAt
                                  ? t(
                                      'auth_files.account_settings_managed_header_source_checked_at',
                                      {
                                        checkedAt: managedHeaderCheckedAt,
                                        defaultValue: 'checked {{checkedAt}}',
                                      }
                                    )
                                  : '',
                                managedHeaderCompleteness
                                  ? t(
                                      'auth_files.account_settings_managed_header_source_completeness',
                                      {
                                        completeness: managedHeaderCompleteness,
                                        defaultValue: 'completeness {{completeness}}',
                                      }
                                    )
                                  : '',
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                              {managedHeaderSourceUrl ? ` · ${managedHeaderSourceUrl}` : ''}
                            </strong>
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="hint">
                      {t('auth_files.account_settings_identity_model_hint', {
                        defaultValue:
                          'Read-only. Class A platform identity is pinned per account; Class B version markers only move forward (high-water). This is the anti-correlation identity binding, not an editable header list.',
                      })}
                    </div>
                  </div>
                )}

                {isClaudeManagedPolicy ? (
                  <>
                    <ClaudeHeaderStrategyPanel t={t} />
                    <ClaudeOutboundFingerprintPanel
                      managedHeaders={editor.managedHeaders}
                      summaryHeaders={managedHeaderSummaryHeaders}
                      runtimeFingerprint={managedHeaderRuntimeFingerprint}
                      t={t}
                    />
                  </>
                ) : (
                  <ManagedHeadersPanel entries={managedHeaderEntries} t={t} />
                )}

                {isClaudeManagedPolicy && (
                  <ClaudeClientVersionObservationsPanel
                    observations={editor.clientVersionObservations}
                    t={t}
                  />
                )}

                {(editor.runtimeProfileText || editor.runtimeIdentityText) && (
                  <RuntimeTlsSummary
                    runtimeProfileText={editor.runtimeProfileText}
                    runtimeIdentityText={editor.runtimeIdentityText}
                  />
                )}

                {editor.runtimeProfileText && (
                  <div className="form-group">
                    <label>
                      {t('auth_files.account_settings_runtime_profile', {
                        defaultValue: 'Runtime profile summary',
                      })}
                    </label>
                    <ReadOnlyCodeViewer
                      value={editor.runtimeProfileText}
                      minRows={8}
                      testId="account-settings-runtime-profile-viewer"
                      label={readonlyBadge}
                      onCopyText={onCopyText}
                    />
                    <div className="hint">{runtimeProfileHint}</div>
                  </div>
                )}

                {editor.runtimeIdentityText && (
                  <div className="form-group">
                    <label>
                      {t('auth_files.account_settings_runtime_identity', {
                        defaultValue: 'Core-generated account TLS identity',
                      })}
                    </label>
                    <ReadOnlyCodeViewer
                      value={editor.runtimeIdentityText}
                      minRows={10}
                      testId="account-settings-runtime-identity-viewer"
                      label={readonlyBadge}
                      onCopyText={onCopyText}
                    />
                    <div className="hint">
                      {t('auth_files.account_settings_runtime_identity_hint', {
                        defaultValue:
                          'Read-only account identity generated and versioned by the core. It stores stable identity hashes, profile source, revision, and history so users do not manually create TLS identities.',
                      })}
                    </div>
                  </div>
                )}

                {editor.warnings.length > 0 && (
                  <div className="form-group">
                    <label>
                      {t('auth_files.account_settings_warnings', {
                        defaultValue: 'Warnings',
                      })}
                    </label>
                    <ReadOnlyCodeViewer
                      value={editor.warnings.join('\n')}
                      minRows={Math.max(3, editor.warnings.length + 1)}
                      testId="account-settings-warnings-viewer"
                      label={readonlyBadge}
                      onCopyText={onCopyText}
                    />
                  </div>
                )}
              </section>

              {/* 第 3 区：身份变更审计（managed_header_state.history，按变更类型分类） */}
              <section className={styles.section} data-testid="account-settings-section-audit">
                <header className={styles.sectionHeader}>
                  <div>
                    <strong>
                      {t('auth_files.account_settings_identity_audit', {
                        defaultValue: 'Identity change audit',
                      })}
                    </strong>
                    <p>
                      {t('auth_files.account_settings_identity_audit_hint', {
                        defaultValue:
                          'Append-only, read-only audit of per-account identity changes. It records when Class B high-water version markers moved forward and which fields changed; it is not user editable.',
                      })}
                    </p>
                  </div>
                  <span className={`${styles.sectionBadge} ${styles.sectionBadgeReadonly}`}>
                    {readonlyBadge}
                  </span>
                </header>

                {/* 身份变更审计的两条历史（reauth / status），从卡片挪到此处，与
                    managed_header_state.history 并列。仅 OAuth 账号可见（canViewAuthFileAuditHistory）。 */}
                {canViewAuthFileAuditHistory(editor.file) && (
                  <div
                    className={styles.identityHistoryPanels}
                    data-testid="account-settings-identity-history-panels"
                  >
                    <div className={styles.identityHistoryPanelsLabel}>
                      {t('auth_files.account_settings_identity_history_label', {
                        defaultValue: 'Re-authentication & status-check history',
                      })}
                    </div>
                    <div className={styles.identityHistoryPanelsRow}>
                      <AuthFilesReauthHistoryPanel file={editor.file} reloadKey={auditReloadKey} />
                      <AuthFilesStatusHistoryPanel file={editor.file} reloadKey={auditReloadKey} />
                    </div>
                    <div className="hint">
                      {t('auth_files.account_settings_identity_history_hint', {
                        defaultValue:
                          'Open to review re-authentication and status-check history for this account (OAuth accounts only).',
                      })}
                    </div>
                  </div>
                )}

                <div
                  className={styles.managedHeaderPanel}
                  data-testid="account-settings-identity-audit-panel"
                >
                  {managedHistory.length === 0 ? (
                    <div
                      className={styles.identityAuditEmpty}
                      data-testid="account-settings-identity-audit-empty"
                    >
                      {t('auth_files.account_settings_identity_audit_empty', {
                        defaultValue:
                          'No identity changes have been recorded for this account yet. Entries appear once core refreshes the high-water fingerprint or the identity model changes.',
                      })}
                    </div>
                  ) : (
                    <>
                      <div className={styles.identityAuditGroupHeader}>
                        <span>
                          {t('auth_files.account_settings_identity_audit_significant', {
                            defaultValue: 'Identity model changes',
                          })}
                        </span>
                        <span className={styles.managedHeaderMeta}>
                          {t('auth_files.account_settings_identity_audit_count_value', {
                            count: significantHistory.length,
                            defaultValue: '{{count}} entries',
                          })}
                        </span>
                      </div>
                      {significantHistory.length > 0 ? (
                        <div className={styles.managedHeaderHistoryList}>
                          {significantHistory.map(({ entry, index }) => (
                            <IdentityAuditEntry
                              entry={entry}
                              variant="significant"
                              formatFieldList={formatFieldList}
                              t={t}
                              key={`significant-${entry.recorded_at || index}-${index}`}
                            />
                          ))}
                        </div>
                      ) : (
                        <div
                          className={styles.identityAuditEmpty}
                          data-testid="account-settings-identity-audit-significant-empty"
                        >
                          {t('auth_files.account_settings_identity_audit_significant_empty', {
                            defaultValue:
                              'No identity-model-level changes recorded. Pinned platform identity, device pseudonym, and TLS profile have stayed stable.',
                          })}
                        </div>
                      )}

                      {routineHistory.length > 0 && (
                        <details
                          className={styles.identityAuditRoutineGroup}
                          data-testid="account-settings-identity-audit-routine-group"
                        >
                          <summary className={styles.identityAuditRoutineSummary}>
                            <span>
                              {t('auth_files.account_settings_identity_audit_routine', {
                                defaultValue: 'Routine version refreshes',
                              })}
                            </span>
                            <span className={styles.managedHeaderMeta}>
                              {t('auth_files.account_settings_identity_audit_count_value', {
                                count: routineHistory.length,
                                defaultValue: '{{count}} entries',
                              })}
                            </span>
                          </summary>
                          <div className={styles.identityAuditRoutineBody}>
                            <div className="hint">
                              {t('auth_files.account_settings_identity_audit_routine_hint', {
                                defaultValue:
                                  'Pure User-Agent / version high-water refreshes. They are collapsed here because they do not change the pinned platform identity.',
                              })}
                            </div>
                            <div className={styles.managedHeaderHistoryList}>
                              {routineHistory.map(({ entry, index }) => (
                                <IdentityAuditEntry
                                  entry={entry}
                                  variant="routine"
                                  formatFieldList={formatFieldList}
                                  t={t}
                                  key={`routine-${entry.recorded_at || index}-${index}`}
                                />
                              ))}
                            </div>
                          </div>
                        </details>
                      )}
                    </>
                  )}
                </div>
              </section>

              {/* 保存摘要：仅在 dirty 时展示「本次将保存」轻量预览，靠近底部 Save 区。 */}
              {dirty && (
                <div className={styles.savePreview} data-testid="account-settings-save-summary">
                  <div className={styles.savePreviewHeader}>
                    <strong>
                      {t('auth_files.account_settings_save_summary_label', {
                        defaultValue: 'Will be saved',
                      })}
                    </strong>
                    <span className={styles.managedHeaderMeta}>
                      {t('auth_files.account_settings_save_summary_hint', {
                        defaultValue:
                          'Preview of the per-account PATCH that Save will send right now.',
                      })}
                    </span>
                  </div>
                  <ReadOnlyCodeViewer
                    value={updatedText}
                    minRows={6}
                    testId="account-settings-save-summary-viewer"
                    label={readonlyBadge}
                    onCopyText={onCopyText}
                  />
                </div>
              )}

              {/* 末区：原始 auth JSON（可编辑，默认折叠，展开态条件挂载，保存前二次确认）。
                  受控折叠 + `rawJsonExpanded && (...)`：收起时整块 body 不挂载，
                  access_token 不进 DOM（native details 折叠仍会留在 DOM，故此处条件渲染）。 */}
              <details
                className={styles.advancedDetails}
                data-testid="account-settings-raw-json-details"
                open={rawJsonExpanded}
                onToggle={(event) => setRawJsonExpanded(event.currentTarget.open)}
              >
                <summary>
                  {t('auth_files.account_settings_raw_json_details', {
                    defaultValue: 'Advanced: raw auth JSON (editable)',
                  })}
                </summary>
                {rawJsonExpanded && (
                  <div className={styles.advancedBody}>
                    {editor.rawJsonAvailable ? (
                      <div className={styles.jsonWrapper}>
                        <label className={styles.fieldLabel}>
                          {t('auth_files.account_settings_raw_json_editable_label', {
                            defaultValue: 'Raw auth JSON (editable)',
                          })}
                        </label>
                        <div
                          className={styles.rawJsonDangerNote}
                          data-testid="account-settings-raw-json-danger-note"
                          role="note"
                        >
                          {t('auth_files.account_settings_raw_json_danger_note', {
                            defaultValue:
                              'Danger: editing the raw auth JSON overwrites the entire auth file and can break this account. Saving requires an extra confirmation.',
                          })}
                        </div>
                        <EditableJsonCodeField
                          value={editor.rawJsonText}
                          placeholder={`{\n  "type": "claude",\n  "proxy_url": "socks5://…"\n}`}
                          invalid={Boolean(editor.rawJsonError)}
                          disabled={disableControls || editor.saving}
                          testId="account-settings-raw-json-editor"
                          theme={resolvedTheme}
                          onChange={(value) => onChange('rawJsonText', value)}
                        />
                        {editor.rawJsonError && (
                          <div className="error-box" data-testid="account-settings-raw-json-error">
                            {editor.rawJsonError}
                          </div>
                        )}
                        <div className="hint">
                          {t('auth_files.account_settings_raw_json_editable_hint', {
                            defaultValue:
                              'Full auth file JSON. Most changes should use the structured fields above; edit here only when you must. Invalid JSON cannot be saved.',
                          })}
                        </div>
                      </div>
                    ) : (
                      <div className={styles.jsonWrapper}>
                        <label className={styles.fieldLabel}>
                          {t('auth_files.prefix_proxy_info_label', {
                            defaultValue: 'Auth file summary',
                          })}
                        </label>
                        <ReadOnlyCodeViewer
                          value={editor.fileInfoText}
                          minRows={6}
                          testId="account-settings-auth-file-info-viewer"
                          label={readonlyBadge}
                          onCopyText={onCopyText}
                        />
                        <div className="hint">
                          {t('auth_files.account_settings_raw_json_unavailable_hint', {
                            defaultValue:
                              'Raw auth JSON could not be loaded for structured editing; showing a read-only metadata snapshot instead.',
                          })}
                        </div>
                      </div>
                    )}

                    <div className={styles.jsonWrapper}>
                      <label className={styles.fieldLabel}>
                        {t('auth_files.prefix_proxy_source_label', {
                          defaultValue: 'Save payload preview',
                        })}
                      </label>
                      <ReadOnlyCodeViewer
                        value={updatedText}
                        minRows={8}
                        testId="account-settings-save-payload-preview"
                        label={readonlyBadge}
                        onCopyText={onCopyText}
                      />
                      <div className="hint">
                        {t('auth_files.prefix_proxy_source_hint', {
                          defaultValue:
                            'Read-only preview of the account-settings payload that Save will send. Editable fields are labeled above.',
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </details>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
