'use client';

import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import {
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  CircleAlert,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  Clock3,
  Hand,
  Mail,
  QrCode,
  Settings,
  Smartphone,
  WifiOff,
} from 'lucide-react';
import { BookingChoiceButtons } from '@/components/BookingChoiceButtons';
import {
  BookingPayerFields,
  validBookingPayer,
} from '@/components/BookingPayerFields';
import { BookingRules } from '@/components/BookingRules';
import QRCode from 'react-qr-code';
import { Skeleton } from '@/components/ui/Skeleton';
import {
  ApiError,
  getErrorMessage,
  getErrorStatus,
  isNetworkError,
} from '@/lib/api';
import { normalizeRuMobilePhone } from '@/lib/phone';
import {
  kioskApi,
  kioskRangeFree,
  kioskStandbyVideoUrl,
  kioskTime,
  KioskBookingContext,
  KioskLoginChallenge,
  KioskPayment,
  KioskPaymentSetup,
  KioskPaymentStatus,
  KioskSession,
  KioskSlot,
  KioskStatus,
} from '@/lib/kiosk';
import {
  BookingDraft,
  BookingPayer,
  BookingQuote,
  BookingSubmission,
  isBookingWeekend,
  officeMoney,
  validBookingEmail,
} from '@/lib/office-services';
import { SiteBrand } from '@/components/SiteBrand';
import { useTheme } from '@/components/ThemeProvider';
import { MSTYLE_BRAND_DEFAULTS, resolveSiteIcon } from '@/lib/brand-defaults';
import { useConfig } from '@/hooks/useConfig';
import { KioskHistory } from './KioskHistory';
import {
  KioskDashboardLoading,
  KioskLoading,
  KioskScheduleLoading,
} from './KioskLoading';
import './kiosk.css';

const minutePlural = new Intl.PluralRules('ru');
const hourNumber = new Intl.NumberFormat('ru', { maximumFractionDigits: 2 });
function hoursLabel(minutes: number) {
  const hours = minutes / 60;
  const form = minutePlural.select(hours);
  return `${hourNumber.format(hours)} ${form === 'one' ? 'час' : form === 'many' ? 'часов' : 'часа'}`;
}
function durationLabel(minutes: number) {
  const form = minutePlural.select(minutes);
  return `${minutes} ${form === 'one' ? 'минута' : form === 'few' ? 'минуты' : 'минут'}`;
}

const DEVICE_KEY = 'pass24_kiosk_device';
const IDLE_MS = 60_000;
const STANDBY_IDLE_MS = 45_000;
const MIN_BOOKING_MINUTES = 60;
const SCHEDULE_REFRESH_MS = 15_000;
type Screen = 'status' | 'login' | 'booking' | 'payment' | 'admin' | 'history';
type BookingReceipt = {
  statusLabel: string;
  bookingNumber?: string;
  invoicePaymentDue: boolean;
  paymentConflict?: boolean;
};
function shiftBookingDate(date: string, days: number) {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}
function nextBookingDate(date: string) {
  while (isBookingWeekend(date)) date = shiftBookingDate(date, 1);
  return date;
}

