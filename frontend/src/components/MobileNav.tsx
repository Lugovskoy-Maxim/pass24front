'use client';

/**
 * Нижняя навигация (sm only, .mobile-nav).
 * Пункты зависят от permissions; max 5. HelpFaq/PWA учитывают высоту nav.
 */
import { useRef, useState } from 'react';
import {
  Home,
  Plus,
  Menu,
  Users,
  MessagesSquare,
  ClipboardList,
  CalendarDays,
  Bell,
  UserRound,
  IdCard,
} from 'lucide-react';
import { hasPermission, canOrderPasses } from '@/lib/permissions';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/lib/auth';
import { useConfig } from '@/hooks/useConfig';
import { getPrimaryNavigation, isNavigationActive } from '@/lib/navigation';

export function MobileNav() {
  const { user } = useAuth();
  const config = useConfig();
  const pathname = usePathname();

  const modal = useRef<HTMLDialogElement>(null);
  const [creating, setCreating] = useState(false);
  if (!user) return null;

  const base = getPrimaryNavigation(user, config);
  const admin = hasPermission(user, 'admin.panel');
  const home = { href: '/', label: 'Главная', icon: Home, accent: false };
  const action = {
    href: '#create',
    label: 'Создать',
    icon: Plus,
    accent: true,
  };
  const more = { href: '#more', label: 'Ещё', icon: Menu, accent: false };
  const available = [
    {
      href: '/admin/users',
      label: 'Арендаторы',
      icon: Users,
      show: hasPermission(user, 'admin.users'),
    },
    {
      href: '/admin/service-requests',
      label: 'Заявки',
      icon: MessagesSquare,
      show: hasPermission(user, 'support.manage'),
    },
    {
      href: '/admin/booking-requests',
      label: 'Бронирования',
      icon: CalendarDays,
      show: hasPermission(user, 'bookings.manage'),
    },
    {
      href: '/admin/announcements',
      label: 'Объявления',
      icon: Bell,
      show: hasPermission(user, 'admin.settings'),
    },
  ].filter((x) => x.show);
  const create = [
    {
      href: '/passes/new',
      label: 'Пропуск',
      icon: IdCard,
      show: canOrderPasses(user),
    },
    {
      href: '/admin/users?new=1',
      label: 'Арендатор',
      icon: UserRound,
      show: hasPermission(user, 'admin.users'),
    },
    {
      href: '/admin/booking-requests?new=1',
      label: 'Бронирование',
      icon: CalendarDays,
      show: hasPermission(user, 'bookings.manage'),
    },
    {
      href: '/admin/announcements',
      label: 'Объявление',
      icon: Bell,
      show: hasPermission(user, 'admin.settings'),
    },
  ].filter((x) => x.show);
  const items: {
    href: string;
    label: string;
    icon: typeof Home;
    accent?: boolean;
  }[] = admin
    ? [
        { ...home, href: '/admin' },
        ...available.filter((x) => x.href === '/admin/service-requests'),
        ...(create.length ? [action] : []),
        ...available.filter((x) => x.href === '/admin/users'),
        more,
      ]
    : user.role === 'security'
      ? [
          home,
          ...base.sort(
            (a, b) =>
              Number(b.href === '/control') - Number(a.href === '/control'),
          ),
        ]
      : [
          home,
          ...base
            .filter((x) => x.href !== '/profile')
            .map((x) => ({
              ...x,
              label:
                x.href === '/passes/new'
                  ? 'Создать'
                  : x.href === '/passes'
                    ? 'Пропуска'
                    : x.href === '/requests'
                      ? 'Заявки'
                      : x.label,
            })),
          ...base.filter((x) => x.href === '/profile'),
        ];
  if (items.length > 5) items.splice(4, items.length - 4, more);
  const extra = [
    { ...home, icon: ClipboardList, label: 'К приложению' },
    ...available,
    ...base.filter((x) => x.href !== '/admin'),
  ];

  return (
    <>
      <nav className="mobile-nav" aria-label="Основное меню">
        {items.map(({ href, label, icon: Icon, accent }) => {
          if (href.startsWith('#'))
            return (
              <button
                key={href}
                className={
                  'mobile-nav__item ' +
                  (accent ? 'mobile-nav__item--accent' : '')
                }
                onClick={() => {
                  setCreating(href === '#create');
                  modal.current?.showModal();
                }}
              >
                <Icon size={20} />
                <span>{label}</span>
              </button>
            );
          const active =
            href === '/admin'
              ? pathname === href
              : isNavigationActive(pathname, href);
          return (
            <Link
              key={href}
              href={href}
              aria-current={active ? 'page' : undefined}
              className={`mobile-nav__item ${active ? 'mobile-nav__item--active' : ''} ${accent ? 'mobile-nav__item--accent' : ''}`}
            >
              <Icon className="w-5 h-5" strokeWidth={active ? 2.25 : 2} />
              {href === '/admin/users' ? (
                <>
                  <span className="min-[420px]:hidden">Люди</span>
                  <span className="max-[419px]:hidden">{label}</span>
                </>
              ) : (
                <span>{label}</span>
              )}
            </Link>
          );
        })}
      </nav>
      <dialog
        aria-label={creating ? 'Создать' : 'Разделы'}
        className="mobile-tools"
        ref={modal}
        onClick={(e) => {
          if (e.target === modal.current) modal.current.close();
        }}
      >
        <section className="grid p-4 gap-1">
          <div className="flex items-center justify-between">
            <strong>{creating ? 'Создать' : 'Разделы'}</strong>
            <button
              className="btn btn-secondary"
              onClick={() => modal.current?.close()}
            >
              Закрыть
            </button>
          </div>
          {(creating ? create : extra).map(({ href, label, icon: Icon }) => (
            <Link
              className="flex gap-3 items-center py-3"
              key={href}
              href={href}
              onClick={() => modal.current?.close()}
            >
              <Icon size={19} />
              {label}
            </Link>
          ))}
        </section>
      </dialog>
    </>
  );
}
