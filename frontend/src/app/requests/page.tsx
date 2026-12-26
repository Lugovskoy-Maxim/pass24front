'use client';
import { ReviewLink } from '@/components/ResidentUpdates';
import {
  FormEvent,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { ProtectedLayout } from '@/components/ProtectedLayout';
import {
  ArrowLeft,
  LockKeyhole,
  MessageSquare,
  Plus,
  Send,
} from 'lucide-react';
import {
  RequestChatPlaceholder,
  RequestDetailHeader,
  RequestListItem,
  RequestMessages,
  RequestServiceOrder,
} from '@/components/ServiceRequestChat';
import { useAuth } from '@/lib/auth';
import { getErrorMessage, request } from '@/lib/api';
import {
  Attachment,
  command,
  Ticket,
  TicketOffice,
  operations,
} from '@/lib/operations';
import { OfficeCategory, OfficeService } from '@/lib/office-services';
import {
  SERVICE_REQUEST_TOPICS,
  ServiceRequestTopic,
} from '@/lib/service-request-topics';
import { ServiceRequestPriceList } from '@/components/ServiceRequestPriceList';
import { useAutoRefresh } from '@/hooks/useAutoRefresh';
import { useConfig } from '@/hooks/useConfig';
import {
  canCreateTenantServiceRequests,
  canUseTenantServiceRequests,
} from '@/lib/permissions';
type TenantTicket = {
  id: string;
  title: string;
  status: string;
  office_label?: string;
  created_at?: string;
  office?: TicketOffice | null;
  offices?: TicketOffice[];
  office_category?: OfficeCategory;
  service_order?: OfficeService & {
    quantity: number;
    totalAmountMinor: number | null;
  };
  raw?: Partial<Ticket>;
};
type Detail = {
  ticket: TenantTicket;
  ratingRequests?: {
    token: string;
    createdAt: string;
    answer?: { score: number; comment: string };
  }[];
  messages: {
    id: number;
    author_label: string;
    author_type: string;
    body: string;
    created_at: string;
    attachments?: Attachment[];
  }[];
};
const statuses: Record<string, string> = {
  new: 'Новая',
  in_progress: 'В работе',
  completed: 'Завершена',
  cancelled: 'Отменена',
};
function ticketOffice(ticket: TenantTicket) {
  return {
    office: ticket.office || ticket.raw?.office,
    offices: ticket.offices || ticket.raw?.offices,
    officeLabel: ticket.office_label,
    category: ticket.office_category,
  };
}
export default function RequestsPage() {
  return (
    <Suspense
      fallback={
        <ProtectedLayout>
          <p role="status">Загрузка…</p>
        </ProtectedLayout>
      }
    >
      <Requests />
    </Suspense>
  );
}

function Requests() {
  const { user } = useAuth();
  const searchParams = useSearchParams();
  const config = useConfig();
  const enabled = canUseTenantServiceRequests(user, config);
  const canCreate = canCreateTenantServiceRequests(user, config);
  const [tickets, setTickets] = useState<TenantTicket[]>([]);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [officeId, setOfficeId] = useState('');
  const selectedOfficeId =
    user?.offices?.find((office) => office.id === officeId)?.id ??
    user?.offices?.[0]?.id;
  const [topic, setTopic] = useState<ServiceRequestTopic>('service');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [reply, setReply] = useState('');
  const [creator, setCreator] = useState(() => searchParams.get('new') === '1');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [mobileDetail, setMobileDetail] = useState(false);
  const detailPanel = useRef<HTMLElement>(null);
  const listRequest = useRef(0);
  const detailRequest = useRef(0);
  const selection = useRef('');
  const selectionVersion = useRef(0);
  const load = useCallback(async () => {
    if (!user || !enabled) return;
    const sequence = ++listRequest.current;
    try {
      const nextList = await request<{ items: TenantTicket[] }>(
        '/service-requests',
      );
      if (sequence !== listRequest.current) return;
      setTickets(nextList.items);
      if (selection.current) {
        const id = selection.current;
        const detailSequence = ++detailRequest.current;
        const next = await request<Detail>('/service-requests/' + id);
        if (
          selection.current === id &&
          detailSequence === detailRequest.current
        ) {
          setDetail(next);
          setDetailLoading(false);
        }
      }
      setError('');
    } catch (e) {
      if (sequence === listRequest.current) setError(getErrorMessage(e));
    } finally {
      if (sequence === listRequest.current) setLoading(false);
    }
  }, [user, enabled]);
  useEffect(() => {
    void load();
  }, [load]);
  useAutoRefresh(load, { enabled });
  useEffect(() => {
    if (
      mobileDetail &&
      !detailLoading &&
      window.matchMedia('(max-width: 1023px)').matches
    ) {
      detailPanel.current?.focus();
      detailPanel.current?.scrollIntoView({ block: 'start' });
    }
  }, [mobileDetail, detailLoading]);
  const open = useCallback(async (id: string) => {
    selection.current = id;
    ++selectionVersion.current;
    const sequence = ++detailRequest.current;
    setDetail(null);
    setDetailLoading(true);
    setMobileDetail(true);
    setReply('');
    try {
      const next = await request<Detail>('/service-requests/' + id);
      if (selection.current === id && sequence === detailRequest.current)
        setDetail(next);
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      if (selection.current === id && sequence === detailRequest.current)
        setDetailLoading(false);
    }
  }, []);
  const initialTicket = searchParams.get('id');
  useEffect(() => {
    if (enabled && user && initialTicket && /^\d+$/.test(initialTicket))
      void open(initialTicket);
  }, [enabled, user, initialTicket, open]);
  async function create(e: FormEvent) {
    e.preventDefault();
    if (!canCreate || !selectedOfficeId || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await command<{ ticket: TenantTicket }>(
        '/service-requests',
        {
          topic,
          subject,
          body,
          officeId: selectedOfficeId,
        },
      );
      setCreator(false);
      setSubject('');
      setBody('');
      await open(result.ticket.id);
      await load();
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function send(e: FormEvent) {
    e.preventDefault();
    if (!enabled || !detail || busy || !reply.trim()) return;
    const id = detail.ticket.id;
    const version = selectionVersion.current;
    setBusy(true);
    setError('');
    try {
      await command('/service-requests/' + id + '/messages', {
        body: reply.trim(),
      });
      if (selection.current === id && selectionVersion.current === version)
        setReply('');
      await load();
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function download(attachment: Attachment) {
    try {
      await operations.download(
        '/service-requests/attachments/' + attachment.attachment_id,
        attachment.original_name,
      );
    } catch (e) {
      setError(getErrorMessage(e));
    }
  }
  if (user && !enabled)
    return (
      <ProtectedLayout>
        <div className="card p-6 space-y-3" role="status">
          <h1 className="text-xl font-semibold">
            {config ? 'Обращения временно недоступны' : 'Загрузка…'}
          </h1>
          {config && (
            <a href="/profile" className="btn btn-secondary">
              К профилю
            </a>
          )}
        </div>
      </ProtectedLayout>
    );
  return (
    <ProtectedLayout
      anyPermissions={[
        'requests.view_own',
        'requests.create',
        'passes.view_own',
      ]}
    >
      <div className="tenant-requests space-y-4">
        <Link href="/" className="btn btn-secondary min-h-11">
          <ArrowLeft size={16} aria-hidden="true" />
          На главную
        </Link>
        <div className="flex flex-wrap justify-between items-center gap-3">
          <div>
            <h1 className="page-title">
              {creator ? (
                <>
                  <span className="sm:hidden">Новое обращение</span>
                  <span className="hidden sm:inline">Мои обращения</span>
                </>
              ) : (
                'Мои обращения'
              )}
            </h1>
            <ReviewLink kind="service" />
            <p className="hidden sm:block mt-1 text-xs text-[var(--muted)]">
              Переписка с сервисной службой по вашим офисам
            </p>
          </div>
          {!creator && (
            <button
              className="btn btn-primary w-full sm:w-auto"
              disabled={!canCreate}
              onClick={() => setCreator(true)}
            >
              <Plus size={16} />
              Новое обращение
            </button>
          )}
        </div>
        {!selectedOfficeId && (
          <p role="status" className="text-sm text-[var(--muted)]">
            Нет закреплённого офиса. Обратитесь к администратору, чтобы создать
            сервисное обращение.
          </p>
        )}
        {error && (
          <p role="alert" className="card p-4 text-[var(--danger)]">
            {error}
          </p>
        )}
        {creator && canCreate && selectedOfficeId && (
          <form
            className="card space-y-3 sm:space-y-4 p-3.5 sm:p-5"
            onSubmit={create}
            aria-labelledby="new-request-heading"
          >
            <h2
              id="new-request-heading"
              className="sr-only sm:not-sr-only sm:text-lg sm:font-semibold"
            >
              Новое обращение
            </h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <fieldset className="min-w-0" disabled={busy}>
                <legend>Категория</legend>
                <div className="mt-1 grid grid-cols-3 gap-1.5">
                  {(['service', 'it', 'other'] as const).map((key) => (
                    <button
                      type="button"
                      className={
                        topic === key ? 'btn btn-primary' : 'btn btn-secondary'
                      }
                      style={{ paddingInline: 4, minWidth: 0, minHeight: 44 }}
                      key={key}
                      aria-pressed={topic === key}
                      onClick={() => setTopic(key)}
                    >
                      {SERVICE_REQUEST_TOPICS[key]}
                    </button>
                  ))}
                </div>
              </fieldset>
              <label className="min-w-0">
                Офис
                <select
                  className="input w-full mt-1"
                  disabled={busy}
                  value={selectedOfficeId}
                  onChange={(e) => setOfficeId(e.target.value)}
                >
                  {user?.offices?.map((o) => (
                    <option value={o.id} key={o.id}>
                      {[o.number, o.businessCenterName]
                        .filter(Boolean)
                        .join(' · ')}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <ServiceRequestPriceList
              key={selectedOfficeId}
              officeId={selectedOfficeId}
              topic={topic}
            />
            <label className="block">
              Тема
              <input
                className="input mt-1 min-h-11"
                required
                minLength={3}
                maxLength={160}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
              />
            </label>
            <label className="block">
              Описание
              <textarea
                className="input mt-1 min-h-28"
                required
                minLength={5}
                maxLength={4000}
                value={body}
                onChange={(e) => setBody(e.target.value)}
              />
            </label>
            <div className="grid gap-2 sm:flex sm:justify-end">
              <button
                type="submit"
                className="btn btn-primary min-h-11"
                disabled={busy}
              >
                {busy ? 'Отправляем…' : 'Отправить обращение'}
              </button>
              <button
                type="button"
                className="btn btn-secondary min-h-11 sm:-order-1"
                disabled={busy}
                onClick={() => setCreator(false)}
              >
                Отмена
              </button>
            </div>
          </form>
        )}
        <div className="request-workspace request-workspace--tenant">
          <section
            className={'request-list ' + (mobileDetail ? 'hidden lg:flex' : '')}
            aria-label="Список обращений"
          >
            <div className="request-list__header">
              <MessageSquare size={16} className="text-[var(--muted)]" />
              Обращения
              <span className="request-list__count">{tickets.length}</span>
            </div>
            <div className="request-list__items">
              {loading && (
                <p className="p-5 text-sm text-[var(--muted)]" role="status">
                  Загрузка обращений…
                </p>
              )}
              {!loading && !error && tickets.length === 0 && (
                <p className="p-5 text-sm text-[var(--muted)]">
                  Обращений пока нет.
                </p>
              )}
              {tickets.map((ticket) => (
                <RequestListItem
                  key={ticket.id}
                  id={ticket.id}
                  title={ticket.title}
                  preview={ticket.raw?.last_message_preview}
                  updatedAt={ticket.raw?.last_message_at || ticket.created_at}
                  status={ticket.status}
                  statusLabel={statuses[ticket.status] || ticket.status}
                  office={ticketOffice(ticket)}
                  attention={
                    ticket.raw?.unread_for_customer &&
                    !['completed', 'cancelled'].includes(ticket.status)
                      ? 'Новый ответ'
                      : undefined
                  }
                  selected={detail?.ticket.id === ticket.id}
                  onClick={() => void open(ticket.id)}
                />
              ))}
            </div>
          </section>
          <section
            ref={detailPanel}
            tabIndex={-1}
            className={
              'request-detail ' + (mobileDetail ? '' : 'hidden lg:flex')
            }
          >
            <button
              type="button"
              className="request-back lg:hidden"
              onClick={() => {
                selection.current = '';
                ++selectionVersion.current;
                ++detailRequest.current;
                setMobileDetail(false);
                setDetail(null);
                setDetailLoading(false);
              }}
            >
              <ArrowLeft size={15} />
              Назад к обращениям
            </button>
            {detailLoading ? (
              <RequestChatPlaceholder loading />
            ) : detail ? (
              <>
                <RequestDetailHeader
                  id={detail.ticket.id}
                  title={detail.ticket.title}
                  createdAt={detail.ticket.created_at}
                  topic={detail.ticket.raw?.topic_label}
                  status={detail.ticket.status}
                  statusLabel={
                    statuses[detail.ticket.status] || detail.ticket.status
                  }
                  office={ticketOffice(detail.ticket)}
                />
                {detail.ticket.service_order && (
                  <RequestServiceOrder order={detail.ticket.service_order} />
                )}
                <RequestMessages
                  conversationId={detail.ticket.id}
                  messages={detail.messages}
                  ratingRequests={detail.ratingRequests}
                  perspective="client"
                  onDownload={(attachment) => void download(attachment)}
                />
                {!['completed', 'cancelled'].includes(detail.ticket.status) ? (
                  <form onSubmit={send} className="request-composer">
                    <textarea
                      aria-label="Сообщение"
                      className="input"
                      rows={2}
                      placeholder="Напишите сервисной службе…"
                      required
                      maxLength={4000}
                      value={reply}
                      onChange={(e) => setReply(e.target.value)}
                      disabled={busy}
                    />
                    <div className="request-composer__actions">
                      <span className="request-composer__hint">
                        Ответ сохранится в обращении
                      </span>
                      <button
                        className="btn btn-primary"
                        disabled={busy || !reply.trim()}
                      >
                        <Send size={14} />
                        {busy ? 'Отправка…' : 'Отправить'}
                      </button>
                    </div>
                  </form>
                ) : detail.ratingRequests?.length ? null : (
                  <p className="request-closed">
                    <LockKeyhole size={15} />
                    Обращение закрыто.
                  </p>
                )}
              </>
            ) : (
              <RequestChatPlaceholder />
            )}
          </section>
        </div>
      </div>
    </ProtectedLayout>
  );
}
