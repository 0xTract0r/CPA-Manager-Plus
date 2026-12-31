import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { IconChevronDown, IconChevronRight, IconPlus, IconShield } from '@/components/ui/icons';
import { ToggleSwitch } from '@/components/ui/ToggleSwitch';
import { useNotificationStore } from '@/stores';
import {
  loadPrivateRoutes,
  usesNative,
  routeSettings,
  savePrivateRoute,
  type PrivateRoute,
  type RouteCatalog,
  type RouteChange,
  type RouteTiming,
} from './privateRoutesApi';
import { PrivateRouteEditor, type RouteDraft } from './PrivateRouteEditor';
import styles from './PrivateRoutes.module.scss';

const milestones = [
  'ready_ms',
  'write_ms',
  'headers_ms',
  'content_ms',
  'text_ms',
  'flush_ms',
] as const;
const durations = ['vision_ms', 'connect_ms', 'tls_ms', 'gap_ms'] as const;

function RouteDiagnostics({ timings }: { timings: RouteTiming[] }) {
  const { t } = useTranslation();
  const text = (key: string) => t('private_routes.' + key);
  const recent = [...timings].sort((a, b) => b.started_at_ms - a.started_at_ms);
  const slow = recent.filter((item) => item.failed || item.total_ms >= 30000);
  const rows = slow.length ? slow.slice(0, 5) : recent.slice(0, 1);
  if (!rows.length) return null;
  return (
    <details className={styles.diagnostics}>
      <summary>
        {slow.length ? t('private_routes.slow', { count: slow.length }) : text('latest')}
        {' · '}
        {rows[0].total_ms} ms
      </summary>
      {slow.length >= 2 && <p>{text('backup_advice')}</p>}
      {rows.map((item) => {
        const observed = milestones.filter((field) => item[field] != null);
        const elapsed = durations.filter((field) => item[field] != null);
        const last = observed.reduce<(typeof milestones)[number] | undefined>(
          (prev, key) => (!prev || item[key]! >= item[prev]! ? key : prev),
          undefined
        );
        return (
          <div className={styles.sample} key={item.request_id + '-' + item.started_at_ms}>
            <strong>
              {new Date(item.started_at_ms).toLocaleString()} · {item.request_id} · {item.total_ms}{' '}
              ms
              {item.failed &&
                ' · ' +
                  text('failed') +
                  (last ? ' · ' + text('last_stage') + ' ' + text(last) : '')}
            </strong>
            <div>
              {[
                ...elapsed.map((field) => text(field) + ' ' + item[field] + ' ms'),
                ...(item.reused == null ? [] : [text(item.reused ? 'reused' : 'fresh')]),
                ...(item.attempts == null ? [] : [text('attempts') + ' ' + item.attempts]),
              ].join(' · ')}
            </div>
            {observed.length > 0 && (
              <div>
                {text('offsets')}
                {' · '}
                {observed.map((field) => text(field) + ' +' + item[field] + ' ms').join(' · ')}
              </div>
            )}
          </div>
        );
      })}
    </details>
  );
}

