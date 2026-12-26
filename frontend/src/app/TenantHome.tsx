'use client';
import { TenantStart } from '@/components/TenantStart';
import { ResidentUpdates } from '@/components/ResidentUpdates';

import Link from 'next/link';
import {
  ArrowRight,
  CalendarDays,
  Dumbbell,
  IdCard,
  MessageSquareText,
} from 'lucide-react';
import { ProtectedLayout } from '@/components/ProtectedLayout';
import { useConfig } from '@/hooks/useConfig';
import { useAuth } from '@/lib/auth';
import {
  canCreateTenantServiceRequests,
  canBookMeetingRoom,
  canOrderPasses,
  canUseTenantServiceRequests,
  isAwaitingAdminApproval,
  isTenantCompanyUser,
} from '@/lib/permissions';
import styles from './tenant-home.module.css';

export function TenantHome() {
  const { user } = useAuth();
  const config = useConfig();
  const awaitingApproval = isAwaitingAdminApproval(user);
  const hasOffice = Boolean(user?.offices?.length);
  const noOffice = 'Нет закреплённого офиса';
  const noAccess = 'Недоступно для вашей роли';

  const actions = [
    {
      href: '/passes/new',
      title: 'Заказать пропуск',
      description: 'Для гостей, доставки и подрядчиков',
      icon: IdCard,
      featured: true,
      unavailable: canOrderPasses(user)
        ? null
        : isTenantCompanyUser(user) && !hasOffice
          ? noOffice
          : noAccess,
    },
    {
      href: '/requests?new=1',
      title: 'Сервисное обращение',
      description: 'Связаться с сервисной службой',
      icon: MessageSquareText,
      unavailable: canCreateTenantServiceRequests(user, config)
        ? null
        : canUseTenantServiceRequests(user, config)
          ? hasOffice
            ? noAccess
            : noOffice
          : 'Раздел сейчас недоступен',
    },
    {
      href: '/gym',
      title: 'Спортзал',
      description: 'Информация о спортзале',
      icon: Dumbbell,
      comingSoon: true,
    },
    {
      href: '/meeting-rooms',
      title: 'Бронирование переговорной',
      description: 'Выбрать комнату и время',
      icon: CalendarDays,
      unavailable: canBookMeetingRoom(user)
        ? null
        : hasOffice
          ? noAccess
          : noOffice,
    },
  ];

  return (
    <ProtectedLayout>
      <div className={styles.home}>
        <h1 id="home-title" className="sr-only">
          Главная
        </h1>

        <nav className={styles.actions} aria-labelledby="home-title">
          {actions.map(
            ({
              href,
              title,
              description,
              icon: Icon,
              featured,
              comingSoon,
              unavailable,
            }) => {
              const reason = comingSoon
                ? 'Скоро'
                : awaitingApproval
                  ? 'Аккаунт ждёт подтверждения'
                  : unavailable;
              const label = (
                <>
                  <span className={styles.icon}>
                    <Icon size={22} aria-hidden="true" />
                  </span>
                  <span className={styles.content}>
                    <span className={styles.label}>{title}</span>
                    {comingSoon ? (
                      <span className={styles.status}>{reason}</span>
                    ) : (
                      <span className={styles.detail}>
                        {reason ?? description}
                      </span>
                    )}
                  </span>
                </>
              );

              return reason ? (
                <button
                  key={href}
                  data-home-action={href}
                  className={styles.action}
                  type="button"
                  disabled
                >
                  {label}
                </button>
              ) : (
                <Link
                  key={href}
                  data-home-action={href}
                  href={href}
                  className={styles.action}
                  data-featured={featured || undefined}
                >
                  {label}
                  <span className={styles.arrow} aria-hidden="true">
                    <ArrowRight size={17} />
                  </span>
                </Link>
              );
            },
          )}
        </nav>
        {user && isTenantCompanyUser(user) && (
          <TenantStart key={user.id} user={user} />
        )}
        {user && user.is_active !== false && (
          <div className="mt-4">
            <ResidentUpdates />
          </div>
        )}
      </div>
    </ProtectedLayout>
  );
}
