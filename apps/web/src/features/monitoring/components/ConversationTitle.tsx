import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { ToggleSwitch } from '@/components/ui/ToggleSwitch';
import { downloadBlob } from '@/utils/download';
import type { MonitoringEventRow } from '../model/types';
import type { TitleUpdate } from '@/services/api/usageService';
import exporter from '../../../../scripts/export-conversation-titles.mjs?raw';
import styles from './ConversationTitle.module.scss';

type Save = (edit: TitleUpdate) => Promise<number>;
type Props = { save: Save; close: () => void };
const validID = /^codex:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

export function TitleLine({
  row,
  edit,
  children,
}: {
  row: MonitoringEventRow;
  edit: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  // 兼容旧面板数据。旧的 auto / 缺少模式的已命名记录来自客户端同步。
  const source = !row.conversationTitle
    ? 'pending'
    : row.conversationMode === 'manual' || row.conversationMode === 'luna'
      ? row.conversationMode
      : 'synced';
  const mode = {
    pending: t('monitoring.name_set'),
    synced: t('monitoring.name_synced'),
    luna: t('monitoring.name_auto'),
    manual: t('monitoring.name_manual'),
  }[source];
  const origin = {
    pending: t('monitoring.name_edit'),
    synced: t('monitoring.name_synced_hint'),
    luna: t('monitoring.name_luna'),
    manual: t('monitoring.name_manual_source'),
  }[source];
  const label = [mode, origin, row.conversationFixed && t('monitoring.name_locked')]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className={styles.line}>
      <button
        type="button"
        className={styles.tag}
        data-mode={source}
        data-fixed={!!row.conversationFixed}
        aria-label={label}
        title={label}
        onClick={edit}
      >
        {row.conversationFixed && (
          <svg
            width="10"
            height="10"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            aria-hidden="true"
          >
            <rect x="3" y="7" width="10" height="7.5" rx="1.8" />
            <path d="M5 7V5a3 3 0 1 1 6 0v2" />
          </svg>
        )}
        {mode}
      </button>
      {children}
    </div>
  );
}

export function TitleEditor({ row, save, close }: Props & { row: MonitoringEventRow }) {
  const { t } = useTranslation();
  const current = row.conversationTitle || '';
  const claude = row.sessionId?.startsWith('claude:');
  const [manual, setManual] = useState(row.conversationMode === 'manual' || !current);
  const [fixed, setFixed] = useState(!!row.conversationFixed);
  const [title, setTitle] = useState(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const pinOnly =
    manual === (row.conversationMode === 'manual') && (!manual || title.trim() === current);
  const submit = async () => {
    if (!row.sessionId) return;
    setBusy(true);
    try {
      await save({
        mode: pinOnly ? 'pin' : manual ? 'manual' : 'auto',
        items: [{ session_id: row.sessionId, title: manual ? title.trim() : '', fixed }],
      });
      close();
    } catch {
      setError(true);
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={t('monitoring.name_edit')}
      width={436}
      onClose={close}
      closeDisabled={busy}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </Button>
          <Button
            loading={busy}
            disabled={(manual && !title.trim()) || (pinOnly && fixed === !!row.conversationFixed)}
            onClick={submit}
          >
            {t('common.save')}
          </Button>
        </>
      }
    >
      <div className={styles.stack}>
        <div className={styles.switcher} role="group" aria-label={t('monitoring.name_edit')}>
          <button
            type="button"
            aria-pressed={!manual}
            onClick={() => {
              setManual(false);
              setFixed(false);
            }}
          >
            {t('monitoring.name_follow')}
          </button>
          <button type="button" aria-pressed={manual} onClick={() => setManual(true)}>
            {t('monitoring.name_manual')}
          </button>
        </div>
        {manual ? (
          <Input
            label={t('monitoring.name_edit')}
            value={title}
            maxLength={120}
            onChange={(e) => setTitle(e.target.value)}
            hint={t('monitoring.name_manual_hint')}
          />
        ) : (
          <>
            {row.conversationMode !== 'manual' && (
              <div className={styles.current}>{current || t(claude ? 'monitoring.claude_title_pending' : 'monitoring.conversation_pending')}</div>
            )}
            <small>{t(claude ? 'monitoring.claude_title_hint' : 'monitoring.name_auto_hint')}</small>
          </>
        )}
        {(manual || (!!current && row.conversationMode !== 'manual')) && (
          <ToggleSwitch
            checked={fixed}
            onChange={setFixed}
            label={t('monitoring.name_lock')}
            ariaLabel={t('monitoring.name_lock')}
          />
        )}
        <small>{t('monitoring.name_lock_hint')}</small>
        {error && <span role="alert">{t('monitoring.name_failed')}</span>}
      </div>
    </Modal>
  );
}

export function TitleImport({ rows, save, close }: Props & { rows: MonitoringEventRow[] }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const upload = async (file: File) => {
    setBusy(true);
    try {
      if (file.size > 2097152) throw Error();
      const { items } = JSON.parse(await file.text());
      if (!Array.isArray(items) || !items.length) throw Error();
      // 在浏览器过滤无关、未加载、已固定的 ID，避免将本机其余项目的标题上传。
      const known = new Set(rows.filter((r) => !r.conversationFixed).map((r) => r.sessionId));
      const matching = new Map<string, string>();
      for (const item of items) {
        if (!known.has(item?.session_id) || !validID.test(item?.session_id)) continue;
        if (typeof item.title !== 'string' || !item.title.trim() || item.title.length > 2048)
          throw Error();
        matching.set(item.session_id, item.title.trim());
      }
      if (matching.size > 500) throw Error();
      const count = matching.size
        ? await save({
            mode: 'import',
            items: [...matching].map(([session_id, title]) => ({ session_id, title })),
          })
        : 0;
      setStatus(
        t('monitoring.name_import_result', { saved: count, skipped: items.length - count })
      );
    } catch {
      setStatus(t('monitoring.name_import_failed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={t('monitoring.name_import')}
      width={460}
      onClose={close}
      closeDisabled={busy}
    >
      <div className={styles.stack}>
        <Button
          variant="secondary"
          onClick={() =>
            downloadBlob({
              filename: 'export-conversation-titles.mjs',
              blob: new Blob([exporter], { type: 'text/javascript' }),
            })
          }
        >
          {t('monitoring.name_download')}
        </Button>
        <small>{t('monitoring.name_import_help')}</small>
        <code>node export-conversation-titles.mjs</code>
        <small>{t('monitoring.name_import_scope')}</small>
        <label>
          {t('monitoring.name_import')}
          <input
            type="file"
            accept=".json"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void upload(file);
            }}
          />
        </label>
        <span role="status">{status}</span>
      </div>
    </Modal>
  );
}

export function TitleActions({
  rows,
  save,
  hint,
  editor,
  onClose,
}: {
  rows: MonitoringEventRow[];
  save: Save;
  hint: string;
  editor: MonitoringEventRow | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <div className={styles.banner}>
      <span>{hint}</span>
      <button type="button" onClick={() => setOpen(true)}>
        {t('monitoring.name_import')}
      </button>
      {open && <TitleImport rows={rows} save={save} close={() => setOpen(false)} />}
      {editor && <TitleEditor row={editor} save={save} close={onClose} />}
    </div>
  );
}
