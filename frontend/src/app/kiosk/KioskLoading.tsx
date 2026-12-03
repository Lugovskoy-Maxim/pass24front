import type { ReactNode } from 'react';
import { Skeleton } from '@/components/ui/Skeleton';

export function KioskLoading({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={className}>
      <span className="sr-only" role="status">
        {label}
      </span>
      {children}
    </div>
  );
}

export function KioskScheduleLoading() {
  return (
    <KioskLoading label="Загрузка расписания…" className="kiosk-schedule">
      {[0, 1].map((row) => (
        <div
          className="kiosk-schedule-row kiosk-skeleton-schedule-row"
          key={row}
        >
          <Skeleton className="kiosk-skeleton-line w-4/5" />
          <Skeleton className="kiosk-skeleton-line w-3/5" />
        </div>
      ))}
    </KioskLoading>
  );
}

export function KioskDashboardLoading() {
  return (
    <div className="kiosk-dashboard">
      <section className="kiosk-availability" aria-hidden="true">
        <div className="kiosk-state kiosk-skeleton-state w-3/4">
          <Skeleton className="kiosk-skeleton-line" />
        </div>
        <div className="kiosk-until kiosk-skeleton-state w-2/5">
          <Skeleton className="kiosk-skeleton-line" />
        </div>
        <div className="kiosk-dashboard-actions">
          <Skeleton className="kiosk-skeleton-action" />
        </div>
      </section>
      <section className="kiosk-dashboard-schedule kiosk-stack">
        <h2>Расписание</h2>
        <div className="kiosk-schedule-days">
          <Skeleton className="kiosk-skeleton-day" />
          <Skeleton className="kiosk-skeleton-day" />
        </div>
        <KioskScheduleLoading />
      </section>
    </div>
  );
}
