'use client';

import { Fragment, useEffect, useState, FormEvent } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { AdminLayout } from '@/components/AdminLayout';
import { useToast } from '@/components/Toast';
import { useAuth } from '@/lib/auth';
import {
  api,
  AccessConfig,
  PassType,
  ROLE_LABELS,
  getErrorMessage,
} from '@/lib/api';
import { PageError } from '@/components/PageError';
import { FormField, FormInput } from '@/components/FormField';
import { hasPermission } from '@/lib/permissions';
import { useConfig } from '@/hooks/useConfig';
import { getUiLabels } from '@/lib/ui-labels';

const ROLE_KEY_PATTERN = /^[a-z][a-z0-9_]*$/;

function transliterateRoleKey(label: string): string {
  const map: Record<string, string> = {
    а: 'a',
    б: 'b',
    в: 'v',
    г: 'g',
    д: 'd',
    е: 'e',
    ё: 'e',
    ж: 'zh',
    з: 'z',
    и: 'i',
    й: 'y',
    к: 'k',
    л: 'l',
    м: 'm',
    н: 'n',
    о: 'o',
    п: 'p',
    р: 'r',
    с: 's',
    т: 't',
    у: 'u',
    ф: 'f',
    х: 'h',
    ц: 'ts',
    ч: 'ch',
    ш: 'sh',
    щ: 'sch',
    ъ: '',
    ы: 'y',
    ь: '',
    э: 'e',
    ю: 'yu',
    я: 'ya',
  };
  const slug = label
    .toLowerCase()
    .split('')
    .map((ch) => map[ch] ?? ch)
    .join('')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_');
  if (!slug) return '';
  return /^[a-z]/.test(slug) ? slug : `role_${slug}`;
}

function roleLabel(config: AccessConfig, role: string) {
  return (
    config.roleLabels?.[role] ||
    ROLE_LABELS[role as keyof typeof ROLE_LABELS] ||
    role
  );
}

function isProtectedRole(config: AccessConfig, role: string) {
  return (
    (config.systemRoles || Object.keys(ROLE_LABELS)).includes(role) ||
    (config.builtinEmployeeRoles || []).includes(role)
  );
}

