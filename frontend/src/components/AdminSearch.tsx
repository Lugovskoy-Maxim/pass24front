'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Search, X, ArrowUpRight } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { api } from '@/lib/api';
import { operations } from '@/lib/operations';
import { hasPermission, canViewAllPasses } from '@/lib/permissions';

type Match = { label: string; href: string; group: string };
export function AdminSearch({
  compact,
  links,
}: {
  compact: boolean;
  links: { href: string; label: string; section: string }[];
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { user } = useAuth();
  const [value, setValue] = useState(''),
    [results, setResults] = useState<Match[]>([]),
    [loading, setLoading] = useState(false),
    [partial, setPartial] = useState(false);
  const query = value.trim();
  const matches = links
    .filter((item) => item.label.toLowerCase().includes(query.toLowerCase()))
    .map((item) => ({ ...item, group: item.section }));
  const options = [...matches, ...results];
  function open() {
    ref.current?.showModal();
    ref.current?.querySelector('input')?.focus();
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.code === 'KeyK' &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault();
        open();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  useEffect(() => {
    setResults([]);
    setPartial(false);
    setLoading(query.length >= 2);
    if (query.length < 2) return;
    let alive = true;
    const timer = setTimeout(async () => {
      const jobs: Promise<Match[]>[] = [];
      const actions = [
        ['Добавить арендатора', '/admin/users?new=1', 'admin.users'],
        [
          'Подтвердить регистрацию',
          '/admin/users?highlight=registration',
          'admin.users',
        ],
        ['Назначить офис арендатору', '/admin/users', 'admin.users'],
        ['Добавить помещение', '/admin/offices', 'admin.offices'],
        [
          'Настроить правила доступа',
          '/admin/permissions',
          'admin.permissions',
        ],
        ['Опубликовать объявление', '/admin/announcements', 'admin.settings'],
        [
          'Согласовать бронирование',
          '/admin/booking-requests?tab=pending',
          'bookings.manage',
        ],
      ] as const;
      jobs.push(
        Promise.resolve(
          actions
            .filter(
              ([label, , permission]) =>
                hasPermission(user, permission) &&
                label.toLowerCase().includes(query.toLowerCase()),
            )
            .map(([label, href]) => ({ label, href, group: 'Действие' })),
        ),
      );
      const search = encodeURIComponent(query);
      if (hasPermission(user, 'admin.users'))
        for (const category of ['tenants', 'staff'] as const)
          jobs.push(
            api.admin.getUsers({ search: query, category }).then((r) =>
              r.users.slice(0, 5).map((u) => ({
                group: category === 'staff' ? 'Сотрудник' : 'Арендатор',
                label: [u.fullName, u.company].filter(Boolean).join(' · '),
                href:
                  '/admin/users?category=' +
                  category +
                  '&search=' +
                  search +
                  '&user=' +
                  u.id,
              })),
            ),
          );
      if (hasPermission(user, 'admin.offices'))
        jobs.push(
          api.admin.getOffices().then((r) =>
            r.offices
              .filter((o) =>
                [o.number, o.company, o.title, o.businessCenterName]
                  .join(' ')
                  .toLowerCase()
                  .includes(query.toLowerCase()),
              )
              .slice(0, 5)
              .map((o) => ({
                group: 'Офис',
                label: [o.number, o.businessCenterName, o.company]
                  .filter(Boolean)
                  .join(' · '),
                href: '/admin/offices?office=' + o.id,
              })),
          ),
        );
      if (canViewAllPasses(user))
        jobs.push(
          api.getPasses({ search: query, limit: 5 }).then((r) =>
            r.passes.map((p) => ({
              group: 'Пропуск',
              label: p.passNumber + ' · ' + p.visitorName,
              href: '/passes?id=' + p.id,
            })),
          ),
        );
      if (hasPermission(user, 'support.manage'))
        jobs.push(
          operations.tickets({ search: query, per_page: 5 }).then((r) =>
            r.items.map((t) => ({
              group: 'Обращение',
              label: '№' + t.id + ' · ' + t.subject,
              href: '/admin/service-requests?id=' + t.id,
            })),
          ),
        );
      if (hasPermission(user, 'bookings.manage'))
        jobs.push(
          operations.bookings({ search: query, per_page: 5 }).then((r) =>
            r.items.map((b) => ({
              group: 'Бронь',
              label: b.number + ' · ' + b.room.title,
              href: '/admin/booking-requests?id=' + b.id,
            })),
          ),
        );
      const settled = await Promise.allSettled(jobs);
      if (alive) {
        setResults(
          settled.flatMap((s) => (s.status === 'fulfilled' ? s.value : [])),
        );
        setPartial(settled.some((s) => s.status === 'rejected'));
        setLoading(false);
      }
    }, 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query, user]);
  return (
    <>
      <button
        className={
          'flex items-center justify-center gap-2 min-h-11 rounded-lg hover:bg-[var(--surface-muted)] px-2 ' +
          (compact ? '' : 'lg:w-full')
        }
        type="button"
        aria-label="Поиск по админке"
        title="Поиск (Ctrl+K)"
        onClick={open}
      >
        <Search size={18} />
        {!compact && (
          <span className="hidden lg:flex flex-1 justify-between text-sm">
            Поиск <kbd className="text-[var(--muted)]">Ctrl K</kbd>
          </span>
        )}
      </button>
      <dialog
        ref={ref}
        className="admin-search-dialog m-auto w-[min(94vw,640px)] rounded-xl bg-[var(--surface)] text-[var(--foreground)] p-4 backdrop:bg-black/50"
        aria-label="Поиск по админке"
        onClose={() => setValue('')}
        onKeyDown={(event) => {
          if (
            event.nativeEvent.isComposing ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey
          )
            return;
          const rows = Array.from(
            event.currentTarget.querySelectorAll<HTMLAnchorElement>('a'),
          );
          if (!rows.length) return;
          const index = rows.indexOf(event.target as HTMLAnchorElement);
          if (
            event.key === 'Enter' &&
            event.target instanceof HTMLInputElement
          ) {
            event.preventDefault();
            rows[0].click();
          }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (index === 0 && event.key === 'ArrowUp')
              event.currentTarget.querySelector('input')?.focus();
            else
              rows[
                event.key === 'ArrowDown'
                  ? (index + 1) % rows.length
                  : index < 0
                    ? rows.length - 1
                    : index - 1
              ].focus();
          }
        }}
      >
        <div className="flex items-center gap-2">
          <input
            type="search"
            className="input"
            placeholder="Раздел, действие, имя или номер"
            aria-label="Поиск"
            maxLength={100}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          <button
            className="btn btn-secondary"
            aria-label="Закрыть"
            onClick={() => ref.current?.close()}
          >
            <X size={18} />
          </button>
        </div>
        <div
          className="mt-3 max-h-[60dvh] overflow-auto text-sm"
          aria-live="polite"
        >
          {partial && <p>Некоторые разделы недоступны.</p>}
          {options.map((r) => (
            <Link
              key={r.group + r.href}
              href={r.href}
              onClick={() => ref.current?.close()}
              className="admin-search-row"
            >
              <span>{r.label}</span>
              <small>{r.group}</small>
              <ArrowUpRight size={15} />
            </Link>
          ))}
          {loading && <p role="status">Ищем…</p>}
          {!options.length && !loading && (
            <p>
              {query.length < 2
                ? 'Введите ещё один символ для поиска по данным'
                : 'Совпадений нет'}
            </p>
          )}
          {query.length >= 2 && (
            <a
              className="block p-3 underline"
              href={'/admin/audit?search=' + encodeURIComponent(query)}
              onClick={() => ref.current?.close()}
            >
              Поискать в журнале действий
            </a>
          )}
        </div>
      </dialog>
    </>
  );
}
