'use client';
import { useCallback, useEffect, useState } from 'react';
import { AdminLayout } from '@/components/AdminLayout';
import { NoticeCard, types, type Notice } from '@/components/ResidentUpdates';
import { request, getErrorMessage } from '@/lib/api';
import { useToast } from '@/components/Toast';
import { useAutoRefresh } from '@/hooks/useAutoRefresh';
import { useAuth } from '@/lib/auth';

function moscow(offset = 0) {
  return new Date(Date.now() + 3600000 * (3 + offset))
    .toISOString()
    .slice(0, 16);
}
export default function Announcements() {
  const { user } = useAuth();
  const { toast } = useToast();
  const [centers, setCenters] = useState<{ id: string; name: string }[]>([]),
    [list, setList] = useState<Notice[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [archive, setArchive] = useState(false);
  const enabled = user?.permissions?.includes('admin.settings');
  const load = useCallback(async () => {
    if (!enabled) return;
    try {
      const data = await request<{
        items: Notice[];
        centers: { id: string; name: string }[];
      }>('/portal/announcements/manage');
      setList(data.items);
      setCenters(data.centers);
      setError('');
    } catch (e) {
      setError(getErrorMessage(e));
    }
  }, [enabled]);
  useEffect(() => {
    void load();
  }, [load]);
  useAutoRefresh(load, { intervalMs: 60000 });
  async function send(path: string, form?: HTMLFormElement) {
    const body = form ? Object.fromEntries(new FormData(form)) : undefined;
    if (body) {
      body.startsAt += ':00+03:00';
      body.endsAt += ':00+03:00';
    }
    setBusy(true);
    try {
      await request('/portal/announcements' + path, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      toast(form ? 'Объявление сохранено' : 'Объявление снято', 'success');
      form?.reset();
      await load();
    } catch (e) {
      toast(getErrorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  }
  const now = Date.now();
  return (
    <AdminLayout
      title="Объявления БЦ"
      description="Объявления видны на главной странице пользователям выбранного бизнес-центра. Время московское."
    >
      {!enabled ? (
        <p>Для управления нужны права на настройки.</p>
      ) : (
        <>
          {error && (
            <button className="btn btn-secondary mb-4" onClick={load}>
              {error} · Повторить
            </button>
          )}
          <div className="grid gap-5 xl:grid-cols-2 items-start">
            <form
              className="card p-5 space-y-4 min-w-0"
              onSubmit={(e) => {
                e.preventDefault();
                void send('', e.currentTarget);
              }}
            >
              <h2 className="font-semibold">Новое объявление</h2>
              <label className="block text-sm">
                Бизнес-центр
                <select required className="input mt-1" name="propertyId">
                  <option value="">Выберите БЦ</option>
                  {centers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-sm">
                Тип
                <select className="input mt-1" name="kind">
                  {Object.entries(types).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-sm">
                Заголовок
                <input
                  className="input mt-1"
                  required
                  name="title"
                  maxLength={120}
                />
              </label>
              <label className="block text-sm">
                Текст
                <textarea
                  className="input mt-1"
                  required
                  name="text"
                  rows={5}
                  maxLength={3000}
                />
              </label>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
                {['startsAt', 'endsAt'].map((name, i) => (
                  <label className="text-sm min-w-0" key={name}>
                    {i ? 'Показывать до' : 'Начало показа'}
                    <input
                      className="input mt-1 min-w-0"
                      type="datetime-local"
                      name={name}
                      defaultValue={moscow(i * 24)}
                      required
                    />
                  </label>
                ))}
              </div>
              <button className="btn btn-primary" disabled={busy}>
                Опубликовать по расписанию
              </button>
            </form>
            <section className="space-y-3 min-w-0">
              <div className="flex flex-wrap gap-2">
                {['Текущие и плановые', 'Архив'].map((label, i) => (
                  <button
                    key={i}
                    className={
                      'btn ' +
                      (archive === !!i ? 'btn-primary' : 'btn-secondary')
                    }
                    onClick={() => setArchive(!!i)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="space-y-4">
                {list
                  .filter(
                    (r) =>
                      Boolean(r.withdrawnAt || Date.parse(r.endsAt) <= now) ===
                      archive,
                  )
                  .map((item) => (
                    <div key={item._id}>
                      <NoticeCard item={item} />
                      <div className="flex flex-wrap gap-2 mt-2 justify-between items-center text-sm">
                        <span>
                          {item.withdrawnAt
                            ? 'Снято'
                            : archive
                              ? 'Показ завершён'
                              : Date.parse(item.startsAt) > now
                                ? 'Запланировано'
                                : 'Опубликовано'}
                        </span>
                        {!archive && (
                          <button
                            disabled={busy}
                            className="btn btn-secondary btn-sm"
                            onClick={() => {
                              if (confirm('Снять объявление с показа?'))
                                void send('/' + item._id + '/withdraw');
                            }}
                          >
                            Снять с показа
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
              </div>
              {!list.some(
                (r) =>
                  Boolean(r.withdrawnAt || Date.parse(r.endsAt) <= now) ===
                  archive,
              ) && <p className="card p-5 text-sm">Нет объявлений</p>}
            </section>
          </div>
        </>
      )}
    </AdminLayout>
  );
}
