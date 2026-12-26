'use client';
import { PassScanner } from '@/components/PassScanner';
import { PassDateFilter } from '@/components/PassDateFilter';
import { getMoscowDate } from '@/lib/local-date';
import NumberFlow from '@number-flow/react';

import { Suspense, useEffect, useState, useCallback, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  ArrowLeft,
  BarChart3,
  Building2,
  LogIn,
  LogOut,
  Users,
  CheckCircle,
  Clock,
  AlertCircle,
  Search,
  X,
} from 'lucide-react';
import { ProtectedLayout } from '@/components/ProtectedLayout';
import { PassListCard } from '@/components/PassListCard';
import { PassDetailPanel } from '@/components/PassDetailPanel';
import { getReceptionSections } from '@/components/ReceptionPassCard';
import { useToast } from '@/components/Toast';
import { useConfig } from '@/hooks/useConfig';
import { api, Pass, getErrorMessage, getErrorStatus } from '@/lib/api';
import { PageError } from '@/components/PageError';
import { useElementInView } from '@/hooks/useElementInView';
import { useAutoRefresh } from '@/hooks/useAutoRefresh';
import { useOverdueGuests } from '@/hooks/useOverdueGuests';
import { OverdueGuestsAlert } from '@/components/OverdueGuestsAlert';
import { canSeeOverdueAlerts } from '@/lib/permissions';
import { useAuth } from '@/lib/auth';
import { getGuestOverdueKind, getUiLabels } from '@/lib/ui-labels';
import { isAwaitingEntry } from '@/lib/pass-entry';
import { passRequiresCheckout } from '@/lib/pass-checkout';
import { getAccentStatClass, getSectionHeadingClass } from '@/lib/pass-status';
import { ListSkeleton } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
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
  const overdueIds = new Set(overduePasses.map((pass) => pass.id));
  const receptionSections = getReceptionSections(labels);
  const searchParams = useSearchParams();
  const [date, setDate] = useState(getMoscowDate);
  const requestId = useRef(0);
  const journalSearchRef = useRef('');
  const [passes, setPasses] = useState<Pass[]>([]);
  const [stats, setStats] = useState({
    total: 0,
    pending: 0,
    active: 0,
    completed: 0,
    approved: 0,
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [loadErrorCause, setLoadErrorCause] = useState<unknown>(null);
  const [actionId, setActionId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState<Record<string, string>>({});
  const [rejectOpenId, setRejectOpenId] = useState<string | null>(null);
  const [lookupQuery, setLookupQuery] = useState('');
  const [lookupLoading, setLookupLoading] = useState(false);
  const [selected, setSelected] = useState<Pass | null>(null);
  const [isMobile, setIsMobile] = useState(false);
  const [overdueSectionEl, setOverdueSectionEl] = useState<HTMLElement | null>(
    null,
  );
  const [statsOpen, setStatsOpen] = useState(false);
  const overdueSectionInView = useElementInView(overdueSectionEl);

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
          setStats(data.stats);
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
    if (loading) return;
    setSelected((prev) => {
      if (prev) {
        return (
          passes.find((p) => p.id === prev.id) ||
          overduePasses.find((p) => p.id === prev.id) ||
          null
        );
      }
      // On mobile, don't auto-open the detail modal
      if (
        typeof window !== 'undefined' &&
        window.matchMedia('(max-width: 1023px)').matches
      ) {
        return null;
      }
      return journalSearchRef.current
        ? passes[0] || null
        : overduePasses[0] || passes[0] || null;
    });
  }, [passes, overduePasses, loading]);

  const runLookup = useCallback(
    async (q: string) => {
      const trimmed = q.trim();
      journalSearchRef.current = trimmed;
      setSelected(null);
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
        setStats(data.stats);

        if (data.passes.length > 0) {
          return;
        }

        const isPassNumber = /^(Pass-|PS-)/i.test(trimmed);
        if (isPassNumber) {
          try {
            const { pass } = await api.lookupPass(trimmed);
            if (current !== requestId.current) return;
            setSelected(null);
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

        if (current === requestId.current) setSelected(null);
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
    const data = await load();
    const freshOverdue = showOverdueAlerts
      ? await refreshOverdue()
      : overduePasses;
    const updated =
      data.find((p) => p.id === id) || freshOverdue.find((p) => p.id === id);
    if (updated) setSelected(updated);
    else setSelected(freshOverdue.find((p) => p.id !== id) || data[0] || null);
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

  /** Compact actions for list cards: main info | actions | office */
  const renderCardActions = (pass: Pass) => {
    if (isAwaitingEntry(pass.status)) {
      const rejecting = rejectOpenId === pass.id;
      return (
        <>
          <button
            type="button"
            className="btn btn-sm reception-action reception-action--entry"
            disabled={actionId === pass.id}
            onClick={() => handleCheckIn(pass.id)}
            title={labels.buttons.checkIn}
          >
            <LogIn className="w-3.5 h-3.5" />
            {labels.buttons.checkIn}
          </button>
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
                  if (e.key === 'Enter' && rejectReason[pass.id]?.trim()) {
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
                  disabled={
                    actionId === pass.id || !rejectReason[pass.id]?.trim()
                  }
                  onClick={() => handleReject(pass.id)}
                >
                  {labels.buttons.reject}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={actionId === pass.id}
                  onClick={() => setRejectOpenId(null)}
                  aria-label={labels.buttons.cancel}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-sm reception-action reception-action--reject"
              disabled={actionId === pass.id}
              onClick={() => setRejectOpenId(pass.id)}
              title={labels.buttons.reject}
            >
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
          disabled={actionId === pass.id}
          onClick={() => handleCheckOut(pass.id)}
          title={labels.buttons.checkOut}
        >
          <LogOut className="w-3.5 h-3.5" />
          {labels.buttons.checkOut}
        </button>
      );
    }
    return null;
  };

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

  const scrollToSection = (
    sectionId: string,
    selectFirst?: () => Pass | undefined,
  ) => {
    const el = document.getElementById(sectionId);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const first = selectFirst?.();
    if (first) setSelected(first);
  };

  const scrollToOverdueSection = () => {
    scrollToSection('reception-section-overdue', () => overduePasses[0]);
  };

  const overdueCount = showOverdueAlerts ? overduePasses.length : 0;
  const activeInBuildingCount = showOverdueAlerts
    ? passesByStatus('active').length
    : stats.active;

  const statCards: {
    key: Pass['status'] | 'total' | 'overdue';
    label: string;
    value: number;
    icon: typeof Users;
    onClick?: () => void;
  }[] = [
    {
      key: 'total',
      label: labels.reception.statTotal,
      value: stats.total,
      icon: Users,
    },
    ...(showOverdueAlerts && overdueCount > 0
      ? [
          {
            key: 'overdue' as const,
            label: labels.reception.statOverdue,
            value: overdueCount,
            icon: AlertCircle,
            onClick: scrollToOverdueSection,
          },
        ]
      : []),
    {
      key: 'approved',
      label: labels.reception.statApproved,
      value: stats.approved,
      icon: Clock,
      onClick: () =>
        scrollToSection(
          'reception-section-approved',
          () => passesByStatus('approved')[0],
        ),
    },
    {
      key: 'active',
      label: labels.reception.statActive,
      value: activeInBuildingCount,
      icon: LogIn,
      onClick: () =>
        scrollToSection(
          'reception-section-active',
          () => passesByStatus('active')[0],
        ),
    },
    {
      key: 'completed',
      label: labels.reception.statCompleted,
      value: stats.completed,
      icon: CheckCircle,
      onClick: () =>
        scrollToSection(
          'reception-section-completed',
          () => passesByStatus('completed')[0],
        ),
    },
  ];

  return (
    <ProtectedLayout
      anyPermissions={['passes.reception', 'passes.lookup', 'admin.panel']}
    >
      {!(selected && isMobile) && (
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 mb-5">
          <div className="min-w-0">
            <h1 className="page-title">{labels.pages.receptionTitle}</h1>
            <p className="text-[var(--muted)] text-sm mt-0.5">
              {labels.pages.receptionSubtitle}
            </p>
            {canScopeByProperty && (
              <p className="text-xs text-[var(--muted)] mt-1.5">
                {showAllProperties
                  ? labels.reception.allPropertiesHint
                  : labels.reception.scopedHint}
              </p>
            )}
          </div>
          <div className="reception-tools flex flex-wrap items-center gap-2">
            <PassScanner onScan={setLookupQuery} />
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
            <PassDateFilter journal value={date} onChange={setDate} />
          </div>
        </div>
      )}

      {!(selected && isMobile) && (
        <div className="card p-3 sm:p-4 mb-4 flex gap-2.5 items-center">
          <div className="relative flex-1 min-w-0">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--muted)] pointer-events-none" />
            <input
              className="input input--icon-left"
              enterKeyHint="search"
              aria-label={labels.reception.lookupPlaceholder}
              placeholder="ФИО, пропуск, авто"
              value={lookupQuery}
              onChange={(e) => setLookupQuery(e.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void runLookup(lookupQuery);
                if (event.key === 'Escape') setLookupQuery('');
              }}
            />
          </div>
          <div className="flex gap-2 shrink-0 empty:hidden">
            {lookupQuery.trim() && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setLookupQuery('')}
                aria-label="Очистить поиск"
              >
                <X className="w-4 h-4" />
              </button>
            )}
            {lookupLoading && (
              <span className="text-sm text-[var(--muted)] px-2">...</span>
            )}
          </div>
        </div>
      )}

      {!(selected && isMobile) &&
        lookupQuery.trim() &&
        !loading &&
        !loadError && (
          <p role="status" className="mb-4 text-sm text-[var(--muted)]">
            {passes.length
              ? 'Найдено в журнале: ' + passes.length
              : 'По запросу ничего не найдено'}
          </p>
        )}
      {!(selected && isMobile) &&
        showOverdueAlerts &&
        overdueCount > 0 &&
        !overdueSectionInView && (
          <OverdueGuestsAlert
            passes={overduePasses}
            labels={labels}
            onActionClick={scrollToOverdueSection}
            className="mb-5"
          />
        )}

      {!(selected && isMobile) && (
        <div className="mb-5">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setStatsOpen((open) => !open)}
            aria-expanded={statsOpen}
          >
            <BarChart3 className="w-4 h-4" />
            {statsOpen
              ? labels.reception.hideStats
              : labels.reception.showStats}
          </button>

          {statsOpen && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 mt-3">
              {statCards.map(({ key, label, value, icon: Icon, onClick }) => {
                const clickable = !!onClick && value > 0;
                const Tag = clickable ? 'button' : 'div';
                return (
                  <Tag
                    key={key}
                    type={clickable ? 'button' : undefined}
                    onClick={clickable ? onClick : undefined}
                    className={[
                      'card p-2.5 text-center transition-transform',
                      getAccentStatClass(key),
                      clickable
                        ? 'cursor-pointer accent-stat--interactive hover:-translate-y-0.5'
                        : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    <Icon
                      className={`w-4 h-4 mx-auto mb-1 accent-stat__icon--${key}`}
                    />
                    <div
                      className={`text-lg font-bold leading-none accent-stat__value--${key}`}
                    >
                      <NumberFlow value={value} locales="ru-RU" />
                    </div>
                    <div className="text-[11px] text-[var(--muted)] mt-0.5">
                      {label}
                    </div>
                  </Tag>
                );
              })}
            </div>
          )}
        </div>
      )}

      {!(selected && isMobile) && loadError && (
        <PageError
          className="mb-4"
          message={loadError}
          error={loadErrorCause}
          onRetry={() => load()}
          retryLabel={labels.buttons.retry}
        />
      )}

      <div
        className={
          'grid grid-cols-1 gap-4 lg:gap-5 items-start ' +
          (selected && !isMobile
            ? 'lg:grid-cols-[minmax(0,1fr)_minmax(300px,380px)]'
            : '')
        }
      >
        {!(selected && isMobile) && (
          <div className="min-w-0">
            {loading ? (
              <ListSkeleton rows={4} />
            ) : passes.length === 0 && overdueCount === 0 ? (
              <div className="card">
                <EmptyState
                  icon={Users}
                  title={labels.reception.journalEmpty}
                  description="Выберите другую дату или найдите пропуск по номеру или ФИО"
                />
              </div>
            ) : (
              <div className="space-y-4">
                {showOverdueAlerts && overduePasses.length > 0 && (
                  <section
                    id="reception-section-overdue"
                    ref={setOverdueSectionEl}
                    className="scroll-mt-4"
                  >
                    <h2
                      className={`text-xs font-semibold mb-2 flex items-center gap-2 uppercase tracking-wide ${getSectionHeadingClass('overdue')}`}
                    >
                      <AlertCircle className="w-3.5 h-3.5" />
                      {labels.reception.sectionOverdue}
                      <span className="font-normal normal-case opacity-80">
                        ({overduePasses.length})
                      </span>
                    </h2>
                    <div className="flex flex-col gap-2 rounded-lg border theme-alert-subtle p-2">
                      {overduePasses.map((pass) => (
                        <PassListCard
                          key={pass.id}
                          pass={pass}
                          labels={labels}
                          selected={selected?.id === pass.id}
                          prominent
                          onClick={() => {
                            setSelected(pass);
                            if (isMobile) {
                              requestAnimationFrame(() => {
                                window.scrollTo({ top: 0, behavior: 'smooth' });
                              });
                            }
                          }}
                          actions={renderCardActions(pass)}
                        />
                      ))}
                    </div>
                  </section>
                )}

                {receptionSections.map(({ key, title, icon: Icon }) => {
                  const sectionPasses = passesByStatus(key);
                  if (sectionPasses.length === 0) return null;

                  return (
                    <section
                      key={key}
                      id={`reception-section-${key}`}
                      className="scroll-mt-4"
                    >
                      <h2
                        className={`text-xs font-semibold mb-2 flex items-center gap-2 uppercase tracking-wide ${getSectionHeadingClass(key)}`}
                      >
                        <Icon className="w-3.5 h-3.5 shrink-0" />
                        {title}
                        <span className="font-normal normal-case opacity-70">
                          ({sectionPasses.length})
                        </span>
                      </h2>
                      <div className="flex flex-col gap-2">
                        {sectionPasses.map((pass) => (
                          <PassListCard
                            key={pass.id}
                            pass={pass}
                            labels={labels}
                            selected={selected?.id === pass.id}
                            prominent
                            onClick={() => {
                              setSelected(pass);
                              if (isMobile) {
                                requestAnimationFrame(() => {
                                  window.scrollTo({
                                    top: 0,
                                    behavior: 'smooth',
                                  });
                                });
                              }
                            }}
                            actions={renderCardActions(pass)}
                          />
                        ))}
                      </div>
                    </section>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Desktop: sticky side panel */}
        {selected && !isMobile && (
          <aside
            className="sticky top-20 space-y-2 min-w-0 max-w-full"
            aria-label={labels.reception.selectedPass}
          >
            <h2 className="font-semibold text-[var(--muted)] uppercase tracking-wide text-[11px] px-0.5">
              {labels.reception.selectedPass}
            </h2>
            <PassDetailPanel
              pass={selected}
              labels={labels}
              showCreator
              onPassUpdated={(updated) => {
                setPasses((prev) =>
                  prev.map((p) => (p.id === updated.id ? updated : p)),
                );
                setSelected(updated);
              }}
            />
          </aside>
        )}
      </div>

      {selected && isMobile && (
        <div className="pass-detail-page card p-3 sm:p-4">
          <button
            type="button"
            className="btn btn-secondary mb-4"
            onClick={() => setSelected(null)}
          >
            <ArrowLeft className="w-4 h-4" />
            Назад к журналу
          </button>
          <PassDetailPanel
            pass={selected}
            labels={labels}
            showCreator
            actions={renderCardActions(selected)}
            onPassUpdated={(updated) => {
              setPasses((prev) =>
                prev.map((p) => (p.id === updated.id ? updated : p)),
              );
              setSelected(updated);
            }}
          />
        </div>
      )}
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
