'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { AdminModal } from './AdminModal';
import { SearchableSelect } from './SearchableSelect';
import {
  api,
  formatOfficeTenants,
  getErrorMessage,
  Office,
  officeTenantIds,
} from '@/lib/api';

type Tenant = { id: string; name: string };
const occupants = (office: Office) =>
  [
    ...new Set([
      ...officeTenantIds(office),
      ...(office.tenants || []).map((t) => t.id),
    ]),
  ].sort();
const occupied = (office: Office) =>
  occupants(office).length > 0 || !!office.tenantName;
const label = (office: Office) =>
  [
    office.businessCenterName,
    'Офис ' + office.number,
    office.floor && office.floor + ' эт.',
  ]
    .filter(Boolean)
    .join(' · ');
const signature = (office: Office) =>
  JSON.stringify([
    office.propertyId,
    label(office),
    occupants(office),
    formatOfficeTenants(office),
  ]);
export function AssignTenantOffice({
  tenant,
  onClose,
  onSaved,
}: {
  tenant: Tenant;
  onClose: () => void;
  onSaved: (office: string) => void;
}) {
  const [offices, setOffices] = useState<Office[]>();
  const [selected, setSelected] = useState('');
  const [shared, setShared] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    api.admin
      .getOffices()
      .then(({ offices }) => {
        if (current) setOffices(offices);
      })
      .catch((e) => {
        if (current)
          setError(getErrorMessage(e, 'Не удалось загрузить помещения.'));
      });
    return () => {
      current = false;
    };
  }, [attempt]);
  const options = (offices || [])
    .filter((o) => o.isActive)
    .sort(
      (a, b) =>
        Number(occupied(a)) - Number(occupied(b)) ||
        label(a).localeCompare(label(b), 'ru', { numeric: true }),
    );
  const office = options.find((o) => o.id === selected);
  const assigned = offices?.some((o) => occupants(o).includes(tenant.id));
  const allowSave =
    office && !assigned && !saving && (!occupied(office) || shared);
  async function save() {
    if (!office || !allowSave) return;
    setSaving(true);
    setError('');
    try {
      // This API replaces officeIds. Stop if a different manager has already assigned an office.
      const { offices: fresh } = await api.admin.getOffices();
      const next = fresh.find((o) => o.id === selected && o.isActive);
      if (
        fresh.some((o) => occupants(o).includes(tenant.id)) ||
        !next ||
        signature(next) !== signature(office)
      ) {
        setOffices(fresh);
        setSelected('');
        setShared(false);
        setError('Данные изменились. Проверьте назначение ещё раз.');
        return;
      }
      const result = await api.admin.updateUser(tenant.id, {
        officeIds: [office.id],
      });
      if (!result.user.offices?.some((o) => o.id === office.id)) {
        setError('Назначение не подтверждено. Проверьте карточку арендатора.');
        return;
      }
      onSaved(label(office));
    } catch (e) {
      setError(getErrorMessage(e, 'Не удалось назначить помещение.'));
    } finally {
      setSaving(false);
    }
  }
  return (
    <AdminModal
      open
      title="Назначить помещение"
      onClose={() => {
        if (!saving) onClose();
      }}
    >
      <div className="space-y-4 text-sm">
        <div>
          <h3 className="text-base font-semibold break-words">{tenant.name}</h3>
          <Link
            href={'/admin/users?user=' + tenant.id}
            className="underline underline-offset-4"
          >
            Открыть карточку арендатора
          </Link>
        </div>
        {error && (
          <p role="alert" className="text-[var(--alert-text)]">
            {error}
          </p>
        )}
        {!offices &&
          (!error ? (
            <p role="status">Загрузка помещений…</p>
          ) : (
            <button
              className="btn btn-secondary"
              onClick={() => {
                setError('');
                setAttempt((a) => a + 1);
              }}
            >
              Повторить
            </button>
          ))}
        {assigned ? (
          <p>У арендатора уже есть помещение. Изменить его можно в карточке.</p>
        ) : (
          offices &&
          (!options.length ? (
            <p>Активных помещений нет.</p>
          ) : (
            <>
              <div>
                <p className="mb-2">Бизнес-центр и офис</p>
                <SearchableSelect
                  id="dashboard-office"
                  label="Бизнес-центр и офис"
                  value={selected}
                  onChange={(id) => {
                    setSelected(id);
                    setShared(false);
                    setError('');
                  }}
                  options={options.map((o) => ({
                    value: o.id,
                    label: label(o) + (occupied(o) ? ' · Есть арендатор' : ''),
                    searchText: [
                      label(o),
                      o.title,
                      o.company,
                      formatOfficeTenants(o),
                    ].join(' '),
                  }))}
                  placeholder="Выберите помещение"
                  searchPlaceholder="Номер, БЦ или арендатор"
                  officeWords
                  disabled={saving}
                />
              </div>
              {office && (
                <div className="rounded-xl bg-[var(--surface-muted)] p-3 space-y-2">
                  <strong>{label(office)}</strong>
                  {occupied(office) ? (
                    <>
                      <p>
                        Уже арендует{' '}
                        {formatOfficeTenants(office) || 'другая компания'}.
                        Текущее назначение сохранится.
                      </p>
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={shared}
                          disabled={saving}
                          onChange={(e) => setShared(e.target.checked)}
                        />
                        Добавить ещё одного арендатора
                      </label>
                    </>
                  ) : (
                    <p>Арендаторов пока нет.</p>
                  )}
                </div>
              )}
            </>
          ))
        )}
        <div className="flex justify-end gap-2 flex-wrap">
          <button
            className="btn btn-secondary"
            disabled={saving}
            onClick={onClose}
          >
            Отмена
          </button>
          <button
            className="btn btn-primary"
            disabled={!allowSave}
            onClick={() => void save()}
          >
            {saving ? 'Сохранение…' : 'Назначить'}
          </button>
        </div>
      </div>
    </AdminModal>
  );
}
