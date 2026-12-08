'use client';

const sections = [
  {
    title: 'Правила бронирования переговорных',
    paragraphs: [
      'Количество приглашённых Посетителей не может превышать количество посадочных мест в переговорной комнате. Доступ в переговорную комнату предоставляется за 5 минут до начала бронирования при наличии такой возможности. Длительность присутствия после окончания бронирования не должна превышать 5 минут.',
      'Отменить бронирование переговорной можно, пока до его начала остаётся больше двух часов.',
    ],
  },
  {
    title: 'Правила посещения бизнес-центра',
    paragraphs: [
      'Для входа в бизнес-центр посетителю нужен гостевой пропуск. Арендаторы могут заказать пропуск на pass.mstyle.ru. Также пропуск можно заказать у администратора на ресепшн. На оформление может уйти до 15 минут. Пропуск выдаётся на ресепшн при предъявлении оригинала документа, удостоверяющего личность.',
      'Вход во все наши пространства доступен только с оригиналом документа, удостоверяющего личность (на территории РФ — российский паспорт, временное удостоверение личности на время оформления паспорта, военный билет для военнослужащих и офицеров запаса, удостоверение личности военнослужащего, паспорт моряка) или по цифровому паспорту из мобильного приложения «Госуслуги» (фото паспорта не является цифровым паспортом).',
      'Длительность пребывания на территории Бизнес-центра не должна превышать время бронирования переговорной с учётом 15 минут до и после времени начала и окончания аренды.',
    ],
  },
];

export function BookingRules({
  checked,
  onChange,
  disabled,
  kiosk = false,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled: boolean;
  kiosk?: boolean;
}) {
  return (
    <div
      className={
        kiosk ? 'kiosk-booking-rules' : 'space-y-2 text-sm leading-relaxed'
      }
    >
      {sections.map(({ title, paragraphs }) => (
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
          <div
            className={
              kiosk ? 'kiosk-booking-rules-copy' : 'space-y-2 px-3 pb-3'
            }
          >
            {paragraphs.map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
          </div>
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
