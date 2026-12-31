import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { SelectionCheckbox } from '@/components/ui/SelectionCheckbox';
import { ToggleSwitch } from '@/components/ui/ToggleSwitch';
import {
  canKeepVisionKey,
  compactionModes,
  customVision,
  testVision,
  imageModes,
  nativeTarget,
  usesNative,
  testText,
  retainedVision,
  textTestError,
  visionChoices,
  visionModes,
  visionTestError,
  isPublicBase,
  normalizeBase,
  type RouteCatalog,
  type RouteChange,
  type RouteSettings,
  type VisionResult,
} from './privateRoutesApi';
import styles from './PrivateRoutes.module.scss';

export type RouteDraft = { id: string; initial: RouteSettings };
type Props = {
  draft: RouteDraft;
  info: RouteCatalog;
  busy: boolean;
  disabled: boolean;
  error: string;
  onSave: (change: RouteChange, key: string, visionKey: string) => void;
  onClose: () => void;
  onReload: () => void;
};

export function PrivateRouteEditor({
  draft,
  info,
  busy,
  disabled: locked,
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
  const [visionKey, setVisionKey] = useState('');
  const [testing, setTesting] = useState(false);
  const [textTesting, setTextTesting] = useState(false);
  const [textResult, setTextResult] = useState<number | string>();
  useEffect(() => setTextResult(undefined), [fields.base_url, fields.upstream_model, key]);
  const [testError, setTestError] = useState('');
  const [result, setResult] = useState<VisionResult>();
  const feedback = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (result || testError) feedback.current?.scrollIntoView?.({ block: 'nearest' });
  }, [result, testError]);
  const disabled =
    locked || testing || textTesting || textResult === 'stale' || testError === 'stale';
  const sources = info.vision_sources;
  const extended = Array.isArray(sources);
  const [inputOff, setInputOff] = useState(initial.vision_model === 'off');
  const visionOn = extended ? !inputOff : fields.vision_model !== 'off';
  const imageOptions = extended && Array.isArray(info.native_targets);
  const native = imageOptions && usesNative(info, fields);
  const alternate = !imageOptions || (!native && fields.image_mode !== 'off');
  const source = sources?.find((entry) => entry.id === fields.vision_source);
  const custom = extended && visionOn && customVision(fields.vision_source);
  const channels = sources?.filter((item) => item.id.startsWith('channel:')) ?? [];
  const openAI =
    fields.vision_source === 'custom-openai' || fields.vision_source?.startsWith('channel:');
  const manualModel = !!source?.manual_model && source.id.startsWith('channel:');
  const unverified = manualModel || source?.unverified_models?.includes(fields.vision_model);
  const directOption =
    visionOn && source?.id.startsWith('channel:') && source.direct_available === true;
  const missingEgress =
    alternate &&
    visionOn &&
    source?.egress_missing === true &&
    !(directOption && fields.vision_direct);
  const savedDirect = !!initial.vision_direct && fields.vision_source === initial.vision_source;
  const base = normalizeBase(fields.base_url);
  const newTarget = !!id && base !== normalizeBase(initial.base_url);
  const keyRequired = !id || newTarget;
  const submittedVisionKey = alternate ? visionKey : '';
  const settings = {
    ...fields,
    base_url: base,
    alias: fields.alias.trim(),
    upstream_model: fields.upstream_model.trim(),
    display_name: fields.display_name.trim(),
    description: fields.description.trim(),
    provider_name: fields.provider_name.trim(),
    ...(extended && {
      vision_base_url: custom ? normalizeBase(fields.vision_base_url ?? '') : '',
      vision_model: fields.vision_model.trim(),
    }),
    ...(!alternate && retainedVision(id ? initial : undefined)),
  };
  const targetChanged = newTarget || settings.upstream_model !== initial.upstream_model;
  if (targetChanged) delete settings.compaction_mode;
  const aliasOK = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(settings.alias);
  const modelPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/;
  const upstreamOK = modelPattern.test(settings.upstream_model);
  const aliasConflict =
    settings.alias.toLowerCase() === 'auto' ||
    settings.upstream_model.toLowerCase() === 'auto' ||
    (!!settings.alias && settings.alias.toLowerCase() === settings.upstream_model.toLowerCase());
  const baseOK = isPublicBase(fields.base_url.trim());
  const keyPattern = /^[!-~]{8,512}$/;
  const keyOK = key ? keyPattern.test(key) : !keyRequired;
  const secretInFields = Object.values(settings).some(
    (value) =>
      typeof value === 'string' &&
      (/cck_/i.test(value) ||
        [key, visionKey].some((secret) => secret.length >= 8 && value.includes(secret)))
  );
  const choices = extended ? (source?.models ?? []) : visionChoices(info.vision_models);
  const unavailable =
    visionOn &&
    ((extended && !source) || (!custom && !manualModel && !choices.includes(fields.vision_model)));
  const keepModel =
    !!id &&
    fields.vision_model === initial.vision_model &&
    fields.vision_source === initial.vision_source;
  const keepKey =
    !!id &&
    canKeepVisionKey(
      info.routes.find((r) => r.id === id),
      settings
    );
  const visionBaseOK = isPublicBase(fields.vision_base_url?.trim() ?? '');
  const visionModelOK =
    modelPattern.test(settings.vision_model) &&
    !['off', 'auto'].includes(settings.vision_model.toLowerCase());
  const visionKeyOK = visionKey ? keyPattern.test(visionKey) && key !== visionKey : keepKey;
  const visionValid = custom
    ? visionBaseOK && visionModelOK && visionKeyOK
    : !manualModel || visionModelOK;
  const referenced = !!id && info.routes.some((r) => r.backup_route_id === id);
  const candidates = info.routes.filter(
    (r) => r.id !== id && !r.disabled && !r.backup_route_id && !r.use_backup
  );
  const backup = candidates.find((r) => r.id === fields.backup_route_id);
  const valid =
    !(fields.image_mode === 'native' && !native) &&
    (!alternate || !unavailable || keepModel) &&
    (!missingEgress || fields.disabled || (keepModel && !initial.disabled)) &&
    (!alternate || visionValid) &&
    (!fields.backup_route_id || !!backup) &&
    !aliasConflict &&
    aliasOK &&
    upstreamOK &&
    baseOK &&
    keyOK &&
    !secretInFields &&
    !!settings.provider_name &&
    !!settings.display_name;
  const changed =
    !!key || !!submittedVisionKey || JSON.stringify(settings) !== JSON.stringify(initial);
  const models = [
    ...(!extended ? [{ value: 'off', label: text('vision_off') }] : []),
    ...choices.map((value) => ({ value, label: value })),
    ...(unavailable && fields.vision_model
      ? [{ value: fields.vision_model, label: fields.vision_model }]
      : []),
  ];

  function updateVision(patch: Partial<RouteSettings>, nextKey = visionKey) {
    setFields({ ...fields, ...patch });
    setVisionKey(nextKey);
    setTestError('');
    setResult(undefined);
  }

  function selectSource(value: string) {
    if (value === (visionOn ? fields.vision_source : 'off')) return;
    const selected = sources?.find((entry) => entry.id === value);
    setInputOff(!selected);
    updateVision(
      {
        vision_source: selected?.id ?? 'codex',
        vision_model: selected ? (selected.models?.[0] ?? '') : 'off',
        vision_base_url: '',
        vision_direct:
          selected?.id === initial.vision_source && initial.vision_direct ? false : undefined,
        vision_mode: selected ? fields.vision_mode : 'auto',
      },
      ''
    );
  }

  async function checkText() {
    setTextTesting(true);
    setTextResult(undefined);
    try {
      setTextResult(await testText(info, id, settings, key));
    } catch (e) {
      setTextResult(textTestError(e));
    } finally {
      setTextTesting(false);
    }
  }

  async function probe() {
    setTesting(true);
    setTestError('');
    setResult(undefined);
    try {
      setResult(await testVision(info, id, settings, visionKey));
    } catch (e) {
      setTestError(visionTestError(e));
    } finally {
      setTesting(false);
    }
  }

  return (
    <Modal
      open
      title={text(id ? 'edit' : 'add')}
      width={680}
      onClose={onClose}
      closeDisabled={busy || testing || textTesting}
      footer={
        <>
          <Button variant="secondary" disabled={busy || testing || textTesting} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          {error === 'stale' || testError === 'stale' || textResult === 'stale' ? (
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
          if (!valid || disabled || !changed || testError === 'stale') return;
          onSave({ action: id ? 'update' : 'create', id, settings }, key, submittedVisionKey);
        }}
      >
        <div className={styles.summary}>
          <strong>OpenAI Chat Completions</strong>
          <ToggleSwitch
            ariaLabel={text('enabled')}
            label={fields.disabled ? text('off') : text('on')}
            checked={!fields.disabled}
            disabled={disabled || (fields.disabled && missingEgress)}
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
        {info.text_probe && (
          <div className={styles.summary}>
            <div className={styles.note} role="status" data-testid="text-result" aria-live="polite">
              {typeof textResult === 'number'
                ? t('private_routes.text_ok', { ms: textResult })
                : text(textResult ?? 'text_hint')}
            </div>
            <Button
              type="button"
              variant="secondary"
              data-testid="private-route-test-text"
              disabled={
                disabled ||
                !baseOK ||
                !upstreamOK ||
                !keyOK ||
                secretInFields ||
                settings.upstream_model.toLowerCase() === 'auto'
              }
              loading={textTesting}
              onClick={checkText}
            >
              {text('text_test')}
            </Button>
          </div>
        )}
        {imageOptions && (
          <div className={styles.section}>
            <div className={styles.vision}>
              <label htmlFor="image-mode">{text('image_mode')}</label>
              <Select
                id="image-mode"
                ariaLabel={text('image_mode')}
                disabled={disabled}
                value={fields.image_mode ?? 'separate'}
                options={imageModes
                  .filter(
                    (m) =>
                      m !== 'native' || nativeTarget(info, fields) || fields.image_mode === 'native'
                  )
                  .map((m) => ({ value: m, label: text('image_' + m) }))}
                onChange={(v) => {
                  const mode = imageModes.find((m) => m === v);
                  if (mode) updateVision({ image_mode: mode });
                }}
              />
            </div>
            <div className={styles.note} role="status">
              {text(
                native
                  ? 'native_hint'
                  : fields.image_mode === 'native'
                    ? 'native_invalid'
                    : fields.image_mode === 'off'
                      ? 'vision_off'
                      : 'separate_hint'
              )}
            </div>
          </div>
        )}
        {alternate && (
          <div className={styles.section}>
            <div className={extended && visionOn ? styles.pair : undefined}>
              {extended && (
                <div className={styles.vision}>
                  <label htmlFor="vision-source">{text('vision_source')}</label>
                  <Select
                    id="vision-source"
                    ariaLabel={text('vision_source')}
                    value={
                      visionOn
                        ? openAI
                          ? 'custom-openai'
                          : (fields.vision_source ?? 'codex')
                        : 'off'
                    }
                    placeholder={fields.vision_source}
                    options={[
                      { value: 'off', label: text('vision_off') },
                      ...sources
                        .filter((item) => !item.id.startsWith('channel:'))
                        .map((item) => ({ value: item.id, label: item.label })),
                    ]}
                    dropdownClassName={styles.options}
                    disabled={disabled}
                    onChange={(value) => {
                      if (value === 'custom-openai' && visionOn && openAI) return;
                      selectSource(value === 'custom-openai' ? (channels[0]?.id ?? value) : value);
                    }}
                  />
                </div>
              )}
              {visionOn && extended && openAI && (channels.length > 0 || !custom) && (
                <div className={styles.vision}>
                  <label htmlFor="vision-channel">{text('vision_channel')}</label>
                  <Select
                    id="vision-channel"
                    ariaLabel={text('vision_channel')}
                    value={fields.vision_source ?? ''}
                    placeholder={fields.vision_source}
                    options={[
                      ...channels.map((item) => ({
                        value: item.id,
                        label: item.label,
                        groupLabel: text('vision_configured'),
                      })),
                      { value: 'custom-openai', label: text('vision_custom') },
                    ]}
                    dropdownClassName={styles.options}
                    disabled={disabled}
                    onChange={selectSource}
                  />
                </div>
              )}
              {custom || manualModel ? (
                <Input
                  id="cc-vision"
                  label={text('vision')}
                  hint={manualModel ? text('vision_manual_model') : undefined}
                  value={fields.vision_model}
                  maxLength={160}
                  disabled={disabled}
                  required
                  error={fields.vision_model && !visionModelOK ? text('bad_model') : undefined}
                  onChange={(e) => updateVision({ vision_model: e.target.value })}
                />
              ) : (
                (!extended || visionOn) && (
                  <div className={styles.vision}>
                    <label htmlFor="cc-vision">{text('vision')}</label>
                    <Select
                      id="cc-vision"
                      ariaLabel={text('vision')}
                      value={fields.vision_model}
                      options={models}
                      dropdownClassName={styles.options}
                      disabled={disabled || !models.length}
                      onChange={(v) => updateVision({ vision_model: v })}
                    />
                  </div>
                )
              )}
            </div>
            {directOption || (savedDirect && source && !source.egress_missing) ? (
              <div className={styles.directChoice} data-testid="vision-direct-choice">
                <SelectionCheckbox
                  ariaLabel={text('vision_direct')}
                  label={text('vision_direct')}
                  checked={fields.vision_direct === true}
                  disabled={disabled}
                  onChange={(checked) =>
                    updateVision({ vision_direct: checked || (savedDirect ? false : undefined) })
                  }
                />
                <div className={styles.note}>{text('vision_direct_hint')}</div>
              </div>
            ) : missingEgress ? (
              <div className="error-box" role="alert">
                {text('vision_proxy')}
              </div>
            ) : null}
            {visionOn && !missingEgress && !unavailable && unverified && !result && !testError && (
              <div className={styles.note} role="status">
                {text('vision_unverified')}
              </div>
            )}
            {(unavailable || !extended) && (
              <div className={styles.note} role="status">
                {text(unavailable ? 'vision_unavailable' : 'vision_hint')}
              </div>
            )}
            {custom && (
              <div className={styles.pair}>
                <Input
                  id="vision-base"
                  type="url"
                  label={text('vision_base')}
                  value={fields.vision_base_url}
                  placeholder="https://api.example.com/v1"
                  required
                  disabled={disabled}
                  spellCheck={false}
                  hint={text(
                    !keepKey && customVision(initial.vision_source) && id
                      ? 'new_target'
                      : 'public_https'
                  )}
                  error={fields.vision_base_url && !visionBaseOK ? text('bad_base') : undefined}
                  onChange={(e) =>
                    updateVision(
                      { vision_base_url: e.target.value },
                      normalizeBase(e.target.value) === settings.vision_base_url ? visionKey : ''
                    )
                  }
                />
                <Input
                  id="vision-key"
                  type="password"
                  label={text('vision_key')}
                  autoComplete="new-password"
                  spellCheck={false}
                  value={visionKey}
                  placeholder={text(keepKey ? 'keep' : 'required_key')}
                  required={!keepKey}
                  disabled={disabled}
                  error={
                    visionKey && !visionKeyOK
                      ? text(visionKey === key ? 'different_key' : 'bad_key')
                      : undefined
                  }
                  onChange={(e) => updateVision({}, e.target.value.trim())}
                />
              </div>
            )}
            {extended && visionOn && (
              <>
                <div className={styles.pair}>
                  <div className={styles.vision}>
                    <label htmlFor="vision-mode">{text('vision_mode')}</label>
                    <Select
                      id="vision-mode"
                      ariaLabel={text('vision_mode')}
                      value={fields.vision_mode ?? 'auto'}
                      options={visionModes.map((value) => ({
                        value,
                        label: text('vision_' + value),
                      }))}
                      onChange={(v) =>
                        updateVision({ vision_mode: visionModes.find((mode) => mode === v) })
                      }
                      disabled={disabled}
                    />
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    className={styles.test}
                    disabled={
                      disabled || !visionValid || unavailable || missingEgress || secretInFields
                    }
                    loading={testing}
                    onClick={probe}
                    data-testid="private-route-test-vision"
                  >
                    {text('vision_test')}
                  </Button>
                </div>
                <div className={styles.note}>{text('vision_scope')}</div>
                {result && (
                  <div ref={feedback} className={styles.note} role="status">
                    <strong>
                      {source?.label} · {result.model} · {result.elapsed_ms} ms
                    </strong>
                    <div>{text('vision_sample_expected')}</div>
                    <div>{result.text}</div>
                  </div>
                )}
                {testError && (
                  <div ref={feedback} className="error-box" role="alert">
                    {text(testError)}
                  </div>
                )}
              </>
            )}
          </div>
        )}
        {extended && (
          <div className={styles.section}>
            <div className={styles.vision}>
              <label htmlFor="route-backup">{text('backup')}</label>
              <Select
                id="route-backup"
                ariaLabel={text('backup')}
                value={fields.backup_route_id ?? ''}
                options={[
                  { value: '', label: text('no_backup') },
                  ...candidates.map((r) => ({
                    value: r.id,
                    label: [r.alias, r.provider_name, r.upstream_model].join(' · '),
                  })),
                ]}
                placeholder={text('bad_backup')}
                dropdownClassName={styles.options}
                disabled={disabled || referenced}
                onChange={(value) => {
                  if (value !== fields.backup_route_id)
                    setFields({ ...fields, backup_route_id: value, use_backup: false });
                }}
              />
            </div>
            {backup && (
              <SelectionCheckbox
                label={t('private_routes.backup_confirm', {
                  target: [backup.provider_name, backup.base_url, backup.upstream_model].join(
                    ' · '
                  ),
                })}
                checked={!!fields.use_backup}
                disabled={disabled}
                onChange={(use_backup) => setFields({ ...fields, use_backup })}
              />
            )}
            <div className={styles.note}>
              {text(
                referenced
                  ? 'backup_target'
                  : fields.backup_route_id && !backup
                    ? 'bad_backup'
                    : 'backup_hint'
              )}
            </div>
          </div>
        )}
        {(secretInFields || error) && (
          <div className="error-box" role="alert">
            {text(secretInFields ? 'secret' : error)}
          </div>
        )}
      </form>
    </Modal>
  );
}
