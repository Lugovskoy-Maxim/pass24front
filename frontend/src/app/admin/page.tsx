'use client';

import { useCallback, useEffect, useState } from 'react';
import { useAutoRefresh } from '@/hooks/useAutoRefresh';
import Link from 'next/link';
import {
  Users,
  Building2,
  Sparkles,
  IdCard,
  ArrowUpRight,
  LogIn,
  Activity,
} from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { getMoscowDate } from '@/lib/local-date';
import { hasPermission, canViewPasses } from '@/lib/permissions';
import { AdminOverview, AdminShortcuts } from '@/components/AdminOverview';
import { AdminModal } from '@/components/AdminModal';
import { AssignTenantOffice } from '@/components/AssignTenantOffice';
import { AdminLayout } from '@/components/AdminLayout';
import { useToast } from '@/components/Toast';
import { useConfig } from '@/hooks/useConfig';
import {
  api,
  AdminDashboard,
  AUDIT_LABELS,
  formatAuditEntity,
  getErrorMessage,
} from '@/lib/api';
import { PageError } from '@/components/PageError';
import { getUiLabels } from '@/lib/ui-labels';
import { CardSkeleton } from '@/components/ui/Skeleton';

export default function AdminDashboardPage() {
  const { user } = useAuth();
  const config = useConfig();
  const labels = getUiLabels(config);
  const { toast } = useToast();
  const [data, setData] = useState<AdminDashboard | null>(null);
  const [toBlock, setToBlock] = useState<{ id: string; name: string }>();
  const [blocking, setBlocking] = useState(false);
  const [blockError, setBlockError] = useState('');
  const [blocked, setBlocked] = useState<string[]>([]);
  // Older dashboards also list blocked owners. Refresh their status when the queue changes.
  const queueKey = data?.stats.unassigned?.map((t) => t.id).join(',');
  const canManageUsers = hasPermission(user, 'admin.users');
  useEffect(() => {
    if (!queueKey || !canManageUsers) return;
    let active = true;
    void api.admin
      .getUsers({ category: 'tenants' })
      .then(({ users }) => {
        if (active)
          setBlocked(users.filter((u) => u.isBlocked).map((u) => u.id));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [queueKey, canManageUsers]);
  async function blockTenant() {
    if (!toBlock || blocking || !canManageUsers) return;
    setBlocking(true);
    setBlockError('');
    try {
      const { users } = await api.admin.getUsers({ category: 'tenants' });
      const current = users.find((u) => u.id === toBlock.id);
      if (
        !current ||
        current.role !== 'tenant' ||
        current.parentTenantId ||
        current.offices?.length ||
        !current.isActive ||
        (current.company || current.fullName) !== toBlock.name
      ) {
        setBlockError(
          'Данные арендатора изменились. Проверьте карточку перед отключением.',
        );
        void load({ silent: true });
        return;
      }
      if (!current.isBlocked) {
        const { user: updated } = await api.admin.updateUser(current.id, {
          isBlocked: true,
        });
        if (!updated.isBlocked)
          throw new Error('Сервер не подтвердил отключение.');
      }
      setBlocked((ids) => [...ids, current.id]);
      setToBlock(undefined);
      toast('Вход отключён · ' + toBlock.name, 'success');
      void load({ silent: true });
    } catch (e) {
      setBlockError(getErrorMessage(e, 'Не удалось отключить вход.'));
    } finally {
      setBlocking(false);
    }
  }
  const [tenant, setTenant] = useState<{ id: string; name: string }>();
  const [error, setError] = useState('');
  const [errorCause, setErrorCause] = useState<unknown>(null);
  const [seeding, setSeeding] = useState(false);

  const load = useCallback((options?: { silent?: boolean }) => {
    if (!options?.silent) {
      setError('');
      setErrorCause(null);
    }
    return api.admin
      .dashboard()
      .then(setData)
      .catch((e) => {
        if (!options?.silent) {
          setErrorCause(e);
          setError(getErrorMessage(e, 'Ошибка загрузки'));
        }
      });
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useAutoRefresh(() => load({ silent: true }));

  const handleSeed = async () => {
    setSeeding(true);
    try {
      const result = await api.admin.seedTestData();
      toast(result.message, 'success');
      load();
    } catch (e) {
      toast(getErrorMessage(e, 'Не удалось выполнить действие'), 'error');
    } finally {
      setSeeding(false);
    }
  };

  if (error) {
    return (
      <AdminLayout title="Обзор БЦ">
        <PageError
          message={error}
          error={errorCause}
          onRetry={load}
          retryLabel={labels.buttons.retry}
        />
      </AdminLayout>
    );
  }
  if (!data) {
    return (
      <AdminLayout title="Обзор БЦ">
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-4 mb-8">
          <CardSkeleton lines={2} />
          <CardSkeleton lines={2} />
          <CardSkeleton lines={2} />
        </div>
      </AdminLayout>
    );
  }

  const { stats, recentActivity, businessCenterNames } = data;

  const manageUsers = hasPermission(user, 'admin.users');
  const metrics = [
    {
      label: 'Пропуска сегодня',
      value: stats.passes.today,
      icon: IdCard,
      href: canViewPasses(user) ? '/passes?date=' + getMoscowDate() : null,
    },
    {
      label: 'В здании',
      value: stats.passes.byStatus.active || 0,
      icon: LogIn,
      href: canViewPasses(user) ? '/passes?status=active' : null,
    },
    {
      label: 'Пользователи',
      value: stats.users.total,
      icon: Users,
      href: manageUsers ? '/admin/users' : null,
    },
    {
      label: 'Бизнес-центры',
      value: stats.businessCenters,
      icon: Building2,
      href: hasPermission(user, 'admin.offices') ? '/admin/offices' : null,
    },
  ];
  return (
    <AdminLayout
      title="Обзор БЦ"
      description={
        businessCenterNames.length === 0
          ? 'Бизнес-центры создаются в разделе «Здание и помещения»'
          : businessCenterNames.join(' · ')
      }
      actions={
        config?.devMode && user?.role === 'admin' ? (
          <button
            className="btn btn-secondary text-sm"
            onClick={handleSeed}
            disabled={seeding}
          >
            <Sparkles size={16} />
            {seeding ? 'Создание…' : 'Создать тестовые БЦ и арендаторов'}
          </button>
        ) : null
      }
    >
      <div className="admin-dashboard">
        <AdminShortcuts />
        <section
          className="dashboard-metrics"
          aria-label="Сводка по бизнес-центрам"
        >
          {metrics.map(({ label, value, icon: Icon, href }) => (
            <div className="card" key={label}>
              <Icon size={19} />
              <strong>{value}</strong>
              <span>{label}</span>
              {href && (
                <Link href={href} aria-label={label}>
                  <ArrowUpRight size={16} />
                </Link>
              )}
            </div>
          ))}
        </section>
        <AdminOverview
          stats={{
            ...stats,
            unassigned: stats.unassigned?.filter(
              (t) => !blocked.includes(t.id),
            ),
          }}
          onAssign={setTenant}
          onBlock={(t) => {
            setBlockError('');
            setToBlock(t);
          }}
        >
          <section className="dashboard-activity card">
            <div className="dashboard-heading">
              <h2>
                <Activity size={18} />
                Последние действия
              </h2>
              <Link href="/admin/audit">
                {labels.buttons.fullAudit}
                <ArrowUpRight size={15} />
              </Link>
            </div>
            {recentActivity.length === 0 ? (
              <p className="p-4 text-sm">Действий пока нет</p>
            ) : (
              <ol>
                {recentActivity.map((entry) => (
                  <li key={entry.id}>
                    <time dateTime={entry.createdAt}>
                      {new Date(entry.createdAt).toLocaleString('ru-RU', {
                        day: '2-digit',
                        month: '2-digit',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </time>
                    <div>
                      <strong>
                        {AUDIT_LABELS[entry.action] || entry.action}
                      </strong>{' '}
                      · {entry.userName || 'Система'}
                      <p>{formatAuditEntity(entry)}</p>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </AdminOverview>
      </div>
      {toBlock && canManageUsers && (
        <AdminModal
          open
          title="Отключить вход?"
          onClose={() => {
            if (!blocking) setToBlock(undefined);
          }}
        >
          <div className="space-y-4">
            <strong className="break-words">{toBlock.name}</strong>
            <p className="text-sm">
              Владелец не сможет войти, его текущие сеансы завершатся. Учётные
              записи сотрудников останутся без изменений.
            </p>
            <p className="text-sm text-[var(--muted)]">
              Вернуть доступ можно в карточке владельца на вкладке «Доступ».
            </p>
            {blockError && <p role="alert">{blockError}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={blocking}
                onClick={() => setToBlock(undefined)}
              >
                Отмена
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={blocking}
                onClick={() => void blockTenant()}
              >
                {blocking ? 'Отключение…' : 'Отключить вход'}
              </button>
            </div>
          </div>
        </AdminModal>
      )}
      {tenant &&
        hasPermission(user, 'admin.users') &&
        hasPermission(user, 'admin.offices') && (
          <AssignTenantOffice
            tenant={tenant}
            onClose={() => setTenant(undefined)}
            onSaved={(office) => {
              setData(
                (current) =>
                  current && {
                    ...current,
                    stats: {
                      ...current.stats,
                      unassigned: current.stats.unassigned?.filter(
                        (t) => t.id !== tenant.id,
                      ),
                    },
                  },
              );
              toast(tenant.name + ' · ' + office + ' назначен', 'success');
              setTenant(undefined);
              void load({ silent: true });
            }}
          />
        )}
    </AdminLayout>
  );
}
