import { ArrowLeft, ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Skeleton } from '@/components/ui/Skeleton';
import { getErrorMessage, getErrorStatus } from '@/lib/api';
import {
  kioskApi,
  kioskTime,
  type KioskHistoryItem,
  type KioskPayment,
  type KioskSession,
} from '@/lib/kiosk';
import { officeMoney } from '@/lib/office-services';
import { paymentLabels } from '@/lib/operations';
import { KioskLoading } from './KioskLoading';

const bookingDate = new Intl.DateTimeFormat('ru-RU', {
  dateStyle: 'long',
  timeZone: 'UTC',
});

export function KioskHistory({
  session,
  onBack,
  onExit,
  onPayment,
  hoursLabel,
}: {
  session: KioskSession;
  onBack: () => void;
  onExit: () => void;
  onPayment: (payment: KioskPayment) => void;
  hoursLabel: (minutes: number) => string;
}) {
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    requestKey: string;
    items: KioskHistoryItem[];
    total: number;
  } | null>(null);
  const [error, setError] = useState('');
  const [resuming, setResuming] = useState<number>();
  const [resumeError, setResumeError] = useState('');
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  async function resumePayment(id: number) {
    setResuming(id);
    setResumeError('');
    try {
      const payment = await kioskApi.resumePayment(session.token, id);
      if (active.current) onPayment(payment);
    } catch (error) {
      if (!active.current) return;
      if (getErrorStatus(error) === 401) onExit();
      else {
        setResumeError(getErrorMessage(error));
        if ([404, 409].includes(getErrorStatus(error) ?? 0))
          setAttempt((value) => value + 1);
      }
    } finally {
      if (active.current) setResuming(undefined);
    }
  }
  const requestKey = JSON.stringify([session.token, page, attempt]);
  const loading = !error && result?.requestKey !== requestKey;
  useEffect(() => {
    let active = true;
    setError('');
    void kioskApi.history(session.token, page).then(
      (history) => {
        if (active) setResult({ ...history, requestKey });
      },
      (error) => {
        if (!active) return;
        if (getErrorStatus(error) === 401) onExit();
        else setError(getErrorMessage(error));
      },
    );
    return () => {
      active = false;
    };
  }, [session.token, page, requestKey, onExit]);
  return (
    <section className="kiosk-stack kiosk-history">
      <button className="kiosk-back" onClick={onBack}>
        <ArrowLeft size={20} aria-hidden="true" /> Назад к бронированию
      </button>
      <h1 tabIndex={-1}>История аренды</h1>
      {resumeError && (
        <p className="kiosk-error" role="alert">
          {resumeError}
        </p>
      )}
      {error ? (
        <div className="kiosk-error" role="alert">
          <p>{error}</p>
          <button
            className="btn btn-secondary"
            onClick={() => setAttempt((value) => value + 1)}
          >
            Повторить
          </button>
        </div>
      ) : loading || !result ? (
        <KioskLoading label="Загрузка истории…">
          <ul className="kiosk-stack" aria-hidden="true">
            {[0, 1].map((index) => (
              <li className="kiosk-panel kiosk-history-item" key={index}>
                <Skeleton className="kiosk-skeleton-line kiosk-skeleton-history-title w-2/5" />
                <Skeleton className="kiosk-skeleton-line w-1/5" />
                <Skeleton className="kiosk-skeleton-line w-3/5" />
                <Skeleton className="kiosk-skeleton-line w-1/3" />
                <Skeleton className="kiosk-skeleton-line w-2/5" />
              </li>
            ))}
          </ul>
        </KioskLoading>
      ) : result.total === 0 ? (
        <p>Нет бронирований.</p>
      ) : (
        <ul className="kiosk-stack">
          {result.items.map((item) => {
            const office =
              item.officeNumber ||
              session.user.offices?.find(
                (office) => office.id === item.officeId,
              )?.number;
            const payment = paymentLabels[item.paymentMethod];
            const paid = item.paymentStatus === 'paid';
            const paidMinor = item.payments.reduce(
              (amount, payment) => amount + payment.amountMinor,
              0,
            );
            return (
              <li key={item.id} className="kiosk-panel kiosk-history-item">
                <h2>{item.roomTitle || `Бронирование ${item.number}`}</h2>
                {office && <p className="kiosk-muted">Офис {office}</p>}
                <ul>
                  {item.segments.map((segment) => (
                    <li key={`${segment.date}-${segment.start_minute}`}>
                      {bookingDate.format(
                        new Date(`${segment.date}T00:00:00Z`),
                      )}{' '}
                      · {kioskTime(segment.start_minute)}–
                      {kioskTime(segment.end_minute)}
                    </li>
                  ))}
                </ul>
                <p>{item.status}</p>
                {item.payments.map((entry, index) => (
                  <p key={index}>
                    Оплачено {officeMoney(entry.amountMinor)}
                    {paymentLabels[entry.method || item.paymentMethod] &&
                      ` · ${paymentLabels[entry.method || item.paymentMethod]}`}
                  </p>
                ))}
                {paid && !item.payments.length && item.amountMinor > 0 && (
                  <p>
                    Оплачено {officeMoney(item.amountMinor)}
                    {payment && ` · ${payment}`}
                  </p>
                )}
                {!paid &&
                  item.amountMinor > paidMinor &&
                  item.status !== 'Отменено' && (
                    <p>
                      К оплате {officeMoney(item.amountMinor - paidMinor)}
                      {payment && ` · ${payment}`}
                    </p>
                  )}
                {item.hoursDebitedMinutes > 0 && (
                  <p>
                    Списано из баланса · {hoursLabel(item.hoursDebitedMinutes)}
                  </p>
                )}
                {item.amountMinor === 0 && !item.hoursDebitedMinutes && (
                  <p>Без оплаты</p>
                )}
                {item.canResumePayment && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={resuming !== undefined}
                    onClick={() => void resumePayment(item.id)}
                  >
                    {resuming === item.id
                      ? 'Открываем оплату…'
                      : 'Продолжить оплату'}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {!error && result && result.total > 20 && (
        <nav className="kiosk-history-pagination" aria-label="Страницы истории">
          <button
            className="btn btn-secondary"
            aria-label="Предыдущая страница"
            disabled={loading || page === 1}
            onClick={() => setPage((value) => value - 1)}
          >
            <ChevronLeft aria-hidden="true" />
          </button>
          <span>
            {page} / {Math.ceil(result.total / 20)}
          </span>
          <button
            className="btn btn-secondary"
            aria-label="Следующая страница"
            disabled={loading || page * 20 >= result.total}
            onClick={() => setPage((value) => value + 1)}
          >
            <ChevronRight aria-hidden="true" />
          </button>
        </nav>
      )}
    </section>
  );
}
