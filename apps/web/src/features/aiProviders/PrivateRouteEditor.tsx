import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { ToggleSwitch } from '@/components/ui/ToggleSwitch';
import {
  compactionModes,
  visionChoices,
  isPublicBase,
  normalizeBase,
  type RouteChange,
  type RouteSettings,
} from './privateRoutesApi';
import styles from './PrivateRoutes.module.scss';

export type RouteDraft = { id: string; initial: RouteSettings };
type Props = {
  draft: RouteDraft;
  visionModels?: string[];
  busy: boolean;
  disabled: boolean;
  error: string;
  onSave: (change: RouteChange, key: string) => void;
  onClose: () => void;
  onReload: () => void;
};

export function PrivateRouteEditor({
  draft,
  visionModels,
  busy,
  disabled,
  error,
  onSave,
  onClose,
  onReload,
}: Props) {
  const { t } = useTranslation();
  const text = (name: string) => t('private_routes.' + name);
  const { id, initial } = draft;
  const [fields, setFields] = useState(initial);
  const [key, setKey] = useState('');
  const base = normalizeBase(fields.base_url);
  const newTarget = !!id && base !== normalizeBase(initial.base_url);
  const keyRequired = !id || newTarget;
  const settings = {
    ...fields,
    base_url: base,
    alias: fields.alias.trim(),
    upstream_model: fields.upstream_model.trim(),
    display_name: fields.display_name.trim(),
    description: fields.description.trim(),
    provider_name: fields.provider_name.trim(),
  };
  const targetChanged = newTarget || settings.upstream_model !== initial.upstream_model;
  if (targetChanged) delete settings.compaction_mode;
  const aliasOK = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(settings.alias);
  const upstreamOK = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(settings.upstream_model);
  const aliasConflict =
    settings.alias.toLowerCase() === 'auto' ||
    settings.upstream_model.toLowerCase() === 'auto' ||
    (!!settings.alias && settings.alias.toLowerCase() === settings.upstream_model.toLowerCase());
  const baseOK = isPublicBase(fields.base_url.trim());
  const keyOK = key ? /^[!-~]{8,512}$/.test(key) : !keyRequired;
  const secretInFields = Object.values(settings).some(
    (value) =>
      typeof value === 'string' && (/cck_/i.test(value) || (key.length >= 8 && value.includes(key)))
  );
  const choices = visionChoices(visionModels);
  const unavailable = fields.vision_model !== 'off' && !choices.includes(fields.vision_model);
  const valid =
    (!unavailable || (!!id && fields.vision_model === initial.vision_model)) &&
    !aliasConflict &&
    aliasOK &&
    upstreamOK &&
    baseOK &&
    keyOK &&
    !secretInFields &&
    !!settings.provider_name &&
    !!settings.display_name;
  const changed = !!key || JSON.stringify(settings) !== JSON.stringify(initial);
  const models = [
    { value: 'off', label: text('vision_off') },
    ...choices.map((value) => ({ value, label: value })),
    ...(unavailable ? [{ value: fields.vision_model, label: fields.vision_model }] : []),
  ];

  return (
    <Modal
      open
      title={text(id ? 'edit' : 'add')}
      width={680}
      onClose={onClose}
      closeDisabled={busy}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          {error === 'stale' ? (
            <Button onClick={onReload} disabled={busy}>
              {text('reload')}
            </Button>
          ) : (
            <Button
              type="submit"
              form="private-route-editor"
              loading={busy}
              disabled={disabled || !changed || !valid}
            >
              {t('common.save')}
            </Button>
          )}
        </>
      }
    >
      <form
        id="private-route-editor"
        className={styles.form}
        data-testid="private-route-form"
        autoComplete="off"
        onKeyDown={(event) => {
          // Let an open select consume Escape without dismissing the draft.
          if (event.key === 'Escape' && event.defaultPrevented) event.stopPropagation();
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid || disabled || !changed) return;
          onSave({ action: id ? 'update' : 'create', id, settings }, key);
        }}
      >
        <div className={styles.summary}>
          <strong>OpenAI Chat Completions</strong>
          <ToggleSwitch
            ariaLabel={text('enabled')}
            label={fields.disabled ? text('off') : text('on')}
            checked={!fields.disabled}
            disabled={disabled}
            onChange={(enabled) => setFields({ ...fields, disabled: !enabled })}
          />
        </div>
        <div className={styles.pair}>
          <Input
            label={text('provider')}
            value={fields.provider_name}
            required
            disabled={disabled}
            maxLength={64}
            onChange={(e) => setFields({ ...fields, provider_name: e.target.value })}
          />
          <Input
            label={text('name')}
            required
            value={fields.display_name}
            onChange={(e) => setFields({ ...fields, display_name: e.target.value })}
            maxLength={80}
            disabled={disabled}
          />
        </div>
        <Input
          label="Base URL"
          type="url"
          value={fields.base_url}
          placeholder="https://api.example.com/v1"
          required
          disabled={disabled}
          spellCheck={false}
          hint={text(newTarget ? 'new_target' : 'public_https')}
          error={fields.base_url && !baseOK ? text('bad_base') : undefined}
          onChange={(e) => {
            if (base !== normalizeBase(e.target.value)) setKey('');
            setFields({ ...fields, base_url: e.target.value });
          }}
        />
        <div className={styles.pair}>
          <Input
            label={text('upstream')}
            required
            disabled={disabled}
            value={fields.upstream_model}
            maxLength={160}
            onChange={(e) => setFields({ ...fields, upstream_model: e.target.value })}
            error={fields.upstream_model && !upstreamOK ? text('bad_model') : undefined}
          />
          <Input
            label={text('alias')}
            required
            value={fields.alias}
            onChange={(e) => setFields({ ...fields, alias: e.target.value })}
            maxLength={64}
            disabled={disabled}
            error={
              fields.alias && !aliasOK
                ? text('bad_alias')
                : aliasConflict
                  ? text('reserved')
                  : undefined
            }
          />
        </div>
        {id === 'legacy' && <div className={styles.note}>{text('compat')}</div>}
        <Input
          label={text('description')}
          disabled={disabled}
          value={fields.description}
          maxLength={240}
          onChange={(e) => setFields({ ...fields, description: e.target.value })}
        />
        <div className={initial.compaction_mode ? styles.pair : undefined}>
          <div className={styles.vision}>
            <label htmlFor="cc-vision">{text('vision')}</label>
            <Select
              id="cc-vision"
              ariaLabel={text('vision')}
              value={fields.vision_model}
              options={models}
              disabled={disabled}
              onChange={(v) => setFields({ ...fields, vision_model: v })}
            />
            <div className={styles.note} role="status">
              {text(unavailable ? 'vision_unavailable' : 'vision_hint')}
            </div>
          </div>
          {initial.compaction_mode && (
            <div className={styles.vision}>
              {settings.compaction_mode && (
                <>
                  <label htmlFor="route-compaction">{text('compaction')}</label>
                  <Select
                    id="route-compaction"
                    ariaLabel={text('compaction')}
                    value={settings.compaction_mode}
                    options={compactionModes.map((value) => ({
                      value,
                      label: text('mode_' + value),
                    }))}
                    disabled={disabled}
                    onChange={(value) => {
                      const mode = compactionModes.find((item) => item === value);
                      if (mode) setFields({ ...fields, compaction_mode: mode });
                    }}
                  />
                </>
              )}
              <div className={styles.note} role="status">
                {text(targetChanged ? 'mode_reset' : 'hint_' + settings.compaction_mode)}
              </div>
            </div>
          )}
        </div>
        <Input
          type="password"
          label="API Key"
          disabled={disabled}
          value={key}
          autoComplete="new-password"
          spellCheck={false}
          required={keyRequired}
          placeholder={text(keyRequired ? 'required_key' : 'keep')}
          onChange={(e) => setKey(e.target.value.trim())}
          error={key && !keyOK ? text('bad_key') : undefined}
          hint={text('scope')}
        />
        {(secretInFields || error) && (
          <div className="error-box" role="alert">
            {text(secretInFields ? 'secret' : error)}
          </div>
        )}
      </form>
    </Modal>
  );
}
