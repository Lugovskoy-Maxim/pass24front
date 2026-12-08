'use client';

import { useEffect, useId, useState } from 'react';
import { List, ChevronDown } from 'lucide-react';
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
      {decemberServicePrices.map(({ title, rows }, index) => (
        <details key={title} open={index === 0}>
          <summary>{title}</summary>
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

export function ServiceRequestPriceList({ officeId }: { officeId: string }) {
  const id = useId();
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
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setExpanded((value) => !value)}
      >
        <List size={16} /> Прайс на услуги <ChevronDown size={14} />
      </button>
      {expanded && (
        <div
          className="request-price-list__content"
          id={id}
          aria-label="Прайс на услуги"
        >
          {officeId && (
            <>
              <DecemberPriceList />
              <h2 className="mt-5 text-base font-semibold">
                Услуги выбранного офиса
              </h2>
            </>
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
    </div>
  );
}
