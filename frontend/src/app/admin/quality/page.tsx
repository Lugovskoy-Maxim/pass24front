'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAutoRefresh } from '@/hooks/useAutoRefresh';
import './quality.css';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Search,
  SlidersHorizontal,
  RotateCcw,
  Link2,
  Star,
} from 'lucide-react';
import { AdminModal } from '@/components/AdminModal';
import { addDays, getMoscowDate } from '@/lib/local-date';
import { AdminLayout } from '@/components/AdminLayout';
import { downloadFileResponse, getToken, request } from '@/lib/api';
import { getRatingLink, QualityEmailForm } from './quality-email-form';

interface Answer {
  score: number;
  comment: string;
  receivedAt: string;
}

interface RatingRequest {
  token: string;
  createdAt: string;
  answer?: Answer;
  deliveryStatus?: 'sending' | 'sent' | 'failed';
  deliveryChannel?: 'email' | 'sms';
  emailFailed?: boolean;
  recipientSource?: 'bitrix' | 'bitrix_company' | 'pass';
}

interface Ticket {
  _id: string;
  title: string;
  createdAt: string;
  closedAt?: string | null;
  source: string;
  stageId: string;
  stageName?: string;
  creatorId?: string;
  chatAvailable?: boolean;
  creatorName?: string;
  tenantName?: string;
  tenantMatch?: string;
  deliverySkipped?: string;
  officeId?: string;
  officeCategory?: { name: string; color: string } | null;
  ratingAvailable: boolean;
  crmUrl?: string | null;
  important?: boolean;
  excluded?: boolean;
  requests?: RatingRequest[];
}

const matchNotes: Record<string, string> = {
  owner: 'Автор заявки PASS',
  linked: 'Связь с компанией Битрикс24',
  office: 'Совпадение по офису',
  company: 'Совпадение по названию компании',
  ambiguous: 'Несколько совпадений',
  conflict: 'Офис и компания не совпадают',
  unavailable: 'Нет доступного арендатора',
};
const deliveryNotes: Record<string, string> = {
  match: 'Проверьте арендатора и офис',
  url: 'Не задан адрес сайта',
  contact: 'Нет почты и телефона',
  channel: 'Канал отправки не настроен',
  sms: 'Нет доступной подписи СМС',
};
function recipientLabel(request: RatingRequest) {
  if (request.recipientSource === 'pass') return 'Арендатор PASS';
  if (request.recipientSource === 'bitrix_company') return 'Компания Битрикс24';
  return 'Контакт Битрикс24';
}
function deliveryLabel(request: RatingRequest) {
  if (!request.deliveryChannel) return '';
  const channel = request.deliveryChannel === 'sms' ? 'СМС' : 'Письмо';
  if (request.deliveryStatus === 'failed')
    return channel + ' · ошибка отправки';
  if (request.deliveryStatus === 'sending') return channel + ' · отправка';
  return request.emailFailed
    ? 'СМС отправлено после ошибки почты'
    : channel + ' · отправлено';
}

interface QualityData {
  previous?: { average: number | null; answered: number };
  performers?: { name: string; average: number; count: number }[];
  smsAvailable?: boolean;
  emailAvailable?: boolean;
  pagination: { page: number; pageSize: number; pages: number; total: number };
  lastSyncedAt: string | null;
  tickets: Ticket[];
  report: {
    created: number;
    requested: number;
    answered: number;
    excluded: number;
    average: number | null;
    distribution: number[];
  } | null;
}

const formatter = new Intl.DateTimeFormat('ru-RU', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'Europe/Moscow',
});
const dateFormatter = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: '2-digit',
  timeZone: 'Europe/Moscow',
});

