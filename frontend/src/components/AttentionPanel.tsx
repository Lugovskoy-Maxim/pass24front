'use client';

import { useState } from 'react';
import Link from 'next/link';
import { api, getErrorMessage } from '@/lib/api';
import { useToast } from '@/components/Toast';

type Props = {
  unassigned: { id: string; name: string }[];
  registrationPending: number;
  profilePending: number;
  canManage: boolean;
  onChanged: () => void;
};

export function AttentionPanel({
  unassigned,
  registrationPending,
  profilePending,
  canManage,
  onChanged,
}: Props) {
  const { toast } = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<string[]>([]);
  const rows = unassigned.filter((item) => !blocked.includes(item.id));
  const total = rows.length + registrationPending + profilePending;

  async function suspend(id: string, name: string) {
    if (
      busy ||
      !window.confirm(
        `Приостановить доступ арендатора «${name}»? Вход в аккаунт будет заблокирован. Доступ можно восстановить в карточке пользователя.`,
      )
    )
      return;
    setBusy(id);
    try {
      await api.admin.updateUser(id, { isBlocked: true });
      setBlocked((previous) => [...previous, id]);
      toast('Доступ арендатора приостановлен', 'success');
      onChanged();
    } catch (error) {
      toast(getErrorMessage(error, 'Не удалось приостановить доступ'), 'error');
    } finally {
      setBusy(null);
    }
  }

  return (
    <details className="card mb-4 px-3 py-2">
      <summary className="cursor-pointer font-semibold text-sm">
        Требует внимания · {total}
      </summary>
      <div className="mt-2 space-y-2 text-sm">
        {total === 0 && (
          <p className="text-[var(--muted)]">Нет задач для проверки.</p>
        )}
        {canManage && registrationPending > 0 && (
          <Link
            className="block underline"
            href="/admin/users?category=tenants&highlight=registration"
          >
            Заявки на регистрацию · {registrationPending} → Проверить
          </Link>
        )}
        {canManage && profilePending > 0 && (
          <Link
            className="block underline"
            href="/admin/users?highlight=profile"
          >
            Изменения профиля · {profilePending} → Проверить
          </Link>
        )}
        {canManage && rows.length > 0 && (
          <div>
            <p className="font-medium">Нет помещения · {rows.length}</p>
            <div className="max-h-80 overflow-y-auto">
              {rows.map((row) => (
                <div
                  key={row.id}
                  className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] py-2"
                >
                  <Link
                    className="min-w-0 underline"
                    href={'/admin/users?user=' + row.id}
                  >
                    {row.name}
                  </Link>
                  <div className="flex flex-wrap gap-2">
                    <Link
                      className="btn btn-secondary text-xs"
                      href={'/admin/users?user=' + row.id}
                    >
                      Назначить помещение
                    </Link>
                    <button
                      className="btn btn-secondary text-xs"
                      disabled={busy !== null}
                      onClick={() => void suspend(row.id, row.name)}
                    >
                      {busy === row.id ? 'Приостановка…' : 'Приостановить'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </details>
  );
}
