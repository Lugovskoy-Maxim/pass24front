'use client';
import { useCallback, useEffect, useState } from 'react';
import { ReminderSettings } from './AdminReminders';
import Link from 'next/link';
import { useWorkQueue } from '@/hooks/useWorkQueue';
import { useAutoRefresh } from '@/hooks/useAutoRefresh';
import { useAuth } from '@/lib/auth';
import { api, Pass, request } from '@/lib/api';
import { Ticket, operations, SupportIntegration } from '@/lib/operations';
import { hasPermission, canOrderPasses } from '@/lib/permissions';

const minutes = (n: number) =>
  String(Math.floor(n / 60)).padStart(2, '0') +
  ':' +
  String(n % 60).padStart(2, '0');
export function AdminOverview() {
  const { user } = useAuth(),
    { counts, stale } = useWorkQueue();
  const [guests, setGuests] = useState<Pass[]>([]),
    [tickets, setTickets] = useState<Ticket[]>([]),
    [errors, setErrors] = useState<string[]>([]),
    [overdueCount, setOverdueCount] = useState(0),
    [crm, setCrm] = useState<SupportIntegration>(),
    [mysql, setMysql] = useState('');
  const [due, setDue] = useState<
    { ownerId: string; id: string; name: string; date: string }[]
  >([]);
  const companies =
    user?.role === 'admin' && hasPermission(user, 'admin.users');
  const bookings = counts?.upcoming || [];
  const settings = hasPermission(user, 'admin.settings');
  const rooms = hasPermission(user, 'bookings.manage'),
    support = hasPermission(user, 'support.manage');
  const load = useCallback(async () => {
    const failed: string[] = [];
    await Promise.all([
      companies &&
        request<typeof due>('/admin/companies/access/due')
          .then(setDue)
          .catch(() => failed.push('сроки доступа')),
      support &&
        operations
          .supportIntegration()
          .then((c) => {
            setCrm(c);
            if (c.enabled && c.error)
              window.dispatchEvent(new Event('admin-api-error'));
          })
          .catch(() => failed.push('CRM')),
      settings &&
        api.admin
          .getSiteSource()
          .then((data) => {
            if (data.enabled && data.lastSyncError)
              window.dispatchEvent(new Event('admin-api-error'));
            return setMysql(
              !data.enabled
                ? 'Отключено'
                : data.lastSyncError
                  ? 'Ошибка проверки'
                  : data.pendingChanges
                    ? 'Есть изменения'
                    : data.lastCheckedAt
                      ? 'Проверено ' +
                        new Date(data.lastCheckedAt).toLocaleString('ru-RU')
                      : 'Ожидает проверки',
            );
          })
          .catch(() => failed.push('MySQL')),
      api
        .getOverdueActive()
        .then((r) => setGuests(r.passes))
        .catch(() => failed.push('гости')),
      support &&
        operations
          .tickets({ needs_action: 'overdue', per_page: 3 })
          .then((r) => {
            setTickets(r.items);
            setOverdueCount(r.total);
          })
          .catch(() => failed.push('обращения')),
    ]);
    setErrors(failed);
    if (failed.length) window.dispatchEvent(new Event('admin-api-error'));
  }, [support, settings, companies]);
  useEffect(() => {
    void load();
  }, [load]);
  useAutoRefresh(load, { intervalMs: 60000 });
  const overdue = tickets;
  return (
    <section className="space-y-3 mb-6">
      {!!counts?.starting && (
        <p role="status" className="card p-3">
          В ближайшие 15 минут начнётся бронирование.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {canOrderPasses(user) && (
          <Link className="btn btn-primary" href="/passes/new">
            Новый пропуск
          </Link>
        )}
        {hasPermission(user, 'admin.users') && (
          <Link className="btn btn-secondary" href="/admin/users?new=1">
            Добавить арендатора
          </Link>
        )}
        {rooms && counts?.mode === 'pass' && (
          <Link
            className="btn btn-secondary"
            href="/admin/booking-requests?new=1"
          >
            Новая бронь
          </Link>
        )}
        {hasPermission(user, 'admin.settings') && (
          <Link className="btn btn-secondary" href="/admin/announcements">
            Объявления БЦ
          </Link>
        )}
      </div>
      {(mysql || crm || counts?.mstyle) && (
        <div className="flex flex-wrap gap-3 text-sm">
          {counts?.mstyle && (
            <Link href="/admin/integration" className="underline">
              API Mstyle ·{' '}
              {!counts.mstyle.enabled
                ? 'Отключён'
                : counts.mstyle.initializing
                  ? 'Запуск'
                  : counts.mstyle.ready
                    ? 'Готов'
                    : 'Не готов'}
            </Link>
          )}
          {mysql && (
            <Link className="underline" href="/admin/mysql">
              MySQL · {mysql}
            </Link>
          )}
          {crm && (
            <Link className="underline" href="/admin/service-requests">
              CRM ·{' '}
              {!crm.enabled
                ? 'Отключена'
                : crm.ready
                  ? 'Готова'
                  : 'Требует проверки'}
            </Link>
          )}
        </div>
      )}
      {(stale || !!errors.length) && (
        <button className="text-sm underline" onClick={load}>
          Не все данные обновлены {errors.join(', ')} · Повторить
        </button>
      )}
      <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
        {support && (
          <div className="card p-4 space-y-2">
            <Link
              className="font-semibold hover:underline"
              href="/admin/service-requests?needs_action=1"
            >
              Ждут ответа · {counts?.support ?? '—'}
            </Link>
            <Link
              className="block text-sm underline"
              href="/admin/service-requests?needs_action=overdue"
            >
              Более суток без ответа · {overdueCount}
            </Link>
            {overdue.slice(0, 3).map((t) => (
              <Link
                className="block text-sm underline truncate"
                key={t.id}
                href={'/admin/service-requests?id=' + t.id}
              >
                №{t.id} · {t.subject} · {t.crm?.assignee?.name || 'Не назначен'}
              </Link>
            ))}
          </div>
        )}
        {rooms && (
          <div className="card p-4 space-y-2">
            <Link
              className="font-semibold hover:underline"
              href="/admin/booking-requests?tab=pending"
            >
              Брони требуют действий · {counts?.bookings ?? '—'}
            </Link>
            <p className="text-sm text-[var(--muted)]">
              Активных броней · {counts?.occupied ?? '—'}. Сегодня, МСК ·{' '}
              {bookings.length
                ? 'ближайшие интервалы'
                : 'нет предстоящих броней'}
            </p>
            {bookings.slice(0, 3).map((b) => (
              <Link
                key={b.id + '-' + b.start}
                className="block text-sm truncate underline"
                href={'/admin/booking-requests?id=' + b.id}
              >
                {minutes(b.start)}–{minutes(b.end)} · {b.title}
              </Link>
            ))}
          </div>
        )}
        <div className="card p-4 space-y-2">
          <h2 className="font-semibold">
            Гости с превышением времени · {guests.length}
          </h2>
          {guests.slice(0, 4).map((g) => (
            <Link
              key={g.id}
              className="block text-sm truncate underline"
              href={'/passes?id=' + g.id}
            >
              {g.visitorName} · {g.office}
            </Link>
          ))}
          {!guests.length && (
            <p className="text-sm text-[var(--muted)]">
              Нет просроченных визитов
            </p>
          )}
        </div>
      </div>
      {!!due.length && (
        <details className="card p-3 text-sm">
          <summary className="cursor-pointer font-semibold">
            Проверить доступ сотрудников · {due.length}
          </summary>
          {due.map((row) => (
            <Link
              className="block underline p-2"
              key={row.id}
              href={'/admin/users?user=' + row.ownerId}
            >
              {row.date} · {row.name}
            </Link>
          ))}
        </details>
      )}
      <ReminderSettings />
    </section>
  );
}
