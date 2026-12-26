'use client';
import { ReviewLink } from '@/components/ResidentUpdates';
import { PassDateFilter } from '@/components/PassDateFilter';
import { isValidVisitDateString } from '@/lib/local-date';

import { Suspense, useEffect, useState, useCallback, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  ChevronDown,
  Download,
  Inbox,
  Plus,
  Printer,
  Search,
  RotateCcw,
  Table2,
} from 'lucide-react';
import { ProtectedLayout } from '@/components/ProtectedLayout';
import { PassListCard } from '@/components/PassListCard';
import { PassDetailPanel } from '@/components/PassDetailPanel';
import { PassPrintCard } from '@/components/PassPrintCard';
import { SharePassActions } from '@/components/SharePassActions';
import { useAuth } from '@/lib/auth';
import { useDebounce } from '@/hooks/useDebounce';
import { useAutoRefresh } from '@/hooks/useAutoRefresh';
import { useConfig } from '@/hooks/useConfig';
import { useToast } from '@/components/Toast';
import { api, Pass, PassStatus, getErrorMessage } from '@/lib/api';
import { PageError } from '@/components/PageError';
import {
  canOrderPasses,
  canViewAllPasses,
  canViewPasses,
  hasPermission,
} from '@/lib/permissions';
import { isAwaitingEntry } from '@/lib/pass-entry';
import { passRequiresCheckout } from '@/lib/pass-checkout';
import { getStatusLabel, getUiLabels, UiLabels } from '@/lib/ui-labels';
import { PassExportPanel } from '@/components/PassExportPanel';
import { ListSkeleton } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/ui/EmptyState';

const ALL_STATUSES: PassStatus[] = [
  'pending',
  'approved',
  'active',
  'completed',
  'rejected',
  'expired',
  'cancelled',
];
const PAGE_SIZE = 50;
const FRESH_PASS_STATUSES = new Set<PassStatus>([
  'pending',
  'approved',
  'active',
]);

function isFreshPass(pass: Pass): boolean {
  return FRESH_PASS_STATUSES.has(pass.status);
}

