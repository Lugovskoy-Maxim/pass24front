'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { ProtectedLayout } from '@/components/ProtectedLayout';
import { useConfig } from '@/hooks/useConfig';
import { useAuth } from '@/lib/auth';
import { api, getErrorMessage, request } from '@/lib/api';
import { operationDate } from '@/lib/operations';
import {
  canUseTenantServiceRequests,
  canViewPasses,
  hasAllPermissions,
} from '@/lib/permissions';
import { getStatusLabel, getUiLabels } from '@/lib/ui-labels';

const pageSize = 25;
type Kind = 'pass' | 'service';
type Row = {
  id: string;
  kind: Kind;
  title: string;
  status: string;
  date: string;
  rating?: number | null;
  href: string;
};
type ServiceRow = {
  id: string;
  title: string;
  status: string;
  created_at: string;
  rating: number | null;
  raw?: { status_label?: string };
};
type Source = { rows: Row[]; total: number };
const empty: Source = { rows: [], total: 0 };

function timestamp(date: string) {
  return (
    Date.parse(date.includes(' ') ? date.replace(' ', 'T') + '+03:00' : date) ||
    0
  );
}

export default function ActivityPage() {
  const { user } = useAuth();
  const config = useConfig();
  const admin = hasAllPermissions(user, 'admin.panel', 'support.manage');
  const showPasses = canViewPasses(user);
  const showService = admin || canUseTenantServiceRequests(user, config);
  return (
    <ProtectedLayout>
      {(showPasses || showService) && (
        <ActivityList
          key={`${user?.id}:${showPasses}:${showService}`}
          showPasses={showPasses}
          showService={showService}
          admin={admin}
        />
      )}
      {!showPasses && !showService && (
        <p>
          Нет доступных обращений. <Link href="/">На главную</Link>
        </p>
      )}
    </ProtectedLayout>
  );
}

function ActivityList({
  showPasses,
  showService,
  admin,
}: {
  showPasses: boolean;
  showService: boolean;
  admin: boolean;
}) {
  const config = useConfig();
  const labels = getUiLabels(config);
  const [passes, setPasses] = useState<Source>(empty);
  const [tickets, setTickets] = useState<Source>(empty);
  const [filter, setFilter] = useState<Kind | 'all'>('all');
  const [page, setPage] = useState(1);
  const [loaded, setLoaded] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  const loading = page !== loaded && !error;

  useEffect(() => {
    if (loaded === page) return;
    let active = true;
    const loadPasses =
      showPasses && (page === 1 || passes.rows.length < passes.total);
    const loadTickets =
      showService && (page === 1 || tickets.rows.length < tickets.total);
    void Promise.all([
      loadPasses
        ? api.getPasses({ limit: pageSize, offset: (page - 1) * pageSize })
        : null,
      loadTickets
        ? request<{ items: ServiceRow[]; total: number }>(
            `/service-requests?overview=1&page=${page}`,
          )
        : null,
    ])
      .then(([passList, serviceList]) => {
        if (!active) return;
        if (passList)
          setPasses((previous) => ({
            total: passList.total,
            rows: [
              ...previous.rows,
              ...passList.passes.map(
                (item): Row => ({
                  id: item.id,
                  kind: 'pass',
                  title: [item.passNumber, item.visitorName]
                    .filter(Boolean)
                    .join(' · '),
                  status: item.status,
                  date: item.createdAt,
                  href: `/passes?id=${encodeURIComponent(item.id)}`,
                }),
              ),
            ],
          }));
        if (serviceList)
          setTickets((previous) => ({
            total: serviceList.total,
            rows: [
              ...previous.rows,
              ...serviceList.items.map(
                (item): Row => ({
                  id: item.id,
                  kind: 'service',
                  title: item.title,
                  status: item.raw?.status_label || item.status,
                  date: item.created_at,
                  rating: item.rating,
                  href: `${admin ? '/admin/service-requests' : '/requests'}?id=${encodeURIComponent(item.id)}`,
                }),
              ),
            ],
          }));
        setLoaded(page);
      })
      .catch((cause) => {
        if (active) setError(getErrorMessage(cause));
      });
    return () => {
      active = false;
    };
  }, [
    admin,
    attempt,
    loaded,
    page,
    passes.rows.length,
    passes.total,
    showPasses,
    showService,
    tickets.rows.length,
    tickets.total,
  ]);

  const sources = [
    ...(filter !== 'service' ? passes.rows : []),
    ...(filter !== 'pass' ? tickets.rows : []),
  ];
  const rows = [
    ...new Map(sources.map((row) => [`${row.kind}:${row.id}`, row])).values(),
  ]
    .sort((a, b) => timestamp(b.date) - timestamp(a.date))
    .slice(0, loaded * pageSize);
  const total =
    (filter !== 'service' ? passes.total : 0) +
    (filter !== 'pass' ? tickets.total : 0);
  const options = [
    { key: 'all', title: 'Все', count: passes.total + tickets.total },
    ...(showPasses
      ? [{ key: 'pass', title: 'Пропуска', count: passes.total }]
      : []),
    ...(showService
      ? [{ key: 'service', title: 'Сервисные заявки', count: tickets.total }]
      : []),
  ] as const;

  return (
    <section className="space-y-4">
      <Link href="/" className="btn btn-secondary">
        <ArrowLeft size={16} aria-hidden="true" /> На главную
      </Link>
      <h1 className="page-title">Все обращения</h1>
      <div
        role="group"
        aria-label="Тип обращения"
        className="flex flex-wrap gap-2"
      >
        {options.map(({ key, title, count }) => (
          <button
            key={key}
            type="button"
            aria-pressed={key === filter}
            className={`btn ${key === filter ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setFilter(key as Kind | 'all')}
          >
            {title} · {loaded ? count : '…'}
          </button>
        ))}
      </div>
      <div className="card divide-y divide-[var(--border)]" aria-busy={loading}>
        {rows.map((row) => (
          <article
            key={`${row.kind}:${row.id}`}
            className="grid gap-3 p-4 sm:grid-cols-[minmax(0,1fr)_10rem_8rem]"
          >
            <div className="min-w-0">
              <p className="text-sm text-[var(--muted)]">
                {row.kind === 'pass' ? 'Пропуск' : 'Сервисная заявка'}
              </p>
              <Link
                href={row.href}
                className="block break-words font-semibold hover:underline"
              >
                {row.title}
              </Link>
              <p className="text-sm text-[var(--muted)]">
                {operationDate(row.date)}
              </p>
            </div>
            <div>
              <p className="text-xs text-[var(--muted)]">Статус</p>
              {row.kind === 'pass'
                ? getStatusLabel(
                    row.status as Parameters<typeof getStatusLabel>[0],
                    labels,
                  )
                : row.status}
            </div>
            <div>
              <p className="text-xs text-[var(--muted)]">Оценка</p>
              {row.kind === 'pass'
                ? '—'
                : row.rating == null
                  ? 'Пока нет'
                  : `${row.rating} из 5`}
            </div>
          </article>
        ))}
        {!!loaded && !rows.length && <p className="p-4">Обращений пока нет.</p>}
      </div>
      {loading && <p role="status">Загружаем обращения…</p>}
      {error && (
        <div role="alert" className="space-y-2">
          <p>{error}</p>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setError('');
              setAttempt((value) => value + 1);
            }}
          >
            Повторить
          </button>
        </div>
      )}
      {!loading && !error && rows.length < total && (
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => setPage((value) => value + 1)}
        >
          Показать ещё
        </button>
      )}
    </section>
  );
}
