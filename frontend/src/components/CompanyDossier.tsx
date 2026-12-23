'use client';
import { useEffect, useState } from 'react';
import { AdminUser, getErrorMessage, request } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import Link from 'next/link';

type History = {
  deadlines: Record<string, string>;
  passes:
    | {
        _id: string;
        passNumber: string;
        visitDate: string;
        checkedInAt?: string;
        checkedOutAt?: string;
      }[]
    | null;
  tickets:
    | {
        id: number;
        subject: string;
        created_at: string;
        service_order?: { name: string };
      }[]
    | null;
  bookings:
    | { id: number; number: string; room?: { title: string }; date: string }[]
    | null;
  notes: { _id: string; author: string; createdAt: string; text: string }[];
};
export function CompanyDossier({
  company,
  onOwnerChanged,
}: {
  company: AdminUser;
  onOwnerChanged: () => void;
}) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [version, refresh] = useState(0),
    [history, setHistory] = useState<History>(),
    [note, setNote] = useState(''),
    [error, setError] = useState(''),
    [newOwnerId, setNewOwnerId] = useState(''),
    [confirmTransfer, setConfirmTransfer] = useState(false);
  const candidates = (company.employees ?? []).filter(
    (employee) =>
      employee.isActive &&
      !employee.invitePending &&
      !employee.isBlocked &&
      !['invited', 'blocked', 'disabled', 'deleted'].includes(
        employee.identityStatus ?? '',
      ),
  );
  const candidate = candidates.find((employee) => employee.id === newOwnerId);
  const path = '/admin/companies/' + company.id;
  const enabled =
    user?.role === 'admin' &&
    company.role === 'tenant' &&
    !company.parentTenantId;
  useEffect(() => {
    if (!enabled || !open) return;
    let alive = true;
    setError('');
    request<History>(path)
      .then((data) => {
        if (alive) setHistory(data);
      })
      .catch((e) => {
        if (alive) setError(getErrorMessage(e));
      });
    return () => {
      alive = false;
    };
  }, [path, version, enabled, open]);
  async function add() {
    setBusy(true);
    try {
      await request(path + '/notes', {
        method: 'POST',
        body: JSON.stringify({ text: note }),
      });
      setNote('');
      refresh((n) => n + 1);
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function deadline(employee: string, form: HTMLFormElement) {
    setBusy(true);
    try {
      await request(path + '/access/' + employee, {
        method: 'POST',
        body: JSON.stringify({ date: new FormData(form).get('date') }),
      });
      refresh((v) => v + 1);
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function transferOwner() {
    if (!candidate || !confirmTransfer) return;
    setBusy(true);
    setError('');
    try {
      await request(path + '/owner', {
        method: 'POST',
        body: JSON.stringify({ employeeId: candidate.id }),
      });
      onOwnerChanged();
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  if (!enabled) return null;
  return (
    <details
      className="card p-4"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer font-semibold">
        Карточка компании · {company.company || company.fullName}
      </summary>
      <p className="my-3 break-words">
        {[company.fullName, company.phone, company.email]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <form
        className="my-4 space-y-3 rounded-lg border border-[var(--border)] p-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (confirmTransfer) void transferOwner();
          else setConfirmTransfer(true);
        }}
      >
        <h3 className="font-semibold">Смена владельца</h3>
        {candidates.length ? (
          <>
            <label className="text-sm">
              Новый владелец
              <select
                className="input"
                required
                disabled={busy}
                value={newOwnerId}
                onChange={(event) => {
                  setNewOwnerId(event.target.value);
                  setConfirmTransfer(false);
                }}
              >
                <option value="">Выберите сотрудника</option>
                {candidates.map((employee) => (
                  <option key={employee.id} value={employee.id}>
                    {[employee.fullName, employee.email || employee.phone]
                      .filter(Boolean)
                      .join(' · ')}
                  </option>
                ))}
              </select>
            </label>
            {confirmTransfer && candidate && (
              <p className="text-sm" role="status">
                {candidate.fullName} получит права владельца. {company.fullName}{' '}
                останется сотрудником компании.
              </p>
            )}
            <div className="flex flex-wrap gap-3">
              <button
                type="submit"
                className={
                  confirmTransfer ? 'btn btn-primary' : 'btn btn-secondary'
                }
                disabled={!candidate || busy}
              >
                {busy
                  ? 'Сохранение…'
                  : confirmTransfer
                    ? 'Подтвердить передачу'
                    : 'Передать права владельца'}
              </button>
              {confirmTransfer && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => setConfirmTransfer(false)}
                >
                  Отмена
                </button>
              )}
            </div>
          </>
        ) : (
          <p className="text-sm text-[var(--muted)]">
            Нет действующих сотрудников для передачи прав.
          </p>
        )}
      </form>
      <div className="grid md:grid-cols-2 gap-4 text-sm">
        <section>
          <h3 className="font-semibold">Офисы</h3>
          {company.offices?.map((o) => (
            <p key={o.id}>
              {o.businessCenterName} · {o.number}
            </p>
          ))}
        </section>
        <section>
          <h3 className="font-semibold">
            Сотрудники · {company.employeesCount || 0}
          </h3>
          {!!company.employees?.length && (
            <p className="text-xs text-[var(--muted)]">
              За 7 дней до указанной даты в обзоре появится напоминание. Доступ
              автоматически не отключается.
            </p>
          )}
          {company.employees?.map((e) => (
            <details key={e.id} className="mt-2">
              <summary className="break-words cursor-pointer">
                {e.fullName} · {e.phone || e.email} {history?.deadlines?.[e.id]}
              </summary>
              {history && (
                <form
                  key={history.deadlines?.[e.id] || 'empty'}
                  className="flex flex-wrap gap-2 items-end"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void deadline(e.id, event.currentTarget);
                  }}
                >
                  <label>
                    Проверить доступ до
                    <input
                      className="input"
                      type="date"
                      name="date"
                      defaultValue={history.deadlines?.[e.id] || ''}
                    />
                  </label>
                  <button className="btn btn-secondary" disabled={busy}>
                    Сохранить
                  </button>
                </form>
              )}
            </details>
          ))}
        </section>
        {history?.passes && (
          <section>
            <h3 className="font-semibold">Последние пропуска и визиты</h3>
            {history.passes.map((p) => (
              <Link
                className="block underline py-1"
                key={p._id}
                href={'/passes?id=' + p._id}
              >
                {p.visitDate} · {p.passNumber}{' '}
                {p.checkedOutAt ? '· вышел' : p.checkedInAt ? '· вошёл' : ''}
              </Link>
            ))}
          </section>
        )}
        {history?.tickets && (
          <section>
            <h3 className="font-semibold">Обращения и услуги</h3>
            {history.tickets.map((t) => (
              <Link
                className="block underline py-1"
                key={t.id}
                href={'/admin/service-requests?id=' + t.id}
              >
                {t.created_at.slice(0, 10)} ·{' '}
                {t.service_order?.name || t.subject}
              </Link>
            ))}
          </section>
        )}
        {history?.bookings && (
          <section>
            <h3 className="font-semibold">Бронирования</h3>
            {history.bookings.map((b) => (
              <Link
                className="block underline py-1"
                key={b.id}
                href={'/admin/booking-requests?id=' + b.id}
              >
                {b.date} · {b.number} · {b.room?.title}
              </Link>
            ))}
          </section>
        )}
        <section className="space-y-2">
          <h3 className="font-semibold">Заметки администраторов</h3>
          <textarea
            className="input"
            aria-label="Новая заметка"
            value={note}
            disabled={busy}
            maxLength={1500}
            onChange={(e) => setNote(e.target.value)}
          />
          <button
            className="btn btn-secondary"
            type="button"
            disabled={busy || !note.trim()}
            onClick={add}
          >
            Добавить заметку
          </button>
          {history?.notes.map((n) => (
            <div key={n._id}>
              <small>
                {n.author} · {new Date(n.createdAt).toLocaleString('ru-RU')}
              </small>
              <p className="whitespace-pre-wrap break-words">{n.text}</p>
            </div>
          ))}
        </section>
      </div>
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
