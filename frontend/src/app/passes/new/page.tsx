'use client';

import {
  useState,
  useEffect,
  useMemo,
  useCallback,
  FormEvent,
  Suspense,
} from 'react';
import { formatRuMobilePhone, normalizeRuMobilePhone } from '@/lib/phone';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { ProtectedLayout } from '@/components/ProtectedLayout';
import { PassTemplatesPicker } from '@/components/PassTemplatesPicker';
import { VisitDatePicker } from '@/components/VisitDatePicker';
import { useAuth } from '@/lib/auth';
import { useConfig } from '@/hooks/useConfig';
import { SearchableSelect } from '@/components/SearchableSelect';
import { useToast } from '@/components/Toast';
import { api, PassTemplate, PassType, getErrorMessage } from '@/lib/api';
import {
  FormErrorBanner,
  FormField,
  FormInput,
  FormTextarea,
} from '@/components/FormField';
import {
  FieldErrors,
  hasFieldErrors,
  validateNewPassForm,
} from '@/lib/form-validation';
import {
  getBookableVisitDates,
  parseClosedWeekdays,
} from '@/lib/bookable-visit-dates';
import { getLocalDateString } from '@/lib/local-date';
import { getVisitorNameLabel } from '@/lib/person-name';
import {
  canOrderPasses,
  canViewPasses,
  hasPermission,
  isTenantCompanyUser,
} from '@/lib/permissions';
import { getUiLabels } from '@/lib/ui-labels';

