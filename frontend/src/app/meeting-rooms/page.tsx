'use client';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookingPayerFields,
  validBookingPayer,
} from '@/components/BookingPayerFields';
import {
  kioskApi,
  type KioskPayment,
  type KioskPaymentStatus,
} from '@/lib/kiosk';
import { BookingRules } from '@/components/BookingRules';
import { ProtectedLayout } from '@/components/ProtectedLayout';
import { useAuth } from '@/lib/auth';
import { getErrorMessage, getErrorStatus } from '@/lib/api';
import { canManageBookings, canBookMeetingRoom } from '@/lib/permissions';
import { getMoscowDate, addDays } from '@/lib/local-date';
import {
  BookingContext,
  BookingDraft,
  BookingPayer,
  BookingQuote,
  isBookingWeekend,
  officeBookings,
  officeMoney,
  validBookingEmail,
} from '@/lib/office-services';
const timeLabel = (n: number) =>
  `${Math.floor(n / 60)
    .toString()
    .padStart(2, '0')}:${(n % 60).toString().padStart(2, '0')}`;
export default function MeetingRoomsPage() {
  const { user } = useAuth();
  if (canManageBookings(user) || canBookMeetingRoom(user))
    return <MeetingRoomsForm key={user?.id} />;

  return (
    <ProtectedLayout>
      <h1 className="text-2xl font-semibold">Бронирование переговорной</h1>
      <p className="mt-3 text-[var(--muted)]" role="status">
        {user?.offices?.length
          ? 'Бронирование недоступно для этого профиля.'
          : 'Для бронирования нужен закреплённый офис. Обратитесь к администратору.'}
      </p>
      <Link href="/" className="btn btn-secondary mt-4">
        На главную
      </Link>
    </ProtectedLayout>
  );
}

