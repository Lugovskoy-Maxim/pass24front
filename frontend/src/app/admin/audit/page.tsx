'use client';

import { useCallback, useEffect, useState } from 'react';
import { Download, Search, SlidersHorizontal, X } from 'lucide-react';
import { AdminLayout } from '@/components/AdminLayout';
import { useToast } from '@/components/Toast';
import {
  api,
  AuditEntry,
  AuditFilters,
  AUDIT_ENTITY_LABELS,
  AUDIT_LABELS,
  formatAuditEntity,
  getErrorMessage,
} from '@/lib/api';
import { PageError } from '@/components/PageError';
import { useAutoRefresh } from '@/hooks/useAutoRefresh';
import { useConfig } from '@/hooks/useConfig';
import { getUiLabels } from '@/lib/ui-labels';

const PAGE_SIZE = 50;

const EMPTY_FILTERS: AuditFilters = {
  dateFrom: '',
  dateTo: '',
  action: '',
  entityType: '',
  search: '',
};

export default function AdminAuditPage() {
  const { toast } = useToast();
  const ph = getUiLabels(useConfig()).placeholders;
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [loadErrorCause, setLoadErrorCause] = useState<unknown>(null);
  const [exporting, setExporting] = useState(false);
  const initial = () => {
    if (typeof window === 'undefined') return EMPTY_FILTERS;
    const params = new URLSearchParams(location.search);
    return Object.fromEntries(
      Object.entries(EMPTY_FILTERS).map(([k, v]) => [k, params.get(k) || v]),
    ) as AuditFilters;
  };
  const [filters, setFilters] = useState<AuditFilters>(initial);
  const [appliedFilters, setAppliedFilters] = useState<AuditFilters>(initial);
  const [expanded, setExpanded] = useState(false);
  const filterCount = [
    filters.dateFrom,
    filters.dateTo,
    filters.action,
    filters.entityType,
  ].filter(Boolean).length;

  const fetchAudit = useCallback(
    (
      off: number,
      nextFilters: AuditFilters,
      options?: { silent?: boolean },
    ) => {
      const silent = options?.silent;
      if (!silent) {
        setLoading(true);
        setLoadError('');
        setLoadErrorCause(null);
      }
      return api.admin
        .getAudit({ ...nextFilters, offset: off })
        .then((data) => {
          setEntries(data.entries);
          setTotal(data.total);
          setOffset(off);
        })
        .catch((err) => {
          if (!silent) {
            setLoadErrorCause(err);
            setLoadError(getErrorMessage(err, 'Ошибка загрузки'));
          }
        })
        .finally(() => {
          if (!silent) setLoading(false);
        });
    },
    [],
  );

  useEffect(() => {
    const q = new URLSearchParams();
    for (const [key, value] of Object.entries(appliedFilters))
      if (value) q.set(key, value);
    history.replaceState(
      history.state,
      '',
      location.pathname + (q.size ? '?' + q : ''),
    );
    fetchAudit(0, appliedFilters);
  }, [appliedFilters, fetchAudit]);

  useAutoRefresh(() => fetchAudit(offset, appliedFilters, { silent: true }), {
    enabled: !exporting,
  });

  const applyFilters = () => {
    setAppliedFilters({ ...filters });
    setExpanded(false);
    setOffset(0);
  };

  const resetFilters = () => {
    setFilters(EMPTY_FILTERS);
    setAppliedFilters(EMPTY_FILTERS);
    setOffset(0);
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      await api.admin.exportAudit(appliedFilters);
      toast('Выгрузка сохранена', 'success');
    } catch (err) {
      toast(getErrorMessage(err, 'Ошибка выгрузки'), 'error');
    } finally {
      setExporting(false);
    }
  };

  const hasActiveFilters = !!(
    appliedFilters.dateFrom ||
    appliedFilters.dateTo ||
    appliedFilters.action ||
    appliedFilters.entityType ||
    appliedFilters.search
  );

  return (
    <AdminLayout
      title="История действий"
      description="Поиск операций по дате, действию и типу объекта."
    >
      {loadError && (
        <PageError
          className="mb-4"
          message={loadError}
          error={loadErrorCause}
          onRetry={() => fetchAudit(offset, appliedFilters)}
          retryLabel="Повторить"
        />
      )}

      <div className="card audit-tools p-4 mb-4 space-y-4">
        <button
          type="button"
          className="btn btn-secondary sm:hidden"
          aria-controls="audit-filters"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <SlidersHorizontal size={16} /> Фильтры
          {filterCount ? ' · ' + filterCount : ''}
        </button>
        <div
          id="audit-filters"
          className={`${expanded ? 'flex' : 'hidden sm:flex'} flex-col lg:flex-row lg:items-end gap-3`}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 flex-1">
            <div>
              <label className="label" htmlFor="audit-from">
                Дата с
              </label>
              <input
                id="audit-from"
                className="input"
                type="date"
                value={filters.dateFrom || ''}
                onChange={(e) =>
                  setFilters((prev) => ({ ...prev, dateFrom: e.target.value }))
                }
              />
            </div>
            <div>
              <label className="label" htmlFor="audit-to">
                Дата по
              </label>
              <input
                id="audit-to"
                className="input"
                type="date"
                value={filters.dateTo || ''}
                onChange={(e) =>
                  setFilters((prev) => ({ ...prev, dateTo: e.target.value }))
                }
              />
            </div>
            <div>
              <label className="label" htmlFor="audit-action">
                Действие
              </label>
              <div className="select-wrap">
                <select
                  id="audit-action"
                  className="input"
                  value={filters.action || ''}
                  onChange={(e) =>
                    setFilters((prev) => ({ ...prev, action: e.target.value }))
                  }
                >
                  <option value="">Все действия</option>
                  {Object.entries(AUDIT_LABELS).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label className="label" htmlFor="audit-entity">
                Тип объекта
              </label>
              <div className="select-wrap">
                <select
                  id="audit-entity"
                  className="input"
                  value={filters.entityType || ''}
                  onChange={(e) =>
                    setFilters((prev) => ({
                      ...prev,
                      entityType: e.target.value,
                    }))
                  }
                >
                  <option value="">Все объекты</option>
                  {Object.entries(AUDIT_ENTITY_LABELS).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--muted)]" />
            <input
              className="input input--icon-left"
              type="search"
              aria-label="Поиск по журналу"
              placeholder={ph.auditSearch}
              value={filters.search || ''}
              onChange={(e) =>
                setFilters((prev) => ({ ...prev, search: e.target.value }))
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter') applyFilters();
              }}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-primary text-sm"
              onClick={applyFilters}
            >
              Применить
            </button>
            {hasActiveFilters && (
              <button
                type="button"
                className="btn btn-secondary text-sm"
                onClick={resetFilters}
              >
                <X className="w-4 h-4" />
                Сбросить
              </button>
            )}
            <button
              type="button"
              className="btn btn-secondary text-sm"
              disabled={exporting}
              onClick={handleExport}
            >
              <Download className="w-4 h-4" />
              {exporting ? 'Выгрузка...' : 'Скачать CSV'}
            </button>
          </div>
        </div>

        {hasActiveFilters && (
          <p className="text-xs text-[var(--muted)]">
            Показано {total} записей по выбранным фильтрам
          </p>
        )}
      </div>

      <div className="card overflow-hidden">
        <table className="audit-table w-full text-sm">
          <thead className="surface-muted text-[var(--muted)]">
            <tr>
              <th className="text-left p-3 font-medium">Время</th>
              <th className="text-left p-3 font-medium">Действие</th>
              <th className="text-left p-3 font-medium hidden md:table-cell">
                Пользователь
              </th>
              <th className="text-left p-3 font-medium hidden sm:table-cell">
                Объект
              </th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={4} className="p-8 text-center text-[var(--muted)]">
                  Загрузка...
                </td>
              </tr>
            ) : entries.length === 0 ? (
              <tr>
                <td colSpan={4} className="p-8 text-center text-[var(--muted)]">
                  Записей нет
                </td>
              </tr>
            ) : (
              entries.map((e) => (
                <tr key={e.id} className="border-t border-[var(--border)]">
                  <td className="p-3 text-[var(--muted)] whitespace-nowrap">
                    {new Date(e.createdAt).toLocaleString('ru-RU')}
                  </td>
                  <td className="p-3 font-medium">
                    {AUDIT_LABELS[e.action] || e.action}
                    <p className="md:hidden font-normal text-xs">
                      {e.userName || e.userEmail}
                    </p>
                    <p className="sm:hidden font-normal text-xs">
                      {formatAuditEntity(e)}
                    </p>
                    {e.details &&
                      ('before' in e.details || 'after' in e.details) && (
                        <details className="font-normal text-xs">
                          <summary className="cursor-pointer underline">
                            Изменения
                          </summary>
                          {['before', 'after'].map((key, i) => (
                            <div key={key}>
                              {i ? 'Стало' : 'Было'}
                              <pre className="whitespace-pre-wrap break-all">
                                {JSON.stringify(
                                  e.details?.[key] ?? '—',
                                  null,
                                  2,
                                )}
                              </pre>
                            </div>
                          ))}
                        </details>
                      )}
                  </td>
                  <td className="p-3 hidden md:table-cell">
                    {e.userName || e.userEmail || '—'}
                  </td>
                  <td className="p-3 hidden sm:table-cell text-[var(--muted)]">
                    {formatAuditEntity(e)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {total > PAGE_SIZE && (
        <div className="flex justify-center gap-2 mt-4">
          <button
            className="btn btn-secondary text-sm"
            disabled={offset === 0 || loading}
            onClick={() =>
              fetchAudit(Math.max(0, offset - PAGE_SIZE), appliedFilters)
            }
          >
            Назад
          </button>
          <span className="text-sm text-[var(--muted)] self-center">
            {offset + 1}–{Math.min(offset + PAGE_SIZE, total)} из {total}
          </span>
          <button
            className="btn btn-secondary text-sm"
            disabled={offset + PAGE_SIZE >= total || loading}
            onClick={() => fetchAudit(offset + PAGE_SIZE, appliedFilters)}
          >
            Далее
          </button>
        </div>
      )}
    </AdminLayout>
  );
}
