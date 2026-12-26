'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import NumberFlow from '@number-flow/react';
import {
  CalendarDays,
  ChevronRight,
  RotateCw,
  ArrowUpRight,
} from 'lucide-react';
import { api, type Pass } from '@/lib/api';
import { useAutoRefresh } from '@/hooks/useAutoRefresh';
import { useConfig } from '@/hooks/useConfig';
import {
  addDays,
  formatVisitTimeWindow,
  getMoscowDate,
} from '@/lib/local-date';
import { getUiLabels, getGuestOverdueKind } from '@/lib/ui-labels';
import { isAwaitingEntry } from '@/lib/pass-entry';
import { StatusBadge } from './StatusBadge';
import styles from '@/app/home.module.css';

type Overview = {
  date: string;
  total: number;
  passes: Pass[];
  stats?: Awaited<ReturnType<typeof api.getJournal>>['stats'];
};

export function VisitOverview({
  journal,
  center,
}: {
  journal: boolean;
  center?: string;
}) {
  const labels = getUiLabels(useConfig());
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<Overview>();
  const [failed, setFailed] = useState(false);
  const requestId = useRef(0);
  const date = addDays(getMoscowDate(), offset);

  const load = useCallback(async () => {
    const current = ++requestId.current;
    const target = addDays(getMoscowDate(), offset);
    try {
      let next: Overview;
      if (journal) {
        const { passes, stats } = await api.getJournal(target);
        next = {
          date: target,
          total: stats.total,
          passes: passes.slice(0, 4),
          stats,
        };
      } else {
        const { passes, total } = await api.getPasses({
          date: target,
          limit: 4,
        });
        next = { date: target, total, passes };
      }
      if (current === requestId.current) {
        setResult(next);
        setFailed(false);
      }
    } catch {
      if (current === requestId.current) setFailed(true);
    }
  }, [journal, offset]);

  useEffect(() => {
    setFailed(false);
    void load();
  }, [load]);
  useAutoRefresh(load, { intervalMs: 60000 });

  const view = result?.date === date ? result : null;
  const stats = view?.stats;
  const day = new Date(date + 'T12:00:00').toLocaleDateString('ru-RU', {
    day: 'numeric',
    month: 'long',
  });
  return (
    <section className={styles.overview} aria-labelledby="visits-title">
      <div className={styles.toolbar}>
        <h2 id="visits-title">
          {journal ? 'Визиты сегодня' : 'Визиты'} <span>· {day}</span>
        </h2>
        {!journal && (
          <div
            role="group"
            aria-label="День визита"
            className={styles.switcher}
          >
            {['Сегодня', 'Завтра'].map((title, i) => (
              <button
                type="button"
                key={title}
                aria-pressed={i === offset}
                onClick={() => setOffset(i)}
              >
                {title}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className={styles.sheet}>
        {failed ? (
          <button type="button" className={styles.message} onClick={load}>
            <RotateCw size={17} /> Не удалось загрузить визиты. Повторить
          </button>
        ) : !view ? (
          <p role="status" className={styles.message}>
            Загружаем визиты…
          </p>
        ) : (
          <>
            {stats && (
              <dl className={styles.totals}>
                {(
                  [
                    ['approved', labels.reception.statApproved],
                    ['active', labels.reception.statActive],
                    ['completed', labels.reception.statCompleted],
                  ] as const
                ).map(([key, title]) => (
                  <div key={key}>
                    <dt>{title}</dt>
                    <dd>
                      <NumberFlow locales="ru-RU" value={stats[key]} />
                    </dd>
                  </div>
                ))}
              </dl>
            )}
            {!view.total && (
              <p className={styles.message}>
                <CalendarDays size={20} />
                {offset ? 'На завтра визитов нет' : 'На сегодня визитов нет'}
              </p>
            )}
            {view.total > 0 && (
              <div className={styles.listHeading}>Последние пропуска</div>
            )}
            {view.passes.map((pass) => (
              <Link
                key={pass.id}
                className={styles.visit}
                href={
                  journal
                    ? '/control?pass=' + encodeURIComponent(pass.passNumber)
                    : '/passes?id=' + encodeURIComponent(pass.id)
                }
              >
                <span className={styles.visitor}>
                  <strong>
                    {pass.visitorName || pass.vehiclePlate || pass.passNumber}
                  </strong>
                  <span>
                    {[
                      formatVisitTimeWindow(
                        pass.visitTimeFrom,
                        pass.visitTimeTo,
                      ),
                      pass.office && 'Офис ' + pass.office,
                      pass.businessCenterName !== center &&
                        pass.businessCenterName,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                <StatusBadge
                  size="sm"
                  status={pass.status}
                  labels={labels}
                  label={
                    isAwaitingEntry(pass.status) ? 'Ожидает входа' : undefined
                  }
                  overdueKind={getGuestOverdueKind(pass)}
                />
                <ChevronRight size={17} aria-hidden />
              </Link>
            ))}
            {view.total > 0 && (
              <Link
                className={styles.all}
                href={journal ? '/control' : '/passes?date=' + date}
              >
                {journal ? 'Открыть журнал' : 'Все за день'} · {view.total}{' '}
                <ArrowUpRight size={16} aria-hidden />
              </Link>
            )}
          </>
        )}
      </div>
    </section>
  );
}