function ResidentHistory({
  officeId,
  remote,
  revision,
}: {
  officeId: string;
  remote: boolean;
  revision: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [data, setData] =
    useState<Awaited<ReturnType<typeof officeBookings.history>>>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!expanded) return;
    let active = true;
    setError('');
    setData(undefined);
    void officeBookings
      .history(officeId, page)
      .then((result) => {
        if (active) setData(result);
      })
      .catch((e) => {
        if (active) setError(getErrorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [expanded, officeId, page, refresh, revision]);
  return (
    <details
      className="card p-4"
      onToggle={(e) => {
        setExpanded(e.currentTarget.open);
        setPage(1);
      }}
    >
      <summary className="cursor-pointer font-semibold">
        Мои бронирования
      </summary>
      {expanded && (
        <div className="mt-3 text-sm space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[var(--muted)]">
              {remote
                ? 'Последние бронирования профиля'
                : 'Бронирования профиля'}
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setRefresh((n) => n + 1)}
            >
              Обновить
            </button>
          </div>
          {error ? (
            <p role="alert">{error}</p>
          ) : !data ? (
            <p role="status">Загрузка…</p>
          ) : !data.items.length ? (
            <p>Бронирований пока нет.</p>
          ) : (
            data.items.map((item) => (
              <div
                key={item.id}
                className="border-t border-[var(--border)] pt-3"
              >
                <div className="flex flex-wrap gap-2 justify-between">
                  <strong>
                    {item.roomTitle || 'Бронь'} · {item.number || item.id}
                  </strong>
                  <span>{item.status}</span>
                </div>
                {item.segments.map((seg, i) => (
                  <div key={i}>
                    {seg.date?.split('-').reverse().join('.')} ·{' '}
                    {timeLabel(seg.start_minute)}–{timeLabel(seg.end_minute)}{' '}
                    МСК
                  </div>
                ))}
                <p className="text-[var(--muted)]">
                  {officeMoney(item.amountMinor)}
                  {item.hoursDebitedMinutes > 0 &&
                    ' · Списано ' + item.hoursDebitedMinutes + ' мин'}
                  {item.paymentStatus === 'paid' &&
                    item.amountMinor > 0 &&
                    ' · Оплачено'}
                </p>
              </div>
            ))
          )}
          {!remote && (page > 1 || (data?.total || 0) > 20) && (
            <div className="flex gap-2">
              <button
                className="btn btn-secondary"
                disabled={page <= 1}
                onClick={() => setPage((n) => n - 1)}
              >
                Назад
              </button>
              <button
                className="btn btn-secondary"
                disabled={!data || page * 20 >= data.total}
                onClick={() => setPage((n) => n + 1)}
              >
                Далее
              </button>
            </div>
          )}
        </div>
      )}
    </details>
  );
}

function ResidentPayment({ payment }: { payment: KioskPayment }) {
  const [status, setStatus] = useState<KioskPaymentStatus>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    async function check() {
      try {
        const result = await kioskApi.paymentStatus(payment);
        if (stopped) return;
        setStatus(result);
        setFailed(false);
        if (
          result.state === 'pending' &&
          result.preparation !== 'expired' &&
          result.preparation !== 'contact_required'
        )
          timer = window.setTimeout(check, 5000);
      } catch {
        if (!stopped) setFailed(true);
      }
    }
    void check();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [payment, retry]);
  const pending =
    status?.state === 'pending' &&
    status.preparation !== 'expired' &&
    status.preparation !== 'contact_required';
  const link =
    pending &&
    status.confirmationUrl &&
    /^https:\/\//i.test(status.confirmationUrl)
      ? status.confirmationUrl
      : null;
  return (
    <section className="card p-4 space-y-3">
      <strong>
        Бронь {payment.bookingNumber || payment.bookingId} ·{' '}
        {officeMoney(payment.amount)}
      </strong>
      <p role="status">
        {failed
          ? 'Не удалось проверить оплату. Повторно бронировать не нужно.'
          : status?.state === 'paid'
            ? 'Оплата получена'
            : status?.state === 'conflict'
              ? 'Платёж требует проверки администратором.'
              : status?.preparation === 'expired'
                ? 'Время на оплату истекло.'
                : status?.preparation === 'contact_required'
                  ? 'Укажите телефон или почту в профиле для чека.'
                  : status?.state === 'canceled'
                    ? 'Оплата отменена.'
                    : link
                      ? 'После оплаты вернитесь на эту страницу. Статус обновится автоматически.'
                      : 'Готовим ссылку для оплаты…'}
      </p>
      {failed ? (
        <button
          className="btn btn-secondary"
          onClick={() => setRetry((r) => r + 1)}
        >
          Проверить оплату
        </button>
      ) : (
        link && (
          <a
            className="btn btn-primary"
            href={link}
            target="_blank"
            rel="noopener noreferrer"
          >
            Оплатить онлайн
          </a>
        )
      )}
    </section>
  );
}

