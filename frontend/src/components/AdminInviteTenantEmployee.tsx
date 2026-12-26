'use client';

import { FormEvent, useState } from 'react';
import { getErrorMessage, request } from '@/lib/api';

export function AdminInviteTenantEmployee({
  tenantId,
  onInvited,
}: {
  tenantId: string;
  onInvited: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [form, setForm] = useState({
    lastName: '',
    firstName: '',
    middleName: '',
    email: '',
    phone: '',
    birthDate: '',
  });
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const result = await request<{ message: string }>(
        '/admin/users/' + encodeURIComponent(tenantId) + '/tenant-employees',
        {
          method: 'POST',
          body: JSON.stringify({
            ...form,
            lastName: form.lastName.trim(),
            firstName: form.firstName.trim(),
            email: form.email.trim(),
            middleName: form.middleName.trim() || undefined,
            phone: form.phone.trim() || undefined,
            birthDate: form.birthDate || undefined,
          }),
        },
      );
      setSuccess(result.message);
      setForm({
        lastName: '',
        firstName: '',
        middleName: '',
        email: '',
        phone: '',
        birthDate: '',
      });
      setOpen(false);
      onInvited();
    } catch (e) {
      setError(getErrorMessage(e, 'Не удалось отправить приглашение'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-3">
      {!open && (
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            setOpen(true);
            setSuccess('');
          }}
        >
          Пригласить сотрудника компании
        </button>
      )}
      {open && (
        <form
          className="space-y-3 border-t border-[var(--border)] pt-3"
          onSubmit={submit}
        >
          <h3 className="font-semibold">Приглашение сотрудника компании</h3>
          <p className="text-sm text-[var(--muted)]">
            Сотрудник получит письмо со ссылкой на установку пароля и доступом к
            пропускам компании после активации.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {(
              [
                ['lastName', 'Фамилия', 'text', true],
                ['firstName', 'Имя', 'text', true],
                ['middleName', 'Отчество', 'text', false],
                ['email', 'Email', 'email', true],
                ['phone', 'Телефон', 'tel', false],
                ['birthDate', 'Дата рождения', 'date', false],
              ] as const
            ).map(([key, label, type, required]) => (
              <label key={key} className="space-y-1 text-sm">
                <span>
                  {label}
                  {required ? ' *' : ''}
                </span>
                <input
                  className="input"
                  type={type}
                  required={required}
                  value={form[key]}
                  onChange={(e) =>
                    setForm((v) => ({ ...v, [key]: e.target.value }))
                  }
                />
              </label>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Отправка…' : 'Отправить приглашение'}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              Отмена
            </button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className="text-sm text-[var(--danger)]">
          {error}
        </p>
      )}
      {success && (
        <p role="status" className="text-sm">
          {success}
        </p>
      )}
    </div>
  );
}
