'use client';
import { PassScanner } from '@/components/PassScanner';
import { PassDateFilter } from '@/components/PassDateFilter';
import {
  addDays,
  formatVisitDateLabel,
  formatVisitTimeWindow,
  getMoscowDate,
} from '@/lib/local-date';
import styles from './control.module.css';
import { Suspense, useEffect, useState, useCallback, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Car,
  CircleX,
  Building2,
  LogIn,
  LogOut,
  Users,
  AlertCircle,
  Search,
  X,
} from 'lucide-react';
import { ProtectedLayout } from '@/components/ProtectedLayout';
import { PassDetailPanel } from '@/components/PassDetailPanel';
import { getReceptionSections } from '@/components/ReceptionPassCard';
import { useToast } from '@/components/Toast';
import { useConfig } from '@/hooks/useConfig';
import { api, Pass, getErrorMessage, getErrorStatus } from '@/lib/api';
import { PageError } from '@/components/PageError';
import { useAutoRefresh } from '@/hooks/useAutoRefresh';
import { useOverdueGuests } from '@/hooks/useOverdueGuests';
import { canSeeOverdueAlerts } from '@/lib/permissions';
import { useAuth } from '@/lib/auth';
import { getGuestOverdueKind, getUiLabels } from '@/lib/ui-labels';
import { isAwaitingEntry } from '@/lib/pass-entry';
import { passRequiresCheckout } from '@/lib/pass-checkout';
import { ListSkeleton } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
function JournalGroup({
  heading,
  collapsible,
  children,
}: {
  heading: React.ReactNode;
  collapsible: boolean;
  children: React.ReactNode;
}) {
  if (collapsible) {
    return (
      <details className={styles.completed}>
        <summary className={styles.caption}>
          {heading}
          <ChevronDown size={18} aria-hidden />
        </summary>
        {children}
      </details>
    );
  }
  return (
    <>
      <h2 className={styles.caption}>{heading}</h2>
      {children}
    </>
  );
}