function MeetingRoomsForm() {
  const { user } = useAuth();
  const offices = useMemo(() => user?.offices || [], [user?.offices]);
  const [officeId, setOfficeId] = useState('');
  const [context, setContext] = useState<BookingContext | null>(null);
  const [roomId, setRoomId] = useState(0);
  const [date, setDate] = useState(() => {
    let day = getMoscowDate();
    while (isBookingWeekend(day)) day = addDays(day, 1);
    return day;
  });
  const weekend = isBookingWeekend(date);
  const [slots, setSlots] = useState<
    { start_minute: number; end_minute: number; state: string }[]
  >([]);
  const [start, setStart] = useState(-1);
  const [end, setEnd] = useState(-1);
  const [useHours, setUseHours] = useState(false);
  const [email, setEmail] = useState('');
  const [historyRevision, setHistoryRevision] = useState(0);
  const [payment, setPayment] = useState<KioskPayment>();
  const [paymentChoice, setPaymentChoice] = useState('');
  const [payer, setPayer] = useState<BookingPayer>();
  const [rulesAccepted, setRulesAccepted] = useState(false);
  const [contactName, setContactName] = useState('');
  const [comment, setComment] = useState('');
  const [quote, setQuote] = useState<BookingQuote | null>(null);
  const [quoteKey, setQuoteKey] = useState('');
  const quoteRequest = useRef(0);
  const [contextLoading, setContextLoading] = useState(false);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState('');
  const notice = useRef<HTMLParagraphElement>(null);
  const [now, setNow] = useState(Date.now);
  const dayStart = Date.parse(`${date}T00:00:00+03:00`);
  const hasStarted = (minute: number) => dayStart + minute * 60000 <= now;
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    notice.current?.scrollIntoView({ block: 'center' });
  }, [error, receipt]);
  const [commandKey, setCommandKey] = useState('');
  useEffect(() => {
    if (offices.length && !offices.some((o) => o.id === officeId)) {
      const preferred = new URLSearchParams(window.location.search).get(
        'officeId',
      );
      setOfficeId(offices.find((o) => o.id === preferred)?.id || offices[0].id);
    }
  }, [offices, officeId]);
  useEffect(() => {
    if (!officeId) return;
    let active = true;
    setContextLoading(true);
    setContext(null);
    setUseHours(false);
    setPaymentChoice('');
    setPayer(undefined);
    setReceipt('');
    setRoomId(0);
    setQuote(null);
    setError('');
    void officeBookings
      .context(officeId)
      .then((c) => {
        if (active) {
          setContext(c);
          setRoomId(c.rooms[0]?.id || 0);
        }
      })
      .catch((e) => {
        if (active) setError(getErrorMessage(e));
      })
      .finally(() => {
        if (active) setContextLoading(false);
      });
    return () => {
      active = false;
    };
  }, [officeId]);
  useEffect(() => {
    setStart(-1);
    if (roomId) setReceipt('');
    setEnd(-1);
    setSlots([]);
    setQuote(null);
    if (!roomId || !officeId || !date || date < getMoscowDate() || weekend) {
      setSlotsLoading(false);
      return;
    }
    let active = true;
    setSlotsLoading(true);
    void officeBookings
      .slots(officeId, roomId, date)
      .then((r) => {
        if (active) {
          setSlots(r.slots);
          setError('');
        }
      })
      .catch((e) => {
        if (active) setError(getErrorMessage(e));
      })
      .finally(() => {
        if (active) setSlotsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [roomId, officeId, date, weekend]);
  useEffect(() => {
    ++quoteRequest.current;
    setQuote(null);
    setRulesAccepted(false);
    setCommandKey(crypto.randomUUID());
  }, [
    start,
    end,
    useHours,
    comment,
    email,
    contactName,
    payer,
    paymentChoice,
    officeId,
    roomId,
    date,
  ]);
  const selectedRoom = context?.rooms.find((r) => r.id === roomId);
  const hoursAllowed =
    context?.canSpendHours &&
    (!selectedRoom?.office_service ||
      selectedRoom.office_service.mode === 'quota');
  const step = selectedRoom?.config.slot_step_min || 30;
  const needsEmail =
    context?.mode !== 'mstyle' && context?.bookingContact?.hasEmail === false;
  const needsName =
    context?.mode !== 'mstyle' && context?.bookingContact?.hasName === false;

  const freeMinutes =
    context && hoursAllowed
      ? Math.floor(
          Math.min(context.availableMinutes, Math.max(0, end - start)) / step,
        ) * step
      : 0;
  const bookingEnabled =
    context?.residentBookingEnabled ?? context?.mode === 'pass';
  const covered = useHours && freeMinutes > 0 && freeMinutes === end - start;
  const onlineAvailable = context?.onlinePayment === 'configured';
  const invoiceAvailable =
    context?.mode === 'pass' || !!context?.invoiceAvailable;
  const methods = [
    { id: 'qr_code', label: 'Онлайн', available: onlineAvailable },
    { id: 'invoice', label: 'По счёту', available: invoiceAvailable },
  ];
  const selectedMethod =
    methods.find((m) => m.id === paymentChoice && m.available) ??
    methods.find((m) => m.available);
  const paymentMethod = covered ? 'qr_code' : (selectedMethod?.id ?? 'qr_code');
  const invoice = paymentMethod === 'invoice';
  const needsCompany = invoice && !context?.invoiceAvailable;
  const bookingPayer =
    context?.mode === 'mstyle' ||
    (invoice && payer?.type === 'individual') ||
    (covered && selectedMethod?.id === 'invoice')
      ? undefined
      : payer;
  const contactValid =
    (!needsEmail || validBookingEmail(email)) &&
    (!needsName || !!contactName.trim()) &&
    (!needsCompany || !!bookingPayer) &&
    validBookingPayer(bookingPayer);
  const draft: BookingDraft = {
    officeId,
    roomId,
    date,
    startMinute: start,
    endMinute: end,
    writeoffMinutes: useHours ? freeMinutes : 0,
    paymentMethod,
    payer: bookingPayer,
    comment,
    email: needsEmail ? email.trim() || undefined : undefined,
    contactName: needsName ? contactName.trim() || undefined : undefined,
  };
  const draftKey = JSON.stringify(draft);
  const currentDraft = useRef(draftKey);
  currentDraft.current = draftKey;
  const currentQuote = quoteKey === draftKey ? quote : null;
  const selectedSlots = slots.filter(
    (s) => s.start_minute >= start && s.end_minute <= end,
  );
  const valid =
    !!selectedRoom &&
    date >= getMoscowDate() &&
    !weekend &&
    start >= 0 &&
    !hasStarted(start) &&
    end - start >= 60 &&
    selectedSlots.length > 0 &&
    selectedSlots[0].start_minute === start &&
    selectedSlots[selectedSlots.length - 1].end_minute === end &&
    selectedSlots.every(
      (s, i) =>
        s.state === 'free' &&
        (i === 0 || selectedSlots[i - 1].end_minute === s.start_minute),
    );
  async function calculate() {
    if (!valid || busy || (needsCompany && !bookingPayer)) return;
    const sequence = ++quoteRequest.current;
    const key = draftKey;
    setBusy(true);
    setError('');
    try {
      const next = await officeBookings.quote(draft);
      if (sequence === quoteRequest.current && key === currentDraft.current) {
        setQuote(next);
        setQuoteKey(key);
      }
    } catch (e) {
      if (sequence === quoteRequest.current) setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function reserve() {
    if (
      !currentQuote ||
      !valid ||
      !contactValid ||
      !rulesAccepted ||
      busy ||
      !bookingEnabled
    )
      return;

    setBusy(true);
    setError('');
    try {
      const result = await officeBookings.create(
        {
          ...draft,
          pricingFingerprint: currentQuote.pricing_fingerprint,
          rulesAccepted: true,
        },
        commandKey,
      );
      setHistoryRevision((n) => n + 1);
      if (result.booking.status === 'hold' && result.payment?.payment_token) {
        setPayment({
          bookingId: result.booking.id,
          bookingNumber: result.booking.number,
          amount: result.booking.total_amount_minor,
          token: result.payment.payment_token,
        });
      }
      setReceipt(
        result.booking.status === 'hold'
          ? 'Время зарезервировано. Статус оплаты указан ниже.'
          : `Бронирование ${result.booking.number || result.booking.id} создано · ${result.booking.status_label}`,
      );
      setQuote(null);
      setPayer(undefined);
      setRulesAccepted(false);
      setStart(-1);
      setEnd(-1);
      setComment('');
      setUseHours(false);
      const [nextSlots, nextContext] = await Promise.allSettled([
        officeBookings.slots(draft.officeId, draft.roomId, draft.date),
        officeBookings.context(draft.officeId),
      ]);
      if (nextContext.status === 'fulfilled') {
        setContext(nextContext.value);
        if (!nextContext.value.rooms.some((room) => room.id === draft.roomId)) {
          setRoomId(0);
          setSlots([]);
          return;
        }
      }
      if (
        nextSlots.status === 'fulfilled' &&
        nextContext.status === 'fulfilled'
      ) {
        setSlots(nextSlots.value.slots);
      } else {
        setSlots([]);
        setReceipt(
          (message) =>
            message +
            '. Обновите страницу, чтобы увидеть актуальное расписание и остаток минут.',
        );
      }
    } catch (e) {
      if (getErrorStatus(e) === 409) {
        setQuote(null);
        setRulesAccepted(false);
      }
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <ProtectedLayout>
      <div className="meeting-booking max-w-4xl mx-auto space-y-4">
        <h1 className="text-2xl font-semibold">Переговорные</h1>
        <p className="text-sm text-[var(--muted)]">
          Забронировать можно только переговорную. Ваш офис определяет доступные
          переговорные и условия бронирования.
        </p>
        {error && (
          <p
            ref={notice}
            role="alert"
            className="card p-4 text-[var(--danger)]"
          >
            {error}
          </p>
        )}
        {receipt && (
          <p ref={notice} role="status" className="card p-4 font-medium">
            {receipt}
          </p>
        )}
        {payment && <ResidentPayment key={payment.token} payment={payment} />}
        {officeId && context?.residentBookingEnabled && (
          <ResidentHistory
            key={officeId}
            officeId={officeId}
            remote={context.mode === 'mstyle'}
            revision={historyRevision}
          />
        )}
        <div className="card p-5 grid sm:grid-cols-2 gap-4">
          <label>
            Ваш офис
            <select
              className="input mt-1"
              value={officeId}
              disabled={busy}
              onChange={(e) => setOfficeId(e.target.value)}
            >
              {offices.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.number} · {o.businessCenterName}
                </option>
              ))}
            </select>
          </label>
          <label>
            Дата
            <input
              className="input mt-1"
              type="date"
              value={date}
              min={getMoscowDate()}
              disabled={busy}
              onChange={(e) => setDate(e.target.value)}
            />
          </label>
          {context && context.rooms.length > 0 && (
            <>
              <label>
                Переговорная
                <select
                  className="input mt-1"
                  value={roomId}
                  disabled={busy}
                  onChange={(e) => setRoomId(Number(e.target.value))}
                >
                  {!roomId && (
                    <option value={0} disabled>
                      Выберите переговорную
                    </option>
                  )}
                  {context.rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.title} · {r.config.price_label}
                    </option>
                  ))}
                </select>
              </label>
              <p className="text-sm self-center">
                Бесплатный остаток: {context.availableMinutes} мин · В месяц:{' '}
                {context.monthlyMinutes} мин
              </p>
            </>
          )}
        </div>
        {contextLoading && (
          <p className="card p-5 text-[var(--muted)]" role="status">
            Загрузка переговорных…
          </p>
        )}
        {!contextLoading && offices.length === 0 && (
          <div className="card p-5 space-y-3">
            <p className="text-[var(--muted)]">
              Для бронирования от своего имени нужен назначенный офис.
            </p>
            {canManageBookings(user) && (
              <Link
                href="/admin/booking-requests"
                className="btn btn-secondary"
              >
                Открыть управление бронированиями
              </Link>
            )}
          </div>
        )}
        {context && context.rooms.length === 0 && (
          <p className="card p-5">Доступных переговорных для офиса пока нет.</p>
        )}
        {roomId > 0 && date < getMoscowDate() && (
          <p role="status" className="card p-5">
            Выберите сегодняшнюю или будущую дату.
          </p>
        )}
        {roomId > 0 && date >= getMoscowDate() && weekend && (
          <p role="status" className="card p-5">
            Бронь на выходные оформляет администратор. Выберите будний день.
          </p>
        )}
        {roomId > 0 && date >= getMoscowDate() && !weekend && (
          <section className="card p-5 space-y-4">
            <h2 className="font-semibold">Свободные интервалы</h2>
            <p className="text-sm text-[var(--muted)]">
              Выберите начало и последний интервал брони. Минимум — 1 час.
            </p>
            {slotsLoading && (
              <p role="status" className="text-sm text-[var(--muted)]">
                Загрузка свободного времени…
              </p>
            )}
            {!slotsLoading && !error && slots.length === 0 && (
              <p className="text-sm text-[var(--muted)]">
                На выбранную дату интервалов нет.
              </p>
            )}
            <div className="grid grid-cols-[repeat(auto-fit,minmax(6.5rem,1fr))] gap-2">
              {slots.map((s) => (
                <button
                  key={s.start_minute}
                  type="button"
                  disabled={
                    busy || s.state !== 'free' || hasStarted(s.start_minute)
                  }
                  aria-pressed={s.start_minute >= start && s.end_minute <= end}
                  className={`btn whitespace-nowrap ${s.start_minute >= start && s.end_minute <= end ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ padding: '0.5rem 0.25rem', fontSize: '0.75rem' }}
                  onClick={() => {
                    setReceipt('');
                    setError('');
                    if (
                      start < 0 ||
                      s.start_minute < start ||
                      end - start > s.end_minute - s.start_minute
                    ) {
                      setStart(s.start_minute);
                      setEnd(s.end_minute);
                    } else {
                      setEnd(s.end_minute);
                    }
                  }}
                >
                  {timeLabel(s.start_minute)}–{timeLabel(s.end_minute)}
                  {hasStarted(s.start_minute) ? (
                    <span className="sr-only"> · прошло</span>
                  ) : (
                    s.state !== 'free' && (
                      <span className="sr-only"> · занято</span>
                    )
                  )}
                </button>
              ))}
            </div>
            <p className="text-xs text-[var(--muted)]">
              Серые интервалы заняты или уже прошли. Время московское.
            </p>
            {start >= 0 && (
              <div className="rounded-lg bg-[var(--surface-muted)] p-3">
                <p className="font-medium">
                  {timeLabel(start)}–{timeLabel(end)} · {end - start} мин
                </p>
                {!valid && (
                  <p role="alert" className="text-sm text-[var(--danger)] mt-1">
                    {hasStarted(start)
                      ? 'Начало уже прошло. Выберите более позднее время.'
                      : end - start < 60
                        ? 'Добавьте время до полного часа.'
                        : 'В выбранном промежутке есть занятое время. Выберите непрерывный свободный интервал.'}
                  </p>
                )}
              </div>
            )}
            {valid && freeMinutes > 0 && (
              <label className="flex gap-2">
                <input
                  type="checkbox"
                  checked={useHours}
                  disabled={busy}
                  onChange={(e) => setUseHours(e.target.checked)}
                />
                Использовать бесплатные минуты ({freeMinutes} мин)
              </label>
            )}
            {needsEmail && (
              <label className="block text-sm">
                Электронная почта для бронирования
                <input
                  className="input mt-1"
                  type="email"
                  autoComplete="email"
                  required
                  maxLength={191}
                  value={email}
                  disabled={busy}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </label>
            )}
            {needsName && (
              <label className="block text-sm">
                Имя для бронирования
                <input
                  className="input mt-1"
                  autoComplete="name"
                  maxLength={191}
                  value={contactName}
                  disabled={busy}
                  onChange={(e) => setContactName(e.target.value)}
                />
              </label>
            )}
            <fieldset disabled={busy} className="space-y-2">
              <legend className="text-sm font-medium">Способ оплаты</legend>
              <div className="grid grid-cols-2 gap-2">
                {methods.map((method) => (
                  <button
                    type="button"
                    key={method.id}
                    className="btn btn-secondary aria-pressed:!border-[var(--accent)] aria-pressed:!bg-[var(--accent-soft)]"
                    aria-pressed={selectedMethod?.id === method.id}
                    disabled={!method.available}
                    onClick={() => {
                      setPaymentChoice(method.id);
                      setError('');
                      if (
                        method.id === 'invoice' &&
                        payer?.type === 'individual'
                      )
                        setPayer(undefined);
                    }}
                  >
                    {method.label}
                  </button>
                ))}
              </div>
              {covered ? (
                <p className="text-sm text-[var(--muted)]">
                  Если бесплатные минуты покроют всю бронь, оплата не
                  потребуется.
                </p>
              ) : !selectedMethod ? (
                <p role="status">
                  Оплата недоступна. Можно использовать бесплатные минуты.
                </p>
              ) : needsCompany ? (
                <p className="text-sm text-[var(--muted)]">
                  Для счёта укажите реквизиты ООО или ИП.
                </p>
              ) : !invoiceAvailable ? (
                <p className="text-sm text-[var(--muted)]">
                  Для счёта нужен профиль организации или ИП с заполненными
                  реквизитами.
                </p>
              ) : (
                !onlineAvailable && (
                  <p className="text-sm text-[var(--muted)]">
                    Онлайн-оплата временно недоступна.
                  </p>
                )
              )}
            </fieldset>
            {context?.mode === 'mstyle' ? (
              <p className="text-sm text-[var(--muted)]">
                Контакты и реквизиты берутся из{' '}
                <Link className="underline" href="/profile">
                  профиля
                </Link>
                .
              </p>
            ) : covered && selectedMethod?.id === 'invoice' ? null : (
              <BookingPayerFields
                payer={bookingPayer}
                invoice={invoice}
                allowProfile={!needsCompany}
                onChange={setPayer}
                disabled={busy}
              />
            )}
            <label className="block text-sm">
              Комментарий
              <textarea
                className="input mt-1"
                maxLength={4000}
                value={comment}
                disabled={busy}
                onChange={(e) => setComment(e.target.value)}
              />
            </label>
            {currentQuote ? (
              <div className="space-y-3">
                <p>
                  <strong>{selectedRoom?.title}</strong> ·{' '}
                  {date.split('-').reverse().join('.')} · {timeLabel(start)}–
                  {timeLabel(end)} (МСК)
                </p>
                <p className="font-semibold">
                  К оплате: {officeMoney(currentQuote.total_amount_minor)} ·
                  Списание: {currentQuote.writeoff_min} мин
                </p>
                {currentQuote.total_amount_minor > 0 && (
                  <p className="text-sm">
                    Оплата ·{' '}
                    {
                      methods.find((method) => method.id === paymentMethod)
                        ?.label
                    }
                  </p>
                )}
                <BookingRules
                  date={date}
                  startMinute={start}
                  checked={rulesAccepted}
                  onChange={setRulesAccepted}
                  disabled={busy}
                />
                {!contactValid && (
                  <p role="alert" className="text-sm text-[var(--alert-text)]">
                    Проверьте контактные данные и сведения о плательщике.
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <button
                    className="btn btn-primary"
                    disabled={
                      busy ||
                      !valid ||
                      !contactValid ||
                      !rulesAccepted ||
                      !bookingEnabled
                    }
                    onClick={() => void reserve()}
                  >
                    Подтвердить бронирование
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={busy}
                    onClick={() => void calculate()}
                  >
                    Пересчитать
                  </button>
                </div>
              </div>
            ) : (
              <button
                className="btn btn-primary"
                disabled={
                  !valid ||
                  busy ||
                  !bookingEnabled ||
                  (needsCompany && !bookingPayer) ||
                  (!covered && !selectedMethod)
                }
                onClick={() => void calculate()}
              >
                {busy ? 'Расчёт…' : 'Рассчитать стоимость'}
              </button>
            )}
            {!bookingEnabled && (
              <p className="text-sm text-[var(--muted)]">
                Приём бронирований пока выключен администратором.
              </p>
            )}
          </section>
        )}
      </div>
    </ProtectedLayout>
  );
}
