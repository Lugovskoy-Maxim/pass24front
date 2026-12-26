'use client';

/**
 * Профиль: данные, verify email, заявка на смену ФИО (owner),
 * управление сотрудниками (owner only): add / toggle isActive / hard delete.
 * Сотрудник всегда создаётся как tenant_employee — без выбора роли.
 */
import {
  ChangeEvent,
  FormEvent,
  useCallback,
  useEffect,
  useState,
} from 'react';
import {
  Building2,
  CheckCircle2,
  Clock,
  Mail,
  Phone,
  CalendarDays,
  ChevronDown,
  PencilLine,
  FileText,
  Upload,
  UserPlus,
  Users,
} from 'lucide-react';
import { ProtectedLayout } from '@/components/ProtectedLayout';
import { PersonNameFields } from '@/components/PersonNameFields';
import { FormField, FormInput } from '@/components/FormField';
import {
  FieldErrors,
  hasFieldErrors,
  validateProfileForm,
} from '@/lib/form-validation';
import { useToast } from '@/components/Toast';
import { useAuth } from '@/lib/auth';
import { api, getErrorMessage, TenantEmployee } from '@/lib/api';
import { legalFormLabel, profileTypeLabel } from '@/lib/pass-identity';
import {
  getUserRoleLabel,
  isTenantCompanyUser,
  isTenantEmployee,
  isTenantOwner,
} from '@/lib/permissions';
import {
  buildFullName,
  getUserNameLabels,
  PersonNameParts,
  splitFullName,
} from '@/lib/person-name';
import { useAutoRefresh } from '@/hooks/useAutoRefresh';
import { useConfig } from '@/hooks/useConfig';
import { TenantOfficeCard } from '@/components/TenantOfficeCard';
import { getUiLabels } from '@/lib/ui-labels';

import styles from './profile.module.css';
import { formatRuMobilePhone } from '@/lib/phone';

type RequisiteField = { path: string; label: string; type?: 'text' | 'date' };
const BANK_REQUISITE_FIELDS: RequisiteField[] = [
  { path: 'bank.name', label: 'Наименование банка' },
  { path: 'bank.bik', label: 'БИК' },
  { path: 'bank.accountNumber', label: 'Расчётный счёт' },
  { path: 'bank.correspondentAccountNumber', label: 'Корреспондентский счёт' },
];
function requisiteFields(
  type: 'individual' | 'company',
  legalForm?: 'ip' | 'ooo' | null,
): RequisiteField[] {
  if (type === 'company' && legalForm === 'ip')
    return [
      { path: 'entrepreneur.inn', label: 'ИНН ИП' },
      { path: 'entrepreneur.ogrnip', label: 'ОГРНИП' },
      {
        path: 'entrepreneur.registrationAddress',
        label: 'Адрес регистрации ИП',
      },
      ...BANK_REQUISITE_FIELDS,
    ];
  if (type === 'company')
    return [
      { path: 'company.fullName', label: 'Полное название компании' },
      { path: 'company.legalAddress', label: 'Юридический адрес' },
      { path: 'company.actualAddress', label: 'Фактический адрес' },
      { path: 'company.generalDirector', label: 'Генеральный директор' },
      { path: 'company.ogrn', label: 'ОГРН' },
      { path: 'company.inn', label: 'ИНН' },
      { path: 'company.kpp', label: 'КПП' },
      ...BANK_REQUISITE_FIELDS,
    ];
  return [
    { path: 'individual.inn', label: 'ИНН физического лица' },
    { path: 'individual.registrationAddress', label: 'Адрес регистрации' },
    { path: 'individual.passport.gender', label: 'Пол' },
    { path: 'individual.passport.number', label: 'Серия и номер паспорта' },
    { path: 'individual.passport.departmentCode', label: 'Код подразделения' },
    {
      path: 'individual.passport.issuedDate',
      label: 'Дата выдачи',
      type: 'date',
    },
    { path: 'individual.passport.issuedBy', label: 'Кем выдан' },
    ...BANK_REQUISITE_FIELDS,
  ];
}
function getRequisiteValue(
  source: Record<string, unknown>,
  path: string,
): string {
  let value: unknown = source;
  for (const key of path.split('.')) {
    if (!value || typeof value !== 'object') return '';
    value = (value as Record<string, unknown>)[key];
  }
  return value == null ? '' : String(value);
}
function setRequisiteValue(
  source: Record<string, unknown>,
  path: string,
  value: string,
): Record<string, unknown> {
  const result = structuredClone(source);
  const keys = path.split('.');
  let node = result;
  for (const key of keys.slice(0, -1)) {
    if (!node[key] || typeof node[key] !== 'object') node[key] = {};
    node = node[key] as Record<string, unknown>;
  }
  node[keys[keys.length - 1]] = value || null;
  return result;
}

function ProfileInfoRow({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof Mail;
  label: string;
  value: string;
}) {
  return (
    <div className={styles.info}>
      <Icon size={17} aria-hidden />
      <div className="min-w-0">
        <div className={styles.caption}>{label}</div>
        <div className="font-medium break-words">{value}</div>
      </div>
    </div>
  );
}

