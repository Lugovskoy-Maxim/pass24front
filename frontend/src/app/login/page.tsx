'use client';

/**
 * Вход / регистрация (email|SMS OTP) / сброс пароля.
 * mode: login | register | forgot; registerStep: form | verify.
 * SMS-вкладка зависит от config.smsRegistrationEnabled.
 * Dev: кнопки быстрых учёток из GET /auth/dev-accounts (не production).
 */
import { useState, useEffect, useCallback, FormEvent, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Mail, Phone } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { getHomePath } from '@/lib/permissions';
import { api, getErrorMessage, User, UserRole } from '@/lib/api';
import { useConfig } from '@/hooks/useConfig';
import { getUiLabels } from '@/lib/ui-labels';
import { SiteBrand } from '@/components/SiteBrand';
import { PersonNameFields } from '@/components/PersonNameFields';
import {
  FormErrorBanner,
  FormField,
  FormInput,
  PasswordInput,
} from '@/components/FormField';
import {
  buildFullName,
  getUserNameLabels,
  PersonNameParts,
} from '@/lib/person-name';
import {
  FieldErrors,
  hasFieldErrors,
  normalizeRuMobilePhone,
  validateLoginRegister,
  validatePasswordResetConfirm,
  validatePasswordResetRequest,
  validateRegistrationCode,
} from '@/lib/form-validation';
import { formatRuMobilePhone } from '@/lib/phone';
import { ThemeToggle } from '@/components/ThemeToggle';
import { useTheme } from '@/components/ThemeProvider';
import { useToast } from '@/components/Toast';

interface DevQuickLoginAccount {
  label: string;
  email: string;
  password: string;
  role: UserRole;
}

type PageMode = 'login' | 'register' | 'forgot';
type ForgotStep = 'request' | 'waiting' | 'confirm';

