'use client';

import { useId, useState } from 'react';
import { BookingChoiceButtons } from './BookingChoiceButtons';
import { invoicePartyFields } from './GuestInvoiceFields';
import type { BookingPayer } from '@/lib/office-services';

type PayerType = BookingPayer['type'] | '';
const payerOptions: { value: PayerType; label: string }[] = [
  { value: '', label: 'По данным профиля' },
  { value: 'individual', label: 'Физическое лицо' },
  { value: 'ooo', label: 'ООО' },
  { value: 'ip', label: 'ИП' },
];

export function validBookingPayer(payer: BookingPayer | undefined) {
  if (!payer) return true;
  if (payer.type !== 'ooo' && !payer.name?.trim()) return false;
  return invoicePartyFields[payer.type].every(([path, label]) => {
    const [group, key] = path.split('.');
    const value = payer.values[group]?.[key]?.trim() || '';
    if (payer.type === 'ooo' && key === 'inn') return /^[0-9]{10}$/.test(value);
    if (payer.type === 'ooo' && key === 'ogrn')
      return /^[0-9]{13}$/.test(value);
    return !label.endsWith('*') || Boolean(value);
  });
}

function BookingBirthDate({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [text, setText] = useState(() => value.split('-').reverse().join('.'));
  const errorId = useId();
  const invalid = text.length === 10 && !value;

  return (
    <label className="block text-sm">
      {label}
      <input
        className="input mt-1"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder="ДД.ММ.ГГГГ"
        required
        maxLength={10}
        value={text}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? errorId : undefined}
        onChange={(event) => {
          const entered = event.target.value;
          const display = /^\d{4}-\d{2}-\d{2}$/.test(entered)
            ? entered.split('-').reverse().join('.')
            : entered;
          const digits = display.replace(/\D/g, '').slice(0, 8);
          const day = digits.slice(0, 2);
          const month = digits.slice(2, 4);
          const year = digits.slice(4);
          setText([day, month, year].filter(Boolean).join('.'));

          const iso = `${year}-${month}-${day}`;
          const date = new Date(`${iso}T00:00:00Z`);
          const valid =
            digits.length === 8 &&
            year !== '0000' &&
            Number.isFinite(date.getTime()) &&
            date.toISOString().slice(0, 10) === iso;
          onChange(valid ? iso : '');
        }}
      />
      {invalid && (
        <span id={errorId} className="kiosk-error block">
          Проверьте день, месяц и год рождения.
        </span>
      )}
    </label>
  );
}

export function BookingPayerFields({
  payer,
  onChange,
  disabled,
  kiosk = false,
  invoice = false,
  allowProfile = true,
}: {
  payer: BookingPayer | undefined;
  onChange: (payer: BookingPayer | undefined) => void;
  disabled: boolean;
  kiosk?: boolean;
  invoice?: boolean;
  allowProfile?: boolean;
}) {
  const selectPayer = (type: PayerType) =>
    onChange(type ? { type, values: {} } : undefined);

  return (
    <fieldset className="space-y-3" disabled={disabled}>
      {kiosk ? (
        <BookingChoiceButtons
          label="Заказчик бронирования"
          options={[
            { value: 'individual', label: 'Физлицо' },
            { value: 'ooo', label: 'Юрлицо' },
            { value: 'ip', label: 'ИП' },
          ]}
          value={payer?.type ?? ''}
          onChange={selectPayer}
        />
      ) : (
        <label className="block text-sm">
          Заказчик бронирования
          <select
            className="input mt-1"
            value={payer?.type ?? ''}
            onChange={(e) => selectPayer(e.target.value as PayerType)}
          >
            {payerOptions
              .filter((option) => !invoice || option.value !== 'individual')
              .map(({ value, label }) => (
                <option
                  key={value}
                  value={value}
                  disabled={!allowProfile && !value}
                >
                  {!allowProfile && !value ? 'Выберите ООО или ИП' : label}
                </option>
              ))}
          </select>
        </label>
      )}
      {payer && (
        <div className="grid gap-3 sm:grid-cols-2">
          {payer.type !== 'ooo' && (
            <label className="block text-sm">
              ФИО заказчика *
              <input
                className="input mt-1"
                autoComplete="off"
                required
                maxLength={191}
                value={payer.name ?? ''}
                onChange={(e) => onChange({ ...payer, name: e.target.value })}
              />
            </label>
          )}
          {invoicePartyFields[payer.type].map(([path, label, inputType]) => {
            const [group, key] = path.split('.');
            const value = payer.values[group]?.[key] ?? '';
            const updateValue = (value: string) =>
              onChange({
                ...payer,
                values: {
                  ...payer.values,
                  [group]: { ...payer.values[group], [key]: value },
                },
              });
            if (kiosk && inputType === 'date')
              return (
                <BookingBirthDate
                  key={path}
                  label={label}
                  value={value}
                  onChange={updateValue}
                />
              );
            return (
              <label key={path} className="block text-sm">
                {label}
                <input
                  className="input mt-1"
                  type={inputType || 'text'}
                  autoComplete="off"
                  inputMode={
                    ['inn', 'ogrn', 'ogrnip', 'kpp'].includes(key)
                      ? 'numeric'
                      : undefined
                  }
                  required={label.endsWith('*')}
                  maxLength={500}
                  value={value}
                  onChange={(e) => updateValue(e.target.value)}
                />
              </label>
            );
          })}
          {!validBookingPayer(payer) && (
            <p className="text-sm">
              Заполните обязательные поля, отмеченные звёздочкой.
            </p>
          )}
        </div>
      )}
    </fieldset>
  );
}
