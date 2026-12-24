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
  routeSettings,
  savePrivateRoute,
  type PrivateRoute,
  type RouteCatalog,
  type RouteChange,
} from './privateRoutesApi';
import { PrivateRouteEditor, type RouteDraft } from './PrivateRouteEditor';
import styles from './PrivateRoutes.module.scss';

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
  const query = search.trim().toLowerCase();
  const matches = routes.filter((item) =>
    [item.alias, item.display_name, item.provider_name, item.base_url, item.upstream_model].some(
      (field) => field.toLowerCase().includes(query)
    )
  );

  function edit(route?: PrivateRoute, clone = false) {
    const settings = routeSettings(route, clone);
    setError('');
    setDraft({ id: clone ? '' : (route?.id ?? ''), initial: settings });
  }

  async function save(change: RouteChange, key = '') {
    if (locked || !info || saving.current) return;
    const id = ++request.current;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const saved = await savePrivateRoute(info, change, key);
      if (id !== request.current) return;
      setInfo(saved);
      setDraft(null);
      if (draft) setSearch('');
      showNotification(text('saved'), 'success');
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (id === request.current) {
        setError(status === 409 ? 'stale' : status === 422 ? 'conflict' : 'save_error');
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
                    {item.vision_model === 'off' ? text('vision_off') : item.vision_model}
                  </span>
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
                      disabled={locked}
                      checked={!item.disabled}
                      onChange={(enabled) =>
                        void save({
                          action: 'update',
                          id: item.id,
                          settings: { ...routeSettings(item), disabled: !enabled },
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
              </article>
            ))}
          </>
        )}
      </Card>
      {draft && (
        <PrivateRouteEditor
          draft={draft}
          visionModels={info?.vision_models}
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
