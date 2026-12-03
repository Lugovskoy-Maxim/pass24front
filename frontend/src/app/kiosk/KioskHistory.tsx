import { ArrowLeft, ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { getErrorMessage, getErrorStatus } from '@/lib/api';
import {
  kioskApi,
  kioskTime,
  type KioskHistoryItem,
  type KioskSession,
} from '@/lib/kiosk';
import { officeMoney } from '@/lib/office-services';
import { paymentLabels } from '@/lib/operations';

const bookingDate = new Intl.DateTimeFormat('ru-RU', {
  dateStyle: 'long',
  timeZone: 'UTC',
});

export function KioskHistory({
  session,
  onBack,
  onExit,
  hoursLabel,
}: {
  session: KioskSession;
  onBack: () => void;
  onExit: () => void;
  hoursLabel: (minutes: number) => string;
}) {
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    items: KioskHistoryItem[];
    total: number;
  } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setResult(null);
    setError('');
    void kioskApi.history(session.token, page).then(
      (history) => {
        if (active) setResult(history);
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
  }, [session.token, page, attempt, onExit]);
  return (
    <section className="kiosk-stack kiosk-history">
      <button className="kiosk-back" onClick={onBack}>
        <ArrowLeft size={20} aria-hidden="true" /> Назад к бронированию
      </button>
      <h1 tabIndex={-1}>История аренды</h1>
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
      ) : !result ? (
        <p role="status">Загрузка истории…</p>
      ) : result.total === 0 ? (
        <p>Нет бронирований.</p>
      ) : (
        <>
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
                      Списано из баланса ·{' '}
                      {hoursLabel(item.hoursDebitedMinutes)}
                    </p>
                  )}
                  {item.amountMinor === 0 && !item.hoursDebitedMinutes && (
                    <p>Без оплаты</p>
                  )}
                </li>
              );
            })}
          </ul>
          {result.total > 20 && (
            <nav
              className="kiosk-history-pagination"
              aria-label="Страницы истории"
            >
              <button
                className="btn btn-secondary"
                aria-label="Предыдущая страница"
                disabled={page === 1}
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
                disabled={page * 20 >= result.total}
                onClick={() => setPage((value) => value + 1)}
              >
                <ChevronRight aria-hidden="true" />
              </button>
            </nav>
          )}
        </>
      )}
    </section>
  );
}
