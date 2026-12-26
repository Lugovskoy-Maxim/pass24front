'use client';
import { ReviewLink } from '@/components/ResidentUpdates';
import { PassDateFilter } from '@/components/PassDateFilter';
import {
  formatVisitDateLabel,
  formatVisitTimeWindow,
  isValidVisitDateString,
} from '@/lib/local-date';
import styles from '../control/control.module.css';
import view from './passes.module.css';

import { Suspense, useEffect, useState, useCallback, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  Car,
  X,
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
import { StatusBadge } from '@/components/StatusBadge';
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
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (
        e.key !== '/' ||
        e.defaultPrevented ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        document.querySelector('dialog[open]')
      )
        return;
      if (
        e.target instanceof HTMLElement &&
        (e.target.isContentEditable ||
          e.target.closest('input,textarea,select,[role="dialog"]'))
      )
        return;
      if (input.current) {
        e.preventDefault();
        input.current.focus();
        input.current.select();
      }
    };
    document.addEventListener('keydown', shortcut);
    return () => document.removeEventListener('keydown', shortcut);
  }, []);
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

  const requestedPass = searchParams.get('id');
  const closeDetail = useCallback(() => {
    setRejectReason('');
    setSelected(null);
    if (searchParams.get('id')) {
      const params = new URLSearchParams(searchParams.toString());
      params.delete('id');
      router.replace(params.size ? '/passes?' + params : '/passes', {
        scroll: false,
      });
    }
  }, [router, searchParams]);
  function openPass(pass: Pass) {
    if (pass.id === requestedPass) {
      closeDetail();
      return;
    }
    setRejectReason('');
    setSelected(pass);
    const params = new URLSearchParams(searchParams.toString());
    params.set('id', pass.id);
    router.push('/passes?' + params, { scroll: false });
  }
  const archivedRef = useRef<HTMLDetailsElement>(null);
  const listed = passes.find((p) => p.id === requestedPass);
  const listedId = listed?.id;
  const inArchive = listed && !isFreshPass(listed);
  useEffect(() => {
    setRejectReason('');
    if (!requestedPass) setSelected(null);
  }, [requestedPass]);
  useEffect(() => {
    if (!listedId || loading) return;
    if (archivedRef.current && inArchive) archivedRef.current.open = true;
    const frame = requestAnimationFrame(() =>
      document
        .getElementById('pass-row-' + listedId)
        ?.scrollIntoView({ block: 'nearest' }),
    );
    return () => cancelAnimationFrame(frame);
  }, [listedId, inArchive, loading]);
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

  const groupArchived = !statusFilter && !debouncedSearch;
  const freshPasses = groupArchived ? passes.filter(isFreshPass) : passes;
  const archivedPasses = groupArchived
    ? passes.filter((pass) => !isFreshPass(pass))
    : [];
  const shownPasses = groupArchived ? freshPasses : passes;

  function detail(pass: Pass, embedded = false) {
    return (
      <PassDetailPanel
        key={pass.id}
        pass={pass}
        embedded={embedded}
        labels={labels}
        showCreator={showCreatorInfo}
        actions={
          <div className={view.detailTools}>
            {canCreate && (
              <Link
                className="btn btn-secondary"
                href={'/passes/new?repeat=' + pass.id}
              >
                Повторить визит
              </Link>
            )}
            {renderDetailActions(pass)}
          </div>
        }
        onPassUpdated={(updated) => {
          setPasses((prev) =>
            prev.map((p) => (p.id === updated.id ? updated : p)),
          );
          setSelected(updated);
        }}
      />
    );
  }
  function row(pass: Pass) {
    const expanded = pass.id === requestedPass;
    return (
      <div key={pass.id} className={styles.item} data-selected={expanded}>
        <div className={styles.row}>
          <button
            type="button"
            className={styles.person + ' ' + view.person}
            aria-expanded={expanded}
            aria-controls={expanded ? 'detail-' + pass.id : undefined}
            id={'pass-row-' + pass.id}
            onClick={() => openPass(pass)}
          >
            <ChevronDown size={19} className={styles.disclosure} aria-hidden />
            <span className={styles.bio}>
              <strong>{pass.visitorName || '—'}</strong>
              <span className={styles.meta}>
                {pass.companyName || (showCreatorInfo && pass.creatorName)}
                {pass.vehiclePlate && (
                  <b>
                    <Car size={14} />
                    {pass.vehiclePlate}
                  </b>
                )}
              </span>
            </span>
            <span className={styles.when}>
              <strong>{formatVisitDateLabel(pass.visitDate)}</strong>
              <span className={styles.number}>
                {formatVisitTimeWindow(pass.visitTimeFrom, pass.visitTimeTo) ||
                  'Весь день'}
              </span>
            </span>
            <span className={styles.office}>
              <strong>
                {pass.office ? labels.card.office + ' ' + pass.office : '—'}
              </strong>
              <span>
                {[
                  pass.businessCenterName,
                  pass.floor
                    ? pass.floor + ' ' + labels.card.floorSuffix
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </span>
            <span className={view.state}>
              <StatusBadge status={pass.status} labels={labels} size="sm" />
              <span className={styles.number}>{pass.passNumber}</span>
            </span>
          </button>
        </div>
        {expanded && (
          <div id={'detail-' + pass.id} className={styles.detail}>
            {detail(pass, true)}
          </div>
        )}
      </div>
    );
  }
  const current = listed || (selected?.id === requestedPass ? selected : null);
  return (
    <ProtectedLayout
      wide
      anyPermissions={['passes.view_own', 'passes.view_all', 'admin.panel']}
    >
      <div className={styles.desk + ' ' + view.root}>
        <div className={styles.heading}>
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="page-title">{labels.pages.passesTitle}</h1>
            <ReviewLink kind="pass" />
          </div>
          <div className={styles.tools}>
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
            {canCreate && (
              <Link href="/passes/new" className="btn btn-primary shrink-0">
                <Plus className="w-4 h-4" />
                <span className="sm:hidden">Заказать</span>
                <span className="hidden sm:inline">{labels.buttons.order}</span>
              </Link>
            )}
          </div>
        </div>
        <div className={styles.toolbar + ' ' + view.toolbar}>
          <div className={styles.search}>
            <Search size={19} />
            <input
              ref={input}
              aria-label="Поиск пропусков"
              placeholder={labels.passes.searchPlaceholder}
              value={search}
              onChange={(e) => {
                closeDetail();
                setSearch(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setSearch('');
                  closeDetail();
                }
              }}
            />
            {search ? (
              <button
                aria-label="Очистить поиск"
                onClick={() => {
                  setSearch('');
                  closeDetail();
                  input.current?.focus();
                }}
              >
                <X size={17} />
              </button>
            ) : (
              <kbd>/</kbd>
            )}
          </div>
          <PassDateFilter
            value={dateFilter}
            onChange={(v) => {
              closeDetail();
              changeDate(v);
            }}
          />
        </div>
        <div
          className={styles.filters}
          role="group"
          aria-label="Статус пропуска"
        >
          {['', ...ALL_STATUSES].map((status) => (
            <button
              type="button"
              key={status}
              aria-pressed={status === statusFilter}
              onClick={() => {
                closeDetail();
                setStatusFilter(status);
                if (requestedActive)
                  router.replace('/passes', { scroll: false });
              }}
            >
              {status ? getStatusLabel(status as PassStatus, labels) : 'Все'}
              {statusFilter === status && <b>{total}</b>}
            </button>
          ))}
          {filtered && (
            <button
              type="button"
              onClick={() => {
                closeDetail();
                setSearch('');
                setStatusFilter('');
                changeDate('');
              }}
            >
              <RotateCcw size={15} />
              Сбросить фильтры
            </button>
          )}
        </div>
        <PassExportPanel
          open={exportOpen}
          onClose={() => setExportOpen(false)}
          initialFilters={{
            status: statusFilter,
            date: dateFilter,
            search: debouncedSearch,
          }}
        />
        {current && canPrintPass(current) && (
          <div className="print-pass-host" aria-hidden="true">
            <PassPrintCard
              pass={current}
              businessCenterName={
                current.businessCenterName || config?.businessCenterName
              }
              hidePrintButton
            />
          </div>
        )}
        {loadError && (
          <PageError
            message={loadError}
            error={loadErrorCause}
            onRetry={() => load()}
            retryLabel={labels.buttons.retry}
          />
        )}
        {loading ? (
          <ListSkeleton rows={5} />
        ) : current && !listed ? (
          <div className="space-y-3">
            <button className="btn btn-secondary" onClick={closeDetail}>
              <ArrowLeft size={16} />К списку пропусков
            </button>
            {detail(current)}
          </div>
        ) : !passes.length ? (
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
          <div className={styles.list}>
            {shownPasses.length > 0 && (
              <section>
                <h2 className={styles.caption}>
                  {statusFilter || search.trim()
                    ? 'Найденные пропуска'
                    : 'Текущие пропуска'}{' '}
                  <span>{formatPassCount(shownPasses.length, labels)}</span>
                </h2>
                <div className={styles.board}>{shownPasses.map(row)}</div>
              </section>
            )}
            {archivedPasses.length > 0 && (
              <details className={styles.completed} ref={archivedRef}>
                <summary className={styles.caption}>
                  Архив пропусков <span>{archivedPasses.length}</span>
                  <ChevronDown size={18} />
                </summary>
                <div className={styles.board}>{archivedPasses.map(row)}</div>
              </details>
            )}
            {hasMore && (
              <button
                type="button"
                className="btn btn-secondary justify-self-center"
                disabled={loadingMore}
                onClick={loadMore}
              >
                {loadingMore
                  ? 'Загрузка…'
                  : labels.buttons.loadMore +
                    ' · ' +
                    passes.length +
                    ' из ' +
                    total}
              </button>
            )}
          </div>
        )}
      </div>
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
