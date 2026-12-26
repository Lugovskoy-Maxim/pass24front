'use client';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { AdminModal } from './AdminModal';
import { BookingKeyRules } from './BookingRules';
import {
  Booking,
  Catalog,
  clock,
  command,
  minutes,
  money,
  operations,
  paymentLabels,
  Segment,
} from '@/lib/operations';
import { ApiError, getErrorMessage, request } from '@/lib/api';
import { useToast } from './Toast';

type BookingSlot = Pick<Segment, 'start_minute' | 'end_minute'> & {
  state: string;
};

function loadBookingSlots(room: number, date: string, signal?: AbortSignal) {
  const query = new URLSearchParams({ room_id: String(room), date });
  return request<{ slots: BookingSlot[] }>(
    '/admin/booking-requests/availability?' + query,
    { signal },
  );
}

function intervalIsFree(segment: Segment, slots: BookingSlot[]) {
  const { start_minute: start, end_minute: end } = segment;
  const matched = slots.filter(
    (slot) => slot.end_minute > start && slot.start_minute < end,
  );
  return (
    matched[0]?.start_minute === start &&
    matched.at(-1)?.end_minute === end &&
    matched.every(
      (slot, index) =>
        slot.state === 'free' &&
        (index === 0 || matched[index - 1].end_minute === slot.start_minute),
    )
  );
}

function BookingTimeSlots({
  room,
  segment,
  onSelect,
}: {
  room: number;
  segment: Segment;
  onSelect: (segment: Segment) => void;
}) {
  const { date, start_minute: start, end_minute: end } = segment;
  const [slots, setSlots] = useState<BookingSlot[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      void loadBookingSlots(room, date, controller.signal)
        .then((result) => {
          if (!controller.signal.aborted) {
            setSlots(result.slots);
            setError('');
          }
        })
        .catch((error) => {
          if (!controller.signal.aborted) setError(getErrorMessage(error));
        })
        .finally(() => {
          if (!controller.signal.aborted) timer = setTimeout(refresh, 15000);
        });
    };
    refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [room, date]);

  if (error) return <p role="alert">{error}</p>;
  if (!slots) return <p role="status">Загружаем расписание…</p>;
  if (!slots.length) return <p>На эту дату интервалов нет.</p>;
  const now = Date.now();
  const isPast = (minute: number) =>
    Date.parse(date + 'T' + clock(minute) + ':00+03:00') <= now;
  const usable =
    end > start && !isPast(start) && intervalIsFree(segment, slots);
  const single =
    usable &&
    slots.some(
      (slot) => slot.start_minute === start && slot.end_minute === end,
    );
  const selectTime = (slot: BookingSlot) => {
    const next = {
      date,
      start_minute: slot.start_minute,
      end_minute: slot.end_minute,
    };
    if (
      usable &&
      (single || slot.start_minute === end || slot.end_minute === start)
    ) {
      const range = {
        date,
        start_minute: Math.min(start, slot.start_minute),
        end_minute: Math.max(end, slot.end_minute),
      };
      if (intervalIsFree(range, slots)) {
        onSelect(range);
        return;
      }
    }
    onSelect(next);
  };
  return (
    <>
      <div
        className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm"
        role="status"
      >
        {usable ? (
          <strong className="tabular-nums">
            {clock(start)}–{clock(end)} · {end - start} мин
          </strong>
        ) : (
          <span>Выберите свободное время.</span>
        )}
        <span className="text-[var(--muted)]">
          {single
            ? 'Выберите последний интервал подряд. Через занятое время начнётся новый выбор.'
            : 'Нажмите первый и последний интервалы или соседний, чтобы продлить бронь.'}
        </span>
      </div>
      <div
        className="booking-calendar-grid"
        role="group"
        aria-label="Интервалы"
      >
        {slots.map((slot) => {
          const available = slot.state === 'free';
          const past = isPast(slot.start_minute);
          const selected =
            usable && slot.start_minute >= start && slot.end_minute <= end;

          return (
            <button
              key={slot.start_minute}
              type="button"
              className="booking-calendar-slot"
              data-state={past && available ? 'past' : slot.state}
              aria-pressed={selected}
              disabled={!available || past}
              onClick={() => selectTime(slot)}
            >
              <strong>
                {clock(slot.start_minute)}–{clock(slot.end_minute)}
              </strong>
              <span>
                {!available
                  ? 'Занято'
                  : past
                    ? 'Прошло'
                    : selected
                      ? 'Выбрано'
                      : 'Свободно'}
              </span>
            </button>
          );
        })}
      </div>
    </>
  );
}

