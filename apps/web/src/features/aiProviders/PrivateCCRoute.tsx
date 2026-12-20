import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import nacl from 'tweetnacl';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { ToggleSwitch } from '@/components/ui/ToggleSwitch';
import { apiClient } from '@/services/api/client';
import { useNotificationStore } from '@/stores';
import styles from './PrivateCCRoute.module.scss';

type Settings = {
  alias: string;
  display_name: string;
  description: string;
  upstream_model: string;
  vision_model: string;
  disabled: boolean;
};
type RouteInfo = {
  configured: boolean;
  settings: Settings;
  revision: string;
  key_public: string;
  compat_alias: string;
  base_url: string;
};
const url = '/config/cc-bridge';
const models = ['gpt-6.2-sol', 'gpt-6.1-sol'].map((value) => ({ value, label: value }));

// Only the sealed replacement is sent to the panel proxy. The old key never
// enters the page, and the draft never enters the persistent config store.
function wrapKey(info: RouteInfo, key: string) {
  const recipient = Uint8Array.from(atob(info.key_public), (c) => c.charCodeAt(0));
  const sender = nacl.box.keyPair();
  const nonce = nacl.randomBytes(nacl.box.nonceLength);
  const plain = new TextEncoder().encode(info.revision + '\n' + key);
  try {
    const sealed = nacl.box(plain, nonce, recipient, sender.secretKey);
    return btoa(String.fromCharCode(...sender.publicKey, ...nonce, ...sealed));
  } finally {
    sender.secretKey.fill(0);
    plain.fill(0);
  }
}

export function PrivateCCRoute({ disabled }: { disabled: boolean }) {
  const { t } = useTranslation();
  const text = (key: string) => t('private_cc.' + key);
  const showNotification = useNotificationStore((s) => s.showNotification);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<RouteInfo | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [key, setKey] = useState('');
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const request = useRef(0);
  function close() {
    request.current++;
    setOpen(false);
    setKey('');
    setDraft(null);
    setInfo(null);
    setError('');
    setBusy(false);
    setStale(false);
  }
  async function load() {
    const id = ++request.current;
    setOpen(true);
    setBusy(true);
    setError('');
    setKey('');
    setDraft(null);
    setInfo(null);
    setStale(false);
    try {
      const data = await apiClient.get<RouteInfo>(url);
      if (id !== request.current) return;
      if (data.configured && data.settings && data.revision && data.key_public) {
        setInfo(data);
        setDraft(data.settings);
      } else {
        setError('missing');
      }
    } catch {
      if (id === request.current) setError('load_error');
    } finally {
      if (id === request.current) setBusy(false);
    }
  }
  const aliasOK = !!draft && /^(cc|ds)-[a-z0-9][a-z0-9._-]{0,60}$/i.test(draft.alias);
  const upstreamOK = !!draft && /^deepseek-[a-z0-9][a-z0-9._-]{0,110}$/.test(draft.upstream_model);
  const keyOK = !key || /^cck_[A-Za-z0-9._~-]{12,512}$/.test(key);
  const valid =
    aliasOK &&
    upstreamOK &&
    keyOK &&
    !!draft?.display_name.trim() &&
    !(draft.display_name + draft.description).includes('cck_');
  const changed = !!key || JSON.stringify(draft) !== JSON.stringify(info?.settings);
  async function save() {
    if (!info || !draft || !valid || !changed || busy || stale || disabled) return;
    setBusy(true);
    setError('');
    try {
      const body = {
        ...draft,
        revision: info.revision,
        ...(key ? { key_box: wrapKey(info, key) } : {}),
      };
      const saved = await apiClient.patch<RouteInfo>(url, body);
      if (!saved.configured || !saved.settings) throw new Error();
      setKey('');
      setDraft(saved.settings);
      setInfo(saved);
      showNotification(text('saved'), 'success');
    } catch (e) {
      const status = (e as { status?: number }).status;
      setStale(status === 409);
      setError(status === 409 ? 'stale' : status === 422 ? 'conflict' : 'save_error');
    } finally {
      setBusy(false);
    }
  }
  const saving = busy && !!info;
  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        className={styles.trigger}
        disabled={disabled}
        onClick={() => void load()}
        data-testid="private-cc-open"
      >
        {text('open')}
      </Button>
      <Modal
        open={open}
        width={580}
        title={text('title')}
        onClose={close}
        closeDisabled={saving}
        footer={
          <>
            <Button variant="secondary" disabled={saving} onClick={close}>
              {t('common.close')}
            </Button>
            {stale || (!info && error) ? (
              <Button onClick={() => void load()} disabled={busy}>
                {text('reload')}
              </Button>
            ) : (
              <Button
                loading={saving}
                onClick={() => void save()}
                disabled={disabled || busy || !changed || !valid}
              >
                {t('common.save')}
              </Button>
            )}
          </>
        }
      >
        {busy && !info && <div role="status">{t('common.loading')}</div>}
        {info && draft && (
          <div className={styles.form} data-testid="private-cc-form">
            <div className={styles.summary}>
              <div>
                <strong>Compute Cheap</strong>
                <div>{info.base_url}</div>
              </div>
              <ToggleSwitch
                ariaLabel={text('enabled')}
                label={draft.disabled ? text('off') : text('on')}
                checked={!draft.disabled}
                disabled={busy}
                onChange={(v) => setDraft({ ...draft, disabled: !v })}
              />
            </div>
            <div className={styles.pair}>
              <Input
                label={text('name')}
                value={draft.display_name}
                onChange={(e) => setDraft({ ...draft, display_name: e.target.value })}
                maxLength={80}
                disabled={busy}
              />
              <Input
                label={text('alias')}
                value={draft.alias}
                onChange={(e) => setDraft({ ...draft, alias: e.target.value })}
                maxLength={64}
                disabled={busy}
                error={aliasOK ? undefined : text('bad_alias')}
              />
            </div>
            <div className={styles.note}>
              {t('private_cc.compat', { alias: info.compat_alias })}
            </div>
            <Input
              label={text('description')}
              disabled={busy}
              value={draft.description}
              maxLength={240}
              onChange={(e) => setDraft({ ...draft, description: e.target.value })}
            />
            <Input
              label={text('upstream')}
              disabled={busy}
              value={draft.upstream_model}
              onChange={(e) => setDraft({ ...draft, upstream_model: e.target.value })}
              maxLength={120}
              error={upstreamOK ? undefined : text('bad_model')}
            />
            <div className={styles.vision}>
              <label htmlFor="cc-vision">{text('vision')}</label>
              <Select
                id="cc-vision"
                ariaLabel={text('vision')}
                value={draft.vision_model}
                options={models}
                disabled={busy}
                onChange={(v) => setDraft({ ...draft, vision_model: v })}
              />
            </div>
            <Input
              type="password"
              label={text('replace_key')}
              disabled={busy}
              value={key}
              autoComplete="new-password"
              maxLength={516}
              spellCheck={false}
              placeholder={text('keep')}
              onChange={(e) => setKey(e.target.value.trim())}
              error={keyOK ? undefined : text('bad_key')}
            />
            <div className={styles.note}>{text('scope')}</div>
          </div>
        )}
        {error && (
          <div className="error-box" role="alert">
            {text(error)}
          </div>
        )}
      </Modal>
    </>
  );
}
