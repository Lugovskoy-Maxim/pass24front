'use client';

import { invoicePartyFields } from './GuestInvoiceFields';
import type { BookingPayer } from '@/lib/office-services';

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

export function BookingPayerFields({
  payer,
  onChange,
  disabled,
}: {
  payer: BookingPayer | undefined;
  onChange: (payer: BookingPayer | undefined) => void;
  disabled: boolean;
}) {
  return (
    <fieldset className="space-y-3" disabled={disabled}>
      <label className="block text-sm">
        Заказчик бронирования
        <select
          className="input mt-1"
          value={payer?.type ?? ''}
          onChange={(e) => {
            const type = e.target.value as BookingPayer['type'] | '';
            onChange(type ? { type, values: {} } : undefined);
          }}
        >
          <option value="">По данным профиля</option>
          <option value="individual">Физическое лицо</option>
          <option value="ooo">ООО</option>
          <option value="ip">ИП</option>
        </select>
      </label>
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
                  value={payer.values[group]?.[key] ?? ''}
                  onChange={(e) =>
                    onChange({
                      ...payer,
                      values: {
                        ...payer.values,
                        [group]: {
                          ...payer.values[group],
                          [key]: e.target.value,
                        },
                      },
                    })
                  }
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
