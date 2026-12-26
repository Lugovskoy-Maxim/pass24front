'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  CalendarDays,
  Check,
  Download,
  Plus,
  List,
  Pencil,
  Ban,
  Wallet,
  Search,
  RotateCcw,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
} from 'lucide-react';
import { AdminLayout } from '@/components/AdminLayout';
import {
  GuestInvoiceFields,
  GuestInvoiceParty,
  guestInvoicePayload,
} from '@/components/GuestInvoiceFields';
import { BookingEditor } from '@/components/BookingEditor';
import { BookingKeyRules } from '@/components/BookingRules';
import { AdminModal } from '@/components/AdminModal';
import { PageError } from '@/components/PageError';
import {
  BookingRequestsList,
  BookingOverview,
} from '@/components/BookingRequestsList';
import {
  OperationsFilters,
  OperationsFilter,
  OperationsQueueTabs,
} from '@/components/OperationsWorkspace';
import { useToast } from '@/components/Toast';
import { useAutoRefresh } from '@/hooks/useAutoRefresh';
import { useWorkQueue } from '@/hooks/useWorkQueue';
import { useAuth } from '@/lib/auth';
import { getErrorMessage, request } from '@/lib/api';
import {
  Booking,
  BookingDetail,
  Catalog,
  clock,
  command,
  money,
  operations,
  Page,
  params,
  paymentLabels,
  operationDate,
  Segment,
} from '@/lib/operations';
import { canBookingAction } from '@/lib/booking-status';

const bookingDay = (date = new Date()) =>
  date.toLocaleDateString('sv-SE', { timeZone: 'Europe/Moscow' });