function openProfileForm(field: string) {
  const panel = document.getElementById(
    'edit-profile',
  ) as HTMLDetailsElement | null;
  if (!panel) return;
  panel.open = true;
  panel.scrollIntoView({ block: 'start' });
  document.getElementById(field)?.focus({ preventScroll: true });
}

function formatCountdown(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default function ProfilePage() {
  const { user, refreshUser } = useAuth();
  const profileReady = !!user;
  useEffect(() => {
    if (profileReady && window.location.hash === '#company')
      openProfileForm('company');
    if (profileReady && window.location.hash === '#booking-contact') {
      document.getElementById('booking-contact')?.scrollIntoView();
    }
  }, [profileReady]);
  const { toast } = useToast();
  const config = useConfig();
  const ph = getUiLabels(config).placeholders;
  const [nameParts, setNameParts] = useState<PersonNameParts>({
    lastName: '',
    firstName: '',
    middleName: '',
  });
  const [phone, setPhone] = useState('');
  const [birthDate, setBirthDate] = useState('');
  const [company, setCompany] = useState('');
  const [companyShortName, setCompanyShortName] = useState('');
  const [profileType, setProfileType] = useState<'individual' | 'company'>(
    'individual',
  );
  const [legalForm, setLegalForm] = useState<'ip' | 'ooo' | null>(null);
  const [saving, setSaving] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [employees, setEmployees] = useState<TenantEmployee[]>([]);
  const [employeesLoading, setEmployeesLoading] = useState(false);
  const [employeeSaving, setEmployeeSaving] = useState(false);
  const [removingEmployeeId, setRemovingEmployeeId] = useState<string | null>(
    null,
  );
  const [togglingEmployeeId, setTogglingEmployeeId] = useState<string | null>(
    null,
  );
  const [employeeNameParts, setEmployeeNameParts] = useState<PersonNameParts>({
    lastName: '',
    firstName: '',
    middleName: '',
  });
  const [employeeEmail, setEmployeeEmail] = useState('');
  const [employeePhone, setEmployeePhone] = useState('');
  const [employeeBirthDate, setEmployeeBirthDate] = useState('');
  const [emailVerifyStep, setEmailVerifyStep] = useState<'idle' | 'code'>(
    'idle',
  );
  const [emailVerifyCode, setEmailVerifyCode] = useState('');
  const [emailVerifyLoading, setEmailVerifyLoading] = useState(false);
  const [emailVerifyResendIn, setEmailVerifyResendIn] = useState(0);
  const [resendingInviteId, setResendingInviteId] = useState<string | null>(
    null,
  );
  const [logoSaving, setLogoSaving] = useState(false);
  const [requisites, setRequisites] = useState<{
    profileType: 'individual' | 'company';
    legalForm?: 'ip' | 'ooo' | null;
    values: Record<string, unknown>;
    revision: number;
    editPolicy: string;
    changeRequest?: {
      status: string;
      changedFieldCodes: string[];
      createdAt?: string | null;
    } | null;
  } | null>(null);
  const [requisitesLoading, setRequisitesLoading] = useState(false);
  const [requisitesSaving, setRequisitesSaving] = useState(false);
  const [requisiteValues, setRequisiteValues] = useState<
    Record<string, unknown>
  >({});

  const tenantOwner = isTenantOwner(user);
  const tenantEmployee = isTenantEmployee(user);
  const tenantCompanyUser = isTenantCompanyUser(user);
  const pending = user?.profile_change_request;
  const employeeCap = user?.employee_limit_effective ?? 3;

  useEffect(() => {
    if (!tenantOwner) return;
    setRequisitesLoading(true);
    void api
      .getResidentRequisites()
      .then((result) => {
        if (!result.available || !result.profileType) {
          setRequisites(null);
          return;
        }
        const loaded = {
          profileType: result.profileType,
          legalForm: result.legalForm,
          values: result.values || {},
          revision: result.revision || 0,
          editPolicy: result.editPolicy || 'initial',
          changeRequest: result.changeRequest,
        };
        setRequisites(loaded);
        setRequisiteValues(loaded.values);
      })
      .catch(() => setRequisites(null))
      .finally(() => setRequisitesLoading(false));
  }, [tenantOwner]);

  useEffect(() => {
    if (!user) return;
    setNameParts(
      pending
        ? {
            lastName: pending.last_name || '',
            firstName: pending.first_name || '',
            middleName: pending.middle_name || '',
          }
        : user.last_name || user.first_name
          ? {
              lastName: user.last_name || '',
              firstName: user.first_name || '',
              middleName: user.middle_name || '',
            }
          : splitFullName(user.full_name),
    );
    setPhone((pending?.phone ?? user.phone) || '');
    setBirthDate((pending?.birth_date ?? user.birth_date) || '');
    setCompany((pending?.company ?? user.company) || '');
    setCompanyShortName(
      (pending?.company_short_name ?? user.company_short_name) || '',
    );
    setProfileType(
      ((pending?.profile_type || user.profile_type) as
        'individual' | 'company') || (user.company ? 'company' : 'individual'),
    );
    setLegalForm(
      ((pending?.legal_form ?? user.legal_form) as 'ip' | 'ooo' | null) ?? null,
    );
  }, [user, pending]);

  const loadEmployees = useCallback(
    (options?: { silent?: boolean }) => {
      if (!tenantOwner) return Promise.resolve();
      const silent = options?.silent;
      if (!silent) setEmployeesLoading(true);
      return api
        .getTenantEmployees()
        .then(({ employees: list }) => {
          setEmployees(list);
        })
        .catch(() => setEmployees([]))
        .finally(() => {
          if (!silent) setEmployeesLoading(false);
        });
    },
    [tenantOwner],
  );

  useEffect(() => {
    void loadEmployees();
  }, [loadEmployees]);

  useAutoRefresh(() => loadEmployees({ silent: true }), {
    enabled: tenantOwner && !employeeSaving,
  });

  useEffect(() => {
    if (emailVerifyResendIn <= 0) return;
    const timer = window.setTimeout(
      () => setEmailVerifyResendIn((prev) => prev - 1),
      1000,
    );
    return () => window.clearTimeout(timer);
  }, [emailVerifyResendIn]);

  // Нельзя return null до ProtectedLayout — иначе не сработает редирект на /login
  if (!user) {
    return (
      <ProtectedLayout>
        <div className="animate-pulse text-[var(--muted)]">Загрузка…</div>
      </ProtectedLayout>
    );
  }

  const needsEmailVerification = !!user.email && !user.email_verified;

  const currentName =
    user.last_name || user.first_name
      ? {
          lastName: user.last_name || '',
          firstName: user.first_name || '',
          middleName: user.middle_name || '',
        }
      : splitFullName(user.full_name);

  const clearFieldError = (field: string) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const errors = validateProfileForm(nameParts);
    setFieldErrors(errors);
    if (hasFieldErrors(errors)) return;
    setSaving(true);
    try {
      await api.updateProfile({
        lastName: nameParts.lastName.trim(),
        firstName: nameParts.firstName.trim(),
        middleName: nameParts.middleName.trim() || undefined,
        birthDate: birthDate || null,
        phone: phone.trim() || undefined,
        company: company.trim() || undefined,
        companyShortName: companyShortName.trim() || undefined,
        profileType,
        legalForm: profileType === 'company' ? legalForm || 'ooo' : null,
      });
      await refreshUser();
      toast('Изменения отправлены на подтверждение администратору', 'success');
    } catch (err) {
      toast(getErrorMessage(err, 'Не удалось выполнить действие'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSubmitRequisites = async (e: FormEvent) => {
    e.preventDefault();
    if (!requisites) return;
    const changed = requisiteFields(
      requisites.profileType,
      requisites.legalForm,
    ).filter(
      (field) =>
        getRequisiteValue(requisiteValues, field.path) !==
        getRequisiteValue(requisites.values, field.path),
    );
    if (!changed.length) {
      toast('Изменений нет', 'info');
      return;
    }
    const data = changed.reduce<Record<string, unknown>>(
      (patch, field) =>
        setRequisiteValue(
          patch,
          field.path,
          getRequisiteValue(requisiteValues, field.path),
        ),
      {},
    );
    setRequisitesSaving(true);
    try {
      await api.updateResidentRequisites({
        expectedRevision: requisites.revision,
        data,
      });
      const latest = await api.getResidentRequisites();
      if (latest.available && latest.profileType) {
        const loaded = {
          profileType: latest.profileType,
          legalForm: latest.legalForm,
          values: latest.values || {},
          revision: latest.revision || 0,
          editPolicy: latest.editPolicy || 'initial',
          changeRequest: latest.changeRequest,
        };
        setRequisites(loaded);
        setRequisiteValues(loaded.values);
      }
      toast(
        requisites.editPolicy === 'self_service'
          ? 'Реквизиты сохранены'
          : 'Изменения отправлены на подтверждение',
        'success',
      );
    } catch (err) {
      toast(getErrorMessage(err, 'Не удалось сохранить реквизиты'), 'error');
    } finally {
      setRequisitesSaving(false);
    }
  };

  const handleCompanyLogoUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast('Загрузите изображение (PNG, JPG, SVG)', 'error');
      return;
    }
    if (file.size > 80 * 1024) {
      toast('Файл слишком большой. Максимум 80 КБ', 'error');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      void (async () => {
        setLogoSaving(true);
        try {
          await api.updateCompanyLogo(String(reader.result || ''));
          await refreshUser();
          toast('Логотип компании сохранён', 'success');
        } catch (err) {
          toast(getErrorMessage(err, 'Не удалось сохранить логотип'), 'error');
        } finally {
          setLogoSaving(false);
        }
      })();
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleRemoveCompanyLogo = async () => {
    setLogoSaving(true);
    try {
      await api.updateCompanyLogo('');
      await refreshUser();
      toast('Логотип удалён', 'success');
    } catch (err) {
      toast(getErrorMessage(err, 'Не удалось удалить логотип'), 'error');
    } finally {
      setLogoSaving(false);
    }
  };

  const handleAddEmployee = async (e: FormEvent) => {
    e.preventDefault();
    if (employees.length >= employeeCap) {
      toast(
        `В компании можно добавить не более ${employeeCap} сотрудников`,
        'error',
      );
      return;
    }
    const errors = validateProfileForm(employeeNameParts);
    if (!employeeEmail.trim()) errors.email = 'Укажите email';
    setFieldErrors(errors);
    if (hasFieldErrors(errors)) return;

    setEmployeeSaving(true);
    try {
      const { employee, message } = await api.addTenantEmployee({
        email: employeeEmail.trim(),
        lastName: employeeNameParts.lastName.trim(),
        firstName: employeeNameParts.firstName.trim(),
        middleName: employeeNameParts.middleName.trim() || undefined,
        birthDate: employeeBirthDate || undefined,
        phone: employeePhone.trim() || undefined,
      });
      setEmployees((prev) => [employee, ...prev]);
      setEmployeeEmail('');
      setEmployeePhone('');
      setEmployeeBirthDate('');
      setEmployeeNameParts({ lastName: '', firstName: '', middleName: '' });
      toast(message || 'Приглашение отправлено', 'success');
    } catch (err) {
      toast(getErrorMessage(err, 'Не удалось выполнить действие'), 'error');
    } finally {
      setEmployeeSaving(false);
    }
  };

  const handleResendInvite = async (id: string) => {
    setResendingInviteId(id);
    try {
      const { employee, message } = await api.resendTenantEmployeeInvite(id);
      setEmployees((prev) =>
        prev.map((e) => (e.id === id ? { ...e, ...employee } : e)),
      );
      toast(message, 'success');
    } catch (err) {
      toast(getErrorMessage(err, 'Не удалось отправить приглашение'), 'error');
    } finally {
      setResendingInviteId(null);
    }
  };

  const handleToggleEmployee = async (id: string, isActive: boolean) => {
    setTogglingEmployeeId(id);
    try {
      const { employee, message } = await api.setTenantEmployeeActive(
        id,
        isActive,
      );
      setEmployees((prev) =>
        prev.map((e) => (e.id === id ? { ...e, ...employee } : e)),
      );
      toast(message, 'success');
    } catch (err) {
      toast(getErrorMessage(err, 'Не удалось выполнить действие'), 'error');
    } finally {
      setTogglingEmployeeId(null);
    }
  };

  const handleRemoveEmployee = async (id: string, name: string) => {
    const ok = window.confirm(
      `Удалить сотрудника «${name}» навсегда?\n\nОтключённого сотрудника можно снова включить. Удаление необратимо — войти с этим email будет нельзя, пока не добавите заново.`,
    );
    if (!ok) return;

    setRemovingEmployeeId(id);
    try {
      await api.removeTenantEmployee(id);
      setEmployees((prev) => prev.filter((e) => e.id !== id));
      toast('Сотрудник удалён', 'success');
    } catch (err) {
      toast(getErrorMessage(err, 'Не удалось выполнить действие'), 'error');
    } finally {
      setRemovingEmployeeId(null);
    }
  };

  const handleRequestEmailCode = async () => {
    setEmailVerifyLoading(true);
    try {
      const result = await api.requestEmailVerification();
      setEmailVerifyStep('code');
      setEmailVerifyCode('');
      setEmailVerifyResendIn(result.retryAfterSeconds || 300);
      toast(result.message, 'success');
    } catch (err) {
      toast(getErrorMessage(err, 'Не удалось отправить код'), 'error');
    } finally {
      setEmailVerifyLoading(false);
    }
  };

  const handleConfirmEmailCode = async (e: FormEvent) => {
    e.preventDefault();
    const code = emailVerifyCode.trim();
    if (!/^\d{4}$/.test(code)) {
      toast('Введите 4-значный код из письма', 'error');
      return;
    }
    setEmailVerifyLoading(true);
    try {
      const result = await api.confirmEmailVerification({ code });
      await refreshUser();
      setEmailVerifyStep('idle');
      setEmailVerifyCode('');
      setEmailVerifyResendIn(0);
      toast(result.message, 'success');
    } catch (err) {
      toast(getErrorMessage(err, 'Неверный код'), 'error');
    } finally {
      setEmailVerifyLoading(false);
    }
  };

  const handleCancel = async () => {
    setCancelling(true);
    try {
      await api.cancelProfileRequest();
      await refreshUser();
      toast('Заявка отменена', 'success');
    } catch (err) {
      toast(getErrorMessage(err, 'Не удалось выполнить действие'), 'error');
    } finally {
      setCancelling(false);
    }
  };

  return (
    <ProtectedLayout>
      <div className={`tenant-profile ${styles.profile}`}>
        <div className={styles.heading}>
          <h1 className="page-title">Мой профиль</h1>
          {tenantOwner && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => openProfileForm('person-lastName')}
            >
              <PencilLine size={16} aria-hidden /> Изменить
            </button>
          )}
        </div>
        <section className={styles.identity} aria-label="Личные данные">
          <div className={styles.name}>
            <span className={styles.avatar} aria-hidden>
              {(buildFullName(currentName) || user.username || '?')
                .split(/\s+/)
                .slice(0, 2)
                .map((s) => s[0])
                .join('')
                .toLocaleUpperCase('ru')}
            </span>
            <div>
              <h2>
                {buildFullName(currentName) || user.username || user.email}
              </h2>
              <p>
                {[
                  getUserRoleLabel(user),
                  (user.profile_type || user.company) &&
                    profileTypeLabel(user.profile_type),
                  user.profile_type === 'company' &&
                    user.legal_form &&
                    legalFormLabel(user.legal_form),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>
          </div>
          <div className={styles.contacts} id="booking-contact">
            {(user.email || user.username) && (
              <div>
                <ProfileInfoRow
                  icon={Mail}
                  label={user.email ? 'Электронная почта' : 'Логин'}
                  value={user.email || user.username || ''}
                />
                {user.email && (
                  <span
                    className={styles.verified}
                    data-confirmed={!!user.email_verified}
                  >
                    {user.email_verified ? (
                      <CheckCircle2 size={14} aria-hidden />
                    ) : (
                      <Clock size={14} aria-hidden />
                    )}
                    {user.email_verified
                      ? 'Почта подтверждена'
                      : 'Ожидает подтверждения'}
                  </span>
                )}
              </div>
            )}
            {user.phone && (
              <ProfileInfoRow
                icon={Phone}
                label="Телефон"
                value={formatRuMobilePhone(user.phone)}
              />
            )}
            {user.birth_date && (
              <ProfileInfoRow
                icon={CalendarDays}
                label="Дата рождения"
                value={user.birth_date
                  .slice(0, 10)
                  .split('-')
                  .reverse()
                  .join('.')}
              />
            )}
            {!tenantCompanyUser && user.company && (
              <ProfileInfoRow
                icon={Building2}
                label="Компания"
                value={user.company}
              />
            )}
          </div>
        </section>
        {needsEmailVerification && (
          <div className="card p-5 border theme-alert-subtle space-y-4">
            <div className="flex items-start gap-3">
              <Mail className="w-5 h-5 text-[var(--alert-text)] shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="font-medium text-[var(--alert-text)]">
                  Подтвердите email
                </p>
                <p className="text-sm text-[var(--alert-text)] mt-1">
                  Адрес <strong className="break-all">{user.email}</strong> ещё
                  не подтверждён. Мы отправим 4-значный код на эту почту.
                </p>
              </div>
            </div>

            {emailVerifyStep === 'idle' ? (
              <button
                type="button"
                className="btn btn-primary text-sm"
                disabled={emailVerifyLoading || emailVerifyResendIn > 0}
                onClick={() => void handleRequestEmailCode()}
              >
                {emailVerifyLoading
                  ? 'Отправка...'
                  : emailVerifyResendIn > 0
                    ? `Повтор через ${formatCountdown(emailVerifyResendIn)}`
                    : 'Подтвердить почту'}
              </button>
            ) : (
              <form
                onSubmit={handleConfirmEmailCode}
                className="space-y-3"
                noValidate
              >
                <FormField id="emailVerifyCode" label="Код из письма" required>
                  <FormInput
                    id="emailVerifyCode"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={emailVerifyCode}
                    onChange={(e) =>
                      setEmailVerifyCode(
                        e.target.value.replace(/\D/g, '').slice(0, 4),
                      )
                    }
                    placeholder={ph.verificationCode}
                    className="tracking-[0.3em] text-center text-lg font-mono max-w-[12rem]"
                  />
                </FormField>
                <p className="text-xs text-[var(--muted)]">
                  Код действует 15 минут. Проверьте папку «Спам», если письма
                  нет.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="submit"
                    className="btn btn-primary text-sm"
                    disabled={emailVerifyLoading}
                  >
                    {emailVerifyLoading ? 'Проверка...' : 'Подтвердить код'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary text-sm"
                    disabled={emailVerifyLoading || emailVerifyResendIn > 0}
                    onClick={() => void handleRequestEmailCode()}
                  >
                    {emailVerifyResendIn > 0
                      ? `Отправить снова через ${formatCountdown(emailVerifyResendIn)}`
                      : 'Отправить код снова'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary text-sm"
                    disabled={emailVerifyLoading}
                    onClick={() => {
                      setEmailVerifyStep('idle');
                      setEmailVerifyCode('');
                    }}
                  >
                    Отмена
                  </button>
                </div>
              </form>
            )}
          </div>
        )}

        {tenantOwner && pending && (
          <div className="card p-4 theme-alert-subtle">
            <div className="flex items-start gap-3">
              <Clock className="w-5 h-5 text-[var(--alert-text)] shrink-0 mt-0.5" />
              <div className="text-sm">
                <p className="font-medium text-[var(--alert-text)]">
                  Ожидает подтверждения администратора
                </p>
                <p className="text-[var(--alert-text)] mt-1">
                  Заявка от{' '}
                  {new Date(pending.requested_at).toLocaleString('ru-RU')}
                </p>
                <p className="text-[var(--alert-text)] mt-2">
                  Запрошено: <strong>{pending.full_name}</strong>
                  {pending.company ? ` · ${pending.company}` : ''}
                  {pending.phone ? ` · ${pending.phone}` : ''}
                </p>
                <button
                  type="button"
                  className="btn btn-secondary text-xs mt-3"
                  disabled={cancelling}
                  onClick={handleCancel}
                >
                  {cancelling ? 'Отмена...' : 'Отменить заявку'}
                </button>
              </div>
            </div>
          </div>
        )}

        {tenantOwner && (
          <details className={styles.fold} id="edit-profile">
            <summary>
              <PencilLine size={19} aria-hidden /> Изменить данные{' '}
              <ChevronDown size={18} aria-hidden />
            </summary>
            <form onSubmit={handleSubmit} className="space-y-5" noValidate>
              <div>
                <p className="text-sm text-[var(--muted)]">
                  Изменения вступят в силу после подтверждения администратором.
                  Только администратор может изменить почту.
                </p>
              </div>

              <PersonNameFields
                value={nameParts}
                labels={getUserNameLabels('tenant')}
                onChange={setNameParts}
                errors={fieldErrors}
                onClearError={clearFieldError}
              />

              <div className="form-grid-2">
                <FormField id="birthDate" label="Дата рождения">
                  <FormInput
                    id="birthDate"
                    type="date"
                    value={birthDate}
                    onChange={(e) => setBirthDate(e.target.value)}
                  />
                </FormField>
                <FormField id="phone" label="Телефон">
                  <FormInput
                    id="phone"
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder={ph.phone}
                  />
                </FormField>
                <FormField id="company" label="Компания">
                  <FormInput
                    id="company"
                    value={company}
                    onChange={(e) => setCompany(e.target.value)}
                    placeholder={ph.company}
                  />
                </FormField>
                <FormField id="profileType" label="Тип профиля">
                  <select
                    id="profileType"
                    className="input"
                    value={profileType}
                    onChange={(e) => {
                      const next = e.target.value as 'individual' | 'company';
                      setProfileType(next);
                      setLegalForm(
                        next === 'company' ? legalForm || 'ooo' : null,
                      );
                    }}
                  >
                    <option value="individual">Физлицо</option>
                    <option value="company">Компания</option>
                  </select>
                </FormField>
                {profileType === 'company' && (
                  <FormField id="legalForm" label="Правовая форма">
                    <select
                      id="legalForm"
                      className="input"
                      value={legalForm || 'ooo'}
                      onChange={(e) =>
                        setLegalForm(e.target.value as 'ip' | 'ooo')
                      }
                    >
                      <option value="ooo">ООО</option>
                      <option value="ip">ИП</option>
                    </select>
                  </FormField>
                )}
                <FormField id="companyShortName" label="Краткое название">
                  <FormInput
                    id="companyShortName"
                    value={companyShortName}
                    onChange={(e) => setCompanyShortName(e.target.value)}
                    placeholder="для документов"
                  />
                </FormField>
              </div>

              <button
                type="submit"
                className="btn btn-primary"
                disabled={saving}
              >
                {saving
                  ? 'Отправка...'
                  : pending
                    ? 'Обновить заявку'
                    : 'Отправить на подтверждение'}
              </button>
            </form>
          </details>
        )}
        {(tenantCompanyUser || !!user.offices?.length || user.office) && (
          <section
            className={styles.organization}
            aria-label="Компания и офисы"
          >
            {tenantCompanyUser && (
              <div className={styles.company}>
                <div
                  className={`w-14 h-14 sm:w-20 sm:h-20 overflow-hidden flex items-center justify-center shrink-0 ${user.company_logo ? '' : 'rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface-muted)]'}`}
                >
                  {user.company_logo ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={user.company_logo}
                      alt={user.company || 'Логотип'}
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <Building2 className="w-8 h-8 text-[var(--muted)]" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs text-[var(--muted)]">Компания</div>
                  <div className="font-medium break-words">
                    {user.company || 'Без названия'}
                    {user.company_short_name &&
                      user.company_short_name !== user.company &&
                      ' (' + user.company_short_name + ')'}
                  </div>
                  {tenantOwner && (
                    <div className="flex flex-wrap gap-2 mt-2">
                      <label
                        className={`btn btn-secondary text-xs cursor-pointer ${logoSaving ? 'opacity-60 pointer-events-none' : ''}`}
                      >
                        <Upload size={15} aria-hidden />
                        {logoSaving
                          ? 'Сохранение…'
                          : user.company_logo
                            ? 'Заменить логотип'
                            : 'Загрузить логотип'}
                        <input
                          type="file"
                          accept="image/*"
                          className="sr-only"
                          disabled={logoSaving}
                          onChange={handleCompanyLogoUpload}
                        />
                      </label>
                      {user.company_logo ? (
                        <button
                          type="button"
                          className="btn btn-secondary text-xs"
                          disabled={logoSaving}
                          onClick={() => void handleRemoveCompanyLogo()}
                        >
                          Убрать
                        </button>
                      ) : null}
                    </div>
                  )}
                  {tenantOwner && (
                    <p className="text-[11px] text-[var(--muted)] mt-1">
                      До 80 КБ · Для пропусков компании
                    </p>
                  )}
                </div>
              </div>
            )}

            {!!user.offices?.length ? (
              <div id="profile-offices" className={styles.offices}>
                <h2>
                  {user.offices.length === 1
                    ? 'Мой офис'
                    : 'Мои офисы · ' + user.offices.length}
                </h2>
                {user.offices.map((office) => (
                  <TenantOfficeCard key={office.id} office={office} />
                ))}
              </div>
            ) : user.office ? (
              <ProfileInfoRow
                icon={Building2}
                label="Офис"
                value={[user.office, user.floor && user.floor + ' эт.']
                  .filter(Boolean)
                  .join(' · ')}
              />
            ) : null}
          </section>
        )}
        {tenantOwner && requisitesLoading && (
          <div className="card p-5 mb-6 text-sm text-[var(--muted)] animate-pulse">
            Загружаем реквизиты организации…
          </div>
        )}
        {tenantOwner && requisites && (
          <details className={styles.fold}>
            <summary>
              <FileText size={19} aria-hidden /> Реквизиты{' '}
              {requisites.changeRequest?.status === 'pending' && (
                <small>На проверке</small>
              )}
              <ChevronDown size={18} aria-hidden />
            </summary>
            <form onSubmit={handleSubmitRequisites} className="space-y-5">
              <div>
                <h2 className="font-semibold">
                  {requisites.profileType === 'company'
                    ? 'Реквизиты организации'
                    : 'Реквизиты физического лица'}
                </h2>
                <p className="text-sm text-[var(--muted)] mt-1">
                  Измените нужные данные. При отправке на подтверждение текущие
                  реквизиты останутся активными до решения администратора.
                </p>
              </div>

              {requisites.changeRequest?.status === 'pending' && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
                  <div className="font-medium">
                    Заявка на изменение реквизитов ожидает подтверждения
                  </div>
                  {requisites.changeRequest.createdAt && (
                    <div className="mt-1 text-amber-900">
                      Отправлена{' '}
                      {new Date(
                        requisites.changeRequest.createdAt,
                      ).toLocaleString('ru-RU')}
                    </div>
                  )}
                </div>
              )}

              <div className="grid gap-4 sm:grid-cols-2">
                {requisiteFields(
                  requisites.profileType,
                  requisites.legalForm,
                ).map((field) => (
                  <FormField
                    key={field.path}
                    id={`requisite-${field.path}`}
                    label={field.label}
                  >
                    <FormInput
                      id={`requisite-${field.path}`}
                      type={field.type || 'text'}
                      value={getRequisiteValue(requisiteValues, field.path)}
                      disabled={
                        requisitesSaving ||
                        requisites.changeRequest?.status === 'pending' ||
                        requisites.editPolicy === 'locked' ||
                        requisites.editPolicy === 'initial'
                      }
                      onChange={(event) =>
                        setRequisiteValues((current) =>
                          setRequisiteValue(
                            current,
                            field.path,
                            event.target.value,
                          ),
                        )
                      }
                    />
                  </FormField>
                ))}
              </div>

              {requisites.editPolicy === 'locked' ||
              requisites.editPolicy === 'initial' ? (
                <p className="text-sm text-[var(--muted)]">
                  {requisites.editPolicy === 'locked'
                    ? 'Редактирование реквизитов отключено. Обратитесь к администратору.'
                    : 'Администратор ещё не настроил редактирование реквизитов для этого профиля.'}
                </p>
              ) : (
                <button
                  type="submit"
                  className="btn btn-primary text-sm"
                  disabled={
                    requisitesSaving ||
                    requisites.changeRequest?.status === 'pending'
                  }
                >
                  {requisitesSaving
                    ? 'Сохранение…'
                    : requisites.editPolicy === 'self_service'
                      ? 'Сохранить реквизиты'
                      : 'Отправить на подтверждение'}
                </button>
              )}
            </form>
          </details>
        )}

        {tenantEmployee ? (
          <div className="card p-5 text-sm text-[var(--muted)]">
            Изменение профиля недоступно для сотрудников компании. Обратитесь к
            владельцу аккаунта арендатора.
          </div>
        ) : !tenantCompanyUser ? (
          <div className="card p-5 text-sm text-[var(--muted)]">
            Редактирование профиля доступно арендаторам. Сотрудники БЦ и
            администраторы могут изменить данные через раздел «Пользователи» в
            админке.
          </div>
        ) : null}

        {tenantOwner && (
          <details className={styles.fold}>
            <summary>
              <Users size={19} aria-hidden /> Сотрудники{' '}
              <small>
                {employeesLoading
                  ? '…'
                  : employees.length + ' из ' + employeeCap}
              </small>
              <ChevronDown size={18} aria-hidden />
            </summary>
            <div className="space-y-5">
              <div className="flex items-start gap-3">
                <Users className="w-5 h-5 text-[var(--accent)] shrink-0 mt-0.5" />
                <div>
                  <h2 className="font-semibold">Сотрудники компании</h2>
                  <p className="text-sm text-[var(--muted)] mt-1">
                    Приглашение по почте действует 72 часа. Сотрудники видят все
                    пропуска компании.
                  </p>
                </div>
              </div>

              {employeesLoading ? (
                <p className="text-sm text-[var(--muted)] animate-pulse">
                  Загрузка...
                </p>
              ) : employees.length > 0 ? (
                <ul className="divide-y divide-[var(--border)] border border-[var(--border)] rounded-lg">
                  {employees.map((employee) => {
                    const pending = !!employee.invite_pending;
                    const busy =
                      removingEmployeeId === employee.id ||
                      togglingEmployeeId === employee.id ||
                      resendingInviteId === employee.id;
                    const statusLabel = pending
                      ? 'ожидает'
                      : employee.is_active
                        ? 'активен'
                        : 'отключён';
                    const statusClass = pending
                      ? 'bg-amber-50 text-amber-800'
                      : employee.is_active
                        ? 'bg-emerald-50 text-emerald-700'
                        : 'bg-slate-100 text-slate-600';
                    return (
                      <li
                        key={employee.id}
                        className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 text-sm"
                      >
                        <div className="min-w-0">
                          <div className="font-medium flex flex-wrap items-center gap-2">
                            {employee.full_name}
                            <span
                              className={`text-[10px] px-1.5 py-0.5 rounded-full ${statusClass}`}
                            >
                              {statusLabel}
                            </span>
                          </div>
                          <div className="text-[var(--muted)] break-words">
                            {employee.email}
                          </div>
                          {employee.role_label && (
                            <div className="text-xs text-[var(--muted)] mt-0.5">
                              {employee.role_label}
                            </div>
                          )}
                          {pending && (
                            <div className="text-xs text-[var(--alert-text)] mt-1">
                              Ссылка из письма действует 72 часа.
                            </div>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-2 shrink-0">
                          {pending && (
                            <button
                              type="button"
                              className="btn btn-secondary text-xs"
                              disabled={busy}
                              onClick={() =>
                                void handleResendInvite(employee.id)
                              }
                            >
                              {resendingInviteId === employee.id
                                ? 'Отправка…'
                                : 'Отправить снова'}
                            </button>
                          )}
                          {!pending && (
                            <button
                              type="button"
                              className="btn btn-secondary text-xs"
                              disabled={busy}
                              onClick={() =>
                                void handleToggleEmployee(
                                  employee.id,
                                  !employee.is_active,
                                )
                              }
                            >
                              {togglingEmployeeId === employee.id
                                ? 'Сохранение...'
                                : employee.is_active
                                  ? 'Отключить'
                                  : 'Включить'}
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-danger text-xs"
                            disabled={busy}
                            onClick={() =>
                              void handleRemoveEmployee(
                                employee.id,
                                employee.full_name,
                              )
                            }
                          >
                            {removingEmployeeId === employee.id
                              ? 'Удаление...'
                              : 'Удалить'}
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="text-sm text-[var(--muted)]">
                  Пока нет добавленных сотрудников
                </p>
              )}

              {employees.length >= employeeCap ? (
                <div className="border-t border-[var(--border)] pt-5 text-sm text-[var(--muted)]">
                  Достигнут лимит: не более {employeeCap} сотрудников в
                  компании. Чтобы добавить нового, удалите одного из текущих.
                </div>
              ) : (
                <form
                  onSubmit={handleAddEmployee}
                  className="border-t border-[var(--border)] pt-5 space-y-4"
                  noValidate
                >
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <UserPlus className="w-4 h-4" />
                    Пригласить сотрудника
                  </div>
                  <PersonNameFields
                    idPrefix="employee"
                    value={employeeNameParts}
                    labels={getUserNameLabels('tenant')}
                    onChange={setEmployeeNameParts}
                    errors={fieldErrors}
                    onClearError={clearFieldError}
                  />
                  <div className="form-grid-2">
                    <FormField
                      id="employeeEmail"
                      label="Email"
                      required
                      error={fieldErrors.email}
                      hint="На этот адрес уйдёт ссылка"
                    >
                      <FormInput
                        id="employeeEmail"
                        type="email"
                        value={employeeEmail}
                        onChange={(e) => {
                          setEmployeeEmail(e.target.value);
                          clearFieldError('email');
                        }}
                        invalid={!!fieldErrors.email}
                        placeholder={ph.employeeEmail}
                      />
                    </FormField>
                    <FormField id="employeePhone" label="Телефон">
                      <FormInput
                        id="employeePhone"
                        type="tel"
                        value={employeePhone}
                        onChange={(e) => setEmployeePhone(e.target.value)}
                        placeholder={ph.phone}
                      />
                    </FormField>
                    <FormField id="employeeBirthDate" label="Дата рождения">
                      <FormInput
                        id="employeeBirthDate"
                        type="date"
                        value={employeeBirthDate}
                        onChange={(e) => setEmployeeBirthDate(e.target.value)}
                      />
                    </FormField>
                  </div>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={employeeSaving}
                  >
                    {employeeSaving ? 'Отправка…' : 'Отправить приглашение'}
                  </button>
                </form>
              )}
            </div>
          </details>
        )}
      </div>
    </ProtectedLayout>
  );
}
