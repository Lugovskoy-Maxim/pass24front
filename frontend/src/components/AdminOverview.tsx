'use client';
import { useCallback, useEffect, useState } from 'react';
import { ReminderSettings } from './AdminReminders';
import Link from 'next/link';
import { useWorkQueue } from '@/hooks/useWorkQueue';
import { useAutoRefresh } from '@/hooks/useAutoRefresh';
import { useAuth } from '@/lib/auth';
import {
  CalendarPlus,
  Megaphone,
  IdCard,
  UserPlus,
  ChevronRight,
  ListChecks,
  Power,
} from 'lucide-react';
import { api, Pass, request, AdminDashboard } from '@/lib/api';
import { Ticket, operations, SupportIntegration } from '@/lib/operations';
import { hasPermission, canOrderPasses } from '@/lib/permissions';

const minutes = (n: number) =>
  String(Math.floor(n / 60)).padStart(2, '0') +
  ':' +
  String(n % 60).padStart(2, '0');
export function AdminShortcuts() {
  const { user } = useAuth();
  const { counts } = useWorkQueue();
  const rooms = hasPermission(user, 'bookings.manage');
  return (
    <div className="dashboard-actions">
      {canOrderPasses(user) && (
        <Link className="btn btn-primary" href="/passes/new">
          <IdCard size={17} />
          Новый пропуск
        </Link>
      )}
      {hasPermission(user, 'admin.users') && (
        <Link className="btn btn-secondary" href="/admin/users?new=1">
          <UserPlus size={17} />
          Добавить арендатора
        </Link>
      )}
      {rooms && counts?.mode === 'pass' && (
        <Link
          className="btn btn-secondary"
          href="/admin/booking-requests?new=1"
        >
          <CalendarPlus size={17} />
          Новая бронь
        </Link>
      )}
      {hasPermission(user, 'admin.settings') && (
        <Link className="btn btn-secondary" href="/admin/announcements">
          <Megaphone size={17} />
          Объявления БЦ
        </Link>
      )}
    </div>
  );
}
export function AdminOverview({
  stats,
  onAssign,
  onBlock,
  children,
}: {
  stats: AdminDashboard['stats'];
  onBlock: (tenant: { id: string; name: string }) => void;
  onAssign: (tenant: { id: string; name: string }) => void;
  children: React.ReactNode;
}) {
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
  const manageUsers = hasPermission(user, 'admin.users');
  const pending =
    manageUsers &&
    (stats.registrationPending ||
      stats.unassigned?.length ||
      stats.profilePending);
  const bookings = counts?.upcoming || [];
  const settings =
    user?.role === 'admin' && hasPermission(user, 'admin.settings');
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
        settings &&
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
    <>
      <div className="dashboard-columns">
        <section className="dashboard-tasks card">
          <div className="dashboard-heading">
            <h2>
              <ListChecks size={19} />
              Требуют внимания
            </h2>
          </div>
          {manageUsers && !!stats.registrationPending && (
            <Link
              className="task-link"
              href="/admin/users?category=tenants&highlight=registration"
            >
              Заявки на регистрацию <strong>{stats.registrationPending}</strong>
              <ChevronRight size={16} />
            </Link>
          )}
          {manageUsers && !!stats.profilePending && (
            <Link className="task-link" href="/admin/users?highlight=profile">
              Изменения профиля <strong>{stats.profilePending}</strong>
              <ChevronRight size={16} />
            </Link>
          )}
          {manageUsers && !!stats.unassigned?.length && (
            <details
              className="task-unassigned"
              open={stats.unassigned.length <= 5}
            >
              <summary className="task-link">
                Арендаторы без помещения
                <strong>{stats.unassigned.length}</strong>
                <ChevronRight size={16} />
              </summary>
              <p>Назначьте помещение, чтобы разрешить заказ пропусков.</p>
              {stats.unassigned.map((u) => (
                <div className="tenant-decision" key={u.id}>
                  <Link
                    href={'/admin/users?user=' + u.id}
                    title="Открыть карточку арендатора"
                  >
                    <span>{u.name}</span>
                    <ChevronRight size={15} />
                  </Link>
                  {hasPermission(user, 'admin.offices') && (
                    <button
                      type="button"
                      aria-label={'Назначить помещение · ' + u.name}
                      onClick={() => onAssign(u)}
                    >
                      Назначить
                    </button>
                  )}
                  <button
                    type="button"
                    className="tenant-block"
                    title="Отключить вход"
                    aria-label={'Отключить вход · ' + u.name}
                    onClick={() => onBlock(u)}
                  >
                    <Power size={16} />
                  </button>
                </div>
              ))}
            </details>
          )}
          {!!counts?.starting && (
            <p role="status" className="card p-3">
              В ближайшие 15 минут начнётся бронирование.
            </p>
          )}
          {(stale || !!errors.length) && (
            <button className="text-sm underline" onClick={load}>
              Не все данные обновлены {errors.join(', ')} · Повторить
            </button>
          )}
          <div className="task-items empty:hidden">
            {support && (!!counts?.support || !!overdueCount) && (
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
                    №{t.id} · {t.subject} ·{' '}
                    {t.crm?.assignee?.name || 'Не назначен'}
                  </Link>
                ))}
              </div>
            )}
            {rooms &&
              (!!counts?.bookings ||
                !!bookings.length ||
                !!counts?.occupied) && (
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
            {!!guests.length && (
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
              </div>
            )}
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
          {!pending &&
            counts &&
            !stale &&
            !errors.length &&
            !guests.length &&
            !due.length &&
            !counts.bookings &&
            !counts.support &&
            !overdueCount && (
              <p className="p-4 text-sm font-medium">
                Нет задач, требующих внимания
              </p>
            )}
        </section>
        {children}
      </div>
      <div className="dashboard-options">
        {' '}
        {settings && (mysql || crm || counts?.mstyle) && (
          <details className="card p-3">
            <summary className="cursor-pointer text-sm">
              Состояние интеграций
            </summary>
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
          </details>
        )}
        <ReminderSettings />
      </div>
    </>
  );
}