export function BookingEditor({
  open,
  onClose,
  onSaved,
  booking,
  initialSlot,
  block = false,
  embedded = false,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: (bookingId?: number) => void;
  booking?: Booking;
  initialSlot?: Segment & { room_id: number };
  block?: boolean;
  embedded?: boolean;
}) {
  const { toast } = useToast();
  const wizard = !booking && !block;
  const steps = ['Помещение и время', 'Заказчик', 'Оплата'];
  const [step, setStep] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const stepChanged = useRef(false);
  useEffect(() => {
    if (stepChanged.current) heading.current?.focus();
  }, [step]);

  function goToStep(next: number) {
    stepChanged.current = true;
    setError('');
    setStep(next);
  }
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [room, setRoom] = useState(
    booking?.room_id ?? initialSlot?.room_id ?? 0,
  );
  const [segments, setSegments] = useState<Segment[]>(
    booking?.segments || [
      initialSlot
        ? {
            date: initialSlot.date,
            start_minute: initialSlot.start_minute,
            end_minute: initialSlot.end_minute,
          }
        : {
            date: new Date().toLocaleDateString('en-CA', {
              timeZone: 'Europe/Moscow',
            }),
            start_minute: 600,
            end_minute: 660,
          },
    ],
  );
  const [search, setSearch] = useState('');
  const [resolvedSearch, setResolvedSearch] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<
    Awaited<ReturnType<typeof operations.profiles>>['items']
  >([]);
  const [profile, setProfile] = useState(booking?.profile_id || '');
  const [party, setParty] = useState('resident');
  const [guest, setGuest] = useState({
    type: 'individual',
    name: '',
    phone: '',
    email: '',
  });
  const [method, setMethod] = useState(booking?.payment_method || 'cash');
  const [hours, setHours] = useState(booking?.writeoff_min || 0);
  const [services, setServices] = useState<Record<number, number>>(
    Object.fromEntries(
      booking?.services.map((s) => [s.service_id, s.quantity]) || [],
    ),
  );
  const [comment, setComment] = useState(booking?.comment_client || '');
  const [reason, setReason] = useState('');
  const [quote, setQuote] = useState<{
    key: string;
    total_amount_minor: number;
    pricing_fingerprint: string;
  } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open)
      void operations
        .catalog()
        .then((next) => {
          setCatalog(next);
          if (wizard) {
            setRoom(
              (current) =>
                current ||
                next.rooms.find((item) => item.type === 'meeting')?.id ||
                next.rooms[0]?.id ||
                0,
            );
          }
        })
        .catch((e) => setError(getErrorMessage(e)));
  }, [open, wizard]);
  useEffect(() => {
    if (!open || booking || block) return;
    let current = true;
    const timer = setTimeout(() => {
      void operations
        .profiles(search)
        .then((data) => {
          if (!current) return;
          setProfiles(data.items);
          setResolvedSearch(search);
        })
        .catch((e) => {
          if (current) setError(getErrorMessage(e));
        });
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [search, open, booking, block]);
  const selectedRoom = catalog?.rooms.find((item) => item.id === room);
  const earliest = [...segments].sort(
    (a, b) => a.date.localeCompare(b.date) || a.start_minute - b.start_minute,
  )[0];
  const input = () => ({
    ...(party === 'guest' && !booking ? { guest } : {}),
    room_id: Number(room),
    profile_id: profile,
    segments,
    payment_method: method,
    writeoff_min: Number(hours),
    services: Object.entries(services)
      .filter(([, qty]) => qty > 0)
      .map(([id, quantity]) => ({ service_id: Number(id), quantity })),
    comment_client: comment,
    ...(booking ? { revision: booking.revision } : {}),
    ...(block ? { reason } : {}),
  });
  const currentQuote = quote?.key === JSON.stringify(input()) ? quote : null;
  const calculate = async () => {
    setBusy(true);
    setError('');
    try {
      const payload = input();
      const result = await command<Omit<NonNullable<typeof quote>, 'key'>>(
        '/admin/booking-requests/quote',
        payload,
      );
      setQuote({ ...result, key: JSON.stringify(payload) });
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (wizard && step < 2) {
      if (
        step === 0 &&
        segments.some((item) => item.end_minute <= item.start_minute)
      ) {
        setError('Окончание каждого интервала должно быть позже начала.');
        return;
      }
      if (step === 0) {
        const ordered = [...segments].sort(
          (a, b) =>
            a.date.localeCompare(b.date) || a.start_minute - b.start_minute,
        );
        if (
          ordered.some((item, index) => {
            const previous = ordered[index - 1];
            return (
              previous?.date === item.date &&
              previous.end_minute > item.start_minute
            );
          })
        ) {
          setError('Интервалы одной заявки не должны пересекаться.');
          return;
        }
        if (
          segments.some(
            (item) =>
              Date.parse(
                item.date + 'T' + clock(item.start_minute) + ':00+03:00',
              ) <= Date.now(),
          )
        ) {
          setError('Выберите время, которое ещё не наступило.');
          return;
        }
        setBusy(true);
        setError('');
        try {
          const schedules = await Promise.all(
            segments.map(async (segment) =>
              intervalIsFree(
                segment,
                (await loadBookingSlots(room, segment.date)).slots,
              ),
            ),
          );
          if (schedules.some((available) => !available)) {
            setError(
              'Интервал больше недоступен. Выберите свободное время в расписании.',
            );
            return;
          }
        } catch (error) {
          setError(getErrorMessage(error));
          return;
        } finally {
          setBusy(false);
        }
      }
      goToStep(step + 1);
      return;
    }
    if (wizard && !currentQuote) return;
    setBusy(true);
    setError('');
    try {
      const saved = await command<{ booking?: { id: number } }>(
        booking
          ? '/admin/booking-requests/' + booking.id
          : block
            ? '/admin/booking-requests/blocks'
            : '/admin/booking-requests',
        {
          ...input(),
          ...(currentQuote
            ? { pricing_fingerprint: currentQuote.pricing_fingerprint }
            : {}),
        },
        booking ? 'PATCH' : 'POST',
      );
      toast(
        block
          ? 'Время заблокировано'
          : booking
            ? 'Бронирование сохранено'
            : 'Заявка создана',
        'success',
      );
      onSaved(saved.booking?.id ?? booking?.id);
      onClose();
    } catch (err) {
      setQuote(null);
      if (
        wizard &&
        err instanceof ApiError &&
        ['slot_conflict', 'slot_in_past'].includes(err.code ?? '')
      )
        goToStep(0);
      setError(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const form = (
    <form
      onSubmit={save}
      className="booking-editor-form space-y-4"
      onChange={() => setQuote(null)}
    >
      {wizard && (
        <>
          <ol className="booking-editor-steps" aria-label="Шаги бронирования">
            {steps.map((label, index) => (
              <li
                key={label}
                aria-current={index === step ? 'step' : undefined}
              >
                <span aria-hidden="true">{index + 1}</span> {label}
              </li>
            ))}
          </ol>
          <h2 ref={heading} tabIndex={-1} className="text-xl font-semibold">
            {steps[step]}
          </h2>
        </>
      )}
      {wizard && step > 0 && selectedRoom && (
        <div className="text-sm space-y-1">
          <p className="font-medium">
            {selectedRoom.title} · {selectedRoom.business_center?.name}
          </p>
          {segments.map((item, index) => (
            <p key={index}>
              {item.date.split('-').reverse().join('.')} ·{' '}
              {clock(item.start_minute)}–{clock(item.end_minute)}
            </p>
          ))}
          {step === 2 && (
            <p>
              Заказчик ·{' '}
              {party === 'guest'
                ? guest.name
                : profiles.find((item) => item.profile_id === profile)?.label}
            </p>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-[var(--danger)]">
          {error}
        </p>
      )}
      {(!wizard || step === 0) && (
        <fieldset disabled={busy} className="space-y-4">
          <label className="block text-sm">
            Помещение
            <select
              required
              className="input mt-1"
              value={room}
              onChange={(e) => setRoom(Number(e.target.value))}
            >
              <option value="0">Выберите помещение</option>
              {catalog?.rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.title} · {r.business_center?.name}
                </option>
              ))}
            </select>
          </label>
          <fieldset className="space-y-2">
            <legend className="text-sm mb-2">Дата и время · Москва</legend>
            {segments.map((segment, i) => (
              <div key={i} className="space-y-2">
                <div className="booking-editor-times">
                  <label>
                    Дата
                    <input
                      aria-label="Дата"
                      type="date"
                      required
                      className="input"
                      value={segment.date}
                      onChange={(e) =>
                        setSegments((s) =>
                          s.map((v, j) =>
                            j === i ? { ...v, date: e.target.value } : v,
                          ),
                        )
                      }
                    />
                  </label>
                  <label>
                    Начало
                    <input
                      aria-label="Начало"
                      type="time"
                      required
                      step={1800}
                      className="input min-w-0"
                      value={clock(segment.start_minute)}
                      onChange={(e) =>
                        setSegments((s) =>
                          s.map((v, j) =>
                            j === i
                              ? { ...v, start_minute: minutes(e.target.value) }
                              : v,
                          ),
                        )
                      }
                    />
                  </label>
                  <label>
                    Окончание
                    <input
                      aria-label="Окончание"
                      type="time"
                      required
                      step={1800}
                      className="input min-w-0"
                      value={clock(segment.end_minute)}
                      onChange={(e) =>
                        setSegments((s) =>
                          s.map((v, j) =>
                            j === i
                              ? { ...v, end_minute: minutes(e.target.value) }
                              : v,
                          ),
                        )
                      }
                    />
                  </label>
                  {segments.length > 1 && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      aria-label="Удалить интервал"
                      onClick={() =>
                        setSegments((s) => s.filter((_, j) => j !== i))
                      }
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
                {wizard && !!room && segment.date && (
                  <BookingTimeSlots
                    key={room + ':' + segment.date}
                    room={room}
                    segment={segment}
                    onSelect={(next) => {
                      setError('');
                      setSegments((items) =>
                        items.map((item, index) => (index === i ? next : item)),
                      );
                      setQuote(null);
                    }}
                  />
                )}
              </div>
            ))}
            <button
              type="button"
              className="btn btn-secondary text-sm"
              onClick={() => setSegments((s) => [...s, { ...s[s.length - 1] }])}
            >
              <Plus className="w-4 h-4" />
              Добавить интервал
            </button>
            <button
              type="button"
              className="btn btn-secondary text-sm"
              disabled={!segments.at(-1)?.date || segments.length >= 100}
              onClick={() =>
                setSegments((rows) => {
                  const last = rows[rows.length - 1];
                  const day = new Date(last.date + 'T00:00:00Z');
                  if (!Number.isFinite(day.getTime())) return rows;
                  day.setUTCDate(day.getUTCDate() + 7);
                  return [
                    ...rows,
                    { ...last, date: day.toISOString().slice(0, 10) },
                  ];
                })
              }
            >
              Повторить через неделю
            </button>
          </fieldset>
        </fieldset>
      )}
      {wizard && step === 1 && (
        <>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={party === 'guest'}
              onChange={(event) => {
                setParty(event.target.checked ? 'guest' : 'resident');
                setProfile('');
                setHours(0);
                if (event.target.checked && method === 'balance')
                  setMethod('cash');
              }}
            />
            Не является резидентом
          </label>
          {!booking && !block && party === 'guest' && (
            <div className="space-y-2">
              <label className="block text-sm">
                Тип заказчика
                <select
                  className="input mt-1"
                  value={guest.type}
                  onChange={(e) =>
                    setGuest((current) => ({
                      ...current,
                      type: e.target.value,
                    }))
                  }
                >
                  <option value="individual">Физическое лицо</option>
                  <option value="ip">ИП</option>
                  <option value="ooo">ООО</option>
                </select>
              </label>
              {(['name', 'phone', 'email'] as const).map((field) => (
                <label key={field} className="block text-sm">
                  {
                    {
                      name:
                        guest.type === 'ooo' ? 'Название ООО' : 'ФИО заказчика',
                      phone: 'Телефон',
                      email: 'Email',
                    }[field]
                  }
                  <input
                    className="input mt-1"
                    required={field !== 'email'}
                    value={guest[field]}
                    onChange={(e) =>
                      setGuest((g) => ({ ...g, [field]: e.target.value }))
                    }
                  />
                </label>
              ))}
            </div>
          )}
          {!booking && !block && party === 'resident' && (
            <fieldset className="space-y-2">
              <legend className="text-sm mb-1">Резидент</legend>
              <input
                aria-label="Поиск резидента"
                className="input"
                placeholder="Название компании, ФИО или номер офиса"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setProfile('');
                }}
              />
              {resolvedSearch === search && profiles.length === 0 && (
                <p role="status" className="text-sm">
                  Арендаторы не найдены.
                </p>
              )}
              <select
                aria-label="Выбрать резидента"
                required
                disabled={resolvedSearch !== search}
                className="input"
                value={profile}
                onChange={(e) => setProfile(e.target.value)}
              >
                <option value="">
                  {resolvedSearch === search
                    ? 'Выберите арендатора'
                    : 'Поиск резидентов…'}
                </option>
                {(resolvedSearch === search ? profiles : []).map((p) => (
                  <option key={p.profile_id} value={p.profile_id}>
                    {p.label} · {p.owner_name}
                    {!!p.office_numbers?.length &&
                      ` · Офис: ${p.office_numbers.join(', ')}`}
                  </option>
                ))}
              </select>
            </fieldset>
          )}
        </>
      )}
      {!block && (!wizard || step === 2) && (
        <>
          <div className="grid sm:grid-cols-2 gap-4">
            <label className="text-sm">
              Оплата
              <select
                className="input mt-1"
                value={method}
                onChange={(e) => setMethod(e.target.value)}
              >
                {Object.entries(paymentLabels)
                  .filter(([key]) => party !== 'guest' || key !== 'balance')
                  .map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
              </select>
            </label>
            {party !== 'guest' && (
              <label className="text-sm">
                Списать резидентские часы, мин
                <input
                  type="number"
                  min="0"
                  step="30"
                  className="input mt-1"
                  value={hours}
                  onChange={(e) => setHours(Number(e.target.value))}
                />
              </label>
            )}
          </div>
          {!!catalog?.services.length && (
            <fieldset>
              <legend className="text-sm mb-2">Дополнительные услуги</legend>
              <div className="booking-editor-services">
                {catalog.services.map((s) => (
                  <label key={s.id} className="text-sm">
                    <span>
                      {s.name} · {money(s.price_minor)}
                    </span>
                    <input
                      aria-label={`Количество: ${s.name}`}
                      className="input"
                      type="number"
                      min="0"
                      max="1000"
                      value={services[s.id] || 0}
                      onChange={(e) =>
                        setServices((v) => ({
                          ...v,
                          [s.id]: Number(e.target.value),
                        }))
                      }
                    />
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <label className="block text-sm">
            Комментарий
            <textarea
              aria-label="Комментарий"
              className="input mt-1"
              value={comment}
              maxLength={5000}
              onChange={(e) => setComment(e.target.value)}
            />
          </label>
        </>
      )}
      {block && (
        <label className="block text-sm">
          Причина блокировки
          <textarea
            aria-label="Причина блокировки"
            required
            className="input mt-1"
            maxLength={1000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
      )}
      {!block && (!wizard || step === 2) && (
        <div className="flex flex-wrap items-center gap-3">
          {wizard && party === 'guest' && (
            <span className="text-sm">Тариф для нерезидента</span>
          )}
          {method === 'invoice' && wizard && (
            <p className="w-full text-sm text-[var(--muted)]">
              {party === 'guest'
                ? 'Гостевая заявка не удерживает время до подтверждения оплаты.'
                : 'Счёт удерживает время до указанного срока оплаты.'}
            </p>
          )}
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy || !room}
            onClick={() => void calculate()}
          >
            Рассчитать
          </button>
          {currentQuote && (
            <strong>{money(currentQuote.total_amount_minor)}</strong>
          )}
        </div>
      )}
      {wizard && step === 2 && selectedRoom?.type === 'meeting' && earliest && (
        <BookingKeyRules
          date={earliest.date}
          startMinute={earliest.start_minute}
        />
      )}
      <div className="flex flex-wrap justify-end gap-3">
        {wizard && step > 0 && (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy}
            onClick={() => goToStep(step - 1)}
          >
            Назад
          </button>
        )}
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          {embedded ? 'Отмена' : 'Закрыть'}
        </button>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={
            busy ||
            !room ||
            (wizard && step === 2 && !currentQuote) ||
            (wizard &&
              step > 0 &&
              (party === 'resident'
                ? !profile
                : !guest.name.trim() || !guest.phone.trim()))
          }
        >
          {busy
            ? 'Сохранение…'
            : wizard && step < 2
              ? 'Продолжить'
              : wizard
                ? 'Создать бронирование'
                : 'Сохранить'}
        </button>
      </div>
    </form>
  );
  if (embedded)
    return <section className="booking-editor-page card">{form}</section>;
  return (
    <AdminModal
      open={open}
      onClose={onClose}
      wide
      title={
        block
          ? 'Заблокировать время'
          : booking
            ? `Изменить ${booking.number}`
            : 'Новая заявка'
      }
    >
      {form}
    </AdminModal>
  );
}
