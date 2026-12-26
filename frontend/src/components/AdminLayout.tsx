'use client';

/**
 * Shell админки: боковое меню фильтруется по permissions.
 * Бейдж на «Пользователи» — число заявок на регистрацию.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  LayoutDashboard,
  IdCard,
  CalendarDays,
  MessagesSquare,
  ClipboardCheck,
  Users,
  ScrollText,
  ArrowLeft,
  ChevronDown,
  Tags,
  Menu,
  Megaphone,
  DoorOpen,
  KeyRound,
  Settings,
  Database,
  Webhook,
  Terminal,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import { AdminReminders } from './AdminReminders';
import { AdminSearch } from './AdminSearch';
import { ProtectedLayout } from './ProtectedLayout';
import { useAuth } from '@/lib/auth';
import { getHomePath, hasPermission, canViewPasses } from '@/lib/permissions';
import { api } from '@/lib/api';
import { useWorkQueue } from '@/hooks/useWorkQueue';
import { useAutoRefresh } from '@/hooks/useAutoRefresh';

const guides: Record<string, string> = {
  '/admin/users':
    'Найдите компанию по названию или телефону. Для новой регистрации выберите помещение и нажмите «Подключить арендатора». Для смены офиса откройте карточку арендатора и выберите «Изменить помещения».',
  '/admin/offices':
    'Сначала выберите бизнес-центр. Добавьте помещение, укажите номер и этаж. Затем назначьте его арендатору в разделе «Арендаторы и сотрудники».',
  '/admin/permissions':
    'Выберите роль и проверьте, какие действия разрешены её пользователям. Перед сохранением проверьте, кому вы предоставляете доступ.',
  '/admin/booking-requests':
    'Откройте ожидающую бронь и проверьте помещение, дату и время. После согласования проверьте её статус.',
  '/admin/service-requests':
    'Начните с обращений без ответа. Откройте заявку, проверьте ответственного и историю переписки перед ответом.',
  '/admin/announcements':
    'Проверьте получателей и срок публикации перед отправкой объявления арендаторам.',
  '/admin/audit':
    'Выберите период и найдите действие по пользователю или объекту. Откройте запись, чтобы посмотреть подробности.',
};
const NAV = [
  {
    href: '/admin',
    section: 'Работа',
    label: 'Главная',
    icon: LayoutDashboard,
    exact: true,
  },
  {
    href: '/passes',
    section: 'Работа',
    label: 'Пропуска',
    icon: IdCard,
  },
  {
    href: '/admin/booking-requests',
    section: 'Работа',
    label: 'Бронирования',
    icon: CalendarDays,
    permission: 'bookings.manage',
  },
  {
    href: '/admin/service-requests',
    section: 'Работа',
    label: 'Заявки арендаторов',
    icon: MessagesSquare,
    permission: 'support.manage',
  },
  {
    href: '/admin/quality',
    section: 'Аналитика',
    label: 'Отзывы и оценки',
    icon: ClipboardCheck,
    permission: 'support.manage',
  },
  {
    href: '/admin/audit',
    section: 'Аналитика',
    label: 'История действий',
    icon: ScrollText,
  },
  {
    href: '/admin/announcements',
    section: 'Управление',
    label: 'Объявления БЦ',
    icon: Megaphone,
    permission: 'admin.settings',
  },
  {
    href: '/admin/users',
    section: 'Управление',
    label: 'Арендаторы и сотрудники',
    icon: Users,
    permission: 'admin.users',
  },
  {
    href: '/admin/companies',
    section: 'Управление',
    label: 'Сверка компаний',
    icon: Tags,
    permission: 'admin.users',
  },
  {
    href: '/admin/offices',
    section: 'Управление',
    label: 'Здание и помещения',
    icon: DoorOpen,
    permission: 'admin.offices',
  },
  {
    href: '/admin/office-services',
    section: 'Управление',
    label: 'Услуги и цены',
    icon: Tags,
    permission: 'admin.offices',
  },
  {
    href: '/admin/permissions',
    section: 'Управление',
    label: 'Правила доступа',
    icon: KeyRound,
    permission: 'admin.permissions',
  },
  {
    href: '/admin/settings',
    section: 'Система',
    label: 'Настройки',
    icon: Settings,
    permission: 'admin.settings',
    also: ['/admin/site'],
  },
  {
    href: '/admin/mysql',
    section: 'Система',
    label: 'MySQL',
    icon: Database,
    permission: 'admin.settings',
    also: ['/admin/mysql/links', '/admin/mysql/tickets'],
  },
  {
    href: '/admin/integration',
    section: 'Система',
    label: 'API Mstyle',
    icon: Webhook,
    permission: 'admin.settings',
  },
  {
    href: '/admin/api-console',
    section: 'Система',
    label: 'Прогон API',
    icon: Terminal,
    permission: 'admin.panel',
  },
];

export function AdminLayout({
  children,
  title,
  description,
  actions,
  compactHeader = false,
}: {
  children: React.ReactNode;
  title: string;
  description?: string;
  actions?: React.ReactNode;
  compactHeader?: boolean;
}) {
  const pathname = usePathname();
  const { user } = useAuth();
  const { counts } = useWorkQueue();
  const [registrationPending, setRegistrationPending] = useState(0);
  const [compactNav, setCompactNav] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menu = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [collapsed, setCollapsed] = useState<string[]>(() =>
    NAV.some(
      (item) =>
        item.section === 'Система' &&
        (pathname.startsWith(item.href) ||
          item.also?.some((path) => pathname.startsWith(path))),
    )
      ? []
      : ['Система'],
  );
  useEffect(() => {
    if (!menuOpen) return;
    function closeOutside(event: PointerEvent) {
      if (!menu.current?.contains(event.target as Node)) setMenuOpen(false);
    }
    function closeEscape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) {
        setMenuOpen(false);
        trigger.current?.focus();
      }
    }
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeEscape);
    };
  }, [menuOpen]);

  useEffect(() => {
    try {
      setCompactNav(
        localStorage.getItem('pass24-admin-nav-compact') === 'true',
      );
    } catch {
      // Expanded navigation remains the default.
    }
  }, []);

  const toggleCompactNav = () => {
    setCompactNav((current) => {
      const next = !current;
      try {
        localStorage.setItem('pass24-admin-nav-compact', String(next));
      } catch {
        // Keep the setting for the current page only.
      }
      return next;
    });
  };

  const loadPending = useCallback(() => {
    if (!hasPermission(user, 'admin.users')) return Promise.resolve();
    return api.admin
      .getRegistrationRequests()
      .then(({ requests, count }) => {
        setRegistrationPending(
          typeof count === 'number' ? count : requests.length,
        );
      })
      .catch(() => undefined);
  }, [user]);

  useEffect(() => {
    loadPending();
  }, [loadPending, pathname]);

  useAutoRefresh(() => loadPending(), {
    enabled: hasPermission(user, 'admin.users'),
  });

  const links = NAV.filter(
    (item) =>
      (item.href !== '/passes' || canViewPasses(user)) &&
      (!item.permission || hasPermission(user, item.permission)) &&
      (!['/admin/api-console', '/admin/integration', '/admin/mysql'].includes(
        item.href,
      ) ||
        user?.role === 'admin'),
  );

  const current = links.find((item) =>
    item.exact
      ? pathname === item.href
      : pathname.startsWith(item.href) ||
        item.also?.some((path) => pathname.startsWith(path)),
  );

  return (
    <ProtectedLayout
      permissions={[
        'admin.panel',
        ...(pathname.startsWith('/admin/booking-requests')
          ? ['bookings.manage']
          : pathname.startsWith('/admin/service-requests')
            ? ['support.manage']
            : []),
      ]}
      wide
    >
      <AdminReminders registrations={registrationPending} />
      <div
        className={`admin-shell flex flex-col lg:flex-row ${compactNav ? 'gap-4' : 'gap-6'} ${compactHeader ? 'admin-shell--inbox' : ''}`}
      >
        <aside
          ref={menu}
          className={`admin-rail ${compactNav ? 'lg:w-[4.25rem]' : 'lg:w-[15.5rem]'} w-full shrink-0 transition-[width] duration-200`}
          aria-label="Навигация администратора"
        >
          <div className="admin-menu card" data-compact={compactNav}>
            <div className="admin-menu-tools">
              <AdminSearch compact={compactNav} links={links} />
              <button
                type="button"
                className="admin-expand"
                onClick={toggleCompactNav}
                title={compactNav ? 'Развернуть меню' : 'Свернуть меню'}
                aria-label={compactNav ? 'Развернуть меню' : 'Свернуть меню'}
                aria-expanded={!compactNav}
              >
                {compactNav ? (
                  <PanelLeftOpen size={18} />
                ) : (
                  <PanelLeftClose size={18} />
                )}
              </button>
              <button
                ref={trigger}
                type="button"
                className="admin-mobile-trigger"
                aria-expanded={menuOpen}
                aria-controls="admin-sections"
                onClick={() => setMenuOpen(!menuOpen)}
              >
                <Menu size={18} /> Разделы
                <span>{current?.label}</span>
                <ChevronDown
                  size={16}
                  className={menuOpen ? 'rotate-180' : ''}
                />
              </button>
            </div>
            <div
              id="admin-sections"
              className={menuOpen ? '' : 'hidden lg:block'}
            >
              <nav aria-label="Разделы админки">
                {Array.from(new Set(links.map((item) => item.section))).map(
                  (section, index) => {
                    const closed = collapsed.includes(section);
                    const sectionLinks = links.filter(
                      (item) => item.section === section,
                    );
                    const badgeFor = (href: string) =>
                      href === '/admin/users'
                        ? registrationPending
                        : href === '/admin/booking-requests'
                          ? counts?.bookings || 0
                          : href === '/admin/service-requests'
                            ? counts?.support || 0
                            : 0;
                    const total = sectionLinks.reduce(
                      (n, item) => n + badgeFor(item.href),
                      0,
                    );
                    return (
                      <div key={section} className="admin-nav-group">
                        <button
                          className="admin-menu-section"
                          type="button"
                          aria-expanded={!closed}
                          aria-controls={'nav-group-' + index}
                          onClick={() =>
                            setCollapsed((prev) =>
                              closed
                                ? prev.filter((name) => name !== section)
                                : [...prev, section],
                            )
                          }
                        >
                          {section}
                          {closed && total > 0 && <span>{total}</span>}
                          <ChevronDown size={14} />
                        </button>
                        <div
                          id={'nav-group-' + index}
                          className={closed ? 'admin-group-closed' : ''}
                        >
                          {sectionLinks.map(({ href, label, icon: Icon }) => {
                            const badge = badgeFor(href);
                            return (
                              <Link
                                key={href}
                                href={href}
                                title={label}
                                onClick={() => setMenuOpen(false)}
                                aria-current={
                                  current?.href === href ? 'page' : undefined
                                }
                              >
                                <Icon size={17} />
                                <span
                                  className={compactNav ? 'lg:sr-only' : ''}
                                >
                                  {label}
                                </span>
                                {badge > 0 && (
                                  <span className="admin-badge">
                                    {badge > 99 ? '99+' : badge}
                                  </span>
                                )}
                              </Link>
                            );
                          })}
                        </div>
                      </div>
                    );
                  },
                )}
                <Link
                  href={getHomePath(user)}
                  title="К приложению"
                  className="admin-back"
                >
                  <ArrowLeft size={17} />
                  <span className={compactNav ? 'lg:sr-only' : ''}>
                    К приложению
                  </span>
                </Link>
              </nav>
            </div>
          </div>
        </aside>
        <div className="admin-content flex-1 min-w-0">
          <header
            className={`operations-heading ${compactHeader ? 'operations-heading--compact' : ''}`}
          >
            <div>
              <h1 className="page-title">{title}</h1>
              {!compactHeader && description && (
                <p className="operations-heading__description">{description}</p>
              )}
            </div>
            {actions && (
              <div className="operations-heading__actions">{actions}</div>
            )}
          </header>
          {guides[pathname] && !compactHeader && (
            <details className="admin-guide mb-4 text-sm">
              <summary className="cursor-pointer font-medium py-2">
                Как это работает?
              </summary>
              <p className="max-w-2xl pb-3">{guides[pathname]}</p>
            </details>
          )}
          {children}
        </div>
      </div>
    </ProtectedLayout>
  );
}