function mondayOf(date: string) {
  const day = new Date(date + 'T00:00:00Z');
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

export default function QualityPage() {
  const [week, setWeek] = useState(() =>
    mondayOf(new Date(Date.now() + 10800000).toISOString().slice(0, 10)),
  );
  const [exportOpen, setExportOpen] = useState(false);
  const [extra, setExtra] = useState(false);
  const [queryInput, setQueryInput] = useState('');
  const [officeInput, setOfficeInput] = useState('');
  const [officeId, setOfficeId] = useState('');
  const [search, setSearch] = useState('');
  const [importantOnly, setImportantOnly] = useState(false);
  const [rating, setRating] = useState('all');
  const [hideOpen, setHideOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [data, setData] = useState<QualityData>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState('');
  const [officeOptions, setOfficeOptions] = useState<string[]>();
  const [editingOffice, setEditingOffice] = useState<string>();
  const [exporting, setExporting] = useState(false);
  const loadSequence = useRef(0);
  const [loadError, setLoadError] = useState(false);
  const [exportError, setExportError] = useState('');
  const additionalCount = [officeInput.trim(), importantOnly, hideOpen].filter(
    Boolean,
  ).length;
  const filtered = !!additionalCount || !!queryInput || rating !== 'all';
  function reset() {
    setOfficeInput('');
    setQueryInput('');
    setSearch('');
    setOfficeId('');
    setRating('all');
    setImportantOnly(false);
    setHideOpen(false);
    setPage(1);
  }
  useEffect(() => {
    if (officeInput.trim() === officeId && queryInput.trim() === search) return;
    const timer = setTimeout(() => {
      setOfficeId(officeInput.trim());
      setSearch(queryInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [officeInput, queryInput, officeId, search]);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const sequence = ++loadSequence.current;
      const query = new URLSearchParams({
        week,
        officeId,
        q: search,
        importantOnly: String(importantOnly),
        hideOpen: String(hideOpen),
        rating,
        page: String(page),
        pageSize: String(pageSize),
      });
      const result = await request<QualityData>('/admin/quality?' + query, {
        signal,
      });
      if (!signal?.aborted && sequence === loadSequence.current) {
        setLoadError(false);
        setData(result);
      }
    },
    [week, officeId, search, importantOnly, hideOpen, rating, page, pageSize],
  );

  useAutoRefresh(() => load().catch(() => undefined), { enabled: !busy });

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).catch(() => {
      if (!controller.signal.aborted) setLoadError(true);
    });
    return () => controller.abort();
  }, [load]);

  async function change(action: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
      await load();
    } catch {
      setError(
        'Не удалось выполнить действие. Обновите страницу и попробуйте ещё раз.',
      );
    } finally {
      setBusy(false);
    }
  }

  function patch(
    id: string,
    fields: Partial<Pick<Ticket, 'officeId' | 'important' | 'excluded'>>,
  ) {
    return change(() =>
      request('/admin/quality/' + id, {
        method: 'PATCH',
        body: JSON.stringify(fields),
      }),
    );
  }

  function copyLink(id: string, repeat: boolean, chat = false) {
    return change(async () => {
      const url = await getRatingLink(id, repeat, chat);
      setLink(url);
      if (chat) {
        setNotice('Запрос оценки появился в чате.');
        return;
      }
      try {
        await navigator.clipboard.writeText(url);
        setNotice('Ссылка скопирована.');
      } catch {
        setNotice('Скопируйте ссылку из поля ниже.');
      }
    });
  }

  const report = data?.report;
  async function editOffice(id: string) {
    setEditingOffice(id);
    if (officeOptions) return;
    try {
      setOfficeOptions(await request<string[]>('/admin/quality/offices'));
    } catch {
      setEditingOffice(undefined);
      setError('Не удалось загрузить справочник офисов.');
    }
  }

  async function exportPeriod(form: HTMLFormElement) {
    setExporting(true);
    setExportError('');
    try {
      const fields = new FormData(form);
      const query = new URLSearchParams({
        from: String(fields.get('from')),
        to: String(fields.get('to')),
        officeId,
        q: search,
        importantOnly: String(importantOnly),
        hideOpen: String(hideOpen),
        rating,
      });
      const base =
        process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:4000/api';
      const response = await fetch(base + '/admin/quality/export?' + query, {
        headers: { Authorization: 'Bearer ' + getToken() },
        cache: 'no-store',
      });
      await downloadFileResponse(response, 'quality.csv');
      setExportOpen(false);
    } catch {
      setExportError('Не удалось выгрузить заявки. Проверьте период.');
    } finally {
      setExporting(false);
    }
  }
  const largestRatingGroup = Math.max(1, ...(report?.distribution ?? []));
  return (
    <AdminLayout
      title="Отзывы и оценки"
      actions={
        <button
          className="btn btn-secondary text-sm"
          disabled={
            busy ||
            officeInput.trim() !== officeId ||
            queryInput.trim() !== search
          }
          onClick={() => {
            setExportError('');
            setExportOpen(true);
          }}
        >
          <Download size={16} />
          Выгрузить CSV
        </button>
      }
    >
      <AdminModal
        open={exportOpen}
        title="Выгрузка заявок"
        onClose={() => {
          if (!exporting) setExportOpen(false);
        }}
      >
        <p className="text-sm mb-3">
          В файл попадут заявки за выбранный период с текущими фильтрами.
        </p>
        <form
          className="quality-export"
          onSubmit={(event) => {
            event.preventDefault();
            void exportPeriod(event.currentTarget);
          }}
        >
          <label>
            Созданы с{' '}
            <input type="date" name="from" defaultValue={week} required />
          </label>
          <label>
            По{' '}
            <input
              type="date"
              name="to"
              defaultValue={
                addDays(week, 6) < getMoscowDate()
                  ? addDays(week, 6)
                  : week > getMoscowDate()
                    ? addDays(week, 6)
                    : getMoscowDate()
              }
              required
            />
          </label>
          {exportError && <p role="alert">{exportError}</p>}
          <button className="btn btn-primary" disabled={exporting}>
            {exporting ? 'Подготовка…' : 'Скачать CSV для Excel'}
          </button>
        </form>
      </AdminModal>
      <div className="quality-workspace">
        {loadError && (
          <p role="alert">
            Не удалось обновить заявки.{' '}
            <button onClick={() => void load().catch(() => setLoadError(true))}>
              Повторить
            </button>
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        {!data && !error && !loadError && <p role="status">Загрузка…</p>}
        {notice && <p role="status">{notice}</p>}
        {link && (
          <input
            className="my-2 w-full"
            aria-label="Ссылка на оценку"
            readOnly
            value={link}
            onFocus={(event) => event.currentTarget.select()}
          />
        )}

        {report && data && (
          <section className="quality-week" aria-labelledby="quality-weekly">
            <div className="week-heading">
              <h2 id="quality-weekly">Итоги недели</h2>
              <div className="week-switch">
                <button
                  aria-label="Предыдущая неделя"
                  disabled={busy}
                  onClick={() => setWeek(addDays(week, -7))}
                >
                  <ChevronLeft size={16} />
                </button>
                <input
                  aria-label="Неделя с понедельника"
                  type="date"
                  disabled={busy}
                  value={week}
                  onChange={(e) => {
                    if (e.target.value) setWeek(mondayOf(e.target.value));
                  }}
                />
                <button
                  disabled={busy}
                  aria-label="Следующая неделя"
                  onClick={() => setWeek(addDays(week, 7))}
                >
                  <ChevronRight size={16} />
                </button>
              </div>
              {week !== mondayOf(getMoscowDate()) && (
                <button
                  disabled={busy}
                  onClick={() => setWeek(mondayOf(getMoscowDate()))}
                >
                  Текущая
                </button>
              )}
            </div>
            <dl>
              {Object.entries({
                Заявки: report.created,
                Запросы: report.requested,
                Ответы: report.answered,
                'Средний балл':
                  report.average?.toLocaleString('ru-RU', {
                    maximumFractionDigits: 2,
                  }) ?? '—',
                Исключено: report.excluded,
              }).map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            <details className="week-more">
              <summary>Распределение оценок и сравнение</summary>
              <p>
                Заявки и оценки учитываются по дате создания заявки. Офис и
                отметка «Только важные» влияют и на сводку, и на список.
              </p>
              {data.previous && (
                <p className="my-3 text-sm">
                  Предыдущая неделя · ответов {data.previous.answered} · средняя
                  оценка {data.previous.average?.toFixed(2) ?? '—'}
                </p>
              )}
              {!!data.performers?.length && (
                <details>
                  <summary className="cursor-pointer">
                    Рейтинг ответственных по оценённым заявкам
                  </summary>
                  {data.performers.map((p) => (
                    <p key={p.name}>
                      {p.name} · {p.average.toFixed(2)} из 5 · оценок {p.count}
                    </p>
                  ))}
                </details>
              )}
              <ul
                aria-label="Распределение оценок"
                className="quality-distribution"
              >
                {report.distribution.map((count, index) => (
                  <li key={index}>
                    <span aria-label={`Оценка ${index + 1}`}>{index + 1}</span>
                    <meter
                      min={0}
                      max={largestRatingGroup}
                      value={count}
                      aria-label={`Количество оценок ${index + 1}`}
                    />
                    <strong>{count}</strong>
                  </li>
                ))}
              </ul>
            </details>
          </section>
        )}

        <fieldset disabled={busy} className="quality-filters">
          <legend className="sr-only">Фильтры заявок</legend>
          <label className="quality-query">
            <Search size={16} />
            <input
              aria-label="Поиск заявок"
              type="search"
              maxLength={100}
              placeholder="Офис, компания, номер или тема"
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
            />
          </label>
          <select
            aria-label="Оценки в таблице"
            value={rating}
            onChange={(e) => {
              setRating(e.target.value);
              setPage(1);
            }}
          >
            <option value="all">Все заявки</option>
            <option value="pending">Без оценки</option>
            <option value="answered">С оценкой</option>
            <option value="low">Оценки 1–3</option>
            <option value="pass">Пропуска из приложения</option>
            <option value="service">Обращения из приложения</option>
          </select>

          <button
            aria-expanded={extra}
            aria-controls="quality-more"
            onClick={() => setExtra(!extra)}
          >
            <SlidersHorizontal size={15} />
            Фильтры{additionalCount ? ' · ' + additionalCount : ''}
          </button>
          {filtered && (
            <button
              title="Сбросить фильтры"
              aria-label="Сбросить фильтры"
              onClick={reset}
            >
              <RotateCcw size={16} />
            </button>
          )}
          <div
            id="quality-more"
            className="quality-filter-options"
            hidden={!extra}
          >
            <label>
              Офис{' '}
              <input
                placeholder="Номер офиса"
                name="office"
                value={officeInput}
                onChange={(e) => setOfficeInput(e.target.value)}
              />
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={importantOnly}
                onChange={(event) => {
                  setPage(1);
                  setImportantOnly(event.target.checked);
                }}
              />
              Только важные
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={hideOpen}
                onChange={(event) => {
                  setPage(1);
                  setHideOpen(event.target.checked);
                }}
              />
              Только закрытые
            </label>
          </div>
        </fieldset>
        {data?.tickets.length === 0 && (
          <p className="quality-sync">Заявок по выбранным фильтрам нет.</p>
        )}
        {!!data?.tickets.length && (
          <div className="quality-table">
            <div className="quality-table-heading">
              <h2>Заявки за неделю</h2>
              <span>
                {data.pagination.total.toLocaleString('ru-RU')} найдено
              </span>
            </div>
            <div className="quality-table-scroll">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr>
                    {[
                      'Заявка',
                      'Статус',
                      'Автор и офис',
                      'Оценка',
                      'Действия',
                    ].map((label) => (
                      <th key={label} scope="col">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.tickets.map((ticket) => {
                    const latest = ticket.requests?.at(-1);
                    const delivery = ticket.requests
                      ?.slice()
                      .reverse()
                      .find((r) => r.deliveryChannel);
                    const answers = (ticket.requests ?? [])
                      .flatMap(({ answer }) => (answer ? [answer] : []))
                      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
                    const answer = answers[0];
                    return (
                      <tr key={ticket._id} className="border-t align-top">
                        <th scope="row">
                          {ticket.crmUrl ? (
                            <a
                              className="quality-crm-link"
                              href={ticket.crmUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label={`Открыть заявку №${ticket._id} в Битрикс24`}
                            >
                              №{ticket._id}
                            </a>
                          ) : ticket._id.startsWith('pass:') &&
                            ticket.title ? null : (
                            `№${ticket._id.replace(/^(pass|service):/, '')}`
                          )}{' '}
                          {ticket.title}
                          {(ticket.important || ticket.excluded) && (
                            <div className="quality-flags">
                              {ticket.important && <span>Важная</span>}
                              {ticket.excluded && <span>Вне отчёта</span>}
                            </div>
                          )}
                          <small>
                            {ticket.source} ·{' '}
                            {dateFormatter.format(new Date(ticket.createdAt))}
                          </small>
                        </th>
                        <td>
                          {ticket.stageName || ticket.stageId}
                          {ticket.closedAt && (
                            <small>
                              Закрыта{' '}
                              {dateFormatter.format(new Date(ticket.closedAt))}
                            </small>
                          )}
                        </td>
                        <td>
                          <div>
                            {ticket.creatorName || ticket.creatorId || '—'}
                            {ticket.tenantName ? (
                              <small
                                title={matchNotes[ticket.tenantMatch || '']}
                              >
                                PASS · {ticket.tenantName}
                              </small>
                            ) : ticket.tenantMatch &&
                              matchNotes[ticket.tenantMatch] ? (
                              <small className="text-[var(--alert-text)]">
                                {matchNotes[ticket.tenantMatch]}
                              </small>
                            ) : null}
                          </div>
                          <button
                            type="button"
                            className="quality-office-trigger"
                            disabled={busy}
                            aria-expanded={editingOffice === ticket._id}
                            onClick={() =>
                              editingOffice === ticket._id
                                ? setEditingOffice(undefined)
                                : void editOffice(ticket._id)
                            }
                          >
                            {ticket.officeId || 'Выбрать офис'}{' '}
                            <span aria-hidden="true">▾</span>
                          </button>
                          {editingOffice === ticket._id && (
                            <div className="quality-office-editor">
                              <select
                                aria-label="Выбрать офис"
                                value=""
                                disabled={busy || !officeOptions}
                                onChange={(event) => {
                                  const selection = event.target.value;
                                  setEditingOffice(undefined);
                                  void patch(ticket._id, {
                                    officeId: selection,
                                  });
                                }}
                              >
                                <option value="" disabled>
                                  {officeOptions
                                    ? 'Выберите офис'
                                    : 'Загрузка…'}
                                </option>
                                {officeOptions?.map((label) => (
                                  <option key={label}>{label}</option>
                                ))}
                              </select>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setEditingOffice(undefined);
                                  void patch(ticket._id, { officeId: '' });
                                }}
                              >
                                Определять автоматически
                              </button>
                            </div>
                          )}
                          {ticket.officeCategory && (
                            <span
                              className="quality-office-category"
                              title={ticket.officeCategory.name}
                            >
                              <i
                                aria-hidden="true"
                                style={{
                                  backgroundColor: ticket.officeCategory.color,
                                }}
                              />
                              {ticket.officeCategory.name}
                            </span>
                          )}
                        </td>
                        <td>
                          {answer ? (
                            <>
                              <strong
                                className="quality-score"
                                data-low={answer.score <= 3}
                              >
                                <Star size={14} fill="currentColor" />
                                {answer.score} из 5
                              </strong>
                              <small>
                                {formatter.format(new Date(answer.receivedAt))}
                              </small>
                              {answer.comment}
                            </>
                          ) : (
                            <span className="text-[var(--muted)]">
                              {latest?.deliveryStatus === 'failed'
                                ? 'Не отправлено'
                                : latest
                                  ? 'Ждём ответ'
                                  : 'Без оценки'}
                            </span>
                          )}
                          {latest && (
                            <small>
                              Запрос{' '}
                              {dateFormatter.format(new Date(latest.createdAt))}
                            </small>
                          )}
                          {delivery && (
                            <small>
                              {deliveryLabel(delivery)} ·{' '}
                              {recipientLabel(delivery)}
                            </small>
                          )}
                          {!answer && !delivery && ticket.deliverySkipped && (
                            <small>
                              Без отправки ·{' '}
                              {deliveryNotes[ticket.deliverySkipped]}
                            </small>
                          )}
                          {answers.length > 1 && (
                            <details>
                              <summary>История оценок</summary>
                              <ol>
                                {answers.map((item, index) => (
                                  <li key={index}>
                                    {formatter.format(
                                      new Date(item.receivedAt),
                                    )}{' '}
                                    · {item.score} из 5 {item.comment}
                                  </li>
                                ))}
                              </ol>
                            </details>
                          )}
                        </td>
                        <td className="quality-actions">
                          {ticket.ratingAvailable && !latest?.answer && (
                            <button
                              type="button"
                              className="btn-secondary"
                              disabled={busy}
                              title="Скопировать ссылку на оценку"
                              aria-label={`Скопировать ссылку на оценку заявки №${ticket._id}`}
                              onClick={() => void copyLink(ticket._id, false)}
                            >
                              <Link2 size={16} />
                            </button>
                          )}
                          <button
                            type="button"
                            aria-haspopup="dialog"
                            onClick={() => {
                              setNotice('');
                              setError('');
                              setLink('');
                              (
                                document.getElementById(
                                  'quality-actions-' + ticket._id,
                                ) as HTMLDialogElement
                              )?.showModal();
                            }}
                            aria-label={`Действия по заявке №${ticket._id}`}
                          >
                            Действия
                          </button>
                          <dialog
                            className="review-dialog"
                            id={`quality-actions-${ticket._id}`}
                            aria-labelledby={'review-title-' + ticket._id}
                          >
                            <header>
                              <div>
                                <h2 id={'review-title-' + ticket._id}>
                                  Заявка №
                                  {ticket._id.replace(/^(pass|service):/, '')}
                                </h2>
                                <p>{ticket.title}</p>
                              </div>
                              <button
                                type="button"
                                aria-label="Закрыть действия"
                                onClick={(e) =>
                                  e.currentTarget.closest('dialog')?.close()
                                }
                              >
                                ×
                              </button>
                            </header>
                            <div className="review-content">
                              <p className="review-context">
                                {[
                                  ticket.stageName || ticket.stageId,
                                  ticket.officeId && 'Офис ' + ticket.officeId,
                                  ticket.creatorName,
                                  ticket.tenantName &&
                                    'PASS · ' + ticket.tenantName,
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </p>
                              {ticket.ratingAvailable && (
                                <div
                                  className="rounded-lg bg-[var(--surface-muted)] px-3 py-2 text-sm"
                                  role="status"
                                >
                                  <strong>Автоотправка оценки</strong>
                                  <p>
                                    {delivery
                                      ? deliveryLabel(delivery) +
                                        ' · ' +
                                        recipientLabel(delivery)
                                      : answer
                                        ? 'Оценка получена'
                                        : ticket.excluded
                                          ? 'Заявка исключена из отчёта'
                                          : ticket.deliverySkipped
                                            ? deliveryNotes[
                                                ticket.deliverySkipped
                                              ]
                                            : 'Для новых обращений ссылка отправляется при закрытии.'}
                                  </p>
                                </div>
                              )}
                              <div className="review-flags">
                                <label className="block">
                                  <input
                                    type="checkbox"
                                    checked={!!ticket.important}
                                    disabled={busy}
                                    onChange={(event) =>
                                      void patch(ticket._id, {
                                        important: event.target.checked,
                                      })
                                    }
                                  />{' '}
                                  Важная
                                </label>
                                <label className="block">
                                  <input
                                    type="checkbox"
                                    checked={!!ticket.excluded}
                                    disabled={busy}
                                    onChange={(event) =>
                                      void patch(ticket._id, {
                                        excluded: event.target.checked,
                                      })
                                    }
                                  />{' '}
                                  Исключить из отчёта
                                </label>
                              </div>
                              {ticket.ratingAvailable &&
                                data.emailAvailable && (
                                  <QualityEmailForm
                                    id={ticket._id}
                                    busy={busy}
                                    recipientAvailable={Boolean(
                                      ticket.crmUrl ||
                                      (ticket.tenantName &&
                                        /^\d+$/.test(ticket._id)),
                                    )}
                                    ratingLinkAvailable={!latest?.answer}
                                    onLinkCreated={() =>
                                      void load().catch(() => undefined)
                                    }
                                  />
                                )}
                              {ticket.ratingAvailable && data.smsAvailable && (
                                <details className="quality-row-settings">
                                  <summary>Отправить СМС</summary>
                                  <form
                                    className="quality-office-editor"
                                    onSubmit={(event) => {
                                      event.preventDefault();
                                      const form = event.currentTarget;
                                      const fields = new FormData(form);
                                      void change(async () => {
                                        await request(
                                          '/admin/quality/' +
                                            ticket._id +
                                            '/sms',
                                          {
                                            method: 'POST',
                                            body: JSON.stringify({
                                              phone: fields.get('phone'),
                                              text: fields.get('text'),
                                            }),
                                          },
                                        );
                                        form.reset();
                                        setNotice('СМС принято оператором.');
                                      });
                                    }}
                                  >
                                    <label>
                                      Телефон
                                      <input
                                        type="tel"
                                        name="phone"
                                        placeholder="+7"
                                        maxLength={30}
                                        required
                                        disabled={busy}
                                      />
                                    </label>
                                    <label>
                                      Сообщение
                                      <textarea
                                        name="text"
                                        maxLength={160}
                                        rows={3}
                                        required
                                        disabled={busy}
                                      />
                                    </label>
                                    <button type="submit" disabled={busy}>
                                      Отправить СМС
                                    </button>
                                  </form>
                                </details>
                              )}
                              <div className="review-requests">
                                {ticket.ratingAvailable && (
                                  <>
                                    {latest && (
                                      <button
                                        className="btn-secondary mt-2"
                                        disabled={busy}
                                        onClick={() =>
                                          void copyLink(ticket._id, true)
                                        }
                                      >
                                        Запросить повторную оценку
                                      </button>
                                    )}
                                    {ticket.chatAvailable && (
                                      <>
                                        <button
                                          className="btn-secondary mt-2"
                                          disabled={busy}
                                          onClick={() =>
                                            void copyLink(
                                              ticket._id,
                                              false,
                                              true,
                                            )
                                          }
                                        >
                                          Запросить оценку в чате
                                        </button>
                                        {latest && (
                                          <button
                                            className="btn-secondary mt-2"
                                            disabled={busy}
                                            onClick={() =>
                                              void copyLink(
                                                ticket._id,
                                                true,
                                                true,
                                              )
                                            }
                                          >
                                            Запросить повторную оценку в чате
                                          </button>
                                        )}
                                      </>
                                    )}
                                  </>
                                )}
                              </div>
                              {notice && <p role="status">{notice}</p>}
                              {error && <p role="alert">{error}</p>}
                              {link && (
                                <input
                                  readOnly
                                  aria-label="Ссылка на оценку"
                                  value={link}
                                  onFocus={(e) => e.currentTarget.select()}
                                />
                              )}
                            </div>
                          </dialog>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <nav className="quality-pager" aria-label="Страницы заявок">
              <label>
                На странице
                <select
                  value={pageSize}
                  onChange={(event) => {
                    setPage(1);
                    setPageSize(Number(event.target.value));
                  }}
                >
                  {[25, 50, 100].map((size) => (
                    <option key={size}>{size}</option>
                  ))}
                </select>
              </label>
              <span aria-live="polite">
                Страница {data.pagination.page} из {data.pagination.pages}
              </span>
              <div>
                <button
                  type="button"
                  disabled={busy || data.pagination.page <= 1}
                  onClick={() => setPage(data.pagination.page - 1)}
                >
                  Назад
                </button>
                <button
                  type="button"
                  disabled={
                    busy || data.pagination.page >= data.pagination.pages
                  }
                  onClick={() => setPage(data.pagination.page + 1)}
                >
                  Далее
                </button>
              </div>
            </nav>
          </div>
        )}
        {data && (
          <p className="quality-sync" role="status">
            {data.lastSyncedAt
              ? `Последний успешный импорт: ${formatter.format(new Date(data.lastSyncedAt))}`
              : 'Данные из Битрикс24 ещё не загружены. Оценки из приложения учитываются независимо от импорта.'}
          </p>
        )}
      </div>
    </AdminLayout>
  );
}