export default function AdminPermissionsPage() {
  const { toast } = useToast();
  const { user, refreshUser } = useAuth();
  const [config, setConfig] = useState<AccessConfig | null>(null);
  const ph = getUiLabels(useConfig()).placeholders;
  const [mobileRole, setMobileRole] = useState('');
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [loadErrorCause, setLoadErrorCause] = useState<unknown>(null);
  const [newRoleLabel, setNewRoleLabel] = useState('');
  const [template, setTemplate] = useState('');
  const [newRoleKey, setNewRoleKey] = useState('');

  const load = () => {
    setLoadError('');
    setLoadErrorCause(null);
    api.admin
      .getAccessConfig()
      .then(setConfig)
      .catch((e) => {
        setLoadErrorCause(e);
        setLoadError(getErrorMessage(e, 'Ошибка загрузки'));
      });
  };

  useEffect(() => {
    load();
  }, []);

  const togglePassType = (type: PassType) => {
    if (!config) return;
    const enabled = config.enabledPassTypes.includes(type);
    const next = enabled
      ? config.enabledPassTypes.filter((t) => t !== type)
      : [...config.enabledPassTypes, type];
    if (next.length === 0) {
      toast('Должен остаться хотя бы один тип пропуска', 'error');
      return;
    }
    setConfig({ ...config, enabledPassTypes: next });
  };

  const togglePermission = (role: string, permission: string) => {
    if (!config) return;
    const current = config.rolePermissions[role] || [];
    const next = current.includes(permission)
      ? current.filter((p) => p !== permission)
      : [...current, permission];
    setConfig({
      ...config,
      rolePermissions: { ...config.rolePermissions, [role]: next },
    });
  };

  const handleAddRole = () => {
    if (!config) return;
    const label = newRoleLabel.trim();
    const key = (
      newRoleKey.trim() || transliterateRoleKey(label)
    ).toLowerCase();

    if (!label) {
      toast('Укажите название типа пользователя', 'error');
      return;
    }
    if (!ROLE_KEY_PATTERN.test(key)) {
      toast('Код роли: латиница, цифры и _, начинается с буквы', 'error');
      return;
    }
    if (config.rolePermissions[key]) {
      toast('Тип с таким кодом уже существует', 'error');
      return;
    }

    setConfig({
      ...config,
      roles: [...config.roles, key],
      rolePermissions: {
        ...config.rolePermissions,
        [key]: [...(config.rolePermissions[template] || [])],
      },
      roleLabels: { ...(config.roleLabels || {}), [key]: label },
    });
    setTemplate('');
    setNewRoleLabel('');
    setNewRoleKey('');
  };

  const handleRemoveRole = (role: string) => {
    if (!config || isProtectedRole(config, role)) return;
    const label = roleLabel(config, role);
    if (!window.confirm(`Удалить тип пользователя «${label}»?`)) return;

    const { [role]: _removed, ...rolePermissions } = config.rolePermissions;
    const { [role]: _label, ...roleLabels } = config.roleLabels || {};
    setConfig({
      ...config,
      roles: config.roles.filter((r) => r !== role),
      rolePermissions,
      roleLabels,
    });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!config) return;
    setSaving(true);
    try {
      const customLabels = Object.fromEntries(
        config.roles
          .filter((role) => !isProtectedRole(config, role))
          .map((role) => [role, config.roleLabels?.[role] || role]),
      );
      const { config: updated } = await api.admin.updateAccessConfig({
        enabledPassTypes: config.enabledPassTypes,
        rolePermissions: config.rolePermissions,
        roleLabels: customLabels,
      });
      setConfig(updated);
      await refreshUser();
      toast('Правила доступа сохранены', 'success');
    } catch (err) {
      toast(getErrorMessage(err, 'Не удалось выполнить действие'), 'error');
    } finally {
      setSaving(false);
    }
  };

  if (!hasPermission(user, 'admin.permissions')) {
    return (
      <AdminLayout title="Правила доступа">
        <div className="text-[var(--muted)]">
          Нет доступа. Только супер-администратор может менять права.
        </div>
      </AdminLayout>
    );
  }

  if (loadError) {
    return (
      <AdminLayout title="Правила доступа">
        <PageError
          message={loadError}
          error={loadErrorCause}
          onRetry={load}
          retryLabel="Повторить"
        />
      </AdminLayout>
    );
  }

  if (!config) {
    return (
      <AdminLayout title="Правила доступа">
        <div className="animate-pulse text-[var(--muted)]">Загрузка...</div>
      </AdminLayout>
    );
  }

  const chosenRole = config.roles.includes(mobileRole)
    ? mobileRole
    : config.roles[0];
  const groups = [...new Set(config.permissions.map((p) => p.group))];

  return (
    <AdminLayout
      title="Правила доступа"
      description="Настройте, какие типы пропусков доступны для заказа и какие действия разрешены каждой роли. Дополнительные типы пользователей можно назначать сотрудникам компаний-арендаторов."
    >
      <form onSubmit={handleSubmit} className="space-y-8">
        <section className="card p-6 max-w-3xl">
          <h2 className="font-semibold mb-4">Типы пропусков</h2>
          <p className="text-sm text-[var(--muted)] mb-4">
            Отключённые типы не появятся при заказе пропуска
          </p>
          <div className="grid sm:grid-cols-2 gap-3">
            {(Object.keys(config.passTypeLabels) as PassType[]).map((type) => (
              <label
                key={type}
                className="flex items-center gap-3 p-3 rounded-lg border border-[var(--border)] cursor-pointer hover:bg-[var(--surface-muted)]"
              >
                <input
                  type="checkbox"
                  checked={config.enabledPassTypes.includes(type)}
                  onChange={() => togglePassType(type)}
                />
                <span className="font-medium">
                  {config.passTypeLabels[type]}
                </span>
                <span className="text-xs text-[var(--muted)] ml-auto">
                  {type}
                </span>
              </label>
            ))}
          </div>
        </section>

        <section className="card p-4 sm:p-6">
          <h2 className="font-semibold mb-2">Права по ролям</h2>
          <p className="text-sm text-[var(--muted)] mb-4">
            Отметьте, что может делать каждая роль. Кастомные типы доступны для
            назначения сотрудникам арендаторов.
          </p>

          <div className="mb-4 space-y-2">
            <label className="text-sm">
              Шаблон для нового типа
              <select
                className="input mt-1"
                value={template}
                onChange={(e) => setTemplate(e.target.value)}
              >
                <option value="">Без прав</option>
                {config.roles
                  .filter(
                    (r) =>
                      r !== 'admin' &&
                      !config.rolePermissions[r]?.includes('admin.panel'),
                  )
                  .map((r) => (
                    <option key={r} value={r}>
                      {roleLabel(config, r)}
                    </option>
                  ))}
              </select>
            </label>
            {template && (
              <p className="text-sm text-[var(--muted)]">
                {config.permissions
                  .filter((p) =>
                    config.rolePermissions[template]?.includes(p.key),
                  )
                  .map((p) => p.label)
                  .join(' · ') || 'Нет прав'}
              </p>
            )}
            <details>
              <summary className="cursor-pointer">
                Предпросмотр прав по ролям
              </summary>
              {config.roles.map((r) => (
                <p key={r} className="my-2 text-sm">
                  <strong>{roleLabel(config, r)} · </strong>
                  {config.permissions
                    .filter((p) => config.rolePermissions[r]?.includes(p.key))
                    .map((p) => p.label)
                    .join(', ') || 'Нет прав'}
                </p>
              ))}
            </details>
          </div>
          <div className="flex flex-col sm:flex-row gap-3 mb-6 p-4 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]">
            <FormField
              id="newRoleLabel"
              label="Название типа"
              className="flex-1"
            >
              <FormInput
                id="newRoleLabel"
                value={newRoleLabel}
                onChange={(e) => {
                  setNewRoleLabel(e.target.value);
                  if (!newRoleKey)
                    setNewRoleKey(transliterateRoleKey(e.target.value));
                }}
                placeholder={ph.roleName}
              />
            </FormField>
            <FormField
              id="newRoleKey"
              label="Код (латиница)"
              className="flex-1"
              hint="a-z, 0-9, _"
            >
              <FormInput
                id="newRoleKey"
                value={newRoleKey}
                onChange={(e) =>
                  setNewRoleKey(
                    e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''),
                  )
                }
                placeholder={ph.roleKey}
              />
            </FormField>
            <div className="sm:self-end">
              <button
                type="button"
                className="btn btn-secondary w-full sm:w-auto"
                onClick={handleAddRole}
              >
                <Plus className="w-4 h-4" />
                Добавить тип
              </button>
            </div>
          </div>

          <div className="lg:hidden">
            <label className="label" htmlFor="access-role">
              Права для роли
            </label>
            <select
              id="access-role"
              className="input mb-3"
              value={chosenRole}
              onChange={(event) => setMobileRole(event.target.value)}
            >
              {config.roles.map((role) => (
                <option key={role} value={role}>
                  {roleLabel(config, role)}
                </option>
              ))}
            </select>
            {chosenRole && !isProtectedRole(config, chosenRole) && (
              <button
                type="button"
                className="btn btn-secondary mb-3"
                onClick={() => handleRemoveRole(chosenRole)}
              >
                Удалить тип
              </button>
            )}
            {groups.map((group) => (
              <fieldset key={group} className="min-w-0 mb-4">
                <legend className="font-semibold mb-2">{group}</legend>
                {config.permissions
                  .filter((p) => p.group === group)
                  .map((p) => (
                    <label
                      key={p.key}
                      className="flex w-full items-center justify-between gap-3 text-sm py-3 border-b border-[var(--border)]"
                    >
                      <span>{p.label}</span>
                      <input
                        type="checkbox"
                        className="h-5 w-5 shrink-0"
                        checked={(
                          config.rolePermissions[chosenRole] || []
                        ).includes(p.key)}
                        onChange={() => togglePermission(chosenRole, p.key)}
                      />
                    </label>
                  ))}
              </fieldset>
            ))}
          </div>
          <div className="hidden lg:block overflow-x-auto">
            <table className="w-full text-sm min-w-[640px]">
              <thead>
                <tr className="border-b border-[var(--border)]">
                  <th className="text-left p-3 font-medium">Право</th>
                  {config.roles.map((role) => (
                    <th
                      key={role}
                      className="text-center p-3 font-medium whitespace-nowrap"
                    >
                      <div className="flex flex-col items-center gap-1">
                        <span>{roleLabel(config, role)}</span>
                        {!isProtectedRole(config, role) && (
                          <button
                            type="button"
                            className="text-[var(--muted)] hover:text-red-600 p-0.5"
                            title="Удалить тип"
                            onClick={() => handleRemoveRole(role)}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {groups.map((group) => (
                  <Fragment key={group}>
                    <tr className="surface-muted">
                      <td
                        colSpan={config.roles.length + 1}
                        className="p-2 px-3 text-xs font-semibold uppercase tracking-wide text-[var(--muted)]"
                      >
                        {group}
                      </td>
                    </tr>
                    {config.permissions
                      .filter((p) => p.group === group)
                      .map((perm) => (
                        <tr
                          key={perm.key}
                          className="border-b border-[var(--border)] last:border-0"
                        >
                          <td className="p-3">{perm.label}</td>
                          {config.roles.map((role) => (
                            <td
                              key={`${role}-${perm.key}`}
                              className="p-3 text-center"
                            >
                              <input
                                type="checkbox"
                                checked={(
                                  config.rolePermissions[role] || []
                                ).includes(perm.key)}
                                onChange={() =>
                                  togglePermission(role, perm.key)
                                }
                                aria-label={`${perm.label} для ${role}`}
                              />
                            </td>
                          ))}
                        </tr>
                      ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <div className="admin-save-bar">
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Сохранение...' : 'Сохранить настройки'}
          </button>
        </div>
      </form>
    </AdminLayout>
  );
}