function NewPassForm() {
  const { user } = useAuth();
  const config = useConfig();
  const labels = getUiLabels(config);
  const ph = labels.placeholders;
  const { toast } = useToast();
  const router = useRouter();
  const searchParams = useSearchParams();
  const templateId = searchParams.get('template');
  const [loading, setLoading] = useState(false);
  const [formError, setFormError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

  const [visitorName, setVisitorName] = useState('');
  const [visitorPhone, setVisitorPhone] = useState('');
  const [propertyId, setPropertyId] = useState('');
  const passType: PassType = 'visitor';
  const todayLocal = getLocalDateString();
  const [visitDate, setVisitDate] = useState(todayLocal);
  const [officeId, setOfficeId] = useState('');
  const [office, setOffice] = useState('');
  const [floor, setFloor] = useState('');
  const [comment, setComment] = useState('');
  const [sendEmail, setSendEmail] = useState(false);
  const [recipientEmail, setRecipientEmail] = useState('');
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(
    null,
  );

  const tenantOffices = useMemo(() => user?.offices || [], [user?.offices]);
  const tenantCompanyUser = isTenantCompanyUser(user);
  const canUseTemplates = hasPermission(user, 'passes.templates');

  const bcHoursById = useMemo(() => {
    const configById = new Map(
      config?.businessCenters?.map((bc) => [bc.id, bc]) || [],
    );
    const map = new Map<string, { name: string; from: string; to: string }>();
    tenantOffices.forEach((o) => {
      if (!o.propertyId || map.has(o.propertyId)) return;
      const fromConfig = configById.get(o.propertyId);
      map.set(o.propertyId, {
        name: o.businessCenterName || fromConfig?.name || 'Бизнес-центр',
        from: o.workingHoursFrom || fromConfig?.workingHoursFrom || '08:00',
        to: o.workingHoursTo || fromConfig?.workingHoursTo || '20:00',
      });
    });
    config?.businessCenters?.forEach((bc) => {
      if (!map.has(bc.id)) {
        map.set(bc.id, {
          name: bc.name,
          from: bc.workingHoursFrom,
          to: bc.workingHoursTo,
        });
      }
    });
    return map;
  }, [tenantOffices, config?.businessCenters]);

  const selectedBcId =
    propertyId ||
    (officeId
      ? tenantOffices.find((o) => o.id === officeId)?.propertyId
      : undefined) ||
    config?.businessCenters?.[0]?.id;

  const selectedOffice = officeId
    ? tenantOffices.find((o) => o.id === officeId)
    : undefined;
  const selectedOfficeHours = selectedOffice?.propertyId
    ? bcHoursById.get(selectedOffice.propertyId)
    : undefined;

  const closedWeekdays = useMemo(() => {
    if (selectedBcId) {
      const fromOffice = tenantOffices.find(
        (o) => o.propertyId === selectedBcId,
      )?.closedWeekdays;
      const fromConfig = config?.businessCenters?.find(
        (bc) => bc.id === selectedBcId,
      )?.closedWeekdays;
      return parseClosedWeekdays(fromOffice ?? fromConfig);
    }
    return parseClosedWeekdays();
  }, [selectedBcId, tenantOffices, config?.businessCenters]);

  const bookableDates = useMemo(
    () => getBookableVisitDates(todayLocal, closedWeekdays),
    [todayLocal, closedWeekdays],
  );

  useEffect(() => {
    if (!user) return;
    if (tenantOffices.length === 1 && !officeId) {
      const o = tenantOffices[0];
      setPropertyId(o.propertyId);
      setOfficeId(o.id);
      setOffice(o.number);
      setFloor(o.floor);
    }
  }, [user, tenantOffices, officeId]);

  useEffect(() => {
    if (!bookableDates.length) return;
    if (!bookableDates.includes(visitDate)) {
      setVisitDate(bookableDates[0]);
    }
  }, [bookableDates, visitDate]);

  const handleOfficeSelect = useCallback(
    (id: string) => {
      setOfficeId(id);
      const selected = tenantOffices.find((o) => o.id === id);
      if (selected) {
        setPropertyId(selected.propertyId);
        setOffice(selected.number);
        setFloor(selected.floor);
      } else {
        setPropertyId('');
        setOffice('');
        setFloor('');
      }
    },
    [tenantOffices],
  );

  const applyTemplate = useCallback(
    (template: PassTemplate) => {
      setSelectedTemplateId(template.id);
      setVisitorName(template.visitorName);
      setVisitorPhone(template.visitorPhone || '');
      setComment(template.comment || '');
      setExtras(!!template.comment || !!template.visitorPhone);
      if (template.officeId) {
        handleOfficeSelect(template.officeId);
        if (!tenantOffices.some((o) => o.id === template.officeId)) {
          setOfficeId(template.officeId);
          setOffice(template.office || '');
          setFloor(template.floor || '');
        }
      } else if (template.office) {
        setOffice(template.office);
        setFloor(template.floor || '');
      }
    },
    [handleOfficeSelect, tenantOffices],
  );

  useEffect(() => {
    if (!templateId) return;
    api
      .getPassTemplate(templateId)
      .then(({ template }) => applyTemplate(template))
      .catch((err) => toast(getErrorMessage(err, 'Шаблон не найден'), 'error'));
  }, [templateId, applyTemplate, toast]);

  const clearFieldError = (field: string) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const repeat = templateId ? null : searchParams.get('repeat');
  const draftKey = user ? 'pass-draft:' + user.id : '';
  const [restored, setRestored] = useState('');
  const [message, setMessage] = useState('');
  const [suggestions, setSuggestions] = useState<string[]>([]);
  useEffect(() => {
    if (!tenantCompanyUser || !canViewPasses(user)) return;
    let live = true;
    api
      .getPasses({ limit: 20 })
      .then(({ passes }) => {
        if (live)
          setSuggestions(
            Array.from(
              new Set(
                passes.filter((p) => p.isOwner).map((p) => p.visitorName),
              ),
            ),
          );
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [user, tenantCompanyUser]);
  const [extras, setExtras] = useState(false);
  useEffect(() => {
    if (!draftKey || restored === draftKey || templateId) return;
    let live = true;
    if (repeat) {
      api
        .getPass(repeat)
        .then(({ pass }) => {
          if (!live) return;
          setVisitorName(pass.visitorName);
          setVisitorPhone(pass.visitorPhone || '');
          if (
            pass.officeId &&
            tenantOffices.some((o) => o.id === pass.officeId)
          )
            handleOfficeSelect(pass.officeId);
          setExtras(!!pass.visitorPhone);
          setMessage(
            'Данные посетителя перенесены. Проверьте дату и помещение.',
          );
        })
        .catch(() => {
          if (live)
            setMessage(
              'Не удалось загрузить прошлый визит. Заполните форму вручную.',
            );
        })
        .finally(() => {
          if (live) setRestored(draftKey);
        });
      return () => {
        live = false;
      };
    }
    try {
      const data = JSON.parse(sessionStorage.getItem(draftKey) || 'null');
      if (data && data.until > Date.now()) {
        setVisitorName(data.visitorName);
        setVisitorPhone(data.visitorPhone);
        if (data.officeId && tenantOffices.some((o) => o.id === data.officeId))
          handleOfficeSelect(data.officeId);
        if (bookableDates.includes(data.visitDate))
          setVisitDate(data.visitDate);
        setComment(data.comment);
        setExtras(!!data.comment || !!data.visitorPhone);
        setMessage('Восстановлен черновик. Проверьте данные перед отправкой.');
      }
    } catch {}
    setRestored(draftKey);
  }, [
    draftKey,
    restored,
    repeat,
    templateId,
    tenantOffices,
    handleOfficeSelect,
    bookableDates,
  ]);
  useEffect(() => {
    if (!draftKey || restored !== draftKey) return;
    try {
      if (!visitorName && !visitorPhone && !comment)
        sessionStorage.removeItem(draftKey);
      else
        sessionStorage.setItem(
          draftKey,
          JSON.stringify({
            visitorName,
            visitorPhone,
            officeId,
            visitDate,
            comment,
            until: Date.now() + 1800000,
          }),
        );
    } catch {}
  }, [
    draftKey,
    restored,
    visitorName,
    visitorPhone,
    officeId,
    visitDate,
    comment,
  ]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError('');

    const errors = validateNewPassForm({
      visitorName,
      visitDate,
      bookableDates,
      passType,
      vehiclePlate: '',
      propertyId,
      officeId,
      office,
      sendEmail,
      recipientEmail,
      // Компания всегда выбирает офис из списка (только свои)
      tenantHasOffices: tenantCompanyUser || tenantOffices.length > 0,
      tenantMultiBc: false,
    });
    setFieldErrors(errors);
    if (hasFieldErrors(errors)) {
      requestAnimationFrame(() => {
        const key = Object.keys(errors)[0];
        const el =
          key === 'officeId' && tenantOffices.length <= 6
            ? document.querySelector<HTMLElement>('[aria-label="Офис"] button')
            : document.getElementById(key) ||
              document.querySelector<HTMLElement>('[aria-invalid=true]');
        el?.focus();
        el?.scrollIntoView({ block: 'center' });
      });
      return;
    }

    setLoading(true);
    try {
      const { pass, emailSent } = await api.createPass({
        visitorName: visitorName.trim(),
        visitorPhone:
          normalizeRuMobilePhone(visitorPhone) ||
          visitorPhone.trim() ||
          undefined,
        companyName: user?.company || undefined,
        passType,
        visitDate,
        officeId: officeId || undefined,
        office: office.trim() || undefined,
        floor: floor.trim() || undefined,
        comment: comment.trim() || undefined,
        sendEmail: sendEmail || undefined,
        recipientEmail: sendEmail ? recipientEmail.trim() : undefined,
      });
      toast(
        emailSent
          ? 'Заявка отправлена, пропуск выслан на почту'
          : 'Заявка отправлена',
        'success',
      );
      try {
        sessionStorage.removeItem(draftKey);
        sessionStorage.setItem(
          'created:' + pass.passNumber,
          sendEmail
            ? emailSent
              ? 'Пропуск создан и отправлен на почту'
              : 'Пропуск создан. Письмо не отправлено. Повторите отправку из карточки.'
            : 'Пропуск создан',
        );
      } catch {}
      window.location.assign(`/ticket/${encodeURIComponent(pass.passNumber)}`);
      return;
    } catch (err) {
      const msg = getErrorMessage(err, 'Не удалось отправить заявку');
      setFormError(msg);
      toast(msg, 'error');
    } finally {
      setLoading(false);
    }
  };

  if (user && !canOrderPasses(user)) {
    const companyNoOffices =
      isTenantCompanyUser(user) && (user.offices?.length ?? 0) === 0;
    return (
      <ProtectedLayout permissions={['passes.create']}>
        <div className="w-full max-w-6xl mx-auto">
          <h1 className="page-title mb-2">Заказ пропуска</h1>
          <div className="card p-6 space-y-4 border-[var(--alert-border)] bg-[var(--alert-surface-subtle)]">
            <p className="text-[var(--alert-text)]">
              {companyNoOffices
                ? 'Заказ пропусков недоступен: у компании нет закреплённых офисов. Обратитесь к администратору бизнес-центра.'
                : 'Заказ пропусков недоступен: офис не назначен. Дождитесь подтверждения регистрации и назначения офиса администратором.'}
            </p>
            <Link href="/" className="btn btn-secondary">
              <ArrowLeft size={16} aria-hidden="true" />
              На главную
            </Link>
          </div>
        </div>
      </ProtectedLayout>
    );
  }

  return (
    <ProtectedLayout permissions={['passes.create']}>
      <div className="pass-order w-full max-w-6xl mx-auto">
        <Link href="/" className="btn btn-secondary mb-3">
          <ArrowLeft size={16} aria-hidden="true" />
          На главную
        </Link>
        <div className="order-heading">
          <h1 className="page-title mb-2">
            {selectedTemplateId || templateId
              ? 'Заказ по шаблону'
              : 'Заказ пропуска'}
          </h1>
          {canUseTemplates && (
            <PassTemplatesPicker
              enabledTypes={[passType]}
              selectedId={selectedTemplateId || templateId}
              onSelect={applyTemplate}
            />
          )}
        </div>
        {message && (
          <p role="status" className="card p-3 mb-3">
            {message}
          </p>
        )}
        <form
          onSubmit={handleSubmit}
          className="card grid grid-cols-1 lg:grid-cols-2 gap-x-6 gap-y-3 sm:gap-y-5 p-4 sm:p-6 w-full"
          noValidate
        >
          <FormField
            id="visitorName"
            label={getVisitorNameLabel(passType)}
            required
            error={fieldErrors.visitorName}
          >
            <FormInput
              id="visitorName"
              list="recent-guests"
              value={visitorName}
              onChange={(e) => {
                setVisitorName(e.target.value);
                clearFieldError('visitorName');
              }}
              invalid={!!fieldErrors.visitorName}
            />
            <datalist id="recent-guests">
              {suggestions.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </FormField>

          <FormField
            id="visitDate"
            label="Дата визита"
            required
            error={fieldErrors.visitDate}
            hint="Доступны только ближайшие рабочие дни с учётом выходных БЦ"
          >
            <VisitDatePicker
              value={visitDate}
              bookableDates={bookableDates}
              onChange={(date) => {
                setVisitDate(date);
                clearFieldError('visitDate');
              }}
              invalid={!!fieldErrors.visitDate}
            />
          </FormField>

          {tenantOffices.length > 0 ? (
            <FormField
              id="officeId"
              label="Офис (куда)"
              required
              error={fieldErrors.officeId}
            >
              {tenantOffices.length > 6 ? (
                <SearchableSelect
                  id="officeId"
                  label="Офис"
                  required
                  officeWords
                  placeholder="Выберите офис"
                  searchPlaceholder="Номер офиса или название БЦ"
                  invalid={!!fieldErrors.officeId}
                  describedBy={
                    fieldErrors.officeId ? 'officeId-error' : undefined
                  }
                  value={officeId}
                  onChange={(id) => {
                    handleOfficeSelect(id);
                    clearFieldError('officeId');
                  }}
                  options={tenantOffices.map((item) => ({
                    value: item.id,
                    label: [
                      'Офис ' + item.number,
                      item.floor && item.floor + ' эт.',
                      item.businessCenterName ||
                        bcHoursById.get(item.propertyId)?.name,
                    ]
                      .filter(Boolean)
                      .join(' · '),
                  }))}
                />
              ) : (
                <div
                  className="grid grid-cols-2 sm:grid-cols-3 gap-2 w-full"
                  role="radiogroup"
                  aria-label="Офис"
                >
                  {tenantOffices.map((item) => {
                    const selected = officeId === item.id;
                    const centerName =
                      item.businessCenterName ||
                      bcHoursById.get(item.propertyId)?.name ||
                      'Бизнес-центр';
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => {
                          handleOfficeSelect(item.id);
                          clearFieldError('officeId');
                        }}
                        className={[
                          'min-w-0 rounded-xl border px-3 py-2.5 text-left transition-colors',
                          selected
                            ? 'border-[var(--status-approved-border)] bg-[var(--status-approved-soft)]'
                            : 'border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)]',
                          fieldErrors.officeId && !selected
                            ? 'border-[var(--status-rejected-border)]'
                            : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                      >
                        <div className="text-xs text-[var(--muted)]">ОФИС</div>
                        <div className="text-2xl font-semibold leading-tight tabular-nums truncate">
                          {item.number}
                        </div>
                        <div className="text-xs text-[var(--muted)] break-words">
                          {item.floor ? `${item.floor} эт. · ` : ''}
                          {centerName}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
              {selectedOfficeHours && (
                <p className="text-xs text-[var(--muted)] mt-2">
                  Рабочие часы {selectedOfficeHours.name}:{' '}
                  {selectedOfficeHours.from}–{selectedOfficeHours.to}
                </p>
              )}
            </FormField>
          ) : (
            <FormField
              id="office"
              label="Офис (куда)"
              required
              error={fieldErrors.office}
            >
              <FormInput
                id="office"
                value={office}
                onChange={(e) => {
                  setOffice(e.target.value);
                  clearFieldError('office');
                }}
                invalid={!!fieldErrors.office}
                placeholder={ph.officeNumber}
              />
            </FormField>
          )}

          <details
            className="lg:col-span-2 space-y-3"
            open={extras}
            onToggle={(e) => setExtras(e.currentTarget.open)}
          >
            <summary className="cursor-pointer py-3">
              Телефон и комментарий для ресепшн
            </summary>
            <FormField id="visitorPhone" label="Телефон">
              <FormInput
                id="visitorPhone"
                type="tel"
                value={visitorPhone}
                onChange={(e) => setVisitorPhone(e.target.value)}
                onBlur={() =>
                  setVisitorPhone(formatRuMobilePhone(visitorPhone))
                }
                placeholder={ph.phone}
              />
            </FormField>
            <FormField
              id="comment"
              label="Комментарий для ресепшн"
              className="lg:col-span-2"
            >
              <FormTextarea
                id="comment"
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder={ph.passComment}
              />
            </FormField>
          </details>
          <div className="lg:col-span-2 border border-[var(--border)] rounded-lg p-4 bg-[var(--surface-muted)] space-y-3">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                className="checkbox"
                checked={sendEmail}
                onChange={(e) => setSendEmail(e.target.checked)}
              />
              <span className="text-sm font-medium">
                Отправить пропуск на email
              </span>
            </label>
            {sendEmail && (
              <FormField
                id="recipientEmail"
                label="Email получателя"
                required
                error={fieldErrors.recipientEmail}
                hint="На почту придёт ссылка на пропуск с QR-кодом"
              >
                <FormInput
                  id="recipientEmail"
                  type="email"
                  value={recipientEmail}
                  onChange={(e) => {
                    setRecipientEmail(e.target.value);
                    clearFieldError('recipientEmail');
                  }}
                  invalid={!!fieldErrors.recipientEmail}
                  placeholder={ph.guestEmail}
                />
              </FormField>
            )}
          </div>

          <div className="lg:col-span-2">
            <FormErrorBanner message={formError} />
          </div>

          <div
            className="pass-submit lg:col-span-2 flex gap-3"
            data-ready={!!visitorName.trim() && !!(officeId || office)}
          >
            <button
              type="submit"
              className="btn btn-primary"
              disabled={loading || (!!repeat && restored !== draftKey)}
            >
              {loading ? 'Отправка...' : 'Отправить заявку'}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                if (
                  (visitorName || comment || visitorPhone) &&
                  !confirm('Удалить черновик и выйти?')
                )
                  return;
                try {
                  sessionStorage.removeItem(draftKey);
                } catch {}
                router.back();
              }}
            >
              Отмена
            </button>
          </div>
        </form>
      </div>
    </ProtectedLayout>
  );
}

export default function NewPassPage() {
  return (
    <Suspense
      fallback={
        <ProtectedLayout permissions={['passes.create']}>
          <div className="animate-pulse text-[var(--muted)]">Загрузка...</div>
        </ProtectedLayout>
      }
    >
      <NewPassForm />
    </Suspense>
  );
}
