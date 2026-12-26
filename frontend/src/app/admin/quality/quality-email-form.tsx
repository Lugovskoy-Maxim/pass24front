import { useState, type FormEvent } from 'react';
import { getErrorMessage, request } from '@/lib/api';

export async function getRatingLink(id: string, repeat = false, chat = false) {
  const { token } = await request<{ token: string }>(
    `/admin/quality/${id}/requests`,
    { method: 'POST', body: JSON.stringify({ repeat, chat }) },
  );
  return new URL('/q/' + token, window.location.origin).href;
}

const messageLimit = 4000;

export function QualityEmailForm({
  id,
  busy,
  recipientAvailable,
  ratingLinkAvailable,
  onLinkCreated,
}: {
  id: string;
  busy: boolean;
  recipientAvailable: boolean;
  ratingLinkAvailable: boolean;
  onLinkCreated: () => void;
}) {
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const disabled = busy || pending;

  async function run(action: () => Promise<void>, fallback: string) {
    setPending(true);
    setNotice('');
    setError('');
    try {
      await action();
    } catch (error) {
      setError(getErrorMessage(error, fallback));
    } finally {
      setPending(false);
    }
  }

  function fillEmail() {
    return run(async () => {
      const { email, source } = await request<{
        email: string | null;
        source?: string;
      }>(`/admin/quality/${id}/email-recipient`);
      if (email) {
        setEmail(email);
        setNotice(
          source === 'pass'
            ? 'Почта арендатора подставлена из PASS.'
            : 'Почта подставлена из Битрикс24.',
        );
      } else {
        setNotice(
          source === 'pass'
            ? 'У арендатора в PASS нет действующего адреса. Введите почту вручную.'
            : 'В Битрикс24 нет адреса. Введите почту вручную.',
        );
      }
    }, 'Не удалось получить почту получателя.');
  }

  function insertLink() {
    return run(async () => {
      const link = await getRatingLink(id);
      onLinkCreated();
      if (message.includes(link)) return;
      const text =
        message.trimEnd() ||
        `Здравствуйте! Заявка №${id} завершена. Пожалуйста, оцените нашу работу.`;
      const updated = `${text}\n\n${link}`;
      if (updated.length > messageLimit) {
        setError('Сократите сообщение, чтобы вставить ссылку.');
        return;
      }
      setMessage(updated);
      setNotice('Ссылка добавлена в письмо.');
    }, 'Не удалось получить ссылку на оценку.');
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const subject = new FormData(form).get('subject');
    return run(async () => {
      await request(`/admin/quality/${id}/email`, {
        method: 'POST',
        body: JSON.stringify({ email, subject, text: message }),
      });
      form.reset();
      setEmail('');
      setMessage('');
      setNotice('Письмо принято почтовым сервером.');
    }, 'Не удалось отправить письмо.');
  }

  return (
    <details
      className="quality-row-settings"
      onToggle={(event) => {
        if (
          event.currentTarget.open &&
          recipientAvailable &&
          !disabled &&
          !email
        )
          void fillEmail();
      }}
    >
      <summary>Написать письмо вручную</summary>
      <form className="quality-office-editor" onSubmit={send}>
        <label>
          Почта
          <input
            type="email"
            name="email"
            autoComplete="off"
            maxLength={254}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
            disabled={disabled}
          />
        </label>
        {pending && !email && <small role="status">Ищем адрес…</small>}
        <label>
          Тема
          <input
            name="subject"
            defaultValue={`Заявка №${id}`}
            maxLength={160}
            required
            disabled={disabled}
          />
        </label>
        <label>
          Сообщение
          <textarea
            name="text"
            maxLength={messageLimit}
            rows={4}
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            required
            disabled={disabled}
          />
        </label>
        {ratingLinkAvailable && (
          <button type="button" disabled={disabled} onClick={insertLink}>
            Вставить ссылку на оценку
          </button>
        )}
        <button type="submit" disabled={disabled}>
          Отправить письмо
        </button>
        {pending && <p role="status">Выполняется…</p>}
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}
      </form>
    </details>
  );
}