function formatCountdown(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function safeNextPath(raw: string | null): string | null {
  if (!raw) return null;
  // Только внутренние пути (защита от open redirect)
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;
  if (raw.startsWith('/login') || raw.startsWith('/invite')) return null;
  // Старый стартовый адрес мог сохраниться в закладке или параметре next.
  if (raw === '/passes' || raw === '/passes/') return null;
  return raw;
}

function LoginPageInner() {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextPath = safeNextPath(searchParams.get('next'));

  useEffect(() => {
    if (!authLoading && user) router.replace(nextPath || getHomePath(user));
  }, [user, authLoading, router, nextPath]);

  const [mode, setMode] = useState<PageMode>(() => {
    const requested = searchParams.get('mode');
    return requested === 'forgot' || requested === 'register'
      ? requested
      : 'login';
  });
  const [registerStep, setRegisterStep] = useState<'form' | 'verify'>('form');
  const [forgotStep, setForgotStep] = useState<ForgotStep>('request');
  const [verificationChannel, setVerificationChannel] = useState<
    'email' | 'phone'
  >('email');
  const [login, setLogin] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [verificationCode, setVerificationCode] = useState('');
  const [nameParts, setNameParts] = useState<PersonNameParts>({
    lastName: '',
    firstName: '',
    middleName: '',
  });
  const [company, setCompany] = useState('');
  const [birthDate, setBirthDate] = useState('');
  const [phone, setPhone] = useState('');
  const [verifiedPhone, setVerifiedPhone] = useState('');
  const [resetPhone, setResetPhone] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [formError, setFormError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [success, setSuccess] = useState('');
  const [infoMessage, setInfoMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const [devAccounts, setDevAccounts] = useState<DevQuickLoginAccount[]>([]);
  const [smsResendIn, setSmsResendIn] = useState(0);
  const [registrationId, setRegistrationId] = useState('');
  const [pushStatus, setPushStatus] = useState<
    'idle' | 'waiting' | 'confirmed' | 'expired'
  >('idle');
  const [resetResendIn, setResetResendIn] = useState(0);
  const [adminContact, setAdminContact] = useState<{
    phone?: string;
    email?: string;
  } | null>(null);
  const [personalDataAccepted, setPersonalDataAccepted] = useState(false);
  const {
    login: authLogin,
    requestRegistrationCode,
    confirmRegistration,
    completeSession,
  } = useAuth();
  const config = useConfig();
  const labels = getUiLabels(config);
  const ph = labels.placeholders;
  const { theme } = useTheme();
  const { toast } = useToast();
  const smsRegistrationEnabled = config?.smsRegistrationEnabled !== false;
  const smsDisabledMessage =
    config?.smsRegistrationDisabledMessage?.trim() ||
    'Скоро функция будет работать';

  const finishPhoneRegistration = useCallback(
    (result: { message?: string; user: User; token: string }) => {
      const message =
        result.message || 'Профиль успешно подтверждён. Вы вошли в аккаунт.';
      setPushStatus('confirmed');
      setSuccess(message);
      toast(message, 'success');
      setInfoMessage('');
      setSmsResendIn(0);
      setRegistrationId('');
      setFieldErrors({});
      completeSession(result.user, result.token);
    },
    [completeSession, toast],
  );

  useEffect(() => {
    api
      .getDevAccounts()
      .then((result) => setDevAccounts(result.accounts))
      .catch(() => setDevAccounts([]));
  }, []);

  useEffect(() => {
    if (!smsRegistrationEnabled && verificationChannel === 'phone') {
      setVerificationChannel('email');
    }
  }, [smsRegistrationEnabled, verificationChannel]);

  useEffect(() => {
    if (smsResendIn <= 0) return;
    const timer = window.setTimeout(
      () => setSmsResendIn((prev) => prev - 1),
      1000,
    );
    return () => window.clearTimeout(timer);
  }, [smsResendIn]);

  useEffect(() => {
    if (resetResendIn <= 0) return;
    const timer = window.setTimeout(
      () => setResetResendIn((prev) => prev - 1),
      1000,
    );
    return () => window.clearTimeout(timer);
  }, [resetResendIn]);

  useEffect(() => {
    if (
      mode !== 'register' ||
      registerStep !== 'verify' ||
      verificationChannel !== 'phone' ||
      !registrationId
    ) {
      return;
    }

    let cancelled = false;
    let timer: number | undefined;
    setPushStatus('waiting');

    const checkStatus = async () => {
      try {
        const result = await api.getRegistrationStatus(registrationId);
        if (cancelled) return;
        if (result.status === 'confirmed') {
          if (!result.user || !result.token) {
            setFormError(
              'Профиль подтверждён, но не удалось войти автоматически. Войдите вручную.',
            );
            setPushStatus('confirmed');
            return;
          }
          finishPhoneRegistration({
            message: result.message,
            user: result.user,
            token: result.token,
          });
          return;
        }
        if (result.status === 'expired') {
          setPushStatus('expired');
          setFormError(
            result.message ||
              'Время подтверждения истекло. Запросите push снова.',
          );
          return;
        }
        timer = window.setTimeout(checkStatus, 2500);
      } catch (err) {
        if (cancelled) return;
        const message = getErrorMessage(err, '');
        if (/не найден|заверш/i.test(message)) {
          setFormError(message);
          setPushStatus('expired');
          return;
        }
        // Кратковременный сетевой сбой не прерывает ожидание push.
        timer = window.setTimeout(checkStatus, 4000);
      }
    };

    timer = window.setTimeout(checkStatus, 1000);
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [
    mode,
    registerStep,
    verificationChannel,
    registrationId,
    finishPhoneRegistration,
  ]);

  useEffect(() => {
    if (mode !== 'forgot' || forgotStep !== 'waiting' || !resetToken) return;

    let cancelled = false;
    let timer: number | undefined;
    const checkStatus = async () => {
      try {
        const result = await api.getPasswordResetStatus(resetToken);
        if (cancelled) return;
        if (result.status === 'confirmed') {
          setForgotStep('confirm');
          setInfoMessage('Телефон подтверждён. Установите новый пароль.');
          setFormError('');
          return;
        }
        if (result.status === 'expired') {
          setForgotStep('request');
          setResetToken('');
          setFormError(
            result.message ||
              'Время подтверждения истекло. Запросите push снова.',
          );
          return;
        }
        timer = window.setTimeout(checkStatus, 2500);
      } catch {
        if (!cancelled) timer = window.setTimeout(checkStatus, 4000);
      }
    };

    timer = window.setTimeout(checkStatus, 1000);
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [mode, forgotStep, resetToken]);

  const clearFieldError = (field: string) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  if (authLoading || user) {
    return (
      <div className="app-shell-center flex flex-col items-center justify-center gap-3">
        <div className="animate-pulse text-[var(--muted)]">Загрузка...</div>
      </div>
    );
  }

  const performLogin = async (loginValue: string, loginPassword: string) => {
    setFormError('');
    setFieldErrors({});
    setLoading(true);
    try {
      const normalizedLogin =
        normalizeRuMobilePhone(loginValue) || loginValue.trim().toLowerCase();
      await authLogin(normalizedLogin, loginPassword);
    } catch (err) {
      setFormError(getErrorMessage(err, 'Ошибка входа'));
    } finally {
      setLoading(false);
    }
  };

  const resolveEffectiveChannel = (): 'email' | 'phone' => {
    const normalizedPhone = normalizeRuMobilePhone(phone);
    const trimmedEmail = email.trim().toLowerCase();
    if (verificationChannel === 'phone') {
      return smsRegistrationEnabled ? 'phone' : 'email';
    }
    if (normalizedPhone && !trimmedEmail && smsRegistrationEnabled)
      return 'phone';
    return 'email';
  };

  const handleSmsChannelClick = () => {
    if (!smsRegistrationEnabled) {
      toast(smsDisabledMessage, 'info');
      return;
    }
    setVerificationChannel('phone');
    clearFieldError('email');
  };

  const buildRegisterPayload = () => {
    const normalizedPhone = normalizeRuMobilePhone(phone) || undefined;
    const trimmedEmail = email.trim().toLowerCase() || undefined;
    const channel = resolveEffectiveChannel();

    const payload: {
      email?: string;
      phone?: string;
      verificationChannel: 'email' | 'phone';
      password: string;
      passwordConfirm: string;
      lastName: string;
      firstName: string;
      middleName?: string;
      birthDate?: string;
      fullName: string;
      company: string;
    } = {
      verificationChannel: channel,
      password,
      passwordConfirm,
      lastName: nameParts.lastName.trim(),
      firstName: nameParts.firstName.trim(),
      middleName: nameParts.middleName.trim() || undefined,
      birthDate: birthDate
        ? birthDate.split('.').reverse().join('-')
        : undefined,
      fullName: buildFullName(nameParts),
      company: company.trim(),
    };

    if (channel === 'phone') {
      payload.phone = normalizedPhone;
      if (trimmedEmail) payload.email = trimmedEmail;
    } else {
      payload.email = trimmedEmail;
      if (normalizedPhone) payload.phone = normalizedPhone;
    }

    return payload;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();

    if (mode === 'forgot') {
      await handleForgotSubmit();
      return;
    }

    const effectiveChannel =
      mode === 'register' ? resolveEffectiveChannel() : undefined;
    const errors = validateLoginRegister({
      mode: mode === 'register' ? 'register' : 'login',
      email: mode === 'login' ? login : email,
      password,
      passwordConfirm: mode === 'register' ? passwordConfirm : undefined,
      nameParts: mode === 'register' ? nameParts : undefined,
      company: mode === 'register' ? company : undefined,
      phone: mode === 'register' ? phone : undefined,
      verificationChannel: effectiveChannel,
      blockedEmailDomains: config?.blockedEmailDomains,
    });
    if (
      mode === 'register' &&
      registerStep === 'form' &&
      !personalDataAccepted
    ) {
      errors.personalDataConsent =
        'Подтвердите согласие на обработку персональных данных';
    }
    setFieldErrors(errors);
    if (hasFieldErrors(errors)) return;

    if (
      mode === 'register' &&
      effectiveChannel === 'phone' &&
      !smsRegistrationEnabled
    ) {
      toast(smsDisabledMessage, 'info');
      return;
    }

    if (mode === 'login') {
      await performLogin(login, password);
      return;
    }

    if (registerStep === 'verify') {
      const codeErrors = validateRegistrationCode(
        verificationCode,
        verificationChannel,
      );
      setFieldErrors(codeErrors);
      if (hasFieldErrors(codeErrors)) return;

      setFormError('');
      setLoading(true);
      try {
        const confirmPayload =
          verificationChannel === 'phone'
            ? { phone: verifiedPhone, code: verificationCode.trim() }
            : {
                email: email.trim().toLowerCase(),
                code: verificationCode.trim(),
              };
        const result = await confirmRegistration(confirmPayload);
        setSuccess(result.message);
        toast(result.message, 'success');
        setInfoMessage('');
        setSmsResendIn(0);
        setFieldErrors({});
      } catch (err) {
        setFormError(getErrorMessage(err, 'Неверный код подтверждения'));
      } finally {
        setLoading(false);
      }
      return;
    }

    setFormError('');
    setSuccess('');
    setInfoMessage('');
    setLoading(true);
    try {
      const payload = buildRegisterPayload();
      const result = await requestRegistrationCode(payload);
      setInfoMessage(result.message);
      setVerificationChannel(
        result.verificationChannel || payload.verificationChannel,
      );
      if (result.verificationChannel === 'phone') {
        setVerifiedPhone(payload.phone || '');
        setSmsResendIn(result.retryAfterSeconds ?? 0);
        setRegistrationId(result.registrationId || '');
        setPushStatus('waiting');
      } else {
        setSmsResendIn(0);
        setRegistrationId('');
        setPushStatus('idle');
      }
      setRegisterStep('verify');
      setVerificationCode('');
      setFieldErrors({});
    } catch (err) {
      setFormError(getErrorMessage(err, 'Ошибка регистрации'));
    } finally {
      setLoading(false);
    }
  };

  const handleForgotSubmit = async () => {
    if (forgotStep === 'request') {
      const errors = validatePasswordResetRequest(resetPhone);
      setFieldErrors(errors);
      if (hasFieldErrors(errors)) return;

      setFormError('');
      setInfoMessage('');
      setLoading(true);
      try {
        const normalizedPhone = normalizeRuMobilePhone(resetPhone)!;
        const result = await api.requestPasswordReset({
          phone: normalizedPhone,
        });
        setAdminContact(
          result.contact || {
            phone: config?.sitePhone,
            email: config?.siteEmail,
          },
        );
        setInfoMessage(result.message);
        if (result.recoveryChannel === 'phone' && result.resetToken) {
          setResetToken(result.resetToken);
          setForgotStep('waiting');
          setResetResendIn(result.retryAfterSeconds || 120);
          setVerificationCode('');
          setPassword('');
          setPasswordConfirm('');
        }
        setFieldErrors({});
      } catch (err) {
        setFormError(
          getErrorMessage(err, 'Не удалось запросить восстановление'),
        );
      } finally {
        setLoading(false);
      }
      return;
    }

    const errors = validatePasswordResetConfirm({
      password,
      passwordConfirm,
    });
    setFieldErrors(errors);
    if (hasFieldErrors(errors)) return;

    setFormError('');
    setLoading(true);
    try {
      const result = await api.confirmPasswordReset({
        resetToken,
        password,
        passwordConfirm,
      });
      setSuccess(result.message);
      setInfoMessage('');
      setMode('login');
      setForgotStep('request');
      setPassword('');
      setPasswordConfirm('');
      setVerificationCode('');
      setResetPhone('');
      setResetToken('');
      setResetResendIn(0);
      setFieldErrors({});
    } catch (err) {
      setFormError(getErrorMessage(err, 'Не удалось сменить пароль'));
    } finally {
      setLoading(false);
    }
  };

  const handleResendCode = async () => {
    if (smsResendIn > 0) return;
    setFormError('');
    setFieldErrors({});
    setLoading(true);
    try {
      const result = await requestRegistrationCode(buildRegisterPayload());
      setInfoMessage(result.message);
      setVerificationCode('');
      if (result.verificationChannel === 'phone') {
        setSmsResendIn(result.retryAfterSeconds ?? 0);
        setRegistrationId(result.registrationId || '');
        setPushStatus('waiting');
      }
    } catch (err) {
      setFormError(getErrorMessage(err, 'Не удалось отправить код'));
    } finally {
      setLoading(false);
    }
  };

  const handleResendResetCode = async () => {
    if (resetResendIn > 0) return;
    setFormError('');
    setFieldErrors({});
    setLoading(true);
    try {
      const normalizedPhone = normalizeRuMobilePhone(resetPhone);
      if (!normalizedPhone) return;
      const result = await api.requestPasswordReset({ phone: normalizedPhone });
      setInfoMessage(result.message);
      setAdminContact(result.contact || adminContact);
      if (result.recoveryChannel === 'phone' && result.resetToken) {
        setResetToken(result.resetToken);
        setForgotStep('waiting');
        setResetResendIn(result.retryAfterSeconds || 120);
      }
      setVerificationCode('');
    } catch (err) {
      setFormError(getErrorMessage(err, 'Не удалось отправить код'));
    } finally {
      setLoading(false);
    }
  };

  const handlePhoneBlur = () => {
    const normalized = normalizeRuMobilePhone(phone);
    if (normalized) setPhone(formatRuMobilePhone(normalized));
  };

  const handleQuickLogin = (loginEmail: string, loginPassword: string) => {
    setLogin(loginEmail);
    setPassword(loginPassword);
    void performLogin(loginEmail, loginPassword);
  };

  const switchMode = (next: PageMode) => {
    setMode(next);
    setRegisterStep('form');
    setForgotStep('request');
    setVerificationCode('');
    setRegistrationId('');
    setPushStatus('idle');
    setFormError('');
    setFieldErrors({});
    setSuccess('');
    setInfoMessage('');
    setPasswordConfirm('');
    setSmsResendIn(0);
    setResetResendIn(0);
    if (next !== 'register') setPersonalDataAccepted(false);
    if (next === 'forgot') {
      const loginPhone = normalizeRuMobilePhone(login);
      setResetPhone(loginPhone ? formatRuMobilePhone(loginPhone) : '');
      setResetToken('');
      setAdminContact({
        phone: config?.sitePhone,
        email: config?.siteEmail,
      });
    }
  };

  const backToRegisterForm = () => {
    setRegisterStep('form');
    setVerificationCode('');
    setFormError('');
    setFieldErrors({});
    setInfoMessage('');
    setRegistrationId('');
    setPushStatus('idle');
  };

  const verificationTarget =
    verificationChannel === 'phone'
      ? formatRuMobilePhone(verifiedPhone || phone)
      : email;

  const contactPhone = adminContact?.phone || config?.sitePhone;
  const contactEmail = adminContact?.email || config?.siteEmail;

  const submitLabel = (() => {
    if (loading) return 'Загрузка...';
    if (mode === 'login') return 'Войти';
    if (mode === 'forgot') {
      return forgotStep === 'confirm'
        ? 'Сохранить новый пароль'
        : 'Получить push';
    }
    if (registerStep === 'verify') return 'Подтвердить регистрацию';
    return 'Получить код';
  })();

  return (
    <div className="app-shell-center flex items-center justify-center p-4 bg-[var(--bg)] relative">
      <div className="absolute top-4 right-4">
        <ThemeToggle />
      </div>
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <div className="flex justify-center mb-4">
            <SiteBrand
              config={config}
              size="lg"
              showTagline
              layout="column"
              variant={theme === 'dark' ? 'dark' : 'light'}
            />
          </div>
          {(config?.sitePhone || config?.siteEmail) && (
            <div
              className="flex flex-wrap items-center justify-center gap-4 text-sm"
              style={{ color: 'var(--header-muted)' }}
            >
              {config.sitePhone && (
                <a
                  href={`tel:${config.sitePhone}`}
                  className="inline-flex items-center gap-1.5 hover:opacity-80 transition-opacity"
                  style={{ color: 'var(--header-muted)' }}
                >
                  <Phone className="w-4 h-4" />
                  {config.sitePhone}
                </a>
              )}
              {config.siteEmail && (
                <a
                  href={`mailto:${config.siteEmail}`}
                  className="inline-flex items-center gap-1.5 hover:opacity-80 transition-opacity"
                  style={{ color: 'var(--header-muted)' }}
                >
                  <Mail className="w-4 h-4" />
                  {config.siteEmail}
                </a>
              )}
            </div>
          )}
        </div>

        <div className="card p-6">
          {mode !== 'forgot' && (
            <div className="flex gap-1 mb-6 p-1 surface-muted rounded">
              <button
                type="button"
                className={`flex-1 py-2 text-sm rounded transition-colors ${mode === 'login' ? 'bg-[var(--surface-elevated)] shadow-sm font-medium text-[var(--text)]' : 'text-[var(--muted)]'}`}
                onClick={() => switchMode('login')}
              >
                Вход
              </button>
              <button
                type="button"
                className={`flex-1 py-2 text-sm rounded transition-colors ${mode === 'register' ? 'bg-[var(--surface-elevated)] shadow-sm font-medium text-[var(--text)]' : 'text-[var(--muted)]'}`}
                onClick={() => switchMode('register')}
              >
                Регистрация
              </button>
            </div>
          )}

          {mode === 'forgot' && (
            <div className="mb-6">
              <h2 className="text-lg font-semibold text-[var(--text)]">
                Восстановление пароля
              </h2>
              <p className="text-sm text-[var(--muted)] mt-1">
                Подтвердите восстановление через SIM-PUSH на номере, привязанном
                к аккаунту.
              </p>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            {mode === 'register' && registerStep === 'form' && (
              <>
                <PersonNameFields
                  value={nameParts}
                  labels={getUserNameLabels('tenant')}
                  onChange={setNameParts}
                  errors={fieldErrors}
                  onClearError={clearFieldError}
                />
                <FormField id="birthDate" label="Дата рождения">
                  <FormInput
                    id="birthDate"
                    type="text"
                    inputMode="numeric"
                    placeholder="ДД.ММ.ГГГГ"
                    pattern="[0-9]{2}\.[0-9]{2}\.[0-9]{4}"
                    maxLength={10}
                    value={birthDate}
                    onChange={(e) => {
                      const value = e.target.value;
                      const date = /^\d{4}-\d{2}-\d{2}$/.test(value)
                        ? value.split('-').reverse().join('.')
                        : value;
                      const digits = date.replace(/\D/g, '').slice(0, 8);
                      setBirthDate(
                        [
                          digits.slice(0, 2),
                          digits.slice(2, 4),
                          digits.slice(4),
                        ]
                          .filter(Boolean)
                          .join('.'),
                      );
                    }}
                  />
                </FormField>
                <FormField
                  id="company"
                  label="Компания (арендатор)"
                  required
                  error={fieldErrors.company}
                >
                  <FormInput
                    id="company"
                    value={company}
                    onChange={(e) => {
                      setCompany(e.target.value);
                      clearFieldError('company');
                    }}
                    invalid={!!fieldErrors.company}
                    placeholder={ph.company}
                  />
                </FormField>

                <div className="space-y-2">
                  <p className="text-sm font-medium text-[var(--text)]">
                    Подтверждение регистрации
                  </p>
                  <div className="channel-tabs">
                    <button
                      type="button"
                      className={`channel-tabs__btn ${verificationChannel === 'email' ? 'channel-tabs__btn--active' : ''}`}
                      onClick={() => {
                        setVerificationChannel('email');
                        clearFieldError('phone');
                      }}
                    >
                      По email
                    </button>
                    <button
                      type="button"
                      className={[
                        'channel-tabs__btn',
                        verificationChannel === 'phone'
                          ? 'channel-tabs__btn--active'
                          : '',
                        !smsRegistrationEnabled
                          ? 'channel-tabs__btn--disabled'
                          : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      onClick={handleSmsChannelClick}
                      aria-disabled={!smsRegistrationEnabled}
                    >
                      По SMS
                    </button>
                  </div>
                </div>

                {verificationChannel === 'email' ? (
                  <>
                    <FormField
                      id="email"
                      label="Email"
                      required
                      error={fieldErrors.email}
                      hint="Только корпоративная почта в зоне .ru (не Gmail / Outlook / iCloud)"
                    >
                      <FormInput
                        id="email"
                        type="email"
                        value={email}
                        onChange={(e) => {
                          setEmail(e.target.value);
                          clearFieldError('email');
                        }}
                        invalid={!!fieldErrors.email}
                        autoComplete="email"
                        placeholder={ph.email}
                      />
                    </FormField>
                    <FormField
                      id="phone"
                      label="Телефон"
                      error={fieldErrors.phone}
                    >
                      <FormInput
                        id="phone"
                        type="tel"
                        value={phone}
                        onChange={(e) => {
                          setPhone(e.target.value);
                          clearFieldError('phone');
                        }}
                        onBlur={handlePhoneBlur}
                        invalid={!!fieldErrors.phone}
                        placeholder={ph.phone}
                      />
                    </FormField>
                  </>
                ) : (
                  <>
                    <FormField
                      id="phone"
                      label="Телефон"
                      required
                      error={fieldErrors.phone}
                    >
                      <FormInput
                        id="phone"
                        type="tel"
                        value={phone}
                        onChange={(e) => {
                          setPhone(e.target.value);
                          clearFieldError('phone');
                        }}
                        onBlur={handlePhoneBlur}
                        invalid={!!fieldErrors.phone}
                        placeholder={ph.phone}
                      />
                    </FormField>
                    <FormField
                      id="email"
                      label="Email"
                      hint="Необязательно · только .ru (не Gmail / Outlook / iCloud)"
                      error={fieldErrors.email}
                    >
                      <FormInput
                        id="email"
                        type="text"
                        value={email}
                        onChange={(e) => {
                          setEmail(e.target.value);
                          clearFieldError('email');
                        }}
                        invalid={!!fieldErrors.email}
                        autoComplete="email"
                        placeholder={ph.email}
                      />
                    </FormField>
                  </>
                )}
              </>
            )}

            {mode === 'register' && registerStep === 'verify' && (
              <div className="space-y-3">
                <p className="text-sm text-[var(--text)]">
                  {verificationChannel === 'phone'
                    ? 'Подтвердите запрос в SIM-PUSH на телефоне. После подтверждения регистрация продолжится автоматически для номера '
                    : 'Введите 4-значный код, отправленный на '}
                  <span className="font-medium">{verificationTarget}</span>
                </p>
                {verificationChannel === 'phone' &&
                  pushStatus === 'waiting' && (
                    <div className="surface-muted rounded p-3">
                      <div className="text-sm text-[var(--muted)]">
                        <span className="inline-block h-2 w-2 rounded-full bg-[var(--primary)] animate-pulse mr-2" />
                        Вы получили push. Ожидаем ответ от сервера…
                      </div>
                    </div>
                  )}
                <FormField
                  id="verificationCode"
                  label={
                    verificationChannel === 'phone'
                      ? 'Код из SMS (если пришёл вместо push)'
                      : 'Код подтверждения'
                  }
                  required={verificationChannel === 'email'}
                  error={fieldErrors.code}
                >
                  <FormInput
                    id="verificationCode"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={verificationCode}
                    onChange={(e) => {
                      const maxLen = verificationChannel === 'phone' ? 8 : 4;
                      setVerificationCode(
                        e.target.value.replace(/\D/g, '').slice(0, maxLen),
                      );
                      clearFieldError('code');
                    }}
                    invalid={!!fieldErrors.code}
                    placeholder={ph.verificationCode}
                    className="tracking-[0.3em] text-center text-lg font-mono"
                  />
                </FormField>
                <p className="text-xs text-[var(--muted)]">
                  Запрос действует 15 минут.
                  {verificationChannel === 'email'
                    ? ' Проверьте папку «Спам», если письма нет.'
                    : ' Не закрывайте эту страницу. Если оператор заменит push на SMS, введите полученный код ниже.'}
                </p>
              </div>
            )}

            {mode === 'login' && (
              <>
                <FormField
                  id="login"
                  label="Логин, email или телефон"
                  required
                  error={fieldErrors.email}
                >
                  <FormInput
                    id="login"
                    type="text"
                    value={login}
                    onChange={(e) => {
                      setLogin(e.target.value);
                      clearFieldError('email');
                    }}
                    onBlur={() => {
                      const normalized = normalizeRuMobilePhone(login);
                      if (normalized) setLogin(formatRuMobilePhone(normalized));
                    }}
                    invalid={!!fieldErrors.email}
                    autoComplete="username"
                    placeholder={ph.login}
                  />
                </FormField>
                <FormField
                  id="password"
                  label="Пароль"
                  required
                  error={fieldErrors.password}
                >
                  <PasswordInput
                    id="password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      clearFieldError('password');
                    }}
                    invalid={!!fieldErrors.password}
                    autoComplete="current-password"
                  />
                </FormField>
                <div className="flex justify-end -mt-1">
                  <button
                    type="button"
                    className="text-sm text-[var(--primary)] hover:underline"
                    onClick={() => switchMode('forgot')}
                  >
                    Забыли пароль?
                  </button>
                </div>
              </>
            )}

            {mode === 'register' && registerStep === 'form' && (
              <>
                <FormField
                  id="password"
                  label="Пароль"
                  required
                  error={fieldErrors.password}
                  hint="Минимум 6 символов"
                >
                  <PasswordInput
                    id="password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      clearFieldError('password');
                    }}
                    invalid={!!fieldErrors.password}
                    autoComplete="new-password"
                  />
                </FormField>
                <FormField
                  id="passwordConfirm"
                  label="Повторите пароль"
                  required
                  error={fieldErrors.passwordConfirm}
                >
                  <PasswordInput
                    id="passwordConfirm"
                    value={passwordConfirm}
                    onChange={(e) => {
                      setPasswordConfirm(e.target.value);
                      clearFieldError('passwordConfirm');
                    }}
                    invalid={!!fieldErrors.passwordConfirm}
                    autoComplete="new-password"
                  />
                </FormField>
                <label className="flex items-start gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-3 text-sm text-[var(--muted)]">
                  <input
                    type="checkbox"
                    className="mt-1 h-4 w-4 shrink-0 accent-[var(--primary)]"
                    checked={personalDataAccepted}
                    onChange={(e) => {
                      setPersonalDataAccepted(e.target.checked);
                      clearFieldError('personalDataConsent');
                    }}
                  />
                  <span>
                    Я принимаю условия{' '}
                    <a
                      href="https://mstyle.ru/privacy-policy/"
                      target="_blank"
                      rel="noreferrer"
                      className="text-[var(--primary)] hover:underline"
                    >
                      политики конфиденциальности
                    </a>{' '}
                    и даю{' '}
                    <a
                      href="https://mstyle.ru/soglasen-s-obrabotkoy-personalnyh-dannyh/"
                      target="_blank"
                      rel="noreferrer"
                      className="text-[var(--primary)] hover:underline"
                    >
                      согласие на обработку персональных данных
                    </a>
                    .
                    {fieldErrors.personalDataConsent && (
                      <span className="block mt-1 text-[var(--danger)]">
                        {fieldErrors.personalDataConsent}
                      </span>
                    )}
                  </span>
                </label>
              </>
            )}

            {mode === 'forgot' && forgotStep === 'request' && (
              <FormField
                id="resetPhone"
                label="Телефон аккаунта"
                required
                error={fieldErrors.phone}
              >
                <FormInput
                  id="resetPhone"
                  type="tel"
                  value={resetPhone}
                  onChange={(e) => {
                    setResetPhone(e.target.value);
                    clearFieldError('phone');
                  }}
                  onBlur={() => {
                    const normalized = normalizeRuMobilePhone(resetPhone);
                    if (normalized)
                      setResetPhone(formatRuMobilePhone(normalized));
                  }}
                  invalid={!!fieldErrors.phone}
                  autoComplete="tel"
                  placeholder={ph.phone}
                />
              </FormField>
            )}

            {mode === 'forgot' && forgotStep === 'waiting' && (
              <div className="surface-muted rounded p-3">
                <div className="text-sm text-[var(--muted)]">
                  <span className="inline-block h-2 w-2 rounded-full bg-[var(--primary)] animate-pulse mr-2" />
                  Вы получили push. Ожидаем ответ от сервера…
                </div>
              </div>
            )}

            {mode === 'forgot' && forgotStep === 'confirm' && (
              <>
                <p className="text-sm text-[var(--text)]">
                  Номер <span className="font-medium">{resetPhone}</span>{' '}
                  подтверждён. Установите новый пароль.
                </p>
                <FormField
                  id="newPassword"
                  label="Новый пароль"
                  required
                  error={fieldErrors.password}
                  hint="Минимум 6 символов"
                >
                  <PasswordInput
                    id="newPassword"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      clearFieldError('password');
                    }}
                    invalid={!!fieldErrors.password}
                    autoComplete="new-password"
                  />
                </FormField>
                <FormField
                  id="newPasswordConfirm"
                  label="Повторите пароль"
                  required
                  error={fieldErrors.passwordConfirm}
                >
                  <PasswordInput
                    id="newPasswordConfirm"
                    value={passwordConfirm}
                    onChange={(e) => {
                      setPasswordConfirm(e.target.value);
                      clearFieldError('passwordConfirm');
                    }}
                    invalid={!!fieldErrors.passwordConfirm}
                    autoComplete="new-password"
                  />
                </FormField>
              </>
            )}

            {success && mode === 'login' && (
              <div className="text-sm text-[var(--status-active)] bg-[var(--status-active-soft)] px-3 py-2 rounded-md border border-[var(--status-active-border)]">
                {success}
              </div>
            )}

            {infoMessage && (mode === 'register' || mode === 'forgot') && (
              <div className="text-sm text-[var(--status-active)] bg-[var(--status-active-soft)] px-3 py-2 rounded-md border border-[var(--status-active-border)]">
                {infoMessage}
              </div>
            )}

            {mode === 'forgot' && (contactPhone || contactEmail) && (
              <div className="text-sm text-[var(--muted)] bg-[var(--surface-muted)] px-3 py-2 rounded-md border border-[var(--border)] space-y-1">
                <p className="font-medium text-[var(--text)]">
                  Связаться с администратором
                </p>
                {contactPhone && (
                  <a
                    href={`tel:${contactPhone}`}
                    className="inline-flex items-center gap-1.5 text-[var(--primary)] hover:underline"
                  >
                    <Phone className="w-3.5 h-3.5" />
                    {contactPhone}
                  </a>
                )}
                {contactEmail && (
                  <div>
                    <a
                      href={`mailto:${contactEmail}`}
                      className="inline-flex items-center gap-1.5 text-[var(--primary)] hover:underline"
                    >
                      <Mail className="w-3.5 h-3.5" />
                      {contactEmail}
                    </a>
                  </div>
                )}
              </div>
            )}

            <FormErrorBanner message={formError} />

            {mode !== 'forgot' || forgotStep !== 'waiting'
              ? !(
                  mode === 'register' &&
                  registerStep === 'verify' &&
                  verificationChannel === 'phone' &&
                  !verificationCode
                ) && (
                  <button
                    type="submit"
                    className="btn btn-primary w-full"
                    disabled={loading}
                  >
                    {submitLabel}
                  </button>
                )
              : null}

            {mode === 'register' && registerStep === 'verify' && (
              <div className="flex flex-col sm:flex-row gap-2">
                <button
                  type="button"
                  className="btn btn-secondary flex-1"
                  disabled={loading}
                  onClick={backToRegisterForm}
                >
                  Изменить данные
                </button>
                <button
                  type="button"
                  className="btn btn-secondary flex-1"
                  disabled={
                    loading ||
                    (verificationChannel === 'phone' && smsResendIn > 0)
                  }
                  onClick={() => void handleResendCode()}
                >
                  {verificationChannel === 'phone' && smsResendIn > 0
                    ? `Повтор через ${formatCountdown(smsResendIn)}`
                    : 'Отправить код снова'}
                </button>
              </div>
            )}

            {mode === 'forgot' && forgotStep === 'waiting' && (
              <button
                type="button"
                className="btn btn-secondary w-full"
                disabled={loading || resetResendIn > 0}
                onClick={() => void handleResendResetCode()}
              >
                {resetResendIn > 0
                  ? `Повторный push через ${formatCountdown(resetResendIn)}`
                  : 'Отправить push снова'}
              </button>
            )}

            {mode === 'forgot' && (
              <button
                type="button"
                className="btn btn-secondary w-full"
                disabled={loading}
                onClick={() => switchMode('login')}
              >
                Вернуться ко входу
              </button>
            )}
          </form>

          {devAccounts.length > 0 && mode === 'login' && (
            <div className="mt-6 pt-4 border-t border-[var(--border)]">
              <p className="text-xs font-medium text-[var(--text)] mb-3">
                Быстрый вход (тестовые учётки)
              </p>
              <div className="grid grid-cols-2 gap-2">
                {devAccounts.map((account) => (
                  <button
                    key={account.email}
                    type="button"
                    className="btn btn-secondary text-xs py-2 px-2"
                    disabled={loading}
                    onClick={() =>
                      handleQuickLogin(account.email, account.password)
                    }
                  >
                    {account.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="app-shell-center flex flex-col items-center justify-center gap-3">
          <div className="animate-pulse text-[var(--muted)]">Загрузка...</div>
        </div>
      }
    >
      <LoginPageInner />
    </Suspense>
  );
}
