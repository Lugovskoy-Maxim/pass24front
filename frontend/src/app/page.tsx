'use client';

import Link from 'next/link';
import {
  ArrowRight,
  CalendarDays,
  ChevronRight,
  ClipboardList,
  IdCard,
  ListChecks,
  MessageSquareText,
  MessageSquarePlus,
  Settings2,
  UserRound,
  type LucideIcon,
} from 'lucide-react';
import { ProtectedLayout } from '@/components/ProtectedLayout';
import { TenantHome } from './TenantHome';
import { ResidentUpdates } from '@/components/ResidentUpdates';
import { VisitOverview } from '@/components/VisitOverview';
import { useConfig } from '@/hooks/useConfig';
import { useAuth } from '@/lib/auth';
import { useWorkQueue } from '@/hooks/useWorkQueue';
import { WorkQueueBadge } from '@/components/WorkQueueIndicator';
import {
  canCreateTenantServiceRequests,
  canManageBookings,
  canOrderPasses,
  canUseReception,
  canUseTenantServiceRequests,
  canViewPasses,
  getUserRoleLabel,
  hasAnyPermission,
  hasPermission,
  isAdminPanelUser,
  isTenantCompanyUser,
} from '@/lib/permissions';
import styles from './home.module.css';

type Action = {
  href: string;
  title: string;
  description: string;
  icon: LucideIcon;
  count?: number;
};

export default function Home() {
  const { user } = useAuth();
  const config = useConfig();
  const { counts, stale } = useWorkQueue();
  const active = user?.is_active !== false;
  if (isTenantCompanyUser(user)) return <TenantHome />;
  const admin = isAdminPanelUser(user);
  const reception = canUseReception(user);
  const journal =
    reception &&
    hasAnyPermission(
      user,
      'passes.reception',
      'passes.view_all',
      'admin.panel',
    );
  const office = user?.offices?.length === 1 ? user.offices[0] : null;
  const actions: Action[] = [];

  if (active) {
    if (reception)
      actions.push({
        href: '/control',
        title: journal ? 'Журнал визитов' : 'Проверить пропуск',
        description: 'Поиск по имени, номеру или QR-коду',
        icon: ClipboardList,
      });
    if (admin && hasPermission(user, 'support.manage'))
      actions.push({
        href: '/admin/service-requests?needs_action=1',
        title: 'Сервисные заявки',
        description: 'Требуют внимания',
        icon: MessageSquareText,
        count: counts?.support,
      });
    if (canManageBookings(user))
      actions.push({
        href: '/admin/booking-requests?tab=pending',
        title: 'Бронирования',
        description: 'На согласовании',
        icon: CalendarDays,
        count: counts?.bookings,
      });
    if (canOrderPasses(user))
      actions.push({
        href: '/passes/new',
        title: 'Заказать пропуск',
        description: 'Для гостя, курьера или подрядчика',
        icon: IdCard,
      });
    if (canCreateTenantServiceRequests(user, config))
      actions.push({
        href: '/requests?new=1',
        title: 'Создать обращение',
        description: 'Связаться с сервисной службой',
        icon: MessageSquarePlus,
      });
    if (canViewPasses(user))
      actions.push({
        href: '/passes',
        title: 'Все пропуска',
        description: canOrderPasses(user)
          ? 'Найти или повторить визит'
          : 'Поиск по дате и статусу',
        icon: ListChecks,
      });
    if (canUseTenantServiceRequests(user, config))
      actions.push({
        href: '/requests',
        title: 'Мои обращения',
        description: 'Статусы и переписка',
        icon: MessageSquareText,
      });
    if (admin)
      actions.push({
        href: '/admin',
        title: 'Управление',
        description: 'Панель администратора',
        icon: Settings2,
      });
  }
  if (actions.length <= 1)
    actions.push({
      href: '/profile',
      title: 'Мой профиль',
      description: 'Данные аккаунта',
      icon: UserRound,
    });

  return (
    <ProtectedLayout>
      <div className={styles.home}>
        <header className={styles.heading}>
          <h1>Рабочее место</h1>
          <p>
            {[
              getUserRoleLabel(user),
              office?.businessCenterName,
              office?.number && 'Офис ' + office.number,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </header>
        <nav className={styles.actions} aria-label="Быстрые действия">
          {actions.map(
            ({ href, title, description, icon: Icon, count }, index) => (
              <Link
                key={href}
                href={href}
                data-home-action={href}
                className={index === 0 ? styles.primary : styles.action}
              >
                {index === 0 && (
                  <div className={styles.facade} aria-hidden="true" />
                )}
                <span className={styles.icon}>
                  <Icon size={22} aria-hidden />
                </span>
                <span className={styles.content}>
                  <span className={styles.label}>{title}</span>
                  <span className={styles.detail}>{description}</span>
                </span>
                {count !== undefined && !stale && (
                  <WorkQueueBadge count={count} />
                )}
                {index === 0 ? (
                  <ArrowRight aria-hidden />
                ) : (
                  <ChevronRight size={17} aria-hidden />
                )}
              </Link>
            ),
          )}
        </nav>
        {admin && stale && (
          <p className="mt-2 text-sm text-[var(--muted)]">
            Счётчики заявок временно недоступны
          </p>
        )}
        {active && user && (journal || canViewPasses(user)) && (
          <VisitOverview
            key={'visits-' + user.id}
            journal={journal}
            center={office?.businessCenterName}
          />
        )}
        {user && active && (
          <div className="mt-5">
            <ResidentUpdates />
          </div>
        )}
      </div>
    </ProtectedLayout>
  );
}