export function PrivateRoutes({ disabled, refresh }: { disabled: boolean; refresh: number }) {
  const { t } = useTranslation();
  const text = (key: string) => t('private_routes.' + key);
  const { showConfirmation, showNotification } = useNotificationStore();
  const [info, setInfo] = useState<RouteCatalog | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState(true);
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState<RouteDraft | null>(null);
  const request = useRef(0);
  const saving = useRef(false);
  const reload = useCallback(async () => {
    if (saving.current) return;
    const id = ++request.current;
    setBusy(true);
    setInfo(null);
    setError('');
    setDraft(null);
    try {
      const data = await loadPrivateRoutes();
      if (request.current === id) setInfo(data);
    } catch {
      if (request.current === id) setError('load_error');
    } finally {
      if (request.current === id) setBusy(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [refresh, reload]);

  useEffect(
    () => () => {
      request.current++;
    },
    []
  );

  const readOnly = !info?.configured || info.legacyOnly;
  const locked = disabled || busy || readOnly || error === 'stale';
  const routes = info?.routes ?? [];
  const extended = Array.isArray(info?.vision_sources);
  const offlineSources = new Map(
    info?.vision_sources?.filter((entry) => entry.egress_missing).map((entry) => [entry.id, entry])
  );
  const lacksEgress = (route: PrivateRoute) => {
    if (route.image_mode === 'off' || (info && usesNative(info, route))) return false;
    const source = offlineSources.get(route.vision_source ?? '');
    return !!source && !(route.vision_direct && source.direct_available);
  };
  const query = search.trim().toLowerCase();
  const matches = routes.filter((item) =>
    [item.alias, item.display_name, item.provider_name, item.base_url, item.upstream_model].some(
      (field) => field.toLowerCase().includes(query)
    )
  );

  function edit(route?: PrivateRoute, clone = false) {
    const settings = routeSettings(route, clone, extended);
    if (info?.native_targets && !settings.image_mode) settings.image_mode = 'auto';
    setError('');
    setDraft({ id: clone ? '' : (route?.id ?? ''), initial: settings });
  }

  async function save(change: RouteChange, key = '', visionKey = '') {
    if (locked || !info || saving.current) return;
    const id = ++request.current;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const saved = await savePrivateRoute(info, change, key, visionKey);
      if (id !== request.current) return;
      setInfo(saved);
      setDraft(null);
      if (draft) setSearch('');
      showNotification(text('saved'), 'success');
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (id === request.current) {
        const conflict = (e as Error).message === 'backup_conflict' ? 'bad_backup' : 'conflict';
        setError(status === 409 ? 'stale' : status === 422 ? conflict : 'save_error');
      }
    } finally {
      saving.current = false;
      if (id === request.current) setBusy(false);
    }
  }

  function remove(route: PrivateRoute) {
    showConfirmation({
      title: text('delete_title'),
      message: t('private_routes.delete_confirm', { alias: route.alias }),
      variant: 'danger',
      confirmText: t('common.delete'),
      onConfirm: () => save({ action: 'delete', id: route.id }),
    });
  }

  const Chevron = expanded ? IconChevronDown : IconChevronRight;
  return (
    <section data-testid="private-routes" aria-label={text('title')}>
      <Card className={styles.panel}>
        <div className={styles.header}>
          <button
            type="button"
            aria-expanded={expanded}
            className={styles.title}
            onClick={() => setExpanded(!expanded)}
          >
            <IconShield size={18} />
            {text('title')}
            {info && <span className={styles.count}>{routes.length}</span>}
            <Chevron size={16} />
          </button>
          {!readOnly && (
            <Button
              size="sm"
              disabled={locked}
              onClick={() => edit()}
              data-testid="private-route-create"
            >
              <IconPlus size={15} /> {text('add')}
            </Button>
          )}
        </div>
        {expanded && (
          <>
            {busy && !info && <div role="status">{t('common.loading')}</div>}
            {readOnly && info && (
              <div className={styles.note}>{text(info.legacyOnly ? 'legacy' : 'missing')}</div>
            )}
            {error && !draft && (
              <div className="error-box" role="alert">
                {text(error)}{' '}
                <Button variant="secondary" size="sm" disabled={busy} onClick={reload}>
                  {text('reload')}
                </Button>
              </div>
            )}
            {(routes.length > 1 || search) && (
              <Input
                type="search"
                placeholder={text('short_search')}
                title={text('search')}
                aria-label={text('search')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            )}
            {!readOnly && matches.length === 0 && (
              <div className={styles.note}>{text(query ? 'no_matches' : 'empty')}</div>
            )}
            {matches.map((item) => (
              <article
                key={item.id}
                className={styles.row}
                data-testid={'private-route-' + item.id}
              >
                <div className={styles.block}>
                  <strong>{item.display_name}</strong>
                  {item.alias !== item.display_name && <code>{item.alias}</code>}
                </div>
                <div className={styles.block}>
                  <span>
                    {item.provider_name} · {item.upstream_model}
                  </span>
                  <span className={styles.note}>
                    {text('vision')} ·{' '}
                    {info && usesNative(info, item)
                      ? text('image_native')
                      : item.image_mode === 'off' || item.vision_model === 'off'
                        ? text('vision_off')
                        : extended
                          ? [
                              info?.vision_sources?.find(
                                (s) => s.id === (item.vision_source || 'codex')
                              )?.label ||
                                item.vision_source ||
                                'Codex',
                              item.vision_model,
                              text('vision_' + (item.vision_mode || 'auto')),
                            ].join(' · ')
                          : item.vision_model}
                  </span>
                  {item.image_mode !== 'off' &&
                    !(info && usesNative(info, item)) &&
                    offlineSources.has(item.vision_source ?? '') && (
                      <span className={styles.note}>
                        {text(
                          offlineSources.get(item.vision_source ?? '')?.direct_available
                            ? item.vision_direct
                              ? 'vision_direct_active'
                              : 'vision_choose_egress'
                            : 'vision_proxy'
                        )}
                      </span>
                    )}
                  {item.backup_route_id && (
                    <span className={styles.note}>
                      {text(item.use_backup ? 'using_backup' : 'backup')} ·{' '}
                      {routes.find((r) => r.id === item.backup_route_id)?.alias ??
                        text('bad_backup')}
                    </span>
                  )}
                  {item.compaction_mode && (
                    <span className={styles.note}>
                      {text('compaction')} · {text('mode_' + item.compaction_mode)}
                    </span>
                  )}
                </div>
                <div className={styles.controls}>
                  <span data-testid={'private-route-toggle-' + item.id}>
                    <ToggleSwitch
                      ariaLabel={text('enabled') + ' ' + item.alias}
                      label={item.disabled ? text('off') : text('on')}
                      disabled={locked || (item.disabled && lacksEgress(item))}
                      checked={!item.disabled}
                      onChange={(enabled) =>
                        void save({
                          action: 'update',
                          id: item.id,
                          settings: { ...routeSettings(item, false, extended), disabled: !enabled },
                        })
                      }
                    />
                  </span>
                  {!readOnly && (
                    <>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={locked}
                        onClick={() => edit(item)}
                        data-testid={'private-route-edit-' + item.id}
                      >
                        {t('common.edit')}
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={locked}
                        onClick={() => edit(item, true)}
                        data-testid={'private-route-clone-' + item.id}
                      >
                        {t('common.copy')}
                      </Button>
                      {item.id !== 'legacy' && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={locked}
                          onClick={() => remove(item)}
                          data-testid={'private-route-delete-' + item.id}
                        >
                          {t('common.delete')}
                        </Button>
                      )}
                    </>
                  )}
                </div>
                {info?.timings && (
                  <RouteDiagnostics timings={info.timings.filter((r) => r.route_id === item.id)} />
                )}
              </article>
            ))}
          </>
        )}
      </Card>
      {draft && info && (
        <PrivateRouteEditor
          draft={draft}
          info={info}
          busy={busy}
          disabled={locked}
          error={error}
          onSave={save}
          onReload={reload}
          onClose={() => {
            if (error === 'stale') void reload();
            else {
              setDraft(null);
              setError('');
            }
          }}
        />
      )}
    </section>
  );
}
