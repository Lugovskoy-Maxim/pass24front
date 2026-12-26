'use client';

import { useEffect, useState } from 'react';
import { AdminLayout } from '@/components/AdminLayout';
import { useDebounce } from '@/hooks/useDebounce';
import { getErrorMessage, request } from '@/lib/api';

type Company = { id: number; name: string };
type Deal = {
  id: number;
  title: string;
  stage: string;
  date: string;
  category: string;
};
type Match = { id: string; name: string; company: string; reason: string };
type Detail = {
  company: Company;
  items: Deal[];
  matches: Match[];
  next: number | null;
};

export default function Page() {
  const [query, setQuery] = useState('');
  const search = useDebounce(query);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [revision, retry] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    request<{ items: Company[]; next: number | null }>(
      '/admin/bitrix/companies?search=' + encodeURIComponent(search),
    )
      .then((r) => {
        if (active) {
          setCompanies(r.items);
          setNext(r.next);
        }
      })
      .catch((e) => {
        if (active) setError(getErrorMessage(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [search, revision]);

  useEffect(() => {
    if (!selected) return;
    let active = true;
    setDetail(null);
    setBusy(true);
    setError('');
    request<Detail>('/admin/bitrix/companies/' + selected + '/requests')
      .then((r) => {
        if (active) setDetail(r);
      })
      .catch((e) => {
        if (active) setError(getErrorMessage(e));
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [selected, revision]);

  async function moreCompanies() {
    if (next == null) return;
    setLoading(true);
    try {
      const r = await request<{ items: Company[]; next: number | null }>(
        '/admin/bitrix/companies?search=' +
          encodeURIComponent(search) +
          '&start=' +
          next,
      );
      setCompanies((rows) => [...rows, ...r.items]);
      setNext(r.next);
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setLoading(false);
    }
  }
  async function moreRequests() {
    if (!selected || detail?.next == null) return;
    setBusy(true);
    try {
      const r = await request<Detail>(
        '/admin/bitrix/companies/' +
          selected +
          '/requests?start=' +
          detail.next,
      );
      setDetail((old) =>
        old
          ? {
              ...r,
              items: [...old.items, ...r.items],
              matches: [
                ...old.matches,
                ...r.matches.filter(
                  (m) => !old.matches.some((o) => o.id === m.id),
                ),
              ],
            }
          : r,
      );
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function linkCompany(userId: string) {
    if (
      !selected ||
      !window.confirm(
        'Сохранить эту компанию Bitrix24 для выбранного арендатора? Существующая связь будет заменена.',
      )
    )
      return;
    setBusy(true);
    setError('');
    try {
      await request(
        '/admin/users/' + encodeURIComponent(userId) + '/bitrix-company',
        {
          method: 'PATCH',
          body: JSON.stringify({ companyId: selected }),
        },
      );
      retry((n) => n + 1);
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <AdminLayout title="Сверка компаний">
      <div className="space-y-4">
        <p className="text-sm text-[var(--muted)]">
          Выберите компанию Bitrix24, посмотрите её заявки и возможные
          совпадения с арендаторами Pass.
        </p>
        <div className="grid gap-4 lg:grid-cols-[minmax(230px,1fr)_2fr]">
          <section className="card space-y-3 p-4">
            <label className="label" htmlFor="company-search">
              Поиск компании Bitrix24
            </label>
            <input
              id="company-search"
              className="input"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="max-h-[60vh] overflow-y-auto space-y-1">
              {companies.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={selected === c.id}
                  className={
                    'btn w-full justify-start ' +
                    (selected === c.id ? 'btn-primary' : 'btn-secondary')
                  }
                  onClick={() => setSelected(c.id)}
                >
                  {c.name} · №{c.id}
                </button>
              ))}
            </div>
            {loading && <p role="status">Загрузка…</p>}
            {!loading && companies.length === 0 && <p>Компании не найдены.</p>}
            {next != null && (
              <button
                className="btn btn-secondary"
                disabled={loading}
                onClick={() => void moreCompanies()}
              >
                Ещё компании
              </button>
            )}
          </section>
          <section className="card space-y-4 p-4">
            {!selected && <p>Выберите компанию слева.</p>}
            {busy && <p role="status">Загрузка…</p>}
            {detail && (
              <>
                <h2 className="text-lg font-semibold">{detail.company.name}</h2>
                <h3 className="font-semibold">Возможные совпадения в Pass</h3>
                {detail.matches.length ? (
                  detail.matches.map((m) => (
                    <div
                      key={m.id}
                      className="rounded border border-[var(--border)] p-3 text-sm"
                    >
                      <strong>{m.company}</strong> · {m.name}
                      <p className="text-[var(--muted)]">
                        {m.reason} · ID {m.id}
                      </p>
                      <button
                        className="btn btn-secondary btn-sm mt-2"
                        disabled={busy}
                        onClick={() => void linkCompany(m.id)}
                      >
                        Связать с компанией
                      </button>
                    </div>
                  ))
                ) : (
                  <p className="text-sm text-[var(--muted)]">
                    Совпадений на загруженных страницах заявок нет.
                  </p>
                )}
                <p className="text-xs text-[var(--muted)]">
                  Совпадения по названию требуют проверки. Связь сохраняется в
                  карточке арендатора.
                </p>
                <h3 className="font-semibold">Заявки Bitrix24</h3>
                {detail.items.length ? (
                  detail.items.map((d) => (
                    <div
                      key={d.id}
                      className="border-b border-[var(--border)] py-2 text-sm"
                    >
                      <strong>
                        №{d.id} · {d.title}
                      </strong>
                      <p className="text-[var(--muted)]">
                        {d.date
                          ? new Date(d.date).toLocaleDateString('ru-RU')
                          : '—'}{' '}
                        · Стадия {d.stage}
                      </p>
                    </div>
                  ))
                ) : (
                  <p>Заявок нет.</p>
                )}
                {detail.next != null && (
                  <button
                    className="btn btn-secondary"
                    disabled={busy}
                    onClick={() => void moreRequests()}
                  >
                    Ещё заявки
                  </button>
                )}
              </>
            )}
          </section>
        </div>
        {error && (
          <div role="alert">
            {error}{' '}
            <button
              className="btn btn-secondary"
              onClick={() => retry((n) => n + 1)}
            >
              Повторить
            </button>
          </div>
        )}
      </div>
    </AdminLayout>
  );
}