function formatPassCount(count: number, labels: UiLabels): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} ${labels.passes.countOne}`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20))
    return `${count} ${labels.passes.countFew}`;
  return `${count} ${labels.passes.countMany}`;
}

function PassesPageContent() {
  const { user } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const config = useConfig();
  const { toast } = useToast();
  const [passes, setPasses] = useState<Pass[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const visibleCountRef = useRef(0);
  const [search, setSearch] = useState('');
  const delayedSearch = useDebounce(search, 300);
  const debouncedSearch = search.trim() ? delayedSearch.trim() : '';
  const [statusFilter, setStatusFilter] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const filterKey = user ? 'pass-filters:' + user.id : '';
  const [initialized, setInitialized] = useState('');
  const listPosition = useRef<number | null>(null);
  const requestedDate = searchParams.get('date') || '';
  const requestedActive = searchParams.get('status') === 'active';
  useEffect(() => {
    if (!filterKey || initialized === filterKey) return;
    if (isValidVisitDateString(requestedDate) || requestedActive) {
      setDateFilter(isValidVisitDateString(requestedDate) ? requestedDate : '');
      setStatusFilter(requestedActive ? 'active' : '');
      setSearch('');
      setInitialized(filterKey);
      return;
    }
    try {
      const data = JSON.parse(sessionStorage.getItem(filterKey) || '{}');
      if (typeof data.search === 'string') setSearch(data.search);
      if (typeof data.statusFilter === 'string')
        setStatusFilter(data.statusFilter);
      if (typeof data.dateFilter === 'string') setDateFilter(data.dateFilter);
    } catch {}
    setInitialized(filterKey);
  }, [filterKey, initialized, requestedDate, requestedActive]);
  function changeDate(value: string) {
    setDateFilter(value);
    if (requestedDate || requestedActive)
      router.replace('/passes', { scroll: false });
  }
  const filtered = Boolean(search || dateFilter || statusFilter);
  useEffect(() => {
    if (!filterKey || filterKey !== initialized) return;
    try {
      sessionStorage.setItem(
        filterKey,
        JSON.stringify({ search, statusFilter, dateFilter }),
      );
    } catch {}
  }, [filterKey, initialized, search, statusFilter, dateFilter]);
  const [selected, setSelected] = useState<Pass | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [loadErrorCause, setLoadErrorCause] = useState<unknown>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);

  const labels = getUiLabels(config);

  const canViewPassesList = canViewPasses(user);
  const canCreate = canOrderPasses(user);
  const canViewAll = canViewAllPasses(user);
  const canReception = hasPermission(user, 'passes.reception');
  const showCreatorInfo = canViewAll || canReception;
  const canCancelPass = (pass: Pass) =>
    pass.isOwner && isAwaitingEntry(pass.status);

  const canSharePass = (pass: Pass) =>
    !['cancelled', 'rejected', 'expired'].includes(pass.status);

  useEffect(() => {
    if (user && !canViewPassesList && canCreate) {
      router.replace('/passes/new');
    }
  }, [user, canViewPassesList, canCreate, router]);

  const canPrintPass = (pass: Pass) =>
    isAwaitingEntry(pass.status) || pass.status === 'active';

  const requestId = useRef(0);
  const load = useCallback(
    (options?: { silent?: boolean; append?: boolean }) => {
      const current = ++requestId.current;
      const silent = options?.silent;
      const append = options?.append;
      if (!silent && !append) {
        setLoading(true);
        setLoadError('');
      }
      const visibleCount = visibleCountRef.current;
      const offset = append ? visibleCount : 0;
      const limit = append
        ? PAGE_SIZE
        : silent && visibleCount > PAGE_SIZE
          ? visibleCount
          : PAGE_SIZE;
      return api
        .getPasses({
          status: statusFilter || undefined,
          search: debouncedSearch || undefined,
          date: dateFilter || undefined,
          limit,
          offset,
        })
        .then((data) => {
          if (current !== requestId.current) return [];
          setLoadError('');
          setPasses((prev) =>
            append ? [...prev, ...data.passes] : data.passes,
          );
          setTotal(data.total);
          setHasMore(data.hasMore);
          return data.passes;
        })
        .catch((err) => {
          if (current === requestId.current && !silent && !append) {
            setLoadErrorCause(err);
            setLoadError(getErrorMessage(err, 'Ошибка загрузки'));
          }
          return [] as Pass[];
        })
        .finally(() => {
          if (current === requestId.current && !silent && !append)
            setLoading(false);
        });
    },
    [statusFilter, debouncedSearch, dateFilter],
  );

  useEffect(() => {
    visibleCountRef.current = passes.length;
  }, [passes.length]);

  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      await load({ append: true });
    } finally {
      setLoadingMore(false);
    }
  }, [load, loadingMore, hasMore]);

  const ready = canViewPassesList && initialized === filterKey;
  useEffect(() => {
    if (ready) load();
  }, [load, ready]);

  useAutoRefresh(() => load({ silent: true }), {
    enabled: ready && !loading && !loadingMore && !actionLoading,
  });

  const closeDetail = useCallback(() => {
    setSelected(null);
    if (searchParams.get('id')) {
      const params = new URLSearchParams(searchParams.toString());
      params.delete('id');
      router.replace(params.size ? `/passes?${params.toString()}` : '/passes');
    }
  }, [router, searchParams]);

  const openPass = (pass: Pass) => {
    listPosition.current = window.scrollY;
    setSelected(pass);
    const params = new URLSearchParams(searchParams.toString());
    params.set('id', pass.id);
    router.push(`/passes?${params.toString()}`);
  };

  useEffect(() => {
    if (loading) return;
    const idFromUrl = searchParams.get('id');
    setSelected((prev) => {
      if (!idFromUrl) return null;
      if (idFromUrl) {
        const fromUrl = passes.find((p) => p.id === idFromUrl);
        if (fromUrl) return fromUrl;
      }
      if (prev) {
        const updated = passes.find((p) => p.id === prev.id);
        if (updated) return updated;
      }
      return prev;
    });
  }, [passes, loading, searchParams]);

  const requestedPass = searchParams.get('id');
  useEffect(() => {
    if (requestedPass || selected || listPosition.current === null) return;
    const frame = requestAnimationFrame(() => {
      window.scrollTo(0, listPosition.current || 0);
      listPosition.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [requestedPass, selected]);
  const needsRequestedPass =
    !!requestedPass && !passes.some((pass) => pass.id === requestedPass);
  useEffect(() => {
    if (!requestedPass || !needsRequestedPass || loading || !canViewPassesList)
      return;
    let active = true;
    void api
      .getPass(requestedPass)
      .then(({ pass }) => {
        if (active) setSelected(pass);
      })
      .catch((error) => {
        if (active) toast(getErrorMessage(error), 'error');
      });
    return () => {
      active = false;
    };
  }, [requestedPass, needsRequestedPass, loading, canViewPassesList, toast]);

  const handleAction = async (
    id: string,
    action: 'reject' | 'checkin' | 'checkout' | 'cancel',
    reason?: string,
  ) => {
    setActionLoading(true);
    try {
      let updated: Pass;
      if (action === 'reject')
        ({ pass: updated } = await api.updateStatus(id, 'rejected', reason));
      else if (action === 'cancel')
        ({ pass: updated } = await api.updateStatus(id, 'cancelled'));
      else if (action === 'checkin')
        ({ pass: updated } = await api.checkIn(id));
      else ({ pass: updated } = await api.checkOut(id));
      setPasses((prev) => prev.map((p) => (p.id === id ? updated : p)));
      setSelected(updated);
      setRejectReason('');
      const toastMsg =
        action === 'reject'
          ? labels.toasts.rejected
          : action === 'checkin'
            ? labels.toasts.checkedIn
            : action === 'checkout'
              ? labels.toasts.checkedOut
              : labels.toasts.actionDone;
      toast(toastMsg, 'success');
    } catch (err) {
      toast(getErrorMessage(err, 'Не удалось выполнить действие'), 'error');
    } finally {
      setActionLoading(false);
    }
  };

  const renderDetailActions = (pass: Pass) => (
    <>
      {canReception && isAwaitingEntry(pass.status) && (
        <>
          <button
            className="btn btn-success w-full"
            disabled={actionLoading}
            onClick={() => handleAction(pass.id, 'checkin')}
          >
            {labels.buttons.checkInBuilding}
          </button>
          <input
            className="input"
            placeholder={labels.reception.rejectPlaceholder}
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
          />
          <button
            className="btn btn-danger w-full"
            disabled={actionLoading || !rejectReason.trim()}
            onClick={() => handleAction(pass.id, 'reject', rejectReason)}
          >
            {labels.buttons.reject}
          </button>
        </>
      )}
      {canReception &&
        pass.status === 'active' &&
        passRequiresCheckout(pass) && (
          <button
            className="btn btn-primary w-full"
            disabled={actionLoading}
            onClick={() => handleAction(pass.id, 'checkout')}
          >
            {labels.buttons.checkOut}
          </button>
        )}
      {canPrintPass(pass) && (
        <button
          type="button"
          className="btn btn-secondary w-full"
          onClick={() => window.print()}
        >
          <Printer className="w-4 h-4" />
          {labels.print.printButton}
        </button>
      )}
      {canSharePass(pass) && (
        <SharePassActions
          passIdOrNumber={pass.id}
          passNumber={pass.passNumber}
          enableEmailShare
        />
      )}
      {canCancelPass(pass) && (
        <button
          className="btn btn-danger w-full"
          disabled={actionLoading}
          onClick={() => handleAction(pass.id, 'cancel')}
        >
          {labels.buttons.cancelRequest}
        </button>
      )}
    </>
  );

  const groupArchived = !statusFilter;
  const freshPasses = groupArchived ? passes.filter(isFreshPass) : passes;
  const archivedPasses = groupArchived
    ? passes.filter((pass) => !isFreshPass(pass))
    : [];
  const shownPasses = groupArchived ? freshPasses : passes;

  // Нельзя return null до ProtectedLayout — иначе редирект/проверка прав не сработает
  return (
    <ProtectedLayout
      anyPermissions={['passes.view_own', 'passes.view_all', 'admin.panel']}
    >
      {selected ? (
        <div className="pass-detail-page mb-4">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={closeDetail}
          >
            <ArrowLeft className="w-4 h-4" />
            Назад к пропускам
          </button>
        </div>
      ) : (
        <div className="space-y-4 mb-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h1 className="page-title">{labels.pages.passesTitle}</h1>
              <ReviewLink kind="pass" />
              <p className="hidden sm:block text-sm text-[var(--muted)] mt-1">
                {canViewAll
                  ? labels.pages.passesSubtitleAll
                  : labels.pages.passesSubtitleOwn}
              </p>
            </div>
            {canCreate && (
              <Link href="/passes/new" className="btn btn-primary shrink-0">
                <Plus className="w-4 h-4" />
                <span className="sm:hidden">Заказать</span>
                <span className="hidden sm:inline">{labels.buttons.order}</span>
              </Link>
            )}
          </div>
          <div className="pass-tools grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-[minmax(16rem,1fr)_auto_auto_auto_auto] gap-2">
            <div className="relative min-w-0">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--muted)]" />
              <input
                className="input input--icon-left w-full"
                type="search"
                aria-label="Поиск пропусков"
                placeholder={labels.passes.searchPlaceholder}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <PassDateFilter value={dateFilter} onChange={changeDate} />
            <div className="select-wrap select-wrap--auto">
              <select
                className="input input--auto"
                aria-label="Статус пропуска"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  if (requestedActive)
                    router.replace('/passes', { scroll: false });
                }}
              >
                <option value="">{labels.passes.allStatuses}</option>
                {ALL_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {getStatusLabel(status, labels)}
                  </option>
                ))}
              </select>
            </div>
            <Link href="/passes/report" className="btn btn-secondary shrink-0">
              <Table2 className="w-4 h-4" />
              Отчёт
            </Link>
            <button
              type="button"
              className="btn btn-secondary shrink-0"
              onClick={() => setExportOpen(true)}
            >
              <Download className="w-4 h-4" />
              {labels.buttons.export}
            </button>
            {filtered && (
              <button
                type="button"
                className="btn btn-secondary col-span-full sm:justify-self-start"
                onClick={() => {
                  setSearch('');
                  setStatusFilter('');
                  changeDate('');
                }}
              >
                <RotateCcw size={16} aria-hidden /> Сбросить фильтры
              </button>
            )}
          </div>
        </div>
      )}

      <PassExportPanel
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        initialFilters={{
          status: statusFilter,
          date: dateFilter,
          search: debouncedSearch,
        }}
      />

      {!selected && loadError && (
        <PageError
          className="mb-4"
          message={loadError}
          error={loadErrorCause}
          onRetry={() => load()}
          retryLabel={labels.buttons.retry}
        />
      )}

      {!selected && (
        <div className="min-w-0">
          {loading ? (
            <ListSkeleton rows={5} />
          ) : passes.length === 0 ? (
            <div className="card">
              <EmptyState
                icon={Inbox}
                title={labels.passes.notFound}
                description={
                  filtered
                    ? 'Измените запрос или сбросьте фильтры'
                    : canCreate
                      ? 'Закажите первый пропуск для посетителя или курьера'
                      : undefined
                }
              />
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              <p className="text-xs text-[var(--muted)] mb-1 px-1">
                {passes.length < total
                  ? `Показано ${passes.length} из ${total}`
                  : formatPassCount(passes.length, labels)}
              </p>
              {shownPasses.length === 0 && archivedPasses.length > 0 && (
                <div className="rounded-lg border border-dashed border-[var(--border)] px-4 py-3 text-sm text-[var(--muted)] bg-[var(--surface)]">
                  Свежих пропусков нет
                </div>
              )}
              {shownPasses.map((pass) => (
                <PassListCard
                  key={pass.id}
                  pass={pass}
                  labels={labels}
                  showCreator={showCreatorInfo}
                  prominent
                  onClick={() => openPass(pass)}
                />
              ))}
              {archivedPasses.length > 0 && (
                <div className="mt-2">
                  <button
                    type="button"
                    className="w-full flex items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-left text-sm font-medium text-[var(--text)] hover:border-[var(--border-strong)] transition"
                    onClick={() => setArchivedOpen((value) => !value)}
                    aria-expanded={archivedOpen}
                  >
                    <span>
                      Завершённые, отменённые и остальные ·{' '}
                      {formatPassCount(archivedPasses.length, labels)}
                    </span>
                    <ChevronDown
                      className={`w-4 h-4 shrink-0 text-[var(--muted)] transition-transform ${
                        archivedOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  {archivedOpen && (
                    <div className="flex flex-col gap-1.5 mt-1.5">
                      {archivedPasses.map((pass) => (
                        <PassListCard
                          key={pass.id}
                          pass={pass}
                          labels={labels}
                          showCreator={showCreatorInfo}
                          prominent
                          onClick={() => openPass(pass)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}
              {hasMore && (
                <button
                  type="button"
                  className="btn btn-secondary w-full sm:w-auto self-center mt-2"
                  disabled={loadingMore}
                  onClick={loadMore}
                >
                  {loadingMore ? '...' : labels.buttons.loadMore}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {selected && (
        <div className="pass-detail-page space-y-3">
          {canPrintPass(selected) && (
            <div className="print-pass-host" aria-hidden="true">
              <PassPrintCard
                pass={selected}
                businessCenterName={
                  selected.businessCenterName || config?.businessCenterName
                }
                hidePrintButton
              />
            </div>
          )}
          {canCreate && (
            <Link
              className="btn btn-secondary"
              href={'/passes/new?repeat=' + selected.id}
            >
              Повторить визит
            </Link>
          )}
          <PassDetailPanel
            pass={selected}
            labels={labels}
            showCreator={showCreatorInfo}
            actions={renderDetailActions(selected)}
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

export default function PassesPage() {
  return (
    <Suspense
      fallback={
        <ProtectedLayout
          anyPermissions={['passes.view_own', 'passes.view_all', 'admin.panel']}
        >
          <div className="animate-pulse text-[var(--muted)] p-8">
            Загрузка...
          </div>
        </ProtectedLayout>
      }
    >
      <PassesPageContent />
    </Suspense>
  );
}