const shiftBookingDay = (date: string, days: number) =>
  new Date(Date.parse(`${date}T12:00:00+03:00`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);

const calendarLabels: Record<string, string> = {
  free: 'Свободно',
  hold: 'Ожидает оплаты',
  paid: 'Оплачено',
  reserved: 'Занято',
  blocked: 'Блокировка',
};

const cancellationTemplates = [
  { label: 'По просьбе заказчика', reason: 'По просьбе заказчика.' },
  { label: 'Дубль заявки', reason: 'Дублирующая заявка.' },
  { label: 'Ошибка в заявке', reason: 'Заявка оформлена ошибочно.' },
  {
    label: 'Помещение недоступно',
    reason: 'Помещение недоступно в выбранное время.',
  },
];
const unpaidCancellationTemplate = {
  label: 'Оплата не поступила',
  reason: 'Оплата по заявке не поступила.',
};

export default function BookingRequestsPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const { counts } = useWorkQueue();
  const finance = user?.permissions?.includes('bookings.finance');
  const canAdjust = user?.permissions?.includes('resident_hours.adjust');
  const writable = counts?.mode === 'pass';
  const [list, setList] = useState<Page<Booking> | null>(null);
  const [detail, setDetail] = useState<BookingDetail | null>(null);
  const [selectedBookingId, setSelectedBookingId] = useState<number | null>(
    null,
  );
  const [detailLoading, setDetailLoading] = useState(false);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [filters, setFilters] = useState({
    search: '',
    status: '',
    payment_method: '',
    room_id: '',
    date: '',
    tab: '',
    page: 1,
  });
  const [view, setView] = useState('calendar');
  const [roomChoice, setRoomChoice] = useState('');
  const [calendarDate, setCalendarDate] = useState(() => bookingDay());
  const [revision, refreshGrid] = useState(0);
  const [now, setNow] = useState(Date.now);
  const defaultRoom =
    catalog?.rooms.find((r) => r.type === 'meeting') ?? catalog?.rooms[0];
  const calendarRoom = roomChoice || String(defaultRoom?.id ?? '');
  useEffect(() => {
    if (view !== 'calendar') return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, [view]);
  const [calendar, setCalendar] = useState<{
    key: string;
    slots: Array<{
      start_minute: number;
      end_minute: number;
      state: string;
      booking_id?: number;
    }>;
  } | null>(null);
  const [editor, setEditor] = useState<'new' | 'edit' | 'block' | null>(null);
  useEffect(() => {
    if (writable && new URLSearchParams(location.search).get('new') === '1') {
      setEditor('new');
      history.replaceState(history.state, '', location.pathname);
    }
  }, [writable]);
  const [initialSlot, setInitialSlot] = useState<
    Segment & { room_id: number }
  >();
  const [action, setAction] = useState('');
  const [refundHours, setRefundHours] = useState<boolean | null>(null);
  const [refundWindowExpired, setRefundWindowExpired] = useState(false);
  const [actionError, setActionError] = useState('');
  const [note, setNote] = useState('');
  const actionNoteRef = useRef<HTMLTextAreaElement>(null);
  const [invoiceParty, setInvoiceParty] = useState<GuestInvoiceParty>({
    profile_type: 'individual',
    legal_form: null,
    values: {},
    email: '',
  });
  const [amount, setAmount] = useState(30);
  const [hoursType, setHoursType] = useState('debit');
  const [hoursHistory, setHoursHistory] = useState<Awaited<
    ReturnType<typeof operations.hours>
  > | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [listLoading, setListLoading] = useState(true);
  const [calendarLoading, setCalendarLoading] = useState(false);
  const listRequest = useRef(0);
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const selection = useRef(0);
  const load = useCallback(async () => {
    const sequence = ++listRequest.current;
    if (view === 'calendar') {
      refreshGrid((n) => n + 1);
      return;
    }
    setListLoading(true);
    const query = filtersRef.current;
    try {
      const next = await operations.bookings(query);
      if (sequence !== listRequest.current || query !== filtersRef.current)
        return;
      const lastPage = Math.max(1, Math.ceil(next.total / next.per_page));
      if (query.page > lastPage) {
        setFilters((current) => ({ ...current, page: lastPage }));
        return;
      }
      setList(next);
      setError('');
    } catch (e) {
      if (sequence === listRequest.current) setError(getErrorMessage(e));
    } finally {
      if (sequence === listRequest.current) setListLoading(false);
    }
  }, [view]);
  useEffect(() => {
    if (view === 'calendar') {
      ++listRequest.current;
      return;
    }
    const timer = window.setTimeout(() => void load(), 220);
    return () => window.clearTimeout(timer);
  }, [load, filters, view]);
  useAutoRefresh(load);
  useEffect(() => {
    void operations
      .catalog()
      .then(setCatalog)
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    const readQueue = () => {
      const requestedTab =
        new URLSearchParams(window.location.search).get('tab') || '';
      const tab = ['pending', 'kiosk', 'conflicts', 'history'].includes(
        requestedTab,
      )
        ? requestedTab
        : '';
      setView(
        tab || new URLSearchParams(location.search).get('view') === 'list'
          ? 'list'
          : 'calendar',
      );
      setList(null);
      setFilters((current) => ({
        ...current,
        tab,
        room_id: '',
        date: '',
        page: 1,
      }));
    };
    const onPopState = () => readQueue();
    readQueue();
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const id = Number(query.get('id'));
    if (id) {
      selection.current = id;
      setSelectedBookingId(id);
      setDetailLoading(true);
      void operations
        .booking(id)
        .then((next) => {
          if (selection.current === id) setDetail(next);
        })
        .catch((e) => {
          if (selection.current === id) setError(getErrorMessage(e));
        })
        .finally(() => {
          if (selection.current === id) setDetailLoading(false);
        });
    }
  }, []);
  useEffect(() => {
    let active = true;
    if (view === 'calendar' && calendarRoom && calendarDate) {
      const key = `${calendarRoom}/${calendarDate}`;
      setCalendarLoading(true);
      void request<{
        slots: Array<{
          start_minute: number;
          end_minute: number;
          state: string;
          booking_id?: number;
        }>;
      }>(
        '/admin/booking-requests/availability' +
          params({ room_id: calendarRoom, date: calendarDate }),
      )
        .then((next) => {
          if (active) {
            setCalendar({ ...next, key });
            setError('');
          }
        })
        .catch((e) => {
          if (active) {
            setCalendar(null);
            setError(getErrorMessage(e));
          }
        })
        .finally(() => {
          if (active) setCalendarLoading(false);
        });
    } else setCalendarLoading(false);
    return () => {
      active = false;
    };
  }, [view, calendarRoom, calendarDate, revision]);
  const visibleCalendar =
    calendar?.key === `${calendarRoom}/${calendarDate}` ? calendar : null;
  const startsAt = (minute: number) =>
    Date.parse(calendarDate + 'T00:00:00+03:00') + minute * 60000;
  const upcoming = visibleCalendar?.slots.find(
    (slot) =>
      slot.state === 'free' &&
      !slot.booking_id &&
      startsAt(slot.start_minute) > now,
  );
  const switchView = (next: 'calendar' | 'list', tab = filters.tab) => {
    const url = new URL(location.href);
    url.searchParams.delete('id');
    if (next === 'list' && tab) url.searchParams.set('tab', tab);
    else url.searchParams.delete('tab');
    if (next === 'list' && !tab) url.searchParams.set('view', 'list');
    else url.searchParams.delete('view');
    window.history.replaceState(window.history.state, '', url);
    setError('');
    setView(next);
  };
  const showQueue = (tab: string, room_id = '', date = '') => {
    switchView('list', tab);
    setList(null);
    setFilters({
      tab,
      room_id,
      date,
      search: '',
      status: '',
      payment_method: '',
      page: 1,
    });
  };
  const open = async (id: number) => {
    selection.current = id;
    setSelectedBookingId(id);
    setDetail((current) => (current?.booking.id === id ? current : null));
    setDetailLoading(true);
    try {
      const next = await operations.booking(id);
      if (selection.current !== id) return;
      setDetail(next);
      setHoursHistory(null);
      setInvoiceParty({
        profile_type: next.booking.profile_type ?? 'individual',
        legal_form: next.booking.legal_form ?? null,
        values: {},
        email: '',
      });
    } catch (e) {
      toast(getErrorMessage(e), 'error');
    } finally {
      if (selection.current === id) setDetailLoading(false);
    }
  };
  const closeDetail = () => {
    selection.current = 0;
    setSelectedBookingId(null);
    setDetail(null);
    setHoursHistory(null);
    setAction('');
    setNote('');
  };
  const closeAction = () => {
    if (busy) return;
    setAction('');
    setNote('');
    setActionError('');
  };
  const refundDeadline = Date.parse(
    detail?.booking.cancellation_deadline ?? '',
  );
  const canRefundHours = !refundWindowExpired && Date.now() <= refundDeadline;
  const refundableHours = detail?.refundable_hours_min ?? 0;
  useEffect(() => {
    if (action !== 'cancel' || !Number.isFinite(refundDeadline)) return;
    const remaining = refundDeadline - Date.now();
    if (remaining < 0 || remaining >= 2_147_483_647) return;
    const timer = window.setTimeout(
      () => setRefundWindowExpired(true),
      remaining + 1,
    );
    return () => window.clearTimeout(timer);
  }, [action, refundDeadline]);
  const run = async () => {
    if (!detail || busy || !writable) return;
    const refundRequested =
      action === 'cancel' &&
      refundableHours > 0 &&
      Date.now() <= refundDeadline &&
      refundHours === true;
    let hoursReturned = 0;
    setActionError('');
    setBusy(true);
    try {
      if (
        action === 'hours' &&
        detail.booking.resource_profile_id &&
        detail.hours_account
      ) {
        await command(
          `/admin/resident-hours/${detail.booking.resource_profile_id}/adjustments`,
          {
            amount_min: amount,
            type: hoursType,
            reason: note,
            revision: detail.hours_account.revision,
            booking_id: detail.booking.id,
          },
        );
        await open(detail.booking.id);
      } else {
        const result = await command<BookingDetail>(
          `/admin/booking-requests/${detail.booking.id}/${action}`,
          {
            revision: detail.booking.revision,
            note,
            reason: note,
            comment_admin: note,
            ...(action === 'cancel' && { refund_hours: refundRequested }),
            ...(action === 'issue-invoice' &&
            detail.booking.requisites_complete === false
              ? { invoice_party: guestInvoicePayload(invoiceParty) }
              : {}),
          },
        );
        if (result.booking) {
          setDetail(result);
          if (refundRequested)
            hoursReturned = refundableHours - result.refundable_hours_min;
        } else await open(detail.booking.id);
      }
      setAction('');
      setNote('');
      await load();
      toast(
        action === 'send-payment-link'
          ? 'Отправка ссылки поставлена в очередь'
          : action === 'cancel'
            ? hoursReturned > 0
              ? `Бронь отменена. На баланс возвращено ${hoursReturned} мин.`
              : refundableHours > 0
                ? 'Бронь отменена. Часы не возвращены.'
                : 'Бронь отменена.'
            : 'Изменения сохранены',
        'success',
      );
    } catch (e) {
      setActionError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const b = detail?.booking;
  const cancellationReasons =
    b?.payment_status === 'unpaid'
      ? [...cancellationTemplates, unpaidCancellationTemplate]
      : cancellationTemplates;
  const firstSlot = b?.segments
    .slice()
    .sort(
      (a, b) => a.date.localeCompare(b.date) || a.start_minute - b.start_minute,
    )[0];
  const cancellationClosed =
    Date.parse(b?.cancellation_deadline ?? '') <= Date.now();
  const paymentConfirmation =
    b?.payment_method === 'cash'
      ? 'Подтвердить получение наличных'
      : b?.payment_method === 'invoice'
        ? 'Подтвердить оплату по счёту'
        : 'Подтвердить получение оплаты';
  const actionTitle =
    (
      {
        'resolve-attention': 'Зафиксировать решение конфликта',
        confirm: 'Подтвердить бронирование',
        'mark-paid': paymentConfirmation,
        cancel: 'Отменить бронирование',
        comment: 'Комментарий администратора',
        hours: 'Корректировка часов',
        'issue-invoice': 'Выставить счёт',
        'send-invoice': 'Отправить счёт заказчику',
        'send-payment-link': 'Отправить ссылку на оплату заказчику',
      } as Record<string, string>
    )[action] ?? '';
  const requiresReason = ['cancel', 'hours', 'resolve-attention'].includes(
    action,
  );
  const showList = !selectedBookingId && !editor;
  const hasFilters = !!(
    filters.search ||
    filters.status ||
    filters.payment_method ||
    filters.room_id ||
    filters.date
  );
  const resetFilters = () =>
    setFilters((current) => ({
      ...current,
      search: '',
      status: '',
      payment_method: '',
      room_id: '',
      date: '',
      page: 1,
    }));
  return (
    <AdminLayout
      compactHeader={showList}
      title={
        editor === 'new'
          ? 'Новая заявка'
          : editor === 'block'
            ? 'Блокировка времени'
            : editor === 'edit'
              ? `Редактирование ${b?.number || 'бронирования'}`
              : selectedBookingId
                ? `Заявка ${b?.number || selectedBookingId}`
                : 'Бронирования'
      }
      actions={
        showList ? (
          <>
            <button
              className="btn btn-secondary"
              disabled={!writable}
              onClick={() => {
                setInitialSlot(undefined);
                setEditor('block');
              }}
            >
              <Ban size={16} />
              Блокировка
            </button>
            <button
              className="btn btn-primary"
              disabled={!writable}
              onClick={() => {
                setInitialSlot(undefined);
                setEditor('new');
              }}
            >
              <Plus size={17} />
              Новая заявка
            </button>
          </>
        ) : undefined
      }
    >
      {showList && (
        <div className="operations-page operations-page--bookings">
          {counts && !writable && (
            <p className="operations-notice" role="status">
              {counts.mode === 'paused'
                ? 'Приём изменений временно приостановлен.'
                : 'Раздел готовится к подключению. Заявки пока обрабатываются на сайте.'}
            </p>
          )}
          <section
            className="operations-controls"
            aria-label="Очереди и фильтры бронирований"
          >
            <div className="operations-controls__top">
              <OperationsQueueTabs
                label="Очереди бронирований"
                active={view === 'list' ? filters.tab : 'calendar'}
                items={[
                  {
                    value: 'pending',
                    label: 'Требуют действий',
                    count: counts?.bookings,
                  },
                  { value: '', label: 'Все заявки' },
                  { value: 'kiosk', label: 'С киоска' },
                  { value: 'conflicts', label: 'Конфликты' },
                  { value: 'history', label: 'История' },
                ]}
                onChange={(tab) => showQueue(tab)}
              />
              <div
                className="operations-view"
                role="group"
                aria-label="Вид бронирований"
              >
                <button
                  type="button"
                  aria-pressed={view === 'list'}
                  onClick={() => switchView('list')}
                >
                  <List size={15} />
                  Список
                </button>
                <button
                  type="button"
                  aria-pressed={view === 'calendar'}
                  onClick={() => switchView('calendar')}
                >
                  <CalendarDays size={15} />
                  Занятость
                </button>
                <button
                  type="button"
                  aria-label="Обновить бронирования"
                  title="Обновить бронирования"
                  onClick={() => void load()}
                >
                  <RefreshCw size={15} aria-hidden="true" />
                </button>
              </div>
            </div>
            {view === 'list' && (
              <>
                <OperationsFilters
                  kind="bookings"
                  activeCount={
                    [
                      filters.room_id,
                      filters.date,
                      filters.status,
                      filters.payment_method,
                    ].filter(Boolean).length
                  }
                  search={
                    <OperationsFilter label="Поиск">
                      <span className="operations-search">
                        <Search size={16} aria-hidden="true" />
                        <input
                          aria-label="Поиск заявок"
                          className="input"
                          placeholder="Номер, имя, телефон или почта"
                          value={filters.search}
                          onChange={(e) =>
                            setFilters((f) => ({
                              ...f,
                              search: e.target.value,
                              page: 1,
                            }))
                          }
                        />
                      </span>
                    </OperationsFilter>
                  }
                >
                  <OperationsFilter label="Помещение">
                    <select
                      aria-label="Помещение"
                      className="input"
                      value={filters.room_id}
                      onChange={(e) =>
                        setFilters((f) => ({
                          ...f,
                          room_id: e.target.value,
                          page: 1,
                        }))
                      }
                    >
                      <option value="">Все помещения</option>
                      {catalog?.rooms.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.title} · {r.business_center?.name}
                        </option>
                      ))}
                    </select>
                  </OperationsFilter>
                  <OperationsFilter label="Дата">
                    <input
                      aria-label="Дата бронирования"
                      className="input"
                      type="date"
                      value={filters.date}
                      onChange={(e) =>
                        setFilters((f) => ({
                          ...f,
                          date: e.target.value,
                          page: 1,
                        }))
                      }
                    />
                  </OperationsFilter>
                  <OperationsFilter label="Статус">
                    <select
                      aria-label="Статус бронирования"
                      className="input"
                      value={filters.status}
                      onChange={(e) =>
                        setFilters((f) => ({
                          ...f,
                          status: e.target.value,
                          page: 1,
                        }))
                      }
                    >
                      <option value="">Все статусы</option>
                      {Object.entries(list?.statuses || {}).map(
                        ([v, label]) => (
                          <option key={v} value={v}>
                            {label}
                          </option>
                        ),
                      )}
                    </select>
                  </OperationsFilter>
                  <OperationsFilter label="Способ оплаты">
                    <select
                      aria-label="Способ оплаты"
                      className="input"
                      value={filters.payment_method}
                      onChange={(e) =>
                        setFilters((f) => ({
                          ...f,
                          payment_method: e.target.value,
                          page: 1,
                        }))
                      }
                    >
                      <option value="">Все способы оплаты</option>
                      {Object.entries(paymentLabels).map(([v, label]) => (
                        <option key={v} value={v}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </OperationsFilter>
                </OperationsFilters>
                {hasFilters && (
                  <div className="operations-filter-summary">
                    <span>Применены фильтры</span>
                    <button
                      type="button"
                      className="operations-reset"
                      onClick={resetFilters}
                    >
                      <RotateCcw size={13} />
                      Сбросить фильтры
                    </button>
                  </div>
                )}
              </>
            )}
          </section>
          {error && <PageError message={error} onRetry={load} />}
          {view === 'calendar' && (
            <section
              className="booking-calendar-panel"
              aria-label="Занятость помещения"
              aria-busy={calendarLoading}
            >
              <div className="booking-calendar-toolbar">
                <select
                  aria-label="Помещение календаря"
                  className="input booking-room-choice"
                  value={calendarRoom}
                  onChange={(event) => setRoomChoice(event.target.value)}
                >
                  {catalog?.rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.title}
                      {r.business_center?.name &&
                        ' · ' + r.business_center.name}
                    </option>
                  ))}
                </select>
                <div className="booking-date-choice">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    aria-label="Предыдущий день"
                    disabled={!calendarDate}
                    onClick={() =>
                      setCalendarDate(shiftBookingDay(calendarDate, -1))
                    }
                  >
                    <ChevronLeft size={18} />
                  </button>
                  <input
                    type="date"
                    className="input"
                    aria-label="Дата календаря"
                    value={calendarDate}
                    onChange={(event) =>
                      setCalendarDate(event.target.value || bookingDay())
                    }
                  />
                  <button
                    type="button"
                    className="btn btn-secondary"
                    aria-label="Следующий день"
                    disabled={!calendarDate}
                    onClick={() =>
                      setCalendarDate(shiftBookingDay(calendarDate, 1))
                    }
                  >
                    <ChevronRight size={18} />
                  </button>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setCalendarDate(bookingDay())}
                >
                  Сегодня
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() =>
                    setCalendarDate(shiftBookingDay(bookingDay(), 1))
                  }
                >
                  Завтра
                </button>
                <button
                  type="button"
                  className="operations-reset"
                  title="Сбросить календарь"
                  aria-label="Сбросить календарь"
                  onClick={() => {
                    setRoomChoice('');
                    setCalendarDate(bookingDay());
                  }}
                >
                  <RotateCcw size={16} />
                </button>
              </div>
              {calendarDate && (
                <div
                  className="booking-week grid grid-cols-7 gap-1"
                  aria-label="Дни недели"
                >
                  {Array.from({ length: 7 }, (_, i) =>
                    shiftBookingDay(
                      calendarDate,
                      i -
                        ((new Date(calendarDate + 'T12:00:00Z').getUTCDay() +
                          6) %
                          7),
                    ),
                  ).map((day) => (
                    <button
                      type="button"
                      key={day}
                      aria-pressed={day === calendarDate}
                      className={
                        'btn text-sm ' +
                        (day === calendarDate ? 'btn-primary' : 'btn-secondary')
                      }
                      onClick={() => setCalendarDate(day)}
                    >
                      <span>
                        {new Date(day + 'T12:00:00Z').toLocaleDateString(
                          'ru-RU',
                          { weekday: 'short', timeZone: 'Europe/Moscow' },
                        )}
                      </span>
                      <strong>{Number(day.slice(-2))}</strong>
                    </button>
                  ))}
                </div>
              )}
              {calendarLoading && !visibleCalendar ? (
                <p className="text-[var(--muted)]" role="status">
                  Загрузка занятости…
                </p>
              ) : !visibleCalendar ? (
                <p className="text-[var(--muted)]">
                  {calendarRoom && calendarDate
                    ? 'Не удалось загрузить занятость. Повторите загрузку.'
                    : 'Выберите помещение и дату.'}
                </p>
              ) : (
                <>
                  <div className="booking-calendar-summary">
                    <span>
                      {upcoming
                        ? 'Ближайшее свободное время — ' +
                          clock(upcoming.start_minute) +
                          ' МСК'
                        : 'Свободного времени на этот день больше нет'}
                    </span>
                    {!upcoming && (
                      <button
                        className="operations-reset"
                        onClick={() =>
                          setCalendarDate(shiftBookingDay(calendarDate, 1))
                        }
                      >
                        На следующий день <ChevronRight size={15} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="operations-reset"
                      onClick={() => showQueue('', calendarRoom, calendarDate)}
                    >
                      Заявки за день <List size={15} />
                    </button>
                  </div>
                  <div className="booking-calendar-grid">
                    {visibleCalendar.slots.map((slot) => {
                      const start = clock(slot.start_minute);
                      const free = slot.state === 'free' && !slot.booking_id;
                      const past = free && startsAt(slot.start_minute) <= now;
                      const canCreate = free && writable && !past;
                      const label = past
                        ? 'Прошло'
                        : calendarLabels[slot.state] || slot.state;
                      const description =
                        start + '–' + clock(slot.end_minute) + ' · ' + label;
                      return (
                        <button
                          key={slot.start_minute}
                          type="button"
                          className="booking-calendar-slot"
                          data-state={past ? 'past' : slot.state}
                          data-nearest={slot === upcoming}
                          title={description}
                          aria-label={description}
                          disabled={!slot.booking_id && !canCreate}
                          onClick={() => {
                            if (slot.booking_id) {
                              void open(slot.booking_id);
                              return;
                            }
                            if (
                              !canCreate ||
                              startsAt(slot.start_minute) <= Date.now()
                            )
                              return;
                            setInitialSlot({
                              room_id: Number(calendarRoom),
                              date: calendarDate,
                              start_minute: slot.start_minute,
                              end_minute: slot.end_minute,
                            });
                            setEditor('new');
                          }}
                        >
                          <strong>
                            {start}–{clock(slot.end_minute)}
                          </strong>
                          <span>{label}</span>
                        </button>
                      );
                    })}
                  </div>
                  {!visibleCalendar.slots.length && (
                    <p className="booking-secondary">
                      На эту дату нет рабочих интервалов.
                    </p>
                  )}
                </>
              )}
            </section>
          )}
          {view === 'list' && (
            <BookingRequestsList
              queueTitle={
                filters.tab === 'pending' ? 'Требуют действий' : undefined
              }
              list={list}
              loading={listLoading}
              page={filters.page}
              onPage={(page) => setFilters((f) => ({ ...f, page }))}
              onOpen={(id) => void open(id)}
              onReset={hasFilters ? resetFilters : undefined}
            />
          )}
        </div>
      )}
      {!!selectedBookingId && !editor && (
        <section
          className="booking-workspace"
          aria-label="Карточка бронирования"
        >
          <button
            type="button"
            className="btn btn-secondary booking-workspace__back"
            onClick={closeDetail}
          >
            <ArrowLeft size={16} /> К бронированиям
          </button>
          {detailLoading && !detail && (
            <div className="card p-6" role="status">
              Загрузка заявки…
            </div>
          )}
          {!detailLoading && !detail && (
            <div className="card p-6" role="alert">
              Не удалось открыть заявку. Вернитесь к списку и попробуйте снова.
            </div>
          )}
          {b && detail && (
            <div className="booking-detail booking-workspace__content card space-y-5">
              <BookingOverview booking={b} />
              {b.room?.type === 'meeting' &&
                b.cancellation_deadline &&
                firstSlot && (
                  <details className="booking-history">
                    <summary>Правила для заказчика</summary>
                    <BookingKeyRules
                      date={firstSlot.date}
                      startMinute={firstSlot.start_minute}
                    />
                  </details>
                )}
              {!!b.services.length && (
                <div>
                  <h3 className="font-semibold mb-2">Дополнительные услуги</h3>
                  {b.services.map((s) => (
                    <p key={s.service_id} className="text-sm">
                      {s.name} × {s.quantity} · {money(s.total_amount_minor)}
                    </p>
                  ))}
                </div>
              )}
              {b.comment_client && (
                <div>
                  <h3 className="font-semibold">Комментарий заказчика</h3>
                  <p className="text-sm whitespace-pre-wrap">
                    {b.comment_client}
                  </p>
                </div>
              )}
              {b.comment_admin && (
                <div>
                  <h3 className="font-semibold">Комментарий администратора</h3>
                  <p className="text-sm whitespace-pre-wrap">
                    {b.comment_admin}
                  </p>
                </div>
              )}
              <div className="booking-detail-actions">
                {canBookingAction(b.status, 'confirm') &&
                  (b.payment_method === 'postpay' ||
                    b.payment_status === 'paid') && (
                    <>
                      <button
                        className="btn btn-success"
                        disabled={!writable || busy}
                        onClick={() => setAction('confirm')}
                      >
                        <Check className="w-4 h-4" />
                        Подтвердить бронирование
                      </button>
                    </>
                  )}
                {(canBookingAction(b.status, 'mark-paid') ||
                  (b.status === 'cancelled' &&
                    b.payment_method === 'invoice' &&
                    !!b.invoice_id)) &&
                  finance &&
                  b.payment_status !== 'paid' &&
                  ['cash', 'invoice', 'postpay'].includes(b.payment_method) && (
                    <button
                      className="btn btn-secondary"
                      disabled={!writable}
                      onClick={() => setAction('mark-paid')}
                    >
                      <Wallet className="w-4 h-4" />
                      Зафиксировать оплату
                    </button>
                  )}
                {canBookingAction(b.status, 'edit') && (
                  <button
                    className="btn btn-secondary"
                    disabled={!writable}
                    onClick={() => setEditor('edit')}
                  >
                    <Pencil className="w-4 h-4" />
                    Изменить
                  </button>
                )}
                {canBookingAction(b.status, 'cancel') && (
                  <button
                    className="btn btn-danger"
                    disabled={!writable}
                    onClick={() => {
                      setRefundHours(null);
                      setRefundWindowExpired(false);
                      setAction('cancel');
                    }}
                  >
                    Отменить бронь
                  </button>
                )}
                <button
                  className="btn btn-secondary"
                  disabled={!writable}
                  onClick={() => {
                    setAction('comment');
                    setNote(b.comment_admin);
                  }}
                >
                  Комментарий
                </button>
                {canBookingAction(
                  b.status,
                  'resolve-attention',
                  b.requires_attention,
                ) &&
                  finance && (
                    <button
                      className="btn btn-secondary"
                      disabled={!writable}
                      onClick={() => setAction('resolve-attention')}
                    >
                      Конфликт разобран
                    </button>
                  )}
                <Link
                  className="btn btn-secondary"
                  href={`/admin/service-requests?booking_id=${b.id}`}
                >
                  Связанные обращения
                </Link>
              </div>
              {finance && (
                <div className="flex flex-wrap gap-2">
                  {b.status === 'hold' && (
                    <button
                      className="btn btn-secondary"
                      disabled={!writable}
                      onClick={() => setAction('send-payment-link')}
                    >
                      Отправить ссылку на оплату
                    </button>
                  )}
                  {!detail.invoice ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled
                        aria-describedby="invoice-unavailable"
                      >
                        Выставить счёт
                      </button>
                      <span
                        id="invoice-unavailable"
                        className="text-sm text-[var(--muted)]"
                      >
                        Пока недоступно
                      </span>
                    </div>
                  ) : (
                    <>
                      <button
                        className="btn btn-secondary"
                        onClick={() =>
                          void operations
                            .download(
                              `/admin/booking-requests/${b.id}/invoice.pdf`,
                              `Счёт-${detail.invoice!.invoice_no}.pdf`,
                            )
                            .catch((e) => toast(getErrorMessage(e), 'error'))
                        }
                      >
                        <Download className="w-4 h-4" />
                        Счёт №{detail.invoice.invoice_no}
                      </button>
                      <button
                        className="btn btn-secondary"
                        disabled={!writable}
                        onClick={() => setAction('send-invoice')}
                      >
                        Отправить счёт
                      </button>
                    </>
                  )}
                </div>
              )}
              {detail.hours_account && (
                <div className="booking-detail-section">
                  <h3 className="font-semibold">
                    Баланс часов: {detail.hours_account.balance_min} мин
                  </h3>
                  <p className="text-xs text-[var(--muted)]">
                    {detail.hours_account.accrual_date} —{' '}
                    {detail.hours_account.expires_date}
                  </p>
                  <div className="flex gap-2 mt-3">
                    {canAdjust && (
                      <button
                        className="btn btn-secondary text-sm"
                        disabled={!writable}
                        onClick={() => setAction('hours')}
                      >
                        Списать / вернуть часы
                      </button>
                    )}
                    <button
                      className="btn btn-secondary text-sm"
                      onClick={() =>
                        void operations
                          .hours(b.resource_profile_id!)
                          .then(setHoursHistory)
                          .catch((e) => toast(getErrorMessage(e), 'error'))
                      }
                    >
                      История баланса
                    </button>
                  </div>
                  {hoursHistory && (
                    <ul className="mt-3 space-y-2 max-h-52 overflow-auto">
                      {hoursHistory.history.map((h) => (
                        <li
                          key={h.id}
                          className="text-sm border-b border-[var(--border)] pb-2"
                        >
                          {operationDate(h.created_at)} ·{' '}
                          {h.type === 'debit' ? '−' : '+'}
                          {h.amount_min} мин · Остаток {h.balance_after_min}
                          <p className="text-[var(--muted)]">{h.comment}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              <AdminModal
                open={!!action}
                title={actionTitle}
                onClose={closeAction}
              >
                <div className="space-y-4">
                  <p className="text-sm text-[var(--muted)]">
                    Заявка {b.number}
                  </p>
                  {action === 'mark-paid' &&
                    b.source === 'kiosk' &&
                    b.payment_method === 'cash' && (
                      <p className="text-sm text-[var(--muted)]">
                        Заявка с киоска не удерживает время. При подтверждении
                        оплаты Pass заново проверит доступность интервала.
                      </p>
                    )}
                  {action === 'issue-invoice' &&
                    b.guest &&
                    b.requisites_complete === false && (
                      <GuestInvoiceFields
                        value={invoiceParty}
                        onChange={setInvoiceParty}
                      />
                    )}
                  {action === 'cancel' && (
                    <div className="space-y-2 text-sm text-[var(--muted)]">
                      {cancellationClosed && (
                        <p>Срок самостоятельной отмены для заказчика истёк.</p>
                      )}
                      {refundableHours > 0 && !canRefundHours && (
                        <p>
                          Списанные часы не вернутся. Для возврата нужно не
                          меньше двух часов до начала брони.
                        </p>
                      )}
                      {refundableHours > 0 && canRefundHours && (
                        <fieldset className="space-y-2" disabled={busy}>
                          <legend className="mb-1 font-medium">
                            Вернуть на баланс резидента {refundableHours} мин?
                          </legend>
                          <label className="flex items-center gap-2">
                            <input
                              type="radio"
                              name="booking-refund-hours"
                              checked={refundHours === true}
                              onChange={() => setRefundHours(true)}
                            />
                            Вернуть часы
                          </label>
                          <label className="flex items-center gap-2">
                            <input
                              type="radio"
                              name="booking-refund-hours"
                              checked={refundHours === false}
                              onChange={() => setRefundHours(false)}
                            />
                            Без возврата
                          </label>
                        </fieldset>
                      )}
                      {b.payment_status === 'paid' && (
                        <p>Денежный возврат оформляется отдельно.</p>
                      )}
                    </div>
                  )}
                  {action === 'hours' && (
                    <div className="grid grid-cols-2 gap-3">
                      <select
                        aria-label="Операция с часами"
                        className="input"
                        value={hoursType}
                        onChange={(e) => setHoursType(e.target.value)}
                      >
                        <option value="debit">Списать</option>
                        <option value="credit">Вернуть по брони</option>
                      </select>
                      <input
                        aria-label="Количество минут"
                        className="input"
                        type="number"
                        min="1"
                        value={amount}
                        onChange={(e) => setAmount(Number(e.target.value))}
                      />
                    </div>
                  )}
                  {action === 'cancel' && (
                    <fieldset disabled={busy}>
                      <legend className="mb-2 text-sm">Частые причины</legend>
                      <div className="flex flex-wrap gap-2">
                        {cancellationReasons.map(({ label, reason }) => (
                          <button
                            key={label}
                            type="button"
                            className="btn btn-secondary text-sm"
                            onClick={() => setNote(reason)}
                          >
                            {label}
                          </button>
                        ))}
                        <button
                          type="button"
                          className="btn btn-secondary text-sm"
                          onClick={() => {
                            if (
                              cancellationReasons.some(
                                ({ reason }) => reason === note,
                              )
                            )
                              setNote('');
                            actionNoteRef.current?.focus();
                          }}
                        >
                          Другое
                        </button>
                      </div>
                    </fieldset>
                  )}
                  {[
                    'cancel',
                    'comment',
                    'hours',
                    'mark-paid',
                    'resolve-attention',
                  ].includes(action) && (
                    <label className="block text-sm">
                      {requiresReason ? 'Причина (обязательно)' : 'Комментарий'}
                      <textarea
                        ref={actionNoteRef}
                        className="input mt-1"
                        required={requiresReason}
                        disabled={busy}
                        rows={3}
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                      />
                    </label>
                  )}
                  {actionError && (
                    <p role="alert" className="booking-alert text-sm">
                      {actionError}
                    </p>
                  )}
                  <div className="flex flex-wrap justify-end gap-2">
                    <button
                      className="btn btn-secondary"
                      disabled={busy}
                      onClick={closeAction}
                    >
                      {action === 'cancel' ? 'Оставить бронь' : 'Закрыть'}
                    </button>
                    <button
                      className={
                        action === 'cancel'
                          ? 'btn btn-danger'
                          : action === 'confirm'
                            ? 'btn btn-success'
                            : 'btn btn-primary'
                      }
                      disabled={
                        busy ||
                        !writable ||
                        (action === 'cancel' &&
                          refundableHours > 0 &&
                          canRefundHours &&
                          refundHours === null) ||
                        (requiresReason && !note.trim()) ||
                        (action === 'hours' &&
                          (!Number.isInteger(amount) || amount < 1))
                      }
                      onClick={() => void run()}
                    >
                      {busy
                        ? 'Сохранение…'
                        : action === 'mark-paid'
                          ? 'Зафиксировать оплату'
                          : action === 'comment' || action === 'hours'
                            ? 'Сохранить'
                            : actionTitle}
                    </button>
                  </div>
                </div>
              </AdminModal>
              <details className="booking-history">
                <summary>
                  История действий <span>{detail.history.length}</span>
                </summary>
                <ul className="space-y-2 text-sm">
                  {detail.history.map((h) => (
                    <li
                      key={h.id}
                      className="border-b border-[var(--border)] pb-2"
                    >
                      {operationDate(h.created_at)} · {h.actor_label}
                      <p className="text-[var(--muted)]">
                        {h.action === 'booking.created' &&
                        h.details?.status === 'hold'
                          ? 'Создан резерв до оплаты'
                          : (
                              {
                                'booking.created': 'Заявка создана',
                                'booking.confirm': 'Бронь подтверждена',
                                'booking.mark-paid': 'Получена оплата',
                                'booking.cancelled': 'Бронь отменена',
                                'booking.completed': 'Бронь завершена',
                                'booking.edit': 'Бронь изменена',
                                'booking.transfer': 'Бронь перенесена',
                                'booking.extend': 'Бронь продлена',
                                'payment.received': 'Получена онлайн-оплата',
                                'invoice.issued': 'Выставлен счёт',
                                'booking.comment': 'Изменён комментарий',
                                'booking.blocked': 'Время заблокировано',
                              } as Record<string, string>
                            )[h.action] || 'Действие с бронированием'}
                      </p>
                      {h.action === 'booking.cancelled' &&
                        !!h.details?.hours_refunded_min && (
                          <p className="text-[var(--muted)]">
                            На баланс возвращено {h.details.hours_refunded_min}{' '}
                            мин.
                          </p>
                        )}
                    </li>
                  ))}
                </ul>
                {!detail.history.length && (
                  <p className="booking-secondary">История пока пуста.</p>
                )}
              </details>
            </div>
          )}
        </section>
      )}
      {editor && (
        <div className="booking-workspace">
          <button
            type="button"
            className="btn btn-secondary booking-workspace__back"
            onClick={() => setEditor(null)}
          >
            <ArrowLeft size={16} />
            {editor === 'edit' ? 'К заявке' : 'К бронированиям'}
          </button>
          <BookingEditor
            key={editor + (editor === 'edit' ? b?.id : '')}
            open
            embedded
            onClose={() => setEditor(null)}
            onSaved={(id) => {
              void load();
              if (id) void open(id);
            }}
            booking={editor === 'edit' ? b : undefined}
            initialSlot={editor === 'new' ? initialSlot : undefined}
            block={editor === 'block'}
          />
        </div>
      )}
    </AdminLayout>
  );
}
