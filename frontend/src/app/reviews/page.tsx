'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  ChevronDown,
  ClipboardList,
  MessageSquare,
  Star,
  Ticket,
} from 'lucide-react';
import { ProtectedLayout } from '@/components/ProtectedLayout';
import type { Pending } from '@/components/ResidentUpdates';
import { request, getErrorMessage } from '@/lib/api';
import { useToast } from '@/components/Toast';

function Reviews() {
  const [kind, setKind] = useState('pass'),
    [page, setPage] = useState(1),
    [revision, reload] = useState(0);
  const [data, setData] = useState<Pending>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [active, setActive] = useState(''),
    [score, setScore] = useState(0),
    [comment, setComment] = useState(''),
    [bulk, setBulk] = useState(false),
    [selected, setSelected] = useState<string[]>([]);
  const commentRequired = score > 0 && score < 4;
  const { toast } = useToast();
  useEffect(() => {
    if (new URLSearchParams(location.search).get('kind') === 'service')
      setKind('service');
  }, []);
  useEffect(() => {
    const ctrl = new AbortController();
    setData(undefined);
    setError('');
    request<Pending>('/portal/reviews?kind=' + kind + '&page=' + page, {
      signal: ctrl.signal,
    })
      .then((rows) => {
        if (!ctrl.signal.aborted) {
          if (!rows.items.length && page > 1) setPage(page - 1);
          else setData(rows);
        }
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(getErrorMessage(e));
      });
    return () => ctrl.abort();
  }, [kind, page, revision]);
  function select(id = '') {
    setActive(id);
    setScore(0);
    setComment('');
  }
  function resetBulk() {
    setBulk(false);
    setSelected([]);
    select();
  }
  async function submit() {
    if (
      !score ||
      (commentRequired && !comment.trim()) ||
      (bulk && !selected.length)
    )
      return;
    setBusy(true);
    try {
      if (bulk) {
        const { saved, skipped } = await request<{
          saved: string[];
          skipped: string[];
        }>('/portal/reviews/pass/batch', {
          method: 'POST',
          body: JSON.stringify({ ids: selected, score, comment }),
        });
        if (skipped.length) {
          toast(
            `Оценено пропусков: ${saved.length}. Уже оценены или недоступны: ${skipped.length}.`,
            'info',
          );
        } else {
          toast(`Оценено пропусков: ${saved.length}.`, 'success');
        }
      } else {
        await request(
          '/portal/reviews/' + kind + '/' + encodeURIComponent(active),
          {
            method: 'POST',
            body: JSON.stringify({ score, comment }),
          },
        );
        toast('Спасибо за оценку!', 'success');
      }
      resetBulk();
      reload((n) => n + 1);
    } catch (e) {
      toast(getErrorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  }
  function ratingFields() {
    return (
      <fieldset disabled={busy} className="mt-4 min-w-0 space-y-3">
        <legend className="float-left mb-2 w-full border-t border-[var(--border)] pt-4 font-medium">
          Как прошло обслуживание?
        </legend>
        <div className="clear-both flex flex-wrap">
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              className="p-2 min-h-11 min-w-11"
              key={n}
              aria-label={n + ' из 5'}
              aria-pressed={score === n}
              onClick={() => setScore(n)}
            >
              <Star
                size={26}
                fill={score >= n ? 'var(--accent)' : 'none'}
                color={score >= n ? 'var(--accent)' : 'var(--muted)'}
              />
            </button>
          ))}
        </div>
        {commentRequired && (
          <p className="text-sm font-medium">
            Что не понравилось?{' '}
            <span className="text-[var(--muted)]">(обязательно)</span>
          </p>
        )}
        <textarea
          className="input"
          rows={3}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          aria-label={commentRequired ? 'Что не понравилось?' : 'Комментарий'}
          required={commentRequired}
          placeholder={
            commentRequired
              ? 'Расскажите, что не понравилось'
              : 'Комментарий по желанию'
          }
          maxLength={500}
        />
        <button
          className="btn btn-primary min-h-11 w-full sm:w-auto"
          disabled={
            !score ||
            busy ||
            (commentRequired && !comment.trim()) ||
            (bulk && !selected.length)
          }
          onClick={submit}
        >
          {busy
            ? 'Отправка…'
            : bulk
              ? 'Оценить выбранные пропуска'
              : 'Отправить оценку'}
        </button>
      </fieldset>
    );
  }
  return (
    <div className="space-y-5">
      <Link href="/" className="btn btn-secondary min-h-11">
        <ArrowLeft size={16} aria-hidden="true" />
        На главную
      </Link>
      <header>
        <h1 className="page-title">Оценка обслуживания</h1>
        <p className="mt-1 text-sm text-[var(--muted)]">
          Оцените завершённые пропуска и сервисные обращения.
        </p>
      </header>
      <div
        className="grid grid-cols-2 gap-2 sm:inline-grid"
        role="group"
        aria-label="Тип заказа"
      >
        {['pass', 'service'].map((k) => (
          <button
            key={k}
            disabled={busy}
            aria-pressed={kind === k}
            className={'btn ' + (kind === k ? 'btn-primary' : 'btn-secondary')}
            onClick={() => {
              setKind(k);
              resetBulk();
              setPage(1);
              history.replaceState(null, '', '?kind=' + k);
            }}
          >
            {k === 'pass' ? (
              <Ticket size={16} aria-hidden="true" />
            ) : (
              <MessageSquare size={16} aria-hidden="true" />
            )}
            {k === 'pass' ? 'Пропуска' : 'Обращения'}
          </button>
        ))}
      </div>
      {kind === 'pass' && !!data?.items.length && (
        <div className="space-y-3">
          {!bulk ? (
            <button
              type="button"
              className="btn btn-secondary min-h-11 w-full sm:w-auto"
              onClick={() => {
                select();
                setBulk(true);
              }}
            >
              <ClipboardList size={16} aria-hidden="true" />
              Массовая оценка
            </button>
          ) : (
            <section
              className="card p-4 sm:p-5"
              aria-label="Массовая оценка пропусков"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="font-semibold">
                  Выбрано пропусков: {selected.length}
                </h2>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={resetBulk}
                >
                  Отмена
                </button>
              </div>
              <label className="mt-2 flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={selected.length === data.items.length}
                  onChange={(event) =>
                    setSelected(
                      event.target.checked
                        ? data.items.map((item) => item.id)
                        : [],
                    )
                  }
                />
                Выбрать все на странице
              </label>
              <p className="text-sm text-[var(--muted)]">
                Одна оценка и комментарий будут сохранены для каждого выбранного
                пропуска.
              </p>
              {ratingFields()}
            </section>
          )}
        </div>
      )}
      {error ? (
        <button
          className="btn btn-secondary"
          onClick={() => reload((v) => v + 1)}
        >
          {error} · Повторить
        </button>
      ) : !data ? (
        <p role="status" className="card p-5 text-sm text-[var(--muted)]">
          Загрузка…
        </p>
      ) : !data.items.length ? (
        <div className="card flex items-center gap-3 p-5" role="status">
          <ClipboardList size={20} aria-hidden="true" />
          <p>Нет заказов без оценки.</p>
        </div>
      ) : (
        data.items.map((item) => (
          <article key={item.id} className="card p-4 sm:p-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-[var(--border)] text-[var(--muted)]">
                  {kind === 'pass' ? (
                    <Ticket size={18} aria-hidden="true" />
                  ) : (
                    <MessageSquare size={18} aria-hidden="true" />
                  )}
                </span>
                <div className="min-w-0 break-words">
                  <h2 className="font-semibold">
                    {kind === 'service' ? '№' + item.id + ' · ' : ''}
                    {item.title}
                  </h2>
                  <p className="text-sm text-[var(--muted)]">
                    {item.detail && (
                      <span className="block">{item.detail}</span>
                    )}
                    {item.date?.slice(0, 10).split('-').reverse().join('.')}
                  </p>
                </div>
              </div>
              {bulk ? (
                <label className="flex min-h-11 shrink-0 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={selected.includes(item.id)}
                    aria-label={'Выбрать ' + item.title}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      setSelected((ids) =>
                        checked
                          ? [...ids, item.id]
                          : ids.filter((id) => id !== item.id),
                      );
                    }}
                  />
                  Выбрать
                </label>
              ) : (
                <button
                  disabled={busy}
                  className="btn btn-secondary min-h-11 shrink-0"
                  aria-expanded={active === item.id}
                  onClick={() => select(active === item.id ? '' : item.id)}
                >
                  {active === item.id ? 'Свернуть' : 'Оценить'}
                  <ChevronDown
                    size={16}
                    aria-hidden="true"
                    className={active === item.id ? 'rotate-180' : ''}
                  />
                </button>
              )}
            </div>
            {!bulk && active === item.id && ratingFields()}
          </article>
        ))
      )}
      <div className="flex gap-2">
        {page > 1 && (
          <button
            className="btn btn-secondary"
            disabled={busy}
            onClick={() => {
              resetBulk();
              setPage(page - 1);
            }}
          >
            Назад
          </button>
        )}
        {data?.more && (
          <button
            className="btn btn-secondary"
            disabled={busy}
            onClick={() => {
              resetBulk();
              setPage(page + 1);
            }}
          >
            Далее
          </button>
        )}
      </div>
    </div>
  );
}
export default function Page() {
  return (
    <ProtectedLayout>
      <Reviews />
    </ProtectedLayout>
  );
}
