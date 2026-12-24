'use client';
import { useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth';
import { useWorkQueue } from '@/hooks/useWorkQueue';
import { useToast } from './Toast';
import { hasPermission } from '@/lib/permissions';

const labels = {
  registrations: 'Заявки на регистрацию',
  support: 'Обращения без ответа более суток',
  bookings: 'Начало бронирования в течение 15 минут',
  sync: 'Ошибки синхронизации и недоступность API',
};
type Rule = keyof typeof labels;
function useRules() {
  const { user } = useAuth();
  const key = 'pass24.reminders.' + user?.id;
  const [muted, setMuted] = useState<Rule[]>();
  useEffect(() => {
    const read = () => {
      try {
        const data = JSON.parse(localStorage.getItem(key) || '[]');
        setMuted(Array.isArray(data) ? data : []);
      } catch {
        setMuted([]);
      }
    };
    read();
    window.addEventListener('reminder-rules', read);
    return () => window.removeEventListener('reminder-rules', read);
  }, [key]);
  function toggle(name: Rule) {
    const next = muted?.includes(name)
      ? muted.filter((n) => n !== name)
      : [...(muted || []), name];
    setMuted(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      window.dispatchEvent(new Event('reminder-rules'));
    } catch {
      /* Browser storage disabled */
    }
  }
  return { key, muted, toggle };
}
export function ReminderSettings() {
  const { user } = useAuth();
  const { muted, toggle } = useRules();
  const permissions = {
    registrations: 'admin.users',
    support: 'support.manage',
    bookings: 'bookings.manage',
    sync: 'admin.panel',
  };
  return (
    <details className="card p-3 text-sm">
      <summary className="cursor-pointer font-medium">Мои напоминания</summary>
      <p className="text-[var(--muted)] my-2">
        Уведомления появляются во время работы в админке. Настройки сохраняются
        на этом устройстве.
      </p>
      {(Object.keys(labels) as Rule[])
        .filter((rule) => hasPermission(user, permissions[rule]))
        .map((rule) => (
          <label key={rule} className="flex items-center gap-2 py-2">
            <input
              type="checkbox"
              checked={!muted?.includes(rule)}
              onChange={() => toggle(rule)}
            />
            {labels[rule]}
          </label>
        ))}
    </details>
  );
}
export function AdminReminders({ registrations }: { registrations: number }) {
  const { user } = useAuth();
  const { key, muted } = useRules(),
    { counts, stale } = useWorkQueue(),
    { toast } = useToast();
  useEffect(() => {
    if (!muted) return;
    function notify(rule: Rule, count: number | undefined) {
      if (!count || muted?.includes(rule) || document.hidden) return;
      try {
        const id = key + '.' + rule;
        const last = JSON.parse(sessionStorage.getItem(id) || 'null');
        if (
          last &&
          Date.now() - last.time < (rule === 'bookings' ? 900000 : 3600000) &&
          last.count >= count
        )
          return;
        sessionStorage.setItem(id, JSON.stringify({ time: Date.now(), count }));
      } catch {
        return;
      }
      toast(
        labels[rule] + (rule === 'sync' ? '' : ' · ' + count),
        rule === 'support' || rule === 'sync' ? 'warning' : 'info',
      );
    }
    if (!['/admin', '/admin/users'].includes(window.location.pathname))
      notify('registrations', registrations);
    notify('bookings', counts?.starting);
    notify('support', counts?.overdue);
    const error = () => notify('sync', 1);
    if (
      stale ||
      (user?.role === 'admin' &&
        counts?.mstyle?.enabled &&
        !counts.mstyle.initializing &&
        !counts.mstyle.ready)
    )
      error();
    window.addEventListener('admin-api-error', error);
    return () => window.removeEventListener('admin-api-error', error);
  }, [key, muted, counts, stale, registrations, toast, user?.role]);
  return null;
}
