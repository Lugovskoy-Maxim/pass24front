'use client';

const sections = [
  {
    title: 'Правила бронирования переговорных',
    items: [
      'Войти в переговорную можно за 5 минут до начала брони, если она свободна.',
      'Освободите переговорную в течение 5 минут после окончания брони.',
    ],
  },
  {
    title: 'Правила посещения бизнес-центра',
    items: [
      'Оформление занимает до 15 минут. Для получения пропуска предъявите на ресепшн оригинал документа, удостоверяющего личность.',
      'Вход во все наши пространства доступен только с оригиналом документа, удостоверяющего личность (на территории РФ — российский паспорт, временное удостоверение личности на время оформления паспорта, военный билет для военнослужащих и офицеров запаса, удостоверение личности военнослужащего, паспорт моряка) или по цифровому паспорту из мобильного приложения «Госуслуги» (фото паспорта не является цифровым паспортом).',
      'Длительность пребывания на территории Бизнес-центра не должна превышать время бронирования переговорной с учётом 15 минут до и после времени начала и окончания аренды.',
    ],
  },
];

const deadlineFormat = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'long',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Europe/Moscow',
});

export function BookingKeyRules({
  date,
  startMinute,
  kiosk = false,
}: {
  date: string;
  startMinute: number;
  kiosk?: boolean;
}) {
  const start = Date.parse(date + 'T00:00:00+03:00') + startMinute * 60_000;
  const cancelBy = start - 2 * 60 * 60_000;
  const hasDeadline = startMinute >= 0 && Number.isFinite(cancelBy);

  return (
    <div
      className={
        kiosk
          ? 'kiosk-booking-key-rules'
          : 'rounded-lg border border-[var(--border-strong)] bg-[var(--surface-muted)] p-3 text-sm'
      }
    >
      <p>
        <strong>Отмена со стороны заказчика</strong>
      </p>
      <p>Отменить бронь можно, пока до начала остаётся больше двух часов.</p>
      {hasDeadline && (
        <p>
          <strong>
            {cancelBy > Date.now()
              ? `Отмените до ${deadlineFormat.format(cancelBy)} (МСК).`
              : 'Срок самостоятельной отмены выбранного времени уже истёк.'}
          </strong>
        </p>
      )}
      <ul
        className={
          kiosk
            ? 'kiosk-booking-key-rules-list'
            : 'mt-2 list-disc space-y-1 pl-5'
        }
      >
        <li>
          <strong>Гостевой пропуск.</strong> Арендаторы могут заказать его на
          pass.mstyle.ru. Также пропуск можно заказать у администратора на
          ресепшн.
        </li>
        <li>
          <strong>Вместимость.</strong> Число гостей не должно превышать число
          мест в переговорной.
        </li>
      </ul>
    </div>
  );
}

export function BookingRules({
  checked,
  onChange,
  disabled,
  kiosk = false,
  date,
  startMinute,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled: boolean;
  kiosk?: boolean;
  date: string;
  startMinute: number;
}) {
  return (
    <div
      className={
        kiosk ? 'kiosk-booking-rules' : 'space-y-2 text-sm leading-relaxed'
      }
    >
      <BookingKeyRules date={date} startMinute={startMinute} kiosk={kiosk} />
      {sections.map(({ title, items }) => (
        <details
          key={title}
          className={
            kiosk ? undefined : 'rounded-xl border border-[var(--border)]'
          }
        >
          <summary
            className={
              kiosk
                ? undefined
                : 'min-h-11 cursor-pointer px-3 py-2.5 font-semibold'
            }
          >
            {title}
          </summary>
          <ul
            className={
              kiosk
                ? 'kiosk-booking-rules-copy'
                : 'ml-7 mr-3 list-disc space-y-2 pb-3'
            }
          >
            {items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </details>
      ))}
      <label className={kiosk ? 'kiosk-check' : 'flex items-start gap-2 py-1'}>
        <input
          type="checkbox"
          className="shrink-0"
          required
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span>
          Я ознакомился с правилами бронирования переговорных и правилами
          посещения бизнес-центра
        </span>
      </label>
    </div>
  );
}
