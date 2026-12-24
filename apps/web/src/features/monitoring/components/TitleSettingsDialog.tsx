import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { ToggleSwitch } from '@/components/ui/ToggleSwitch';
import {
  conversationTitleSettingsApi as settingsApi,
  UnsupportedTitleSettings,
  type TitlePolicy,
  type TitleProvider,
  type TitleSettings,
  type TitleTarget,
} from '@/services/api/conversationTitleSettings';
import { changeTarget, isListed, sameTarget, validatePolicy } from '../model/titleSettings';
import styles from './TitleSettingsDialog.module.scss';

type Role = 'primary' | 'fallback';

function TargetFields({
  role,
  providers,
  value,
  disabled,
  onChange,
}: {
  role: Role;
  providers: TitleProvider[];
  value: TitleTarget | null;
  disabled: boolean;
  onChange: (target: TitleTarget) => void;
}) {
  const { t } = useTranslation();
  const [test, setTest] = useState<'pending' | 'passed' | 'failed'>();
  const request = useRef<AbortController | null>(null);
  const select = (target: TitleTarget) => {
    if (sameTarget(value, target)) return;
    request.current?.abort();
    request.current = null;
    setTest(undefined);
    onChange(target);
  };
  const provider = providers.find((item) => item.id === value?.provider);
  const available = isListed(providers, value);
  const providerOptions = providers.map((p) => ({ value: p.id, label: p.label || p.id }));
  if (role === 'fallback') {
    providerOptions.unshift({ value: '', label: t('title_settings.none') });
  }
  const providerLabel = t(`title_settings.${role}Provider`);
  const modelLabel = t(`title_settings.${role}Model`);
  const modelOptions = (provider?.models ?? []).map((m) => ({ value: m, label: m }));
  const unavailable = !!value?.model && !available;

  useEffect(() => () => request.current?.abort(), []);

  const probe = async () => {
    if (!value || !available || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setTest('pending');
    try {
      const ok = await settingsApi.test(value, controller.signal);
      if (!controller.signal.aborted) setTest(ok ? 'passed' : 'failed');
    } catch {
      if (!controller.signal.aborted) setTest('failed');
    } finally {
      if (request.current === controller) request.current = null;
    }
  };

  return (
    <div className={styles.target}>
      <div className={styles.fields}>
        <div className={styles.field}>
          <span>{providerLabel}</span>
          <Select
            ariaLabel={providerLabel}
            value={value?.provider ?? ''}
            options={providerOptions}
            disabled={disabled || providerOptions.length === 0}
            placeholder={value?.provider || t('title_settings.selectProvider')}
            dropdownClassName={styles.dropdown}
            onChange={(id) => {
              if (id !== value?.provider) select({ provider: id, model: '' });
            }}
          />
        </div>
        <div className={styles.field}>
          <span>{modelLabel}</span>
          <Select
            key={value?.provider}
            ariaLabel={modelLabel}
            value={value?.model ?? ''}
            options={modelOptions}
            disabled={disabled || modelOptions.length === 0}
            placeholder={value?.model || t('title_settings.selectModel')}
            dropdownClassName={styles.dropdown}
            onChange={(model) => value && select({ provider: value.provider, model })}
          />
        </div>
        <Button
          type="button"
          variant="secondary"
          aria-label={modelLabel + ' · ' + t('title_settings.test')}
          disabled={disabled || !available}
          loading={test === 'pending'}
          onClick={() => void probe()}
        >
          {t('title_settings.test')}
        </Button>
      </div>
      {(unavailable || test) && (
        <small
          role="status"
          className={unavailable || test === 'failed' ? styles.warning : styles.note}
        >
          {unavailable ? t('title_settings.offline') : t(`title_settings.${test}`)}
        </small>
      )}
    </div>
  );
}

function TitleSettingsDialog({ close }: { close: () => void }) {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<TitleSettings>();
  const [policy, setPolicy] = useState<TitlePolicy>();
  const [error, setError] = useState<'unsupported' | 'loadError' | 'saveError'>();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const intervalId = useId();

  useEffect(() => {
    const controller = new AbortController();
    settingsApi.get(controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        setSettings(data);
        setPolicy(data);
      },
      (e: unknown) => {
        if (controller.signal.aborted) return;
        const status = (e as { status?: number })?.status;
        setError(
          e instanceof UnsupportedTitleSettings ||
            status === 404 ||
            status === 405 ||
            status === 501
            ? 'unsupported'
            : 'loadError'
        );
      }
    );
    return () => controller.abort();
  }, [attempt]);

  const update = (next: TitlePolicy) => {
    setPolicy(next);
    setError(undefined);
    setSaved(false);
  };
  const providers = settings?.providers ?? [];
  const invalid = policy && validatePolicy(policy, providers);
  const save = async () => {
    if (!policy || invalid || saving) return;
    setSaving(true);
    setError(undefined);
    try {
      const result = await settingsApi.save(policy);
      setSettings(result);
      setPolicy(result);
      setSaved(true);
    } catch {
      setError('saveError');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      title={t('title_settings.title')}
      width={646}
      className={styles.dialog}
      onClose={close}
      closeDisabled={saving}
      footer={
        <>
          <Button type="button" variant="ghost" disabled={saving} onClick={close}>
            {t(!policy || saved ? 'common.close' : 'common.cancel')}
          </Button>
          {policy && (
            <Button
              type="button"
              disabled={!!invalid || settings === policy}
              loading={saving}
              onClick={() => void save()}
            >
              {t('common.save')}
            </Button>
          )}
        </>
      }
    >
      <div
        className={styles.content}
        onKeyDown={(event) => {
          // Select 已处理的 Escape 只折叠列表，避免同时关掉整个弹窗。
          if (event.key === 'Escape' && event.defaultPrevented) event.stopPropagation();
        }}
      >
        {!policy && !error && <span role="status">{t('common.loading')}</span>}
        {policy && (
          <>
            <div className={styles.overview}>
              <ToggleSwitch
                label={t('title_settings.enable')}
                ariaLabel={t('title_settings.enable')}
                checked={policy.enabled}
                disabled={saving}
                onChange={(enabled) => update({ ...policy, enabled })}
              />
              <div className={styles.interval}>
                <label htmlFor={intervalId}>{t('title_settings.interval')}</label>
                <input
                  id={intervalId}
                  className="input"
                  type="number"
                  inputMode="numeric"
                  min={30}
                  max={1440}
                  step={1}
                  value={policy.interval_minutes || ''}
                  disabled={saving}
                  aria-invalid={invalid === 'intervalError'}
                  onChange={(event) =>
                    update({ ...policy, interval_minutes: Number(event.target.value) })
                  }
                />
                <span>{t('title_settings.minutes')}</span>
              </div>
            </div>
            <p className={styles.note}>{t('title_settings.scope')}</p>
            <div className={styles.routes}>
              {(['primary', 'fallback'] as const).map((role) => (
                <TargetFields
                  key={role}
                  role={role}
                  value={policy[role]}
                  providers={providers}
                  disabled={saving}
                  onChange={(target) => update(changeTarget(policy, role, target))}
                />
              ))}
              <small className={styles.note}>{t('title_settings.testHint')}</small>
            </div>
            <div className={styles.consent}>
              <ToggleSwitch
                label={t('title_settings.failover')}
                ariaLabel={t('title_settings.failover')}
                checked={policy.fallback_enabled}
                disabled={
                  saving ||
                  (!policy.fallback_enabled &&
                    (!isListed(providers, policy.fallback) ||
                      sameTarget(policy.primary, policy.fallback)))
                }
                onChange={(fallback_enabled) => update({ ...policy, fallback_enabled })}
              />
              <small className={styles.note}>
                {t(
                  policy.fallback && policy.fallback.provider !== policy.primary.provider
                    ? 'title_settings.crossProvider'
                    : 'title_settings.fallbackHint'
                )}
              </small>
            </div>
            {invalid && (
              <div role="alert" className={styles.warning}>
                {t(`title_settings.${invalid}`)}
              </div>
            )}
          </>
        )}
        {error && (
          <div className={styles.notice}>
            <span role="alert" className={styles.warning}>
              {t(`title_settings.${error}`)}
            </span>
            {!policy && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setError(undefined);
                  setAttempt((n) => n + 1);
                }}
              >
                {t('title_settings.retry')}
              </Button>
            )}
          </div>
        )}
        {saved && (
          <span role="status" className={styles.note}>
            {t('title_settings.saved')}
          </span>
        )}
      </div>
    </Modal>
  );
}

export function TitleSettingsButton({ className, label }: { className: string; label: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }, []);
  return (
    <>
      <button
        type="button"
        className={className}
        ref={trigger}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M3 4h10l8 8-9 9-9-9V4Z" />
          <circle cx="8" cy="9" r="1.5" />
        </svg>
        <span>{label}</span>
      </button>
      {open && <TitleSettingsDialog close={close} />}
    </>
  );
}
