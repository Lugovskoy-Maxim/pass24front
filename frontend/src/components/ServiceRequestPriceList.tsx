'use client';

import { useEffect, useState } from 'react';
import type { ServiceRequestTopic } from '@/lib/service-request-topics';
import { getErrorMessage } from '@/lib/api';
import { decemberServicePrices } from '@/lib/december-service-prices';
import {
  OfficeService,
  officeMoney,
  officeServices,
  publishedServicePrices,
  SERVICE_UNITS,
} from '@/lib/office-services';

// Office tariffs have an office category, but no request topic.
function officeTopic(service: OfficeService): ServiceRequestTopic {
  const name = service.name;
  if (
    /пропуск|прокси-карт|карт[аы] доступа|скуд|уч[её]т рабочего времени/i.test(
      name,
    )
  )
    return 'passes';
  if (
    /интернет|телефон|роутер|wi-?fi|принтер|компьютер|сервер|\b(?:it|ip)\b/i.test(
      name,
    )
  )
    return 'it';
  if (/уборк|техник|ремонт|сантех|электри|такелаж|лифт/i.test(name))
    return 'service';
  if (/бухгалтер|юридич|плат[её]ж|сч[её]т на оплату/i.test(name))
    return 'other';
  return 'services';
}
export function ServiceRequestPriceList({
  officeId,
  topic,
}: {
  officeId: string;
  topic: ServiceRequestTopic;
}) {
  const [services, setServices] = useState<OfficeService[] | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setServices(null);
    setError('');
    if (officeId) {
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
  }, [officeId, retry]);
  const topics: ServiceRequestTopic[] =
    topic === 'service' ? ['service', 'passes', 'services'] : [topic];
  const local = (services ?? []).filter((s) => topics.includes(officeTopic(s)));
  const prices = topics
    .flatMap((key) => decemberServicePrices[key])
    .filter(([name]) => !services?.some((s) => s.name === name));
  return (
    <details className="rounded-lg border border-[var(--border)] text-sm">
      <summary className="cursor-pointer p-3 font-medium">
        Услуги и цены · {prices.length + local.length}
      </summary>
      <div className="px-3 pb-3 [overflow-wrap:anywhere]">
        {error ? (
          <div role="alert">
            {error}
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setRetry((x) => x + 1)}
            >
              Повторить загрузку
            </button>
          </div>
        ) : !services ? (
          <p role="status">Загрузка цен офиса…</p>
        ) : null}
        {local.length > 0 && (
          <>
            <h3 className="font-semibold">Цены вашего офиса</h3>
            {local.map((s) => (
              <p className="py-2" key={s.id}>
                {s.name} · {officeMoney(s.priceMinor!)} /{' '}
                {SERVICE_UNITS[s.unit]}
              </p>
            ))}
          </>
        )}
        {prices.length > 0 && (
          <>
            <p className="text-xs text-[var(--muted)]">
              Декабрь 2026 · Цены могут измениться
            </p>
            <ul>
              {prices.map(([name, price, vat, note]) => (
                <li
                  className="py-2 border-b border-[var(--border)] last:border-0"
                  key={name}
                >
                  <p className="font-medium">{name}</p>
                  {vat && <p>{vat} с НДС 5%</p>}
                  <p className="text-[var(--muted)]">{price} без НДС</p>
                  {note && (
                    <p className="text-xs text-[var(--muted)]">{note}</p>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </details>
  );
}
