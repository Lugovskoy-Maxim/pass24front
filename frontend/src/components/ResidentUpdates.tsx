'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Megaphone, Star } from 'lucide-react';
import { request } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useAutoRefresh } from '@/hooks/useAutoRefresh';

export const types = {
  repair: 'Ремонт',
  outage: 'Отключение',
  important: 'Важное сообщение',
};
export type Notice = {
  _id: string;
  title: string;
  text: string;
  kind: keyof typeof types;
  propertyName: string;
  startsAt: string;
  endsAt: string;
  withdrawnAt?: string;
};
export type Pending = {
  items: { id: string; title: string; detail?: string; date: string }[];
  more: boolean;
};
export function NoticeCard({ item }: { item: Notice }) {
  return (
    <article className="card p-4 min-w-0 space-y-2 break-words">
      <div className="flex items-center gap-2 text-sm">
        <Megaphone size={18} className="text-[var(--accent)] shrink-0" />
        {types[item.kind]} · {item.propertyName}
      </div>
      <h3 className="font-semibold">{item.title}</h3>
      <p className="whitespace-pre-wrap text-sm">{item.text}</p>
      <p className="text-xs text-[var(--muted)]">
        {[item.startsAt, item.endsAt]
          .map((d) =>
            new Date(d).toLocaleString('ru-RU', {
              dateStyle: 'short',
              timeStyle: 'short',
              timeZone: 'Europe/Moscow',
            }),
          )
          .join(' — ')}{' '}
        МСК
      </p>
    </article>
  );
}
export function ReviewLink({ kind }: { kind: 'pass' | 'service' }) {
  const { user } = useAuth();
  const [count, setCount] = useState('');
  const load = useCallback(async () => {
    if (
      user?.is_active === false ||
      !user?.permissions?.some((p) =>
        ['passes.view_own', 'requests.view_own', 'requests.create'].includes(p),
      )
    )
      return;
    try {
      const data = await request<Pending>('/portal/reviews?kind=' + kind);
      setCount(
        data.items.length
          ? String(data.items.length) + (data.more ? '+' : '')
          : '',
      );
    } catch {
      setCount('');
    }
  }, [kind, user]);
  useEffect(() => {
    void load();
  }, [load]);
  useAutoRefresh(load, { intervalMs: 120000 });
  if (!count) return null;
  return (
    <Link
      className="btn btn-secondary pending-review-link"
      href={'/reviews?kind=' + kind}
    >
      <Star size={16} className="pending-review-star" aria-hidden="true" />
      <span>{kind === 'pass' ? 'Оценить пропуска' : 'Оценить обращения'}</span>
      <span className="pending-review-count">{count}</span>
    </Link>
  );
}
export function ResidentUpdates() {
  const [items, setItems] = useState<Notice[]>([]);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      const rows = await request<Notice[]>('/portal/announcements');
      setItems(rows);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useAutoRefresh(load);
  return (
    <section className="grid gap-3 min-w-0" aria-label="Обновления">
      <div className="pending-review-links grid gap-2 empty:hidden sm:flex sm:flex-wrap">
        <ReviewLink kind="pass" />
        <ReviewLink kind="service" />
      </div>
      {failed && (
        <button type="button" className="text-sm underline" onClick={load}>
          Объявления недоступны. Повторить
        </button>
      )}
      {items.length > 0 && <h2 className="font-semibold">Объявления БЦ</h2>}
      {items.map((item) => (
        <NoticeCard key={item._id} item={item} />
      ))}
    </section>
  );
}