const weekdayLabels = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const scheduleDayLabel = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const calendarDateLabel = new Intl.DateTimeFormat('ru-RU', {
  dateStyle: 'full',
  timeZone: 'UTC',
});
const calendarMonthLabel = new Intl.DateTimeFormat('ru-RU', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

function BookingDates({
  today,
  date,
  disabled,
  onChange,
}: {
  today: string;
  date: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const [month, setMonth] = useState<string | null>(null);
  const monthStart =
    month && month >= today.slice(0, 7) ? month : today.slice(0, 7);
  const first = new Date(`${monthStart}-01T00:00:00Z`);
  const previous = new Date(first);
  previous.setUTCMonth(first.getUTCMonth() - 1);
  const next = new Date(first);
  next.setUTCMonth(first.getUTCMonth() + 1);
  const last = new Date(+next - 86_400_000).getUTCDate();
  const offset = (first.getUTCDay() + 6) % 7;
  const calendarToggle = useRef<HTMLButtonElement>(null);
  const choose = (value: string) => {
    onChange(value);
    if (month) calendarToggle.current?.focus({ preventScroll: true });
    setMonth(null);
  };

  return (
    <div
      className="kiosk-date-picker"
      role="group"
      aria-label="Дата бронирования"
    >
      <div className="kiosk-date-current">
        <strong>
          {calendarDateLabel.format(new Date(`${date}T00:00:00Z`))}
        </strong>
        <button
          ref={calendarToggle}
          type="button"
          className="btn btn-secondary"
          disabled={disabled}
          aria-expanded={!!month}
          aria-controls="kiosk-calendar"
          onClick={() => setMonth(month ? null : date.slice(0, 7))}
        >
          <CalendarDays size={19} aria-hidden="true" /> Календарь
        </button>
      </div>
      <div className="kiosk-date-week" role="group" aria-label="Ближайшие даты">
        {Array.from({ length: 7 }, (_, index) => {
          const value = shiftBookingDate(today, index);
          const day = new Date(`${value}T00:00:00Z`);
          return (
            <button
              key={value}
              type="button"
              className="btn btn-secondary"
              disabled={disabled || isBookingWeekend(value)}
              aria-label={calendarDateLabel.format(day)}
              aria-pressed={date === value}
              onClick={() => choose(value)}
            >
              <span>
                {index === 0
                  ? 'Сегодня'
                  : index === 1
                    ? 'Завтра'
                    : weekdayLabels[(day.getUTCDay() + 6) % 7]}
              </span>
              <strong>{day.getUTCDate()}</strong>
            </button>
          );
        })}
      </div>
      {month && (
        <div id="kiosk-calendar" className="kiosk-calendar">
          <div className="kiosk-calendar-nav">
            <button
              type="button"
              className="btn btn-secondary"
              aria-label="Предыдущий месяц"
              disabled={disabled || monthStart <= today.slice(0, 7)}
              onClick={() => setMonth(previous.toISOString().slice(0, 7))}
            >
              <ChevronLeft size={20} aria-hidden="true" />
            </button>
            <strong aria-live="polite">
              {calendarMonthLabel.format(first)}
            </strong>
            <button
              type="button"
              className="btn btn-secondary"
              aria-label="Следующий месяц"
              disabled={disabled || next.getUTCFullYear() > 9999}
              onClick={() => setMonth(next.toISOString().slice(0, 7))}
            >
              <ChevronRight size={20} aria-hidden="true" />
            </button>
          </div>
          <div className="kiosk-calendar-grid">
            {weekdayLabels.map((label) => (
              <span key={label} aria-hidden="true">
                {label}
              </span>
            ))}
            {Array.from({ length: last }, (_, index) => {
              const value = `${monthStart}-${String(index + 1).padStart(2, '0')}`;
              return (
                <button
                  key={value}
                  type="button"
                  className="btn btn-secondary"
                  disabled={
                    disabled || value < today || isBookingWeekend(value)
                  }
                  style={
                    index === 0 ? { gridColumnStart: offset + 1 } : undefined
                  }
                  aria-label={calendarDateLabel.format(
                    new Date(`${value}T00:00:00Z`),
                  )}
                  aria-pressed={date === value}
                  onClick={() => choose(value)}
                >
                  {index + 1}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
function groupSchedule(slots: KioskSlot[] = []) {
  return slots.reduce<KioskSlot[]>((rows, slot) => {
    const last = rows[rows.length - 1];
    if (last?.state === slot.state && last.end_minute === slot.start_minute) {
      last.end_minute = slot.end_minute;
    } else {
      rows.push({ ...slot });
    }
    return rows;
  }, []);
}

function firstBookableSlot(slots: KioskSlot[], afterMinute = -1) {
  return slots.find((slot) => {
    if (slot.start_minute <= afterMinute || slot.state !== 'free') return false;
    const end = slots.find(
      (item) => item.end_minute >= slot.start_minute + MIN_BOOKING_MINUTES,
    );
    return !!end && kioskRangeFree(slots, slot.start_minute, end.end_minute);
  });
}
const LOGIN_METHODS = [
  {
    id: 'email',
    label: 'Почта',
    icon: Mail,
    hint: 'name@example.ru',
    type: 'text',
  },
  {
    id: 'phone',
    label: 'Телефон',
    icon: Smartphone,
    hint: '+7 (900) 000-00-00',
    type: 'tel',
  },
] as const;

function kioskPhoneInput(value: string) {
  const digits = value.replace(/\D/g, '');
  if (!digits) return '';
  const national = /^[78]/.test(digits) ? digits.slice(1) : digits;
  return `+7${national.slice(0, 10)}`;
}

function KioskPasswordRecovery({
  initialPhone,
  onBack,
  onDone,
  onWait,
}: {
  initialPhone: string;
  onBack: () => void;
  onDone: () => void;
  onWait: (seconds: number) => void;
}) {
  const [method, setMethod] = useState<'phone' | 'email'>('phone');
  const [phone, setPhone] = useState(initialPhone);
  const [email, setEmail] = useState('');
  const [step, setStep] = useState<'request' | 'waiting' | 'password'>(
    'request',
  );
  const [token, setToken] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [repeatPassword, setRepeatPassword] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [step]);
  useEffect(() => {
    if (step !== 'waiting' || !token) return;
    let active = true;
    let timer: number;
    async function check() {
      try {
        const result = await kioskApi.passwordResetStatus(token);
        if (!active) return;
        if (result.status === 'confirmed') {
          setError('');
          setMessage('');
          setStep('password');
          return;
        }
        if (result.status === 'expired') {
          setToken('');
          setMessage('');
          setError('Время подтверждения истекло. Запросите его ещё раз.');
          setStep('request');
          return;
        }
        setError('');
      } catch {
        if (!active) return;
        setError('Не удалось проверить подтверждение. Повторяем запрос…');
      }
      timer = window.setTimeout(check, 3000);
    }
    timer = window.setTimeout(check, 1000);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [step, token]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || step === 'waiting') return;
    setError('');
    const normalized = normalizeRuMobilePhone(phone);
    if (step === 'request' && method === 'phone' && !normalized) {
      setError('Введите мобильный номер полностью.');
      return;
    }
    if (step === 'password' && password !== repeatPassword) {
      setError('Пароли не совпадают.');
      return;
    }
    setBusy(true);
    try {
      if (step === 'request') {
        const result = await kioskApi.requestPasswordReset(
          method === 'phone' ? { phone: normalized! } : { email: email.trim() },
        );
        setMessage(result.message);
        if (result.recoveryChannel === 'phone' && result.resetToken) {
          onWait(180);
          setToken(result.resetToken);
          setStep('waiting');
        }
        if (result.recoveryChannel === 'email') {
          onWait(180);
          setStep('password');
        }
      } else {
        await kioskApi.confirmPasswordReset({
          ...(token ? { resetToken: token } : { email: email.trim(), code }),
          password,
          passwordConfirm: repeatPassword,
        });
        onDone();
      }
    } catch (reason) {
      setError(getErrorMessage(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="kiosk-panel kiosk-login kiosk-stack">
      <button
        className="kiosk-back"
        onClick={() => {
          if (step === 'request') onBack();
          else {
            setStep('request');
            setToken('');
            setCode('');
            setPassword('');
            setRepeatPassword('');
            setMessage('');
            setError('');
          }
        }}
      >
        <ArrowLeft size={20} aria-hidden="true" /> Назад
      </button>
      <h1 ref={heading} tabIndex={-1}>
        Восстановление пароля
      </h1>
      {step === 'request' && (
        <div
          className="kiosk-recovery-methods"
          role="group"
          aria-label="Способ восстановления"
        >
          {(['phone', 'email'] as const).map((item) => (
            <button
              key={item}
              type="button"
              className="btn btn-secondary"
              aria-pressed={method === item}
              disabled={busy}
              onClick={() => {
                setMethod(item);
                setMessage('');
                setError('');
              }}
            >
              {item === 'phone' ? 'По телефону' : 'По почте'}
            </button>
          ))}
        </div>
      )}
      <form className="kiosk-stack" onSubmit={submit} autoComplete="off">
        {step === 'request' &&
          (method === 'phone' ? (
            <label>
              Телефон
              <input
                className="input"
                type="tel"
                placeholder="+7 (900) 000-00-00"
                required
                value={phone}
                disabled={busy}
                onChange={(event) =>
                  setPhone(kioskPhoneInput(event.target.value))
                }
              />
            </label>
          ) : (
            <label>
              Почта
              <input
                className="input"
                type="email"
                required
                value={email}
                disabled={busy}
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
          ))}
        {step === 'password' && (
          <>
            {method === 'email' && (
              <label>
                Код из письма
                <input
                  className="input"
                  inputMode="numeric"
                  pattern="[0-9]{4}"
                  maxLength={4}
                  required
                  value={code}
                  disabled={busy}
                  onChange={(event) =>
                    setCode(event.target.value.replace(/\D/g, ''))
                  }
                />
              </label>
            )}
            <label>
              Новый пароль
              <input
                className="input"
                type="password"
                minLength={6}
                autoComplete="new-password"
                required
                value={password}
                disabled={busy}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            <label>
              Повторите пароль
              <input
                className="input"
                type="password"
                minLength={6}
                autoComplete="new-password"
                required
                value={repeatPassword}
                disabled={busy}
                onChange={(event) => setRepeatPassword(event.target.value)}
              />
            </label>
          </>
        )}
        {message && (
          <p role="status" className="kiosk-muted">
            {message}
          </p>
        )}
        {error && (
          <p role="alert" className="kiosk-error">
            {error}
          </p>
        )}
        {step !== 'waiting' && (
          <button className="btn btn-primary" disabled={busy}>
            {busy
              ? 'Подождите…'
              : step === 'request'
                ? 'Отправить подтверждение'
                : 'Сохранить пароль'}
          </button>
        )}
      </form>
    </section>
  );
}

function LoginForm({
  admin,
  deviceToken,
  onLogin,
  onCancel,
  onWait,
}: {
  admin: boolean;
  deviceToken: string;
  onLogin: (session: KioskSession) => void;
  onCancel: () => void;
  onWait: (seconds: number) => void;
}) {
  const [method, setMethod] = useState<(typeof LOGIN_METHODS)[number]>(
    LOGIN_METHODS[0],
  );
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [sms, setSms] = useState(false);
  const [smsSent, setSmsSent] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [recover, setRecover] = useState(false);
  const [register, setRegister] = useState(false);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [qr, setQr] = useState<KioskLoginChallenge | null>(null);
  const passwordHeading = useRef<HTMLHeadingElement>(null);
  const returningFromQr = useRef(false);
  const active = useRef(true);
  const loginValue =
    method.id === 'phone' ? normalizeRuMobilePhone(login) : login.trim();
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    if (qr || register || !returningFromQr.current) return;
    returningFromQr.current = false;
    passwordHeading.current?.focus({ preventScroll: true });
  }, [qr, register]);
  async function startQr() {
    if (busy) return;
    setBusy(true);
    setPassword('');
    setError('');
    try {
      const challenge = await kioskApi.startLogin(deviceToken);
      if (active.current) {
        setQr(challenge);
        onWait(75);
      }
    } catch (e) {
      if (active.current) setError(getErrorMessage(e));
    } finally {
      if (active.current) setBusy(false);
    }
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !loginValue) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (sms && !smsSent) {
        const result = await kioskApi.requestSms(deviceToken, loginValue);
        if (active.current) {
          setMobile(result.channel === 'mobile');
          setSmsSent(true);
          onWait(120);
        }
      } else {
        const result = sms
          ? await kioskApi.confirmSms(deviceToken, loginValue, password, mobile)
          : await kioskApi.login(deviceToken, loginValue, password);
        if (active.current) onLogin(result);
      }
    } catch (e) {
      if (active.current) {
        if (sms && !smsSent && getErrorStatus(e) === 503) setSms(false);
        setError(getErrorMessage(e));
      }
    } finally {
      if (active.current) {
        setPassword('');
        setBusy(false);
      }
    }
  }
  if (register)
    return (
      <section className="kiosk-panel kiosk-login kiosk-stack">
        <button
          type="button"
          className="kiosk-back"
          onClick={() => {
            returningFromQr.current = true;
            setRegister(false);
          }}
        >
          <ArrowLeft size={20} aria-hidden="true" /> Назад
        </button>
        <h1 tabIndex={-1}>Регистрация в Pass</h1>
        <p>
          Отсканируйте QR-код телефоном и заполните форму регистрации. Затем
          вернитесь к киоску и войдите.
        </p>
        <div className="kiosk-qr">
          <QRCode
            value={new URL('/login?mode=register', window.location.origin).href}
            size={224}
            title="QR-код для регистрации в Pass"
          />
        </div>
      </section>
    );
  if (recover)
    return (
      <KioskPasswordRecovery
        initialPhone={method.id === 'phone' ? login : ''}
        onWait={onWait}
        onBack={() => setRecover(false)}
        onDone={() => {
          setSms(false);
          setSmsSent(false);
          setRecover(false);
          setNotice('Пароль обновлён. Войдите с новым паролем.');
        }}
      />
    );
  if (qr)
    return (
      <QrLogin
        key={qr.claimCode}
        challenge={qr}
        deviceToken={deviceToken}
        onBack={() => {
          returningFromQr.current = true;
          setQr(null);
        }}
        onLogin={onLogin}
        onRefresh={startQr}
        refreshing={busy}
        refreshError={error}
      />
    );
  return (
    <section className="kiosk-panel kiosk-login kiosk-stack">
      <button
        className="kiosk-back"
        onClick={() => {
          if (smsSent) {
            setSmsSent(false);
            setPassword('');
            setError('');
          } else onCancel();
        }}
      >
        <ArrowLeft size={20} />
        Назад
      </button>
      <h1 ref={passwordHeading} tabIndex={-1}>
        {admin ? 'Настройка планшета' : 'Войдите для бронирования'}
      </h1>
      {admin && (
        <p className="kiosk-muted">
          Войдите как администратор с правом управления бронированиями.
        </p>
      )}
      <form onSubmit={submit} autoComplete="off" className="kiosk-stack">
        <div className="kiosk-methods" role="group" aria-label="Способ входа">
          {LOGIN_METHODS.map((option) => (
            <button
              key={option.id}
              type="button"
              className="kiosk-method-option"
              disabled={busy}
              aria-pressed={method.id === option.id}
              onClick={() => {
                if (method.id === option.id) return;
                setMethod(option);
                setLogin('');
                setPassword('');
                setSms(option.id === 'phone' && !admin && !!deviceToken);
                setSmsSent(false);
                setError('');
              }}
            >
              <option.icon size={19} aria-hidden="true" />
              {option.label}
            </button>
          ))}
          {!admin && deviceToken && (
            <button
              type="button"
              className="kiosk-method-option"
              disabled={busy}
              onClick={() => void startQr()}
            >
              <QrCode size={19} aria-hidden="true" /> QR-код
            </button>
          )}
        </div>
        <label>
          {method.id === 'email' ? 'Электронная почта' : method.label}
          <input
            key={method.id}
            className="input"
            name={`kiosk-${method.id}`}
            type={method.type}
            inputMode={method.id === 'email' ? 'email' : undefined}
            placeholder={method.hint}
            required
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={login}
            onChange={(e) =>
              setLogin(
                method.id === 'phone'
                  ? kioskPhoneInput(e.target.value)
                  : e.target.value,
              )
            }
            disabled={busy || smsSent}
          />
        </label>
        {(!sms || smsSent) && (
          <label>
            {sms
              ? mobile
                ? 'Код подтверждения (если пришёл)'
                : 'Код из СМС'
              : 'Пароль'}
            <input
              className="input"
              name="kiosk-password"
              type={sms ? 'text' : 'password'}
              inputMode={sms ? 'numeric' : undefined}
              maxLength={sms ? (mobile ? 8 : 6) : undefined}
              pattern={sms ? (mobile ? '[0-9]{4,8}' : '[0-9]{6}') : undefined}
              required={!sms || !mobile}
              autoComplete="off"
              value={password}
              onChange={(e) =>
                setPassword(
                  sms ? e.target.value.replace(/\D/g, '') : e.target.value,
                )
              }
              disabled={busy}
            />
          </label>
        )}
        {smsSent && (
          <p role="status">
            {mobile
              ? 'Подтвердите запрос на телефоне и нажмите «Проверить подтверждение». Если пришёл код, введите его.'
              : 'Если номер привязан к аккаунту, мы отправили код по СМС.'}
          </p>
        )}
        {error && (
          <p className="kiosk-error" role="alert">
            {error}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
        <button
          className="btn btn-primary"
          disabled={
            busy || !loginValue || (!password && (!sms || (smsSent && !mobile)))
          }
        >
          {busy
            ? 'Подождите…'
            : sms && !smsSent
              ? 'Получить код'
              : sms && mobile
                ? 'Проверить подтверждение'
                : 'Войти'}
        </button>
        <div className="kiosk-login-alternatives">
          {!admin && deviceToken && method.id === 'phone' && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => {
                setSms(!sms);
                setSmsSent(false);
                setPassword('');
                setError('');
              }}
            >
              {sms ? 'Войти с паролем' : 'Войти по СМС'}
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy}
            onClick={() => {
              setPassword('');
              setError('');
              setRecover(true);
            }}
          >
            Забыли пароль?
          </button>
          {!admin && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => {
                setPassword('');
                setError('');
                setSmsSent(false);
                setRegister(true);
              }}
            >
              Нет аккаунта? Зарегистрироваться
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

function QrLogin({
  challenge,
  deviceToken,
  onBack,
  onLogin,
  onRefresh,
  refreshing,
  refreshError,
}: {
  challenge: KioskLoginChallenge;
  deviceToken: string;
  onBack: () => void;
  onLogin: (session: KioskSession) => void;
  onRefresh: () => Promise<void>;
  refreshing: boolean;
  refreshError: string;
}) {
  const [state, setState] = useState<
    'waiting' | 'offline' | 'expired' | 'unauthorized'
  >('waiting');
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    let active = true;
    let timer = window.setTimeout(poll, 0);
    async function poll() {
      try {
        const result = await kioskApi.claimLogin(
          deviceToken,
          challenge.claimCode,
        );
        if (!active) return;
        if (result.state === 'approved') {
          onLogin(result.session);
          return;
        }
        setState('waiting');
      } catch (e) {
        if (!active) return;
        const status = getErrorStatus(e);
        if (status === 404 || status === 401) {
          setState(status === 404 ? 'expired' : 'unauthorized');
          return;
        }
        setState('offline');
      }
      timer = window.setTimeout(poll, 1800);
    }
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [challenge, deviceToken, onLogin]);
  return (
    <section className="kiosk-panel kiosk-checkout kiosk-stack kiosk-qr-login">
      <button className="kiosk-back" onClick={onBack}>
        <ArrowLeft size={20} /> Вход с паролем
      </button>
      <h1 ref={heading} tabIndex={-1}>
        Вход по QR-коду
      </h1>
      {state === 'expired' || state === 'unauthorized' ? (
        <>
          <p role="status">
            {state === 'expired'
              ? 'QR-код истёк. Получите новый код и отсканируйте его ещё раз.'
              : 'Планшет потерял доступ к QR-входу. Используйте пароль.'}
          </p>
          {refreshError && (
            <p className="kiosk-error" role="alert">
              {refreshError}
            </p>
          )}
          {state === 'expired' && (
            <button
              className="btn btn-primary"
              disabled={refreshing}
              onClick={() => void onRefresh()}
            >
              {refreshing ? 'Получаем код…' : 'Получить новый QR-код'}
            </button>
          )}
        </>
      ) : (
        <div className="kiosk-scan-layout">
          <div className="kiosk-qr">
            <QRCode
              value={`${window.location.origin}/kiosk/approve#${challenge.approvalCode}`}
              size={224}
              title="QR-код для входа в Pass"
            />
          </div>
          <div className="kiosk-scan-instructions">
            <p>
              Отсканируйте QR камерой телефона, сверьте код и подтвердите вход.
            </p>
            <strong className="kiosk-pair-code">{challenge.displayCode}</strong>
            <p role="status" className="kiosk-muted">
              {state === 'offline'
                ? 'Связь прервалась. Подключаемся снова…'
                : 'Ожидаем подтверждение с телефона'}
            </p>
          </div>
        </div>
      )}
    </section>
  );
}

function Setup({
  session,
  deviceToken,
  boundRoomId,
  onBound,
  onReset,
  onExit,
}: {
  session: KioskSession;
  deviceToken: string;
  boundRoomId?: number;
  onBound: (token: string) => void;
  onReset: () => void;
  onExit: () => void;
}) {
  const [rooms, setRooms] = useState<{ id: number; title: string }[]>([]);
  const [onlinePayment, setOnlinePayment] = useState<KioskPaymentSetup>();
  const [roomId, setRoomId] = useState(0);
  const [action, setAction] = useState<'bind' | 'revoke' | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const busy = action !== null;
  const [error, setError] = useState('');
  const [catalogStatus, setCatalogStatus] = useState<
    'loading' | 'loaded' | 'failed'
  >('loading');
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    let current = true;
    const timer = window.setTimeout(() => {
      void kioskApi
        .rooms(session.token)
        .then((r) => {
          if (current) {
            setRooms(r.rooms);
            setOnlinePayment(r.onlinePayment);
            setRoomId(
              r.rooms.find((room) => room.id === boundRoomId)?.id ??
                (r.rooms.length === 1 ? r.rooms[0].id : 0),
            );
            setCatalogStatus('loaded');
          }
        })
        .catch((e) => {
          if (current) {
            setError(getErrorMessage(e));
            setCatalogStatus('failed');
          }
        });
    }, 0);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [session.token, boundRoomId, catalogAttempt]);
  async function save(reset = false) {
    if (busy) return;
    setAction(reset ? 'revoke' : 'bind');
    setError('');
    try {
      if (reset) {
        if (deviceToken) await kioskApi.revoke(session.token, deviceToken);
        if (active.current) onReset();
      } else {
        const result = await kioskApi.bind(session.token, roomId, deviceToken);
        if (active.current) onBound(result.token);
      }
    } catch (e) {
      if (active.current) setError(getErrorMessage(e));
    } finally {
      if (active.current) setAction(null);
    }
  }
  const paymentSetupMessage = {
    configured:
      'Настройки заполнены. Для проверки оплаты нужен тестовый платёж.',
    incomplete: 'Оплата выключена или не заданы данные магазина.',
    capture_required:
      'В настройках ЮKassa нужно включить автоматическое списание.',
    unavailable: 'Pass не смог прочитать настройки оплаты.',
  };
  return (
    <section className="kiosk-panel kiosk-stack kiosk-login">
      <button className="kiosk-back" disabled={busy} onClick={onExit}>
        <ArrowLeft size={20} aria-hidden="true" /> Назад
      </button>
      <h1 tabIndex={-1}>Привязка к переговорной</h1>
      <p className="kiosk-muted">
        Планшет показывает расписание только выбранной комнаты. Аккаунт
        администратора на устройстве не сохраняется.
      </p>
      {error && (
        <p role="alert" className="kiosk-error">
          {error}
        </p>
      )}
      {catalogStatus === 'loading' && (
        <KioskLoading label="Загрузка переговорных…" className="kiosk-stack">
          <div>
            <p>Переговорная</p>
            <Skeleton className="kiosk-skeleton-control mt-[5px]" />
          </div>
          <Skeleton className="kiosk-skeleton-control" />
        </KioskLoading>
      )}
      {catalogStatus === 'failed' && (
        <button
          className="btn btn-secondary"
          disabled={busy}
          onClick={() => {
            setError('');
            setCatalogStatus('loading');
            setCatalogAttempt((attempt) => attempt + 1);
          }}
        >
          Повторить загрузку
        </button>
      )}
      {catalogStatus === 'loaded' &&
        (rooms.length ? (
          <BookingChoiceButtons
            label="Переговорная"
            options={rooms.map((room) => ({
              value: room.id,
              label: room.title + (room.id === boundRoomId ? ' · текущая' : ''),
            }))}
            value={roomId}
            onChange={setRoomId}
            disabled={busy}
          />
        ) : (
          <p role="status">Для этого аккаунта нет доступных переговорных.</p>
        ))}
      {catalogStatus === 'loaded' && rooms.length > 0 && (
        <button
          className="btn btn-primary"
          disabled={busy || confirmRevoke || !roomId || roomId === boundRoomId}
          onClick={() => void save()}
        >
          {action === 'bind'
            ? 'Привязываем…'
            : roomId === boundRoomId
              ? 'Планшет уже привязан'
              : 'Привязать планшет'}
        </button>
      )}
      {deviceToken && !confirmRevoke && (
        <button
          className="btn btn-secondary"
          disabled={busy}
          onClick={() => setConfirmRevoke(true)}
        >
          Отозвать доступ планшета
        </button>
      )}
      {confirmRevoke && (
        <div className="kiosk-stack">
          <p role="status">
            После отзыва планшет перестанет показывать расписание. Для
            восстановления понадобится повторная привязка.
          </p>
          <button
            autoFocus
            className="btn btn-secondary"
            disabled={busy}
            onClick={() => setConfirmRevoke(false)}
          >
            Отмена
          </button>
          <button
            className="btn btn-secondary"
            disabled={busy}
            onClick={() => void save(true)}
          >
            {action === 'revoke' ? 'Отзываем…' : 'Подтвердить отзыв доступа'}
          </button>
        </div>
      )}
      {catalogStatus === 'loaded' && onlinePayment && (
        <details className="kiosk-payment-diagnostic">
          <summary>Настройки ЮKassa</summary>
          <p>{paymentSetupMessage[onlinePayment]}</p>
        </details>
      )}
    </section>
  );
}

function Booking({
  session,
  status,
  connected,
  initialDate,
  onExit,
  onSuccess,
  onPayment,
  onHistory,
}: {
  session: KioskSession;
  status: KioskStatus;
  connected: boolean;
  initialDate?: string;
  onExit: () => void;
  onSuccess: (receipt: BookingReceipt) => void;
  onPayment: (payment: KioskPayment) => void;
  onHistory: () => void;
}) {
  const offices = session.user.offices || [];
  const [officeId, setOfficeId] = useState(offices[0]?.id || '');
  const selectedOffice = offices.find((office) => office.id === officeId);
  const [selectedDate, setSelectedDate] = useState(initialDate || status.date);
  const date = nextBookingDate(
    selectedDate < status.date ? status.date : selectedDate,
  );
  const isToday = date === status.date;
  const [context, setContext] = useState<KioskBookingContext | null>(null);
  const [email, setEmail] = useState('');
  const [payer, setPayer] = useState<BookingPayer>();
  const [rulesAccepted, setRulesAccepted] = useState(false);
  const [contactName, setContactName] = useState<string>();
  const defaultsOffice = useRef<string | undefined>(undefined);
  const [comment, setComment] = useState('');
  const [slots, setSlots] = useState<KioskSlot[]>([]);
  const [slotRefreshFailed, setSlotRefreshFailed] = useState(false);
  const refreshSlots = useRef<(() => Promise<void>) | null>(null);
  const [start, setStart] = useState(-1);
  const [end, setEnd] = useState(-1);
  const [useHours, setUseHours] = useState(false);
  const [chosenMinutes, setChosenMinutes] = useState<number | null>(null);
  const [preferredPayment, setPaymentMethod] = useState<'qr_code' | 'invoice'>(
    'qr_code',
  );
  const qrPaymentAvailable = context?.onlinePayment === 'configured';
  const companyProfile =
    (context?.bookingProfile?.type ?? session.user.profile_type) === 'company';
  const needsPayer =
    companyProfile &&
    !(
      context?.bookingProfile?.privateDataComplete ??
      session.user.private_data_complete
    );
  const invoiceAvailable =
    companyProfile &&
    (!needsPayer || payer?.type === 'ooo' || payer?.type === 'ip');
  const paymentMethod = invoiceAvailable
    ? qrPaymentAvailable
      ? preferredPayment
      : 'invoice'
    : 'qr_code';
  const [quote, setQuote] = useState<{
    value: BookingQuote;
    key: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadedKey, setLoadedKey] = useState('');
  const [revision, setRevision] = useState(0);
  const availabilityKey = JSON.stringify([
    officeId,
    status.room.id,
    date,
    revision,
  ]);
  const [retry, setRetry] = useState<{
    draft: BookingSubmission;
    key: string;
  } | null>(null);
  const [error, setError] = useState('');
  const alive = useRef(true);
  const working = useRef(false);
  const [submissionError, setSubmissionError] = useState<{
    key: string;
    message: string;
  } | null>(null);
  const [bookingStep, setBookingStep] = useState<
    'time' | 'details' | 'payment'
  >('time');
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const stepChanged = useRef(false);
  useEffect(() => {
    if (!stepChanged.current) return;
    stepHeading.current?.scrollIntoView({ block: 'start' });
    stepHeading.current?.focus({ preventScroll: true });
  }, [bookingStep]);

  function goToBookingStep(step: typeof bookingStep) {
    stepChanged.current = true;
    setBookingStep(step);
  }
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setContext(null);
    setSlots([]);
    setSlotRefreshFailed(false);
    setStart(-1);
    setEnd(-1);
    setQuote(null);
    setUseHours(false);
    setChosenMinutes(null);
    setError('');
    if (!officeId) {
      setLoading(false);
      return;
    }
    void (async () => {
      const nextContext = await kioskApi.context(session.token, officeId, date);
      if (!active) return;
      setContext(nextContext);
      if (defaultsOffice.current !== officeId && nextContext.bookingDefaults) {
        defaultsOffice.current = officeId;
        const defaults = nextContext.bookingDefaults;
        setPayer((current) => current ?? defaults.payer);
        setContactName((current) => current ?? defaults.contactName);
        setEmail((current) => current || defaults.email || '');
      }
      if (nextContext.rooms.some((room) => room.id === status.room.id)) {
        const result = await kioskApi.slots(
          session.token,
          officeId,
          status.room.id,
          date,
        );
        if (!active) return;
        setSlots(result.slots);
      }
      setLoadedKey(availabilityKey);
    })()
      .catch((e) => {
        if (active) {
          if (getErrorStatus(e) === 401) onExit();
          else setError(getErrorMessage(e));
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [session.token, officeId, status.room.id, date, availabilityKey, onExit]);
  const loaded = loadedKey === availabilityKey;
  const room = loaded
    ? context?.rooms.find((r) => r.id === status.room.id)
    : undefined;
  const canRefreshSlots = !!room;
  useEffect(() => {
    if (!canRefreshSlots) return;
    let active = true;
    let timer: number;
    let requestId = 0;
    async function refresh() {
      window.clearTimeout(timer);
      const id = ++requestId;
      try {
        const result = await kioskApi.slots(
          session.token,
          officeId,
          status.room.id,
          date,
        );
        if (!active || id !== requestId) return;
        setSlots(result.slots);
        setSlotRefreshFailed(false);
      } catch (e) {
        if (!active || id !== requestId) return;
        if (getErrorStatus(e) === 401) {
          onExit();
          return;
        }
        setSlotRefreshFailed(true);
      }
      timer = window.setTimeout(refresh, SCHEDULE_REFRESH_MS);
    }
    refreshSlots.current = refresh;
    timer = window.setTimeout(refresh, SCHEDULE_REFRESH_MS);
    return () => {
      active = false;
      refreshSlots.current = null;
      window.clearTimeout(timer);
    };
  }, [
    canRefreshSlots,
    session.token,
    officeId,
    status.room.id,
    date,
    availabilityKey,
    onExit,
  ]);
  const hasSelection = loaded && start >= 0;
  const step = room?.config.slot_step_min || 30;
  const quotaMinutes =
    !room?.office_service || room.office_service.mode === 'quota'
      ? context?.availableMinutes || 0
      : 0;
  const passMinutes =
    room?.office_service?.mode === 'included' ? 0 : context?.passMinutes || 0;
  const hoursAllowed = context?.canSpendHours && quotaMinutes + passMinutes > 0;
  const maxWriteoff =
    Math.floor(
      Math.min(quotaMinutes + passMinutes, Math.max(0, end - start)) / step,
    ) * step;
  const writeoffMinutes =
    useHours && hoursAllowed
      ? Math.min(chosenMinutes ?? maxWriteoff, maxWriteoff)
      : 0;
  const needsEmail = context?.bookingContact?.hasEmail === false;
  const needsName = context?.bookingContact?.hasName === false;
  const bookingPayer = needsPayer ? payer : undefined;
  const payerName =
    bookingPayer?.type !== 'ooo' ? bookingPayer?.name : undefined;
  const bookingContactName = contactName ?? session.user.full_name ?? '';
  const showContactName =
    needsName && (!needsPayer || bookingPayer?.type === 'ooo');
  const draft: BookingDraft = {
    officeId,
    roomId: status.room.id,
    date,
    startMinute: start,
    endMinute: end,
    writeoffMinutes,
    paymentMethod,
    comment,
    email: needsEmail ? email.trim() || undefined : undefined,
    contactName: needsName
      ? (payerName ?? bookingContactName).trim() || undefined
      : undefined,
  };
  const key = JSON.stringify(draft);
  const quoteKey = JSON.stringify({
    officeId,
    roomId: status.room.id,
    date,
    startMinute: start,
    endMinute: end,
    writeoffMinutes,
    paymentMethod,
    comment: '',
  } satisfies BookingDraft);
  const [quoteAttempt, setQuoteAttempt] = useState(0);
  const [quoteError, setQuoteError] = useState<{
    key: string;
    message: string;
  }>();
  const currentSubmissionError = retry
    ? 'Статус бронирования пока неизвестен. Проверьте его повторно.'
    : submissionError?.key === key
      ? submissionError.message
      : '';
  const currentQuote = quote?.key === quoteKey ? quote.value : null;
  const [hour, minute] = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Moscow',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(new Date(status.serverTime))
    .split(':')
    .map(Number);
  const serverMinute = isToday ? hour * 60 + minute : -1;
  const availabilityLoading = loading || (!loaded && !error);
  const loadingSlotCount = availabilityLoading
    ? status.slots.filter((slot) => slot.start_minute > serverMinute).length
    : 0;
  const availableSlots = isToday ? status.slots : slots;
  const availabilityByStart = new Map(
    availableSlots.map((slot) => [slot.start_minute, slot.state]),
  );
  const upcomingSlots = slots
    .filter((slot) => slot.start_minute > serverMinute)
    .map((slot) => {
      const state =
        slot.state === 'free'
          ? (availabilityByStart.get(slot.start_minute) ?? slot.state)
          : slot.state;
      const minimumEnd = slots.find(
        (item) => item.end_minute >= slot.start_minute + MIN_BOOKING_MINUTES,
      )?.end_minute;
      const canStart =
        minimumEnd !== undefined &&
        kioskRangeFree(slots, slot.start_minute, minimumEnd) &&
        kioskRangeFree(availableSlots, slot.start_minute, minimumEnd);
      const canExtend =
        start > serverMinute &&
        slot.end_minute > end &&
        kioskRangeFree(slots, start, slot.end_minute) &&
        kioskRangeFree(availableSlots, start, slot.end_minute);
      return {
        ...slot,
        state,
        minimumEnd,
        canStart,
        canExtend,
        selectable:
          canStart ||
          canExtend ||
          (state === 'free' && slot.start_minute === start),
      };
    });
  const hasAvailableSlots = upcomingSlots.some((slot) => slot.selectable);
  const free =
    kioskRangeFree(slots, start, end) &&
    kioskRangeFree(availableSlots, start, end);
  const dateLabel = new Date(`${date}T12:00:00+03:00`).toLocaleDateString(
    'ru-RU',
    { day: 'numeric', month: 'long', timeZone: 'Europe/Moscow' },
  );
  const valid =
    !!room &&
    free &&
    end - start >= MIN_BOOKING_MINUTES &&
    start > serverMinute &&
    connected &&
    !slotRefreshFailed &&
    context?.kioskBookingEnabled === true &&
    (!needsEmail || validBookingEmail(email));
  const readyForPayment =
    valid && (!needsPayer || !!bookingPayer) && validBookingPayer(bookingPayer);
  const canSubmit =
    readyForPayment &&
    !!currentQuote &&
    (currentQuote.total_amount_minor === 0 ||
      qrPaymentAvailable ||
      invoiceAvailable) &&
    rulesAccepted;
  useEffect(() => {
    if (bookingStep !== 'payment' || !readyForPayment || retry || busy) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const value = await kioskApi.quote(
          session.token,
          JSON.parse(quoteKey) as BookingDraft,
        );
        if (!active) return;
        setQuoteError(undefined);
        setQuote({ key: quoteKey, value });
      } catch (error) {
        if (!active) return;
        if (getErrorStatus(error) === 401) {
          onExit();
        } else if (
          error instanceof ApiError &&
          error.code === 'payment_unavailable'
        ) {
          setQuoteError({ key: quoteKey, message: getErrorMessage(error) });
          setContext(
            (value) => value && { ...value, onlinePayment: 'unavailable' },
          );
        } else {
          setQuoteError({ key: quoteKey, message: getErrorMessage(error) });
        }
      }
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [
    bookingStep,
    readyForPayment,
    retry,
    busy,
    session.token,
    quoteKey,
    quoteAttempt,
    onExit,
  ]);

  async function submit() {
    if ((!canSubmit && !retry) || working.current) return;
    let command = retry;
    working.current = true;
    setBusy(true);
    setSubmissionError(null);
    const submittedKey = key;
    try {
      if (!command && currentQuote) {
        const nonce = crypto.getRandomValues(new Uint8Array(16));
        command = {
          draft: {
            ...draft,
            payer: bookingPayer,
            pricingFingerprint: currentQuote.pricing_fingerprint,
            rulesAccepted: true,
          },
          key: Array.from(nonce, (byte) =>
            byte.toString(16).padStart(2, '0'),
          ).join(''),
        };
      }
      if (command) {
        const result = await kioskApi.create(
          session.token,
          command.draft,
          command.key,
        );
        if (!alive.current) return;
        if (result.booking.status === 'hold') {
          onPayment({
            bookingId: result.booking.id,
            bookingNumber: result.booking.number,
            token: result.payment.payment_token,
            amount: result.booking.total_amount_minor,
          });
        } else {
          onSuccess({
            statusLabel: result.booking.status_label,
            bookingNumber: result.booking.number,
            invoicePaymentDue:
              command.draft.paymentMethod === 'invoice' &&
              result.booking.status === 'awaiting_payment',
          });
        }
      }
    } catch (e) {
      if (alive.current) {
        const status = getErrorStatus(e);
        const code = e instanceof ApiError ? e.code : undefined;
        if (status === 401) onExit();
        else if (code === 'payment_unavailable') {
          setRetry(null);
          setQuote(null);
          setContext(
            (value) => value && { ...value, onlinePayment: 'unavailable' },
          );
        } else {
          if (command && (isNetworkError(e) || (status ?? 0) >= 500)) {
            setRetry(command);
          } else {
            setRetry(null);
            setSubmissionError({
              key: submittedKey,
              message: getErrorMessage(e),
            });
          }
          if (status === 409 || code === 'slot_in_past') {
            setQuote(null);
            setQuoteAttempt((attempt) => attempt + 1);
          }
          if (code === 'slot_conflict' || code === 'slot_in_past') {
            await refreshSlots.current?.();
          }
        }
      }
    } finally {
      working.current = false;
      if (alive.current) setBusy(false);
    }
  }
  return (
    <section className="kiosk-stack">
      <div className="kiosk-user">
        <button className="kiosk-back" onClick={onExit}>
          <ArrowLeft size={20} aria-hidden="true" /> Выйти из бронирования
        </button>
        <div className="kiosk-tenant">
          <strong>
            {session.user.company_short_name ||
              session.user.company ||
              session.user.full_name}
          </strong>
          {offices.length > 0 && (
            <span>
              Офисы {offices.map((office) => office.number).join(', ')}
            </span>
          )}
        </div>
      </div>
      <div className="kiosk-booking-heading">
        <h1 tabIndex={-1}>Бронирование</h1>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy || !!retry}
          onClick={onHistory}
        >
          История аренды
        </button>
      </div>
      {!offices.length ? (
        <div className="kiosk-panel" role="alert">
          В профиле нет назначенного офиса. Обратитесь к администратору
          бизнес-центра.
        </div>
      ) : (
        <div className="kiosk-booking-grid">
          {bookingStep === 'time' && (
            <div className="kiosk-panel kiosk-stack">
              <h2 ref={stepHeading} tabIndex={-1}>
                Шаг 1 из 3 · Выберите время
              </h2>
              <div className="kiosk-booking-fields">
                {offices.length > 1 && (
                  <BookingChoiceButtons
                    label="Офис"
                    options={offices.map((office) => ({
                      value: office.id,
                      label: [office.number, office.businessCenterName]
                        .filter(Boolean)
                        .join(' · '),
                    }))}
                    value={officeId}
                    onChange={(next) => {
                      if (next === officeId) return;
                      defaultsOffice.current = undefined;
                      setPayer(undefined);
                      setContactName('');
                      setEmail('');
                      setOfficeId(next);
                    }}
                    disabled={busy || !!retry}
                  />
                )}
                <BookingDates
                  today={status.date}
                  date={date}
                  disabled={busy || !!retry}
                  onChange={setSelectedDate}
                />
              </div>
              <p className="kiosk-small kiosk-muted">
                Бронь на выходные оформляет администратор.
              </p>
              {availabilityLoading && (
                <KioskLoading
                  label="Загрузка свободного времени…"
                  className="kiosk-stack"
                >
                  <h2>
                    <CalendarDays size={22} aria-hidden="true" />
                    {isToday ? `Сегодня · ${dateLabel}` : dateLabel}
                  </h2>
                  <Skeleton className="kiosk-skeleton-line w-1/4" />
                  {loadingSlotCount > 0 && (
                    <>
                      <Skeleton className="kiosk-skeleton-line w-3/4" />
                      <div className="kiosk-slots">
                        {Array.from(
                          { length: loadingSlotCount },
                          (_, index) => (
                            <Skeleton
                              className="kiosk-skeleton-slot"
                              key={index}
                            />
                          ),
                        )}
                      </div>
                    </>
                  )}
                </KioskLoading>
              )}
              {loaded && !loading && context && !room && (
                <p role="alert">Эта переговорная недоступна вашему офису.</p>
              )}
              {room && (
                <>
                  <h2>
                    <CalendarDays size={22} />
                    {isToday ? `Сегодня · ${dateLabel}` : dateLabel}
                  </h2>
                  <p>{room.config.price_label}</p>
                  {hasAvailableSlots && (
                    <p className="kiosk-muted">
                      Выберите время начала. Минимальная длительность брони — 1
                      час. Чтобы продлить бронь, нажмите последний нужный
                      интервал.
                    </p>
                  )}
                  {slotRefreshFailed && (
                    <p role="status" className="kiosk-error">
                      Не удалось обновить интервалы. Киоск повторит запрос
                      автоматически.
                    </p>
                  )}
                  {upcomingSlots.length > 0 && (
                    <div
                      className="kiosk-slots"
                      role="group"
                      aria-label="Интервалы бронирования"
                    >
                      {upcomingSlots.map((s) => {
                        const selected =
                          s.start_minute >= start && s.end_minute <= end;
                        const occupied =
                          s.state !== 'free' && s.state !== 'blocked';
                        const unavailable =
                          s.state === 'blocked' || (!s.selectable && !selected);
                        const slotStatus = occupied
                          ? 'Занято'
                          : unavailable
                            ? 'Недоступно'
                            : null;
                        const startCell = selected && s.start_minute === start;
                        const endCell = selected && s.end_minute === end;
                        return (
                          <button
                            key={s.start_minute}
                            className={`btn ${selected ? 'btn-primary' : 'btn-secondary'}${slotStatus ? ' kiosk-slot-unavailable' : ''}`}
                            disabled={
                              !s.selectable ||
                              busy ||
                              !!retry ||
                              !connected ||
                              slotRefreshFailed
                            }
                            aria-pressed={selected}
                            onClick={() => {
                              if (s.start_minute === start) {
                                setStart(-1);
                                setEnd(-1);
                              } else if (s.canExtend) {
                                setEnd(s.end_minute);
                              } else if (
                                s.canStart &&
                                s.minimumEnd !== undefined
                              ) {
                                setStart(s.start_minute);
                                setEnd(s.minimumEnd);
                              }
                            }}
                          >
                            {kioskTime(s.start_minute)}–
                            {kioskTime(s.end_minute)}
                            {slotStatus && <small>{slotStatus}</small>}
                            {startCell && <small>Начало</small>}
                            {endCell && <small>Окончание</small>}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {!hasAvailableSlots && (
                    <p>
                      На выбранный день нет доступного времени для бронирования.
                    </p>
                  )}
                  {upcomingSlots.length > 0 && (
                    <p className="kiosk-small kiosk-muted">Время московское.</p>
                  )}
                  {context?.canSpendHours &&
                    (quotaMinutes > 0 || passMinutes > 0) && (
                      <div className="kiosk-hours-balance">
                        <span>
                          Резидентские часы · {hoursLabel(quotaMinutes)}
                        </span>
                        {passMinutes > 0 && (
                          <span>
                            Часы по абонементу · {hoursLabel(passMinutes)}
                          </span>
                        )}
                      </div>
                    )}
                  {hoursAllowed && (
                    <label className="kiosk-check">
                      <input
                        type="checkbox"
                        checked={useHours}
                        disabled={busy || !!retry}
                        onChange={(e) => setUseHours(e.target.checked)}
                      />
                      Использовать часы из баланса
                    </label>
                  )}
                  {useHours && hoursAllowed && maxWriteoff > 0 && (
                    <BookingChoiceButtons
                      label="Сколько часов использовать"
                      options={Array.from(
                        { length: maxWriteoff / step },
                        (_, index) => {
                          const minutes = (index + 1) * step;
                          return { value: minutes, label: hoursLabel(minutes) };
                        },
                      )}
                      value={writeoffMinutes}
                      onChange={setChosenMinutes}
                      disabled={busy || !!retry}
                    />
                  )}
                </>
              )}
              <button
                className="btn btn-primary"
                disabled={
                  !hasSelection ||
                  !free ||
                  start <= serverMinute ||
                  busy ||
                  !connected ||
                  slotRefreshFailed
                }
                onClick={() => goToBookingStep('details')}
              >
                Продолжить <ArrowRight size={18} aria-hidden="true" />
              </button>
            </div>
          )}
          {(error || (retry && !hasSelection)) && (
            <div className="kiosk-error" role="alert">
              {error || currentSubmissionError}{' '}
              <button
                className="kiosk-back"
                disabled={busy}
                onClick={() =>
                  retry ? void submit() : setRevision((r) => r + 1)
                }
              >
                {retry ? 'Проверить бронирование' : 'Обновить интервалы'}
              </button>
            </div>
          )}
          {bookingStep !== 'time' && (
            <div className="kiosk-panel kiosk-stack kiosk-booking-summary">
              <h2 ref={stepHeading} tabIndex={-1}>
                {bookingStep === 'details'
                  ? 'Шаг 2 из 3 · Данные заказчика'
                  : 'Шаг 3 из 3 · Оплата и правила'}
              </h2>
              <button
                className="kiosk-back"
                disabled={busy || !!retry}
                onClick={() =>
                  goToBookingStep(
                    bookingStep === 'details' ? 'time' : 'details',
                  )
                }
              >
                <ArrowLeft size={18} aria-hidden="true" />
                {bookingStep === 'details'
                  ? 'Изменить время'
                  : 'К данным заказчика'}
              </button>
              <p>
                {status.room.title} · {dateLabel}
              </p>
              {start >= 0 && end > start && (
                <p className="kiosk-selection">
                  <Clock3 size={22} />
                  {kioskTime(start)}–{kioskTime(end)} ·{' '}
                  {durationLabel(end - start)}
                </p>
              )}
              {bookingStep === 'payment' && (
                <div className="kiosk-booking-key-rules">
                  <p>
                    <strong>Заказчик</strong> ·{' '}
                    {bookingPayer?.type === 'ooo'
                      ? bookingPayer.values.company?.fullName
                      : payerName || bookingContactName}
                  </p>
                  {selectedOffice?.number && (
                    <p>Офис {selectedOffice.number}</p>
                  )}
                  {needsEmail && email.trim() && (
                    <p>Почта для бронирования · {email.trim()}</p>
                  )}
                  {comment.trim() && <p>Комментарий · {comment.trim()}</p>}
                </div>
              )}
              {(!free || start <= serverMinute) && (
                <p role="alert" className="kiosk-error">
                  Выбранное время больше недоступно. Выберите другой интервал.
                </p>
              )}
              {bookingStep === 'details' ? (
                <>
                  {needsEmail && (
                    <div className="text-sm">
                      <label htmlFor="kiosk-contact-email">
                        Электронная почта для бронирования
                      </label>
                      <span
                        id="kiosk-contact-email-hint"
                        className="kiosk-contact-hint kiosk-muted"
                      >
                        В профиле нет электронной почты.
                      </span>
                      <input
                        id="kiosk-contact-email"
                        aria-describedby="kiosk-contact-email-hint"
                        className="input"
                        type="email"
                        autoComplete="off"
                        required
                        maxLength={191}
                        value={email}
                        disabled={busy || !!retry}
                        onChange={(e) => setEmail(e.target.value)}
                      />
                    </div>
                  )}
                  {needsPayer && (
                    <BookingPayerFields
                      kiosk
                      payer={payer}
                      onChange={setPayer}
                      disabled={busy || !!retry}
                    />
                  )}
                  {showContactName && (
                    <div className="text-sm">
                      <label htmlFor="kiosk-contact-name">
                        {bookingPayer?.type === 'ooo'
                          ? 'ФИО контактного лица'
                          : 'Имя для бронирования'}
                      </label>
                      <span
                        id="kiosk-contact-name-hint"
                        className="kiosk-contact-hint kiosk-muted"
                      >
                        Проверьте имя для бронирования.
                      </span>
                      <input
                        id="kiosk-contact-name"
                        aria-describedby="kiosk-contact-name-hint"
                        className="input"
                        autoComplete="off"
                        maxLength={191}
                        value={bookingContactName}
                        disabled={busy || !!retry}
                        onChange={(e) => setContactName(e.target.value)}
                      />
                    </div>
                  )}
                  <label>
                    Комментарий
                    <textarea
                      className="input"
                      maxLength={4000}
                      value={comment}
                      disabled={busy || !!retry}
                      onChange={(e) => setComment(e.target.value)}
                    />
                  </label>
                  <button
                    className="btn btn-primary"
                    disabled={!readyForPayment || busy}
                    onClick={() => goToBookingStep('payment')}
                  >
                    К оплате и правилам{' '}
                    <ArrowRight size={18} aria-hidden="true" />
                  </button>
                </>
              ) : (
                <>
                  {currentQuote?.total_amount_minor !== 0 && (
                    <div>
                      {(qrPaymentAvailable || invoiceAvailable) && (
                        <BookingChoiceButtons
                          label="Способ оплаты"
                          options={[
                            ...(qrPaymentAvailable
                              ? [
                                  {
                                    value: 'qr_code' as const,
                                    label: 'По QR-коду (СБП)',
                                  },
                                ]
                              : []),
                            ...(invoiceAvailable
                              ? [
                                  {
                                    value: 'invoice' as const,
                                    label: 'По счёту',
                                  },
                                ]
                              : []),
                          ]}
                          value={paymentMethod}
                          disabled={busy || !!retry}
                          onChange={(method) => {
                            setPaymentMethod(method);
                            setQuote(null);
                          }}
                        />
                      )}
                      {paymentMethod === 'invoice' && (
                        <p className="kiosk-muted">
                          Счёт будет оформлен на заказчика. Время закрепляется
                          после подтверждения оплаты, если оно ещё свободно.
                        </p>
                      )}
                      {!qrPaymentAvailable && (
                        <p className="kiosk-muted">
                          Оплата по QR-коду временно недоступна.
                        </p>
                      )}
                    </div>
                  )}
                  {!currentQuote &&
                    readyForPayment &&
                    !retry &&
                    (quoteError?.key === quoteKey ? (
                      <div className="kiosk-error" role="alert">
                        {quoteError.message}
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={() => {
                            setQuoteError(undefined);
                            setQuoteAttempt((attempt) => attempt + 1);
                          }}
                        >
                          Повторить
                        </button>
                      </div>
                    ) : (
                      <p role="status">Рассчитываем стоимость…</p>
                    ))}
                  {currentQuote && (
                    <div className="kiosk-quote" role="status">
                      <dl>
                        {currentQuote.discount_minor > 0 && (
                          <>
                            <div>
                              <dt>Стоимость по тарифу</dt>
                              <dd>
                                {officeMoney(currentQuote.base_amount_minor)}
                              </dd>
                            </div>
                            <div>
                              <dt>Скидка</dt>
                              <dd>
                                −{officeMoney(currentQuote.discount_minor)}
                              </dd>
                            </div>
                          </>
                        )}
                        {currentQuote.writeoff_min > 0 && (
                          <div>
                            <dt>Спишем из баланса часов</dt>
                            <dd>{hoursLabel(currentQuote.writeoff_min)}</dd>
                          </div>
                        )}
                        <div className="kiosk-quote-total">
                          <dt>
                            {currentQuote.total_amount_minor === 0
                              ? 'Оплата не требуется'
                              : paymentMethod === 'invoice'
                                ? 'К оплате по счёту'
                                : 'К оплате'}
                          </dt>
                          <dd>
                            {officeMoney(currentQuote.total_amount_minor)}
                          </dd>
                        </div>
                      </dl>
                    </div>
                  )}
                  {currentSubmissionError && (
                    <p className="kiosk-error" role="alert">
                      {currentSubmissionError}
                    </p>
                  )}
                  <BookingRules
                    kiosk
                    date={date}
                    startMinute={start}
                    checked={rulesAccepted}
                    onChange={setRulesAccepted}
                    disabled={busy || !!retry}
                  />
                  <button
                    className="btn btn-primary"
                    disabled={(!canSubmit && !retry) || busy}
                    onClick={() => void submit()}
                  >
                    {busy
                      ? 'Подождите…'
                      : retry
                        ? 'Проверить бронирование'
                        : currentQuote
                          ? paymentMethod === 'qr_code' &&
                            currentQuote.total_amount_minor > 0
                            ? 'Перейти к оплате'
                            : paymentMethod === 'invoice' &&
                                currentQuote.total_amount_minor > 0
                              ? 'Оформить счёт'
                              : 'Подтвердить бронирование'
                          : 'Подтвердить бронирование'}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}
      {context && !context.kioskBookingEnabled && (
        <p role="alert" className="kiosk-error">
          {context.mode === 'mstyle'
            ? 'Сессия бронирования истекла или не была подтверждена. Выйдите и войдите в киоск снова.'
            : 'Приём бронирований временно приостановлен. Обратитесь к администратору.'}
        </p>
      )}
    </section>
  );
}

function Payment({
  payment,
  onExit,
  onSuccess,
}: {
  payment: KioskPayment;
  onExit: () => void;
  onSuccess: (receipt: BookingReceipt) => void;
}) {
  const [status, setStatus] = useState<KioskPaymentStatus | null>(null);
  const [connectionError, setConnectionError] = useState(false);
  useEffect(() => {
    let active = true;
    let timer = window.setTimeout(refresh, 0);
    async function refresh() {
      try {
        const next = await kioskApi.paymentStatus(payment);
        if (!active) return;
        if (next.state === 'paid' || next.state === 'conflict') {
          onSuccess({
            statusLabel: next.statusLabel,
            bookingNumber: payment.bookingNumber,
            invoicePaymentDue: false,
            paymentConflict: next.state === 'conflict',
          });
          return;
        }
        setStatus(next);
        setConnectionError(false);
        if (next.state !== 'pending') return;
      } catch {
        if (!active) return;
        setConnectionError(true);
      }
      timer = window.setTimeout(refresh, 5000);
    }
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [payment, onSuccess]);
  const pending = !status || status.state === 'pending';
  const checkout =
    pending && status?.confirmationUrl?.startsWith('https://')
      ? status.confirmationUrl
      : null;
  const waitingForCode =
    pending &&
    !checkout &&
    (!status?.preparation || status.preparation === 'retrying');
  const preparationMessage = {
    expired: 'Время оплаты вышло. Проверяем окончательный статус брони.',
    contact_required:
      'Для чека нужен подтверждённый телефон или почта в профиле Pass.',
    retrying: 'ЮKassa пока не создала платёж. Сервер повторяет запрос.',
  };
  const paymentState = (
    <p
      role="status"
      className={
        pending && status?.preparation === 'contact_required'
          ? 'kiosk-error'
          : 'kiosk-muted'
      }
    >
      {connectionError
        ? 'Не удалось проверить статус. Повторяем запрос…'
        : status && status.state !== 'pending'
          ? `Статус брони: ${status.statusLabel}`
          : status?.preparation
            ? preparationMessage[status.preparation]
            : checkout
              ? 'Ожидаем подтверждение оплаты'
              : 'Подготавливаем оплату…'}
    </p>
  );
  return (
    <section className="kiosk-panel kiosk-checkout kiosk-stack kiosk-scan-panel">
      <button className="kiosk-back" onClick={onExit}>
        <ArrowLeft size={20} aria-hidden="true" /> Назад к расписанию
      </button>
      {pending ? (
        <QrCode size={30} aria-hidden="true" />
      ) : (
        <CircleAlert size={36} aria-hidden="true" />
      )}
      <h1 tabIndex={-1}>
        {pending ? 'Оплата по QR-коду' : 'Платёж не состоялся'}
      </h1>
      {payment.bookingNumber && (
        <p className="kiosk-booking-reference">Бронь {payment.bookingNumber}</p>
      )}
      {checkout || waitingForCode ? (
        <div className="kiosk-scan-layout">
          <div
            className={`kiosk-qr${waitingForCode ? ' kiosk-qr-loading' : ''}`}
          >
            {checkout ? (
              <QRCode
                value={checkout}
                size={224}
                title="QR-код для оплаты через СБП"
              />
            ) : (
              <Skeleton className="aspect-square w-full" />
            )}
          </div>
          <div className="kiosk-scan-instructions">
            <p className="kiosk-price">{officeMoney(payment.amount)}</p>
            {checkout ? (
              <p>
                Откройте камеру телефона и наведите её на QR-код. Нажмите на
                появившуюся ссылку и оплатите через СБП.
              </p>
            ) : (
              <div className="kiosk-skeleton-copy">
                <Skeleton className="kiosk-skeleton-line" />
                <Skeleton className="kiosk-skeleton-line w-3/4" />
              </div>
            )}
            {paymentState}
          </div>
        </div>
      ) : (
        <>
          <p className="kiosk-price">{officeMoney(payment.amount)}</p>
          {paymentState}
        </>
      )}
    </section>
  );
}

function KioskStandby({
  logoSrc,
  onWake,
}: {
  logoSrc: string;
  onWake: () => void;
}) {
  const [visible, setVisible] = useState(false);
  const [videoVersion, setVideoVersion] = useState<string | null>(null);
  const [failedVersion, setFailedVersion] = useState<string>();
  const dialog = useRef<HTMLDialogElement>(null);
  const touchStart = useRef<{ x: number; y: number } | undefined>(undefined);
  useEffect(() => {
    if (visible) return;
    let timer: number;
    const arm = () => {
      window.clearTimeout(timer);
      if (!document.hidden) {
        timer = window.setTimeout(() => setVisible(true), STANDBY_IDLE_MS);
      }
    };
    arm();
    window.addEventListener('pointerdown', arm);
    window.addEventListener('keydown', arm);
    document.addEventListener('visibilitychange', arm);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointerdown', arm);
      window.removeEventListener('keydown', arm);
      document.removeEventListener('visibilitychange', arm);
    };
  }, [visible]);
  useEffect(() => {
    let active = true;
    let timer: number;
    const refreshVideo = async () => {
      try {
        const { version } = await kioskApi.standby();
        if (active) setVideoVersion(version);
      } catch {
        // Keep the last known video while the server is unavailable.
      } finally {
        if (active)
          timer = window.setTimeout(refreshVideo, SCHEDULE_REFRESH_MS);
      }
    };
    void refreshVideo();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, []);
  useEffect(() => {
    const element = dialog.current;
    if (!visible || !element) return;
    if (typeof element.showModal === 'function') element.showModal();
    else element.setAttribute('open', '');
  }, [visible]);

  if (!visible) return null;
  const wake = () => {
    setVisible(false);
    onWake();
  };
  return (
    <dialog
      ref={dialog}
      className="kiosk-standby"
      aria-label="Киоск в режиме ожидания"
      onCancel={(event) => {
        event.preventDefault();
        wake();
      }}
    >
      {!window.matchMedia('(prefers-reduced-motion: reduce)').matches && (
        <video
          src={kioskStandbyVideoUrl(
            videoVersion === failedVersion ? null : videoVersion,
          )}
          onError={() => {
            if (videoVersion) setFailedVersion(videoVersion);
          }}
          autoPlay
          muted
          loop
          playsInline
          aria-hidden="true"
        />
      )}
      <button
        type="button"
        className="kiosk-standby-wake"
        onClick={wake}
        onPointerDown={(event) => {
          if (event.pointerType !== 'mouse' && event.isPrimary) {
            touchStart.current = { x: event.clientX, y: event.clientY };
          }
        }}
        onPointerCancel={() => {
          touchStart.current = undefined;
        }}
        onPointerUp={(event) => {
          const start = touchStart.current;
          touchStart.current = undefined;
          if (
            start &&
            Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 32
          )
            wake();
        }}
      >
        <span className="kiosk-standby-cta">
          <span className="kiosk-standby-gesture" aria-hidden="true">
            <Hand />
          </span>
          <span>Забронируйте переговорную</span>
          <span className="kiosk-standby-gesture-label">
            Коснитесь экрана или смахните
          </span>
        </span>
      </button>
      <div className="kiosk-standby-brand" aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={logoSrc} alt="" />
      </div>
    </dialog>
  );
}

export default function KioskPage() {
  const config = useConfig();
  const { theme } = useTheme();
  const logoSrc = resolveSiteIcon(config, theme);
  const logoIncludesName =
    config?.brandMarkType !== 'text' &&
    (logoSrc === MSTYLE_BRAND_DEFAULTS.siteIconDark ||
      logoSrc === MSTYLE_BRAND_DEFAULTS.siteIconLight);
  const [ready, setReady] = useState(false);
  const [deviceToken, setDeviceToken] = useState('');
  const [status, setStatus] = useState<KioskStatus | null>(null);
  const [scheduleTomorrow, setScheduleTomorrow] = useState(false);
  const [tomorrowStatus, setTomorrowStatus] = useState<KioskStatus | null>(
    null,
  );
  const [tomorrowError, setTomorrowError] = useState('');
  const [currentScreen, setScreen] =
    useState<Exclude<Screen, 'history'>>('status');
  const pathname = usePathname();
  const router = useRouter();
  const historyRoute = pathname === '/kiosk/history';
  const [initialDate, setInitialDate] = useState<string>();
  const [session, setSession] = useState<KioskSession | null>(null);
  const screen: Screen =
    historyRoute && currentScreen === 'booking' && session
      ? 'history'
      : currentScreen;
  const [payment, setPayment] = useState<KioskPayment | null>(null);
  const [error, setError] = useState('');
  const [lastUpdate, setLastUpdate] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [roomUnavailable, setRoomUnavailable] = useState(false);
  const refreshStatus = useRef<(() => Promise<void>) | null>(null);
  const [now, setNow] = useState(Date.now());
  const [offset, setOffset] = useState(0);
  const [receipt, setReceipt] = useState<BookingReceipt | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [remaining, setRemaining] = useState(60);
  const kioskRoot = useRef<HTMLElement>(null);
  const settingsControl = useRef<HTMLButtonElement>(null);
  const bookControl = useRef<HTMLButtonElement>(null);
  const previousScreen = useRef<Screen>('status');
  const deadline = useRef(Date.now() + IDLE_MS);
  const finish = useCallback(() => {
    setSession(null);
    setPayment(null);
    setScreen('status');
    setFormKey((n) => n + 1);
  }, []);
  const completeBooking = useCallback(
    (result: BookingReceipt) => {
      finish();
      setReceipt(result);
    },
    [finish],
  );
  const openPayment = (value: KioskPayment) => {
    deadline.current = Date.now() + 3 * IDLE_MS;
    setRemaining(180);
    setSession(null);
    setPayment(value);
    setScreen('payment');
    if (historyRoute) router.replace('/kiosk');
  };
  useEffect(() => {
    if (historyRoute && !session) router.replace('/kiosk');
  }, [historyRoute, session, router]);
  const touch = useCallback(() => {
    const duration = screen === 'payment' ? 3 * IDLE_MS : IDLE_MS;
    deadline.current = Date.now() + duration;
    setRemaining(duration / 1000);
  }, [screen]);
  const completeLogin = useCallback(
    (value: KioskSession) => {
      touch();
      setSession(value);
      if (screen === 'login') setScreen('booking');
    },
    [screen, touch],
  );
  const settingUp = screen === 'admin' && !!session;
  useEffect(() => {
    const previous = previousScreen.current;
    previousScreen.current = screen;
    if (screen === 'status' && previous === 'status') return;
    window.scrollTo(0, 0);
    const returnControl =
      screen === 'status'
        ? previous === 'admin'
          ? settingsControl.current
          : bookControl.current
        : null;
    const target =
      kioskRoot.current?.querySelector<HTMLElement>('.kiosk-receipt') ??
      (returnControl && !returnControl.disabled
        ? returnControl
        : kioskRoot.current?.querySelector<HTMLElement>('h1'));
    target?.focus({ preventScroll: true });
  }, [screen, settingUp]);
  useEffect(() => {
    if (!deviceToken || screen !== 'status') return;
    let active = true;
    void kioskApi.status(deviceToken, true).then(
      (value) => {
        if (!active) return;
        setTomorrowStatus(value);
        setTomorrowError('');
      },
      () => {
        if (active)
          setTomorrowError('Не удалось загрузить расписание на завтра.');
      },
    );
    return () => {
      active = false;
    };
  }, [deviceToken, screen, lastUpdate]);
  useEffect(() => {
    try {
      setDeviceToken(localStorage.getItem(DEVICE_KEY) || '');
    } catch {
      setError('Разрешите хранение данных сайта для привязки планшета.');
    }
    setReady(true);
    const leave = () => finish();
    const hide = () => {
      if (document.hidden) finish();
    };
    const restoreKeyboardFocus = (event: KeyboardEvent) => {
      if (event.key === 'Tab' || event.key.startsWith('Arrow'))
        kioskRoot.current?.removeAttribute('data-pointer-focus');
    };
    window.addEventListener('pagehide', leave);
    window.addEventListener('pageshow', leave);
    window.addEventListener('keydown', restoreKeyboardFocus, true);
    document.addEventListener('visibilitychange', hide);
    return () => {
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('pageshow', leave);
      window.removeEventListener('keydown', restoreKeyboardFocus, true);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [finish]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(Date.now());
      const left = Math.max(
        0,
        Math.ceil((deadline.current - Date.now()) / 1000),
      );
      setRemaining(left);
      if (screen !== 'status' && left === 0) finish();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [screen, finish]);
  useEffect(() => {
    if (!deviceToken) return;
    let active = true;
    let fetching = false;
    const refresh = async () => {
      if (fetching) return;
      fetching = true;
      setRefreshing(true);
      try {
        const data = await kioskApi.status(deviceToken);
        if (active) {
          setStatus(data);
          setOffset(Date.parse(data.serverTime) - Date.now());
          setLastUpdate(Date.now());
          setRoomUnavailable(false);
          setError('');
        }
      } catch (e) {
        if (active) {
          const httpStatus = getErrorStatus(e);
          setLastUpdate(0);
          setRoomUnavailable(httpStatus === 404);
          if (httpStatus === 401) {
            try {
              localStorage.removeItem(DEVICE_KEY);
            } catch {
              // Revoked access is cleared from the current session even if storage is blocked.
            }
            setDeviceToken('');
            setError(
              'Доступ планшета отозван. Войдите как администратор и привяжите его снова.',
            );
          } else {
            setError(
              httpStatus === 404
                ? 'Переговорная больше недоступна. Откройте настройки, чтобы выбрать другую.'
                : getErrorMessage(e),
            );
          }
          if (httpStatus === 401 || httpStatus === 404) {
            setStatus(null);
            finish();
          }
        }
      } finally {
        fetching = false;
        if (active) setRefreshing(false);
      }
    };
    refreshStatus.current = refresh;
    const initial = window.setTimeout(refresh, 0);
    const timer = window.setInterval(() => void refresh(), SCHEDULE_REFRESH_MS);
    window.addEventListener('online', refresh);
    return () => {
      active = false;
      refreshStatus.current = null;
      window.clearTimeout(initial);
      window.clearInterval(timer);
      window.removeEventListener('online', refresh);
    };
  }, [deviceToken, finish, receipt]);
  useEffect(() => {
    if (!receipt) return;
    const timer = window.setTimeout(() => setReceipt(null), 12_000);
    return () => window.clearTimeout(timer);
  }, [receipt]);
  function bind(token: string) {
    try {
      localStorage.setItem(DEVICE_KEY, token);
    } catch {
      setError(
        'Не удалось сохранить привязку. Разрешите хранение данных сайта.',
      );
      return;
    }
    setDeviceToken(token);
    setError('');
    setRoomUnavailable(false);
    setStatus(null);
    setLastUpdate(0);
    finish();
  }
  function reset() {
    try {
      localStorage.removeItem(DEVICE_KEY);
    } catch {
      // The server has already revoked this device token.
    }
    setDeviceToken('');
    setError('');
    setRoomUnavailable(false);
    setStatus(null);
    setLastUpdate(0);
    finish();
  }
  function open(next: Exclude<Screen, 'history'>, date?: string) {
    deadline.current = Date.now() + IDLE_MS;
    setRemaining(60);
    setSession(null);
    setPayment(null);
    setReceipt(null);
    setInitialDate(date);
    setScreen(next);
  }
  const connected =
    !!status && lastUpdate > 0 && now - lastUpdate < 45000 && !error;
  const current = new Date(now + offset);
  const clock = current.toLocaleTimeString('ru-RU', {
    timeZone: 'Europe/Moscow',
    hour: '2-digit',
    minute: '2-digit',
  });
  const today = current.toLocaleDateString('sv-SE', {
    timeZone: 'Europe/Moscow',
  });
  const minute = Number(clock.split(':')[0]) * 60 + Number(clock.split(':')[1]);
  const currentSlot = status?.slots.find(
    (s) => s.start_minute <= minute && s.end_minute > minute,
  );
  const available = currentSlot?.state === 'free';
  const dashboardLoading = !ready || Boolean(deviceToken && !status && !error);
  const state =
    !connected || status?.date !== today
      ? 'Нет актуальных данных'
      : !currentSlot
        ? 'Вне часов работы'
        : available
          ? 'Свободна'
          : 'Занята';
  const todaySchedule = groupSchedule(status?.slots);
  const currentPeriod = todaySchedule.find(
    (s) => s.start_minute <= minute && s.end_minute > minute,
  );
  const liveSchedule = connected && status?.date === today;
  const nextFree = liveSchedule
    ? firstBookableSlot(status.slots, minute)
    : undefined;
  const tomorrowDate = shiftBookingDate(today, 1);
  const currentTomorrowStatus =
    tomorrowStatus?.date === tomorrowDate &&
    tomorrowStatus.room.id === status?.room.id
      ? tomorrowStatus
      : null;
  const shownStatus = scheduleTomorrow ? currentTomorrowStatus : status;
  const dayOptions = [
    {
      label: 'Сегодня',
      date: today,
      status: liveSchedule ? status : null,
      firstFree: nextFree,
      tomorrow: false,
      loading: false,
    },
    {
      label: 'Завтра',
      date: tomorrowDate,
      status: tomorrowError ? null : currentTomorrowStatus,
      firstFree:
        !tomorrowError && currentTomorrowStatus
          ? firstBookableSlot(currentTomorrowStatus.slots)
          : undefined,
      tomorrow: true,
      loading: !currentTomorrowStatus && !tomorrowError,
    },
  ];
  const schedule = scheduleTomorrow
    ? groupSchedule(shownStatus?.slots)
    : todaySchedule;
  const freeDay = schedule.length === 1 && schedule[0].state === 'free';
  const showCurrentPeriod = !scheduleTomorrow && liveSchedule;
  const workStart = schedule[0]?.start_minute ?? 0;
  const workEnd = schedule[schedule.length - 1]?.end_minute ?? 0;
  const workSpan = workEnd - workStart;
  const pastWidth = showCurrentPeriod
    ? Math.max(0, Math.min(minute, workEnd) - workStart)
    : 0;
  const firstTick = (Math.floor(workStart / 30) + 1) * 30;
  const ticks = Array.from(
    { length: Math.max(0, Math.ceil((workEnd - firstTick) / 30)) },
    (_, index) => firstTick + index * 30,
  );
  return (
    <main
      ref={kioskRoot}
      className={`kiosk kiosk-screen-${screen}${screen === 'status' && (!ready || deviceToken) ? ' kiosk-dashboard-screen' : ''}`}
      onPointerDownCapture={(event) => {
        event.currentTarget.toggleAttribute('data-pointer-focus', true);
        if (!(
          event.target instanceof Element &&
          event.target.closest('.kiosk-idle button')
        ))
          touch();
      }}
      onKeyDownCapture={(event) => {
        if (!(
          event.target instanceof Element &&
          event.target.closest('.kiosk-idle button')
        ))
          touch();
      }}
      onInputCapture={touch}
    >
      <header className="kiosk-header">
        <div>
          <SiteBrand
            config={config}
            showName={!logoIncludesName}
            variant={theme}
            size="sm"
            className="kiosk-brand"
          />
          {logoIncludesName && <span className="sr-only">M-STYLE</span>}
          {dashboardLoading && screen === 'status' ? (
            <div className="kiosk-room-title kiosk-room-title-loading">
              <Skeleton className="kiosk-skeleton-line" />
            </div>
          ) : (
            <p className="kiosk-room-title">
              {status?.room.title || 'Планшет переговорной'}
            </p>
          )}
        </div>
        <div className="kiosk-clock">
          <strong>{ready ? clock : '—:—'}</strong>
          <span>
            {ready
              ? `${current.toLocaleDateString('ru-RU', {
                  timeZone: 'Europe/Moscow',
                  day: 'numeric',
                  month: 'long',
                })} · МСК`
              : 'МСК'}
          </span>
        </div>
      </header>
      <div className="kiosk-content">
        {screen === 'status' && receipt && (
          <div className="kiosk-receipt" role="status" tabIndex={-1}>
            <CheckCircle2 size={30} />
            <div>
              <strong>
                {receipt.paymentConflict
                  ? 'Оплата получена, бронь требует проверки'
                  : receipt.invoicePaymentDue
                    ? 'Заявка принята'
                    : 'Бронирование создано'}{' '}
                · {receipt.statusLabel}
              </strong>
              {receipt.bookingNumber && (
                <p className="kiosk-booking-reference">
                  {receipt.invoicePaymentDue ? 'Заявка' : 'Бронь'}{' '}
                  {receipt.bookingNumber}
                </p>
              )}
              {receipt.paymentConflict && (
                <p>
                  Назовите номер заявки администратору. Время пока не
                  подтверждено.
                </p>
              )}
              {receipt.invoicePaymentDue && (
                <p>
                  Счёт готовится. Назовите номер заявки администратору
                  бизнес-центра. Время закрепляется после подтверждения оплаты,
                  если оно ещё свободно.
                </p>
              )}
              <p>Вы вышли из аккаунта.</p>
            </div>
          </div>
        )}
        {screen === 'status' && dashboardLoading ? (
          <KioskDashboardLoading />
        ) : (
          <>
            {error && (screen === 'status' || screen === 'booking') && (
              <div className="kiosk-error" role="alert">
                <WifiOff size={20} />
                <span>
                  {error}{' '}
                  {deviceToken &&
                    !roomUnavailable &&
                    'Повторяем подключение каждые 15 секунд.'}
                </span>
                {screen === 'status' && deviceToken && !roomUnavailable && (
                  <button
                    className="kiosk-back"
                    disabled={refreshing}
                    onClick={() => void refreshStatus.current?.()}
                  >
                    {refreshing ? 'Подключаемся…' : 'Повторить сейчас'}
                  </button>
                )}
              </div>
            )}
            {screen === 'status' &&
              (!deviceToken ? (
                <section className="kiosk-panel kiosk-stack">
                  <h1 tabIndex={-1}>Настройте планшет</h1>
                  <p className="kiosk-muted">
                    Привяжите устройство к переговорной, чтобы показывать
                    расписание и принимать бронирования.
                  </p>
                  <button
                    className="btn btn-primary"
                    onClick={() => open('admin')}
                  >
                    Войти как администратор
                  </button>
                </section>
              ) : (
                <div className="kiosk-dashboard">
                  <section
                    className={`kiosk-availability ${liveSchedule && currentSlot ? (available ? 'is-free' : 'is-busy') : ''}`}
                  >
                    <h1 className="kiosk-state" tabIndex={-1}>
                      {liveSchedule &&
                        currentSlot &&
                        (available ? (
                          <CheckCircle2 aria-hidden="true" />
                        ) : (
                          <Clock3 aria-hidden="true" />
                        ))}
                      {state}
                    </h1>
                    {liveSchedule &&
                      currentPeriod &&
                      (available ||
                        !nextFree ||
                        nextFree.start_minute !== currentPeriod.end_minute) && (
                        <p className="kiosk-until">
                          {kioskTime(currentPeriod.start_minute)}–
                          {kioskTime(currentPeriod.end_minute)}
                        </p>
                      )}
                    {nextFree && !available && (
                      <p className="kiosk-next-free">
                        Следующее свободное время с{' '}
                        <strong>{kioskTime(nextFree.start_minute)}</strong>
                      </p>
                    )}
                    {liveSchedule && !nextFree && (
                      <p className="kiosk-muted">
                        {isBookingWeekend(today)
                          ? 'Бронь на выходные оформляет администратор.'
                          : 'На сегодня нет свободного интервала от 1 часа.'}
                      </p>
                    )}
                    <div className="kiosk-dashboard-actions">
                      <button
                        className="btn btn-primary"
                        ref={bookControl}
                        disabled={!liveSchedule}
                        onClick={() =>
                          open(
                            'login',
                            scheduleTomorrow ? tomorrowDate : undefined,
                          )
                        }
                      >
                        Забронировать
                      </button>
                    </div>
                  </section>
                  <section className="kiosk-dashboard-schedule kiosk-stack">
                    <h2>Расписание</h2>
                    <div
                      className="kiosk-schedule-days"
                      role="group"
                      aria-label="День расписания"
                    >
                      {dayOptions.map((day) => (
                        <button
                          key={day.label}
                          type="button"
                          aria-pressed={scheduleTomorrow === day.tomorrow}
                          onClick={() => setScheduleTomorrow(day.tomorrow)}
                        >
                          <span className="kiosk-schedule-day-heading">
                            {day.label}
                            <span className="kiosk-schedule-day-date">
                              {scheduleDayLabel.format(
                                new Date(`${day.date}T00:00:00Z`),
                              )}
                            </span>
                          </span>
                          <span className="kiosk-schedule-day-detail">
                            {day.status?.slots.length ? (
                              <>
                                <span
                                  className={`kiosk-schedule-day-badge ${day.firstFree ? 'is-free' : 'is-busy'}`}
                                >
                                  {day.firstFree ? 'Свободна' : 'Занята'}
                                </span>
                                {day.firstFree
                                  ? `С ${kioskTime(day.firstFree.start_minute)}`
                                  : 'Нет интервала от 1 часа'}
                              </>
                            ) : day.loading ? (
                              <span
                                className="skeleton kiosk-skeleton-day-detail"
                                aria-hidden="true"
                              />
                            ) : day.status ? (
                              'Нет рабочих часов'
                            ) : (
                              'Нет данных о времени'
                            )}
                          </span>
                        </button>
                      ))}
                    </div>
                    {scheduleTomorrow && tomorrowError && (
                      <p role="alert">{tomorrowError}</p>
                    )}
                    {!shownStatus &&
                      !error &&
                      !(scheduleTomorrow && tomorrowError) && (
                        <KioskScheduleLoading />
                      )}
                    {shownStatus && !shownStatus.slots.length && (
                      <p>Рабочие интервалы не заданы.</p>
                    )}
                    {workSpan > 0 && !freeDay && (
                      <div className="kiosk-timeline" aria-hidden="true">
                        <div className="kiosk-timeline-track">
                          {schedule.map((period) => (
                            <span
                              key={period.start_minute}
                              className={`kiosk-timeline-segment ${period.state === 'free' ? 'is-free' : 'is-busy'}`}
                              style={{
                                left: `${(100 * (period.start_minute - workStart)) / workSpan}%`,
                                width: `${(100 * (period.end_minute - period.start_minute)) / workSpan}%`,
                              }}
                            />
                          ))}
                          {pastWidth > 0 && (
                            <span
                              className="kiosk-timeline-segment is-past"
                              style={{
                                width: `${(100 * pastWidth) / workSpan}%`,
                              }}
                            />
                          )}
                          {ticks.map((tick) => (
                            <span
                              key={tick}
                              className={`kiosk-timeline-tick ${tick % 60 === 0 ? 'is-hour' : ''}`}
                              style={{
                                left: `${(100 * (tick - workStart)) / workSpan}%`,
                              }}
                            />
                          ))}
                          {showCurrentPeriod &&
                            minute >= workStart &&
                            minute < workEnd && (
                              <span
                                className="kiosk-timeline-now"
                                style={{
                                  left: `${(100 * (minute - workStart)) / workSpan}%`,
                                }}
                              />
                            )}
                        </div>
                        <div className="kiosk-timeline-labels">
                          <span>{kioskTime(workStart)}</span>
                          <span>{kioskTime(workEnd)}</span>
                        </div>
                      </div>
                    )}
                    <div
                      className={`kiosk-schedule${freeDay ? ' kiosk-schedule-free-day' : ''}${!connected ? ' is-stale' : ''}`}
                      role={freeDay ? 'group' : undefined}
                      aria-label={
                        freeDay
                          ? 'Переговорная свободна весь рабочий день'
                          : undefined
                      }
                    >
                      {freeDay
                        ? [workStart, workEnd].map((time) => (
                            <div
                              className="kiosk-schedule-row is-free kiosk-schedule-endpoint"
                              key={time}
                            >
                              <span>{kioskTime(time)}</span>
                              {time === workStart && <strong>Свободно</strong>}
                            </div>
                          ))
                        : schedule.map((s) => (
                            <div
                              key={s.start_minute}
                              className={`kiosk-schedule-row ${s.state === 'free' ? 'is-free' : ''}`}
                              aria-current={
                                showCurrentPeriod &&
                                s.start_minute <= minute &&
                                minute < s.end_minute
                                  ? 'time'
                                  : undefined
                              }
                            >
                              <span>
                                {kioskTime(s.start_minute)}–
                                {kioskTime(s.end_minute)}
                              </span>
                              <strong>
                                {s.state === 'free' ? 'Свободно' : 'Занято'}
                              </strong>
                            </div>
                          ))}
                    </div>
                    {!connected && status && (
                      <p className="kiosk-muted">
                        Последние полученные данные. Доступность не
                        подтверждена.
                      </p>
                    )}
                  </section>
                </div>
              ))}
            {(screen === 'login' || screen === 'admin') && !session && (
              <LoginForm
                key={`${screen}-${formKey}`}
                admin={screen === 'admin'}
                deviceToken={deviceToken}
                onCancel={finish}
                onLogin={completeLogin}
                onWait={(seconds) => {
                  deadline.current = Date.now() + seconds * 1000;
                  setRemaining(seconds);
                }}
              />
            )}
            {screen === 'admin' && session && (
              <Setup
                session={session}
                deviceToken={deviceToken}
                boundRoomId={status?.room.id}
                onBound={bind}
                onReset={reset}
                onExit={finish}
              />
            )}
            {screen === 'booking' && session && status && (
              <Booking
                session={session}
                status={{ ...status, serverTime: current.toISOString() }}
                initialDate={initialDate}
                connected={connected && status.date === today}
                onExit={finish}
                onHistory={() => router.push('/kiosk/history')}
                onPayment={openPayment}
                onSuccess={completeBooking}
              />
            )}
            {screen === 'history' && session && (
              <KioskHistory
                session={session}
                onBack={() => router.replace('/kiosk')}
                onExit={finish}
                onPayment={openPayment}
                hoursLabel={hoursLabel}
              />
            )}
            {screen === 'payment' && payment && (
              <Payment
                payment={payment}
                onExit={finish}
                onSuccess={completeBooking}
              />
            )}
            {screen !== 'status' && screen !== 'payment' && remaining <= 15 && (
              <div className="kiosk-idle">
                <p>
                  <span role="status">Сессия скоро завершится.</span>{' '}
                  <span aria-hidden="true">{remaining} сек.</span>
                </p>
                <button
                  className="btn btn-secondary"
                  onClick={(event) => {
                    touch();
                    if (event.detail === 0)
                      kioskRoot.current
                        ?.querySelector('h1')
                        ?.focus({ preventScroll: true });
                  }}
                >
                  Продолжить
                </button>
              </div>
            )}
          </>
        )}
      </div>
      {screen === 'status' && (
        <footer className="kiosk-footer">
          {ready && !deviceToken && (
            <span>
              {connected
                ? 'Расписание обновляется автоматически'
                : 'Pass · Переговорные'}
            </span>
          )}
          <button
            ref={settingsControl}
            aria-label="Настройки планшета"
            title="Настройки планшета"
            onClick={() => open('admin')}
          >
            <Settings size={22} />
          </button>
        </footer>
      )}
      {screen === 'status' && deviceToken && liveSchedule && !receipt && (
        <KioskStandby
          logoSrc={resolveSiteIcon(config, 'dark')}
          onWake={() =>
            window.requestAnimationFrame(() =>
              bookControl.current?.focus({ preventScroll: true }),
            )
          }
        />
      )}
    </main>
  );
}
