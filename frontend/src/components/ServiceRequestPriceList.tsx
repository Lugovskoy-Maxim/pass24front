'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { List, X } from 'lucide-react';
import { getErrorMessage } from '@/lib/api';
import { decemberServicePrices } from '@/lib/december-service-prices';
import {
  OfficeService,
  officeMoney,
  officeServices,
  publishedServicePrices,
  SERVICE_UNITS,
} from '@/lib/office-services';

function DecemberPriceList() {
  const noticeId = useId();
  return (
    <div className="request-price-list__catalog">
      <h2 className="text-base font-semibold">
        Прайс-лист на услуги · декабрь 2026
      </h2>
      <p id={noticeId}>* Цены могут быть изменены.</p>
      {decemberServicePrices.map(({ title, rows }) => (
        <details key={title}>
          <summary>{title}</summary>
          <div className="request-price-list__cards">
            {rows.map(([name, price, priceWithVat, note]) => (
              <article key={name}>
                <h3>{name}</h3>
                <dl>
                  <div>
                    <dt>Без НДС</dt>
                    <dd>{price}</dd>
                  </div>
                  <div>
                    <dt>С НДС 5%</dt>
                    <dd>{priceWithVat || '—'}</dd>
                  </div>
                </dl>
                {note && <p>{note}</p>}
              </article>
            ))}
          </div>
          <div
            className="request-price-list__table-scroll"
            tabIndex={0}
            role="region"
            aria-label={title}
          >
            <table aria-describedby={noticeId}>
              <caption className="sr-only">{title} · декабрь 2026</caption>
              <thead>
                <tr>
                  <th scope="col">Наименование услуги</th>
                  <th scope="col">Цена без НДС*</th>
                  <th scope="col">Цена с НДС 5%*</th>
                  <th scope="col">Примечание</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(([name, price, priceWithVat, note]) => (
                  <tr key={name}>
                    <th scope="row">{name}</th>
                    <td>{price}</td>
                    <td>{priceWithVat || '—'}</td>
                    <td>{note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ))}
    </div>
  );
}

export function ServiceRequestPriceList({ officeId }: { officeId?: string }) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [services, setServices] = useState<OfficeService[] | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setServices(null);
    setError('');
    if (expanded && officeId) {
      void officeServices
        .tenantOffice(officeId)
        .then(({ office }) => {
          if (active)
            setServices(publishedServicePrices(office.services || []));
        })
        .catch((err) => {
          if (active) setError(getErrorMessage(err));
        });
    }
    return () => {
      active = false;
    };
  }, [expanded, officeId, retry]);
  return (
    <div className="request-price-list">
      <button
        type="button"
        className="btn btn-secondary"
        aria-haspopup="dialog"
        onClick={() => {
          dialog.current?.showModal();
          setExpanded(true);
        }}
      >
        <List size={16} aria-hidden="true" /> Прайс на услуги
      </button>
      <dialog
        ref={dialog}
        className="request-price-dialog"
        aria-labelledby={id}
        onClose={() => setExpanded(false)}
      >
        <div className="request-price-dialog__heading">
          <h2 id={id}>Прайс на услуги</h2>
          <button
            type="button"
            className="btn btn-secondary"
            aria-label="Закрыть прайс"
            onClick={() => dialog.current?.close()}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        {expanded && (
          <div className="request-price-list__content">
            <DecemberPriceList />
            {officeId && (
              <h2 className="mt-5 text-base font-semibold">
                Услуги выбранного офиса
              </h2>
            )}
            {!officeId ? (
              <p>Выберите офис, чтобы посмотреть его прайс.</p>
            ) : error ? (
              <div role="alert">
                <p>{error}</p>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm mt-2"
                  onClick={() => setRetry((value) => value + 1)}
                >
                  Повторить загрузку
                </button>
              </div>
            ) : services == null ? (
              <p role="status">Загрузка прайса…</p>
            ) : services.length ? (
              <ul>
                {services.map((service) => (
                  <li key={service.id}>
                    <strong>{service.name}</strong>
                    <span>
                      {officeMoney(service.priceMinor!)} /{' '}
                      {SERVICE_UNITS[service.unit]}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p>Для выбранного офиса отдельные цены пока не опубликованы.</p>
            )}
          </div>
        )}
      </dialog>
    </div>
  );
}