function ControlPageContent() {
  const { user } = useAuth();
  const { toast } = useToast();
  const config = useConfig();
  const labels = getUiLabels(config);
  const showOverdueAlerts = canSeeOverdueAlerts(user);
  /** Охрана/bc_admin с закреплёнными БЦ — по умолчанию только «свои» */
  const canScopeByProperty = (user?.property_ids?.length ?? 0) > 0;
  const [showAllProperties, setShowAllProperties] = useState(false);
  const allProperties = canScopeByProperty && showAllProperties;
  const { passes: overduePasses, refresh: refreshOverdue } = useOverdueGuests(
    showOverdueAlerts,
    { allProperties },
  );

  const receptionSections = getReceptionSections(labels);
  const searchParams = useSearchParams();
  const [date, setDate] = useState(getMoscowDate);
  const requestId = useRef(0);
  const journalSearchRef = useRef('');
  const [passes, setPasses] = useState<Pass[]>([]);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [loadErrorCause, setLoadErrorCause] = useState<unknown>(null);
  const [actionId, setActionId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState<Record<string, string>>({});
  const [rejectOpenId, setRejectOpenId] = useState<string | null>(null);
  const [lookupQuery, setLookupQuery] = useState('');
  const [lookupLoading, setLookupLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isMobile, setIsMobile] = useState(false);
  const [queue, setQueue] = useState('all');
  const searchRef = useRef<HTMLInputElement>(null);
  const [refreshedAt, setRefreshedAt] = useState('');

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1023px)');
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  const load = useCallback(
    (options?: { silent?: boolean }) => {
      const silent = options?.silent;
      const current = ++requestId.current;
      if (!silent) {
        setLookupLoading(false);
        setLoading(true);
        setLoadError('');
      }
      return api
        .getJournal(date, journalSearchRef.current || undefined, {
          allProperties,
        })
        .then((data) => {
          if (current !== requestId.current) return [];
          setLoadError('');
          setPasses(data.passes);
          setRefreshedAt(
            new Date().toLocaleTimeString('ru-RU', {
              timeZone: 'Europe/Moscow',
              hour: '2-digit',
              minute: '2-digit',
            }),
          );
          return data.passes;
        })
        .catch((err) => {
          if (current === requestId.current && !silent) {
            setLoadErrorCause(err);
            setLoadError(getErrorMessage(err, 'Ошибка загрузки'));
          }
          return [] as Pass[];
        })
        .finally(() => {
          if (current === requestId.current && !silent) setLoading(false);
        });
    },
    [date, allProperties],
  );

  useEffect(() => {
    load();
  }, [load]);

  useAutoRefresh(() => load({ silent: true }), {
    enabled: !actionId && !lookupLoading && !loading,
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.location.hash !== '#reception-section-overdue') return;
    const timer = window.setTimeout(() => {
      document
        .getElementById('reception-section-overdue')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [loading, overduePasses.length]);

  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (
        e.key !== '/' ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.defaultPrevented ||
        document.querySelector(
          'dialog[open],[role="dialog"][data-state="open"]',
        ) ||
        (e.target instanceof Element && e.target.closest('[role="dialog"]'))
      )
        return;
      if (
        e.target instanceof HTMLElement &&
        (e.target.isContentEditable ||
          e.target.matches('input, textarea, select'))
      )
        return;
      if (!searchRef.current) return;
      e.preventDefault();
      searchRef.current.focus();
      searchRef.current.select();
    }
    document.addEventListener('keydown', shortcut);
    return () => document.removeEventListener('keydown', shortcut);
  }, []);

  const runLookup = useCallback(
    async (q: string) => {
      const trimmed = q.trim();
      journalSearchRef.current = trimmed;
      setQueue('all');
      setRejectOpenId(null);
      setSelectedId(null);
      if (!trimmed) {
        await load();
        return;
      }

      const current = ++requestId.current;
      setLookupLoading(true);
      setLoading(true);
      setLoadError('');
      try {
        const data = await api.getJournal(date, trimmed, { allProperties });
        if (current !== requestId.current) return;
        setPasses(data.passes);
        setRefreshedAt(
          new Date().toLocaleTimeString('ru-RU', {
            timeZone: 'Europe/Moscow',
            hour: '2-digit',
            minute: '2-digit',
          }),
        );

        if (data.passes.length > 0) {
          return;
        }

        const isPassNumber = /^(Pass-|PS-)/i.test(trimmed);
        if (isPassNumber) {
          try {
            const { pass } = await api.lookupPass(trimmed);
            if (current !== requestId.current) return;
            setSelectedId(null);
            setPasses([pass]);
            const overdueKind = getGuestOverdueKind(pass);
            if (overdueKind === 'past_end_time') {
              toast(
                labels.toasts.guestPastEndTime.replace(
                  '{time}',
                  pass.visitTimeTo || '',
                ),
                'warning',
              );
            } else if (overdueKind === 'past_date') {
              toast(labels.toasts.guestStillInside, 'warning');
            } else {
              toast(
                `${labels.toasts.passFound}: ${pass.passNumber}`,
                'success',
              );
            }
            const isOverdueGuest =
              pass.status === 'active' && getGuestOverdueKind(pass) !== null;
            if (!isOverdueGuest && pass.visitDate !== date) {
              setDate(pass.visitDate);
            }
            return;
          } catch (error) {
            if (getErrorStatus(error) !== 404) throw error;
          }
        }

        if (current === requestId.current) setSelectedId(null);
      } catch (err) {
        if (current === requestId.current) {
          setPasses([]);
          setLoadErrorCause(err);
          setLoadError(getErrorMessage(err, 'Ошибка поиска'));
        }
      } finally {
        if (current === requestId.current) {
          setLookupLoading(false);
          setLoading(false);
        }
      }
    },
    [toast, labels, date, load, allProperties],
  );

  const runLookupRef = useRef(runLookup);
  useEffect(() => {
    runLookupRef.current = runLookup;
  }, [runLookup]);

  const passFromUrl = searchParams.get('pass');
  useEffect(() => {
    if (passFromUrl) setLookupQuery(passFromUrl);
  }, [passFromUrl]);

  useEffect(() => {
    const query = lookupQuery.trim();
    if (query === journalSearchRef.current) return;
    const timer = setTimeout(
      () => {
        if (query !== journalSearchRef.current)
          void runLookupRef.current(query);
      },
      query && !/^(Pass-|PS-)\d+-\d+$/i.test(query) ? 300 : 0,
    );
    return () => clearTimeout(timer);
  }, [lookupQuery]);

  const refreshAfterAction = async (id: string) => {
    setSelectedId((current) => (current === id ? null : current));
    await Promise.all([load(), showOverdueAlerts && refreshOverdue()]);
  };

  const handleReject = async (id: string) => {
    const reason = rejectReason[id]?.trim();
    if (!reason) return;
    setActionId(id);
    try {
      await api.updateStatus(id, 'rejected', reason);
      setRejectReason((prev) => ({ ...prev, [id]: '' }));
      setRejectOpenId(null);
      toast(labels.toasts.rejected, 'success');
      await refreshAfterAction(id);
    } catch (err) {
      toast(getErrorMessage(err, 'Не удалось выполнить действие'), 'error');
    } finally {
      setActionId(null);
    }
  };

  const handleCheckIn = async (id: string) => {
    setActionId(id);
    try {
      await api.checkIn(id);
      toast(labels.toasts.checkedIn, 'success');
      await refreshAfterAction(id);
    } catch (err) {
      toast(getErrorMessage(err, 'Не удалось выполнить действие'), 'error');
    } finally {
      setActionId(null);
    }
  };

  const handleCheckOut = async (id: string) => {
    setActionId(id);
    try {
      await api.checkOut(id);
      toast(labels.toasts.checkedOut, 'success');
      await refreshAfterAction(id);
    } catch (err) {
      toast(getErrorMessage(err, 'Не удалось выполнить действие'), 'error');
    } finally {
      setActionId(null);
    }
  };
  const renderCardActions = (pass: Pass) => {
    if (isAwaitingEntry(pass.status)) {
      const rejecting = rejectOpenId === pass.id;
      return (
        <>
          {!rejecting && (
            <button
              type="button"
              className="btn btn-sm reception-action reception-action--entry"
              disabled={actionId !== null}
              onClick={() => handleCheckIn(pass.id)}
              aria-label={labels.buttons.checkIn + ' · ' + pass.visitorName}
              title={labels.buttons.checkIn}
            >
              <LogIn className="w-3.5 h-3.5" />
              Вход
            </button>
          )}
          {rejecting ? (
            <>
              <input
                className="input"
                placeholder="Причина отказа"
                value={rejectReason[pass.id] || ''}
                onChange={(e) =>
                  setRejectReason((prev) => ({
                    ...prev,
                    [pass.id]: e.target.value,
                  }))
                }
                onKeyDown={(e) => {
                  if (
                    !actionId &&
                    e.key === 'Enter' &&
                    rejectReason[pass.id]?.trim()
                  ) {
                    e.preventDefault();
                    handleReject(pass.id);
                  }
                  if (e.key === 'Escape') setRejectOpenId(null);
                }}
                autoFocus
              />
              <div className="flex gap-1">
                <button
                  type="button"
                  className="btn btn-sm reception-action reception-action--reject flex-1"
                  disabled={actionId !== null || !rejectReason[pass.id]?.trim()}
                  onClick={() => handleReject(pass.id)}
                >
                  {labels.buttons.reject}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={actionId !== null}
                  onClick={() => setRejectOpenId(null)}
                  aria-label={labels.buttons.cancel}
                >
                  {labels.buttons.cancel}
                </button>
              </div>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-sm reception-action reception-action--reject"
              disabled={actionId !== null}
              onClick={() => {
                if (selectedId !== pass.id) setSelectedId(null);
                setRejectOpenId(pass.id);
              }}
              aria-label={labels.buttons.reject + ' · ' + pass.visitorName}
              title={labels.buttons.reject}
            >
              <CircleX size={15} />
              {labels.buttons.reject}
            </button>
          )}
        </>
      );
    }
    if (pass.status === 'active' && passRequiresCheckout(pass)) {
      return (
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={actionId !== null}
          onClick={() => handleCheckOut(pass.id)}
          aria-label={labels.buttons.checkOut + ' · ' + pass.visitorName}
          title={labels.buttons.checkOut}
        >
          <LogOut className="w-3.5 h-3.5" />
          Выход
        </button>
      );
    }
    return null;
  };

  // Просроченные визиты могут быть за прошлые дни. При поиске учитываем только совпадения.
  const overdue = lookupQuery.trim()
    ? overduePasses.filter((p) => passes.some((hit) => hit.id === p.id))
    : overduePasses;
  const overdueIds = new Set(overdue.map((p) => p.id));
  const passesByStatus = (status: Pass['status']) => {
    const filtered =
      status === 'approved'
        ? passes.filter((p) => isAwaitingEntry(p.status))
        : passes.filter((p) => p.status === status);
    if (status === 'active' && showOverdueAlerts) {
      return filtered.filter((p) => !overdueIds.has(p.id));
    }
    return filtered;
  };

  const groups = [
    {
      key: 'overdue',
      title: labels.reception.sectionOverdue,
      icon: AlertCircle,
      rows: overdue,
    },
    ...receptionSections.map((section) => ({
      ...section,
      rows: passesByStatus(section.key),
    })),
  ];
  const allCount = groups.reduce((sum, g) => sum + g.rows.length, 0);
  const tabs = [
    { key: 'all', title: 'Все', icon: Users, count: allCount },
    ...groups
      .filter(
        (g) =>
          g.rows.length ||
          g.key === queue ||
          ['approved', 'active', 'completed'].includes(g.key),
      )
      .map((group) => ({
        key: group.key,
        icon: group.icon,
        count: group.rows.length,
        title:
          group.key === 'overdue'
            ? 'Не вышли'
            : group.key === 'approved'
              ? 'Ожидают'
              : group.title,
      })),
  ];
  const shown = groups.filter(
    (g) => g.rows.length && (queue === 'all' || queue === g.key),
  );
  function toggleDetails(id: string) {
    setRejectOpenId(null);
    setSelectedId((current) => (current === id ? null : id));
    // Закрытие предыдущей карточки может сдвинуть выбранную строку выше окна.
    requestAnimationFrame(() =>
      document
        .getElementById('visitor-' + id)
        ?.scrollIntoView({ block: 'nearest' }),
    );
  }
  function changeDay(day: string) {
    setDate(day);
    setSelectedId(null);
    setRejectOpenId(null);
  }
  function updatePass(updated: Pass) {
    setPasses((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    if (overdueIds.has(updated.id)) void refreshOverdue();
  }
  function changeQueue(key: string) {
    setQueue(key);
    setSelectedId(null);
    setRejectOpenId(null);
  }
  return (
    <ProtectedLayout
      wide
      anyPermissions={['passes.reception', 'passes.lookup', 'admin.panel']}
    >
      <div className={styles.desk}>
        <div className={styles.heading}>
          <div>
            <h1 className="page-title">{labels.pages.receptionTitle}</h1>
            {canScopeByProperty && (
              <p className="text-xs text-[var(--muted)] mt-1">
                {showAllProperties
                  ? labels.reception.allPropertiesHint
                  : labels.reception.scopedHint}
              </p>
            )}
          </div>
          <div className={styles.tools}>
            {canScopeByProperty && (
              <button
                type="button"
                className={`btn btn-sm ${showAllProperties ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setShowAllProperties((v) => !v)}
                title={
                  showAllProperties
                    ? labels.reception.showMyProperties
                    : labels.reception.showAllProperties
                }
              >
                <Building2 className="w-3.5 h-3.5" />
                {showAllProperties
                  ? labels.reception.showMyProperties
                  : labels.reception.showAllProperties}
              </button>
            )}
            <div className={styles.calendar}>
              <button
                type="button"
                aria-label="Предыдущий день"
                onClick={() => changeDay(addDays(date, -1))}
              >
                <ChevronLeft size={17} />
              </button>
              <PassDateFilter journal value={date} onChange={changeDay} />
              <button
                type="button"
                aria-label="Следующий день"
                onClick={() => changeDay(addDays(date, 1))}
              >
                <ChevronRight size={17} />
              </button>
            </div>
            <div className={styles.scan}>
              <PassScanner onScan={setLookupQuery} />
            </div>
          </div>
        </div>
        <div className={styles.toolbar}>
          <div className={styles.search}>
            <Search size={19} />
            <input
              ref={searchRef}
              enterKeyHint="search"
              aria-label={labels.reception.lookupPlaceholder}
              placeholder={
                isMobile
                  ? 'ФИО, пропуск, офис, авто'
                  : 'Найти по ФИО, номеру пропуска, офису, компании, телефону или авто'
              }
              value={lookupQuery}
              onChange={(e) => setLookupQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void runLookup(lookupQuery);
                if (e.key === 'Escape') setLookupQuery('');
              }}
            />
            {lookupQuery ? (
              <button
                type="button"
                aria-label="Очистить поиск"
                onClick={() => {
                  setLookupQuery('');
                  searchRef.current?.focus();
                }}
              >
                <X size={17} />
              </button>
            ) : (
              <kbd>/</kbd>
            )}
          </div>
          <button
            type="button"
            className={styles.refresh}
            title="Обновить журнал"
            aria-label="Обновить журнал"
            disabled={loading || !!actionId}
            onClick={() => {
              void load();
              if (showOverdueAlerts) void refreshOverdue();
            }}
          >
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
            <span>
              {refreshedAt ? 'Обновлено в ' + refreshedAt : 'Обновить'}
            </span>
          </button>
        </div>
        <div
          className={styles.filters}
          role="group"
          aria-label="Статус пропуска"
        >
          {tabs.map(({ key, title, icon: Icon, count }) => (
            <button
              key={key}
              type="button"
              data-status={key}
              aria-pressed={key === queue}
              onClick={() => changeQueue(key)}
            >
              <Icon size={16} />
              {title}
              <b>{count}</b>
            </button>
          ))}
        </div>
        {loadError ? (
          <PageError
            message={loadError}
            error={loadErrorCause}
            onRetry={() => load()}
            retryLabel={labels.buttons.retry}
          />
        ) : loading ? (
          <ListSkeleton rows={5} />
        ) : !shown.length ? (
          <div className="card pb-5 text-center" role="status">
            <EmptyState
              icon={Users}
              title={
                lookupQuery.trim()
                  ? 'Совпадений нет'
                  : queue === 'all'
                    ? labels.reception.journalEmpty
                    : 'В этой группе нет посетителей'
              }
              description={
                queue === 'all'
                  ? 'Проверьте дату или измените запрос'
                  : 'Выберите другой статус пропуска'
              }
            />
            {queue !== 'all' && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => changeQueue('all')}
              >
                Все пропуска
              </button>
            )}
          </div>
        ) : (
          <div className={styles.list}>
            {shown.map(({ key, title, icon: Icon, rows }) => (
              <section
                key={key}
                id={'reception-section-' + key}
                data-status={key}
              >
                <JournalGroup
                  collapsible={
                    key === 'completed' &&
                    queue === 'all' &&
                    !lookupQuery.trim()
                  }
                  heading={
                    <>
                      <Icon size={16} />
                      {title} <span>{rows.length}</span>
                    </>
                  }
                >
                  <div className={styles.board}>
                    {rows.map((pass) => {
                      const actions = renderCardActions(pass);
                      const expanded = selectedId === pass.id;
                      const rejecting =
                        rejectOpenId === pass.id &&
                        isAwaitingEntry(pass.status);
                      const visitWindow = formatVisitTimeWindow(
                        pass.visitTimeFrom,
                        pass.visitTimeTo,
                      );
                      return (
                        <div
                          key={pass.id}
                          className={styles.item}
                          data-selected={expanded}
                        >
                          <div
                            className={styles.row}
                            data-rejecting={rejecting}
                          >
                            <button
                              type="button"
                              className={styles.person}
                              id={'visitor-' + pass.id}
                              aria-expanded={expanded}
                              aria-controls={
                                expanded ? 'detail-' + pass.id : undefined
                              }
                              onClick={() => toggleDetails(pass.id)}
                            >
                              <ChevronDown
                                className={styles.disclosure}
                                size={19}
                                aria-hidden="true"
                              />
                              <span className={styles.office}>
                                <strong>
                                  {pass.office
                                    ? labels.card.office + ' ' + pass.office
                                    : '—'}
                                </strong>
                                <span>
                                  {[
                                    pass.businessCenterName,
                                    pass.floor
                                      ? pass.floor +
                                        '\u00a0' +
                                        labels.card.floorSuffix
                                      : null,
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </span>
                              </span>
                              <span className={styles.bio}>
                                <strong>{pass.visitorName || '—'}</strong>
                                <span className={styles.meta}>
                                  {pass.vehiclePlate && (
                                    <b>
                                      <Car size={14} />
                                      {pass.vehiclePlate}
                                    </b>
                                  )}
                                  <span className={styles.number}>
                                    {pass.passNumber}
                                  </span>
                                  <span>
                                    {pass.visitDate !== date &&
                                      formatVisitDateLabel(pass.visitDate) +
                                        ' · '}
                                    {visitWindow || 'Весь день'}
                                  </span>
                                </span>
                              </span>
                              <span className={styles.host}>
                                <span className={styles.hostLabel}>
                                  {labels.card.orderedBy}
                                </span>
                                <strong>
                                  {pass.creatorName ||
                                    pass.creatorCompany ||
                                    pass.companyName ||
                                    'Не указан'}
                                </strong>
                                {pass.creatorName && (
                                  <span className={styles.meta}>
                                    {pass.companyLogo && (
                                      // eslint-disable-next-line @next/next/no-img-element
                                      <img
                                        src={pass.companyLogo}
                                        alt=""
                                        width={18}
                                        height={18}
                                      />
                                    )}
                                    {(pass.creatorCompany ||
                                      pass.companyName) && (
                                      <span>
                                        {pass.creatorCompany ||
                                          pass.companyName}
                                      </span>
                                    )}
                                  </span>
                                )}
                                {pass.creatorCompany &&
                                  pass.companyName &&
                                  pass.companyName !== pass.creatorCompany && (
                                    <span className={styles.meta}>
                                      {pass.companyName}
                                    </span>
                                  )}
                              </span>
                            </button>
                            {actions && (
                              <div
                                className={styles.actions}
                                data-rejecting={rejecting}
                              >
                                {actions}
                              </div>
                            )}
                          </div>
                          {expanded && (
                            <div
                              className={styles.detail}
                              id={'detail-' + pass.id}
                              role="region"
                              aria-label={
                                'Карточка пропуска · ' + pass.visitorName
                              }
                            >
                              <PassDetailPanel
                                pass={pass}
                                labels={labels}
                                embedded
                                showCreator
                                onPassUpdated={updatePass}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </JournalGroup>
              </section>
            ))}
          </div>
        )}
      </div>
    </ProtectedLayout>
  );
}

export default function ControlPage() {
  return (
    <Suspense
      fallback={
        <ProtectedLayout
          anyPermissions={['passes.reception', 'passes.lookup', 'admin.panel']}
        >
          <div className="animate-pulse text-[var(--muted)]">Загрузка...</div>
        </ProtectedLayout>
      }
    >
      <ControlPageContent />
    </Suspense>
  );
}
