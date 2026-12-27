'use client';
import { useState, useEffect } from 'react';
import { ZoomIn, ZoomOut } from 'lucide-react';
import {
  BusinessCenter,
  Office,
  officeTenantIds,
  officeDisplayName,
  formatOfficeTenants,
} from '@/lib/api';
import styles from './floors.module.css';

type Plan = {
  width: number;
  height: number;
  rooms: Array<{ number: string; d: string; x: number; y: number }>;
};
const sites: Record<string, string> = {
  '4': 'dobryninskij',
  '5': 'dobryninskij-2',
  '6': 'izmajlovskij',
};
const available = new Set(['4-1', '4-2', '5-1', '5-2', '5-4', '6-1']);
const labels = {
  assigned: 'С арендатором',
  free: 'Без арендатора',
  inactive: 'Неактивен',
  unknown: 'Нет в выборке',
};
function state(office?: Office) {
  if (!office) return 'unknown';
  if (!office.isActive) return 'inactive';
  return officeTenantIds(office).length ? 'assigned' : 'free';
}
function centerCode(center?: BusinessCenter) {
  if (center?.code)
    return center.code.match(/^tf[-_]business[-_]center:(\d+)$/)?.[1];
  return (
    { добрынинский: '4', 'добрынинский-2': '5', измайловский: '6' } as Record<
      string,
      string
    >
  )[center?.name.trim().toLowerCase() || ''];
}
type Props = {
  offices: Office[];
  centers: BusinessCenter[];
  onEdit: (office: Office) => void;
  onBind: (office: Office) => void;
};

export function OfficeFloorPlans(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="card p-4 mb-4"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer font-semibold">
        Занятость по этажам
      </summary>
      {open && <FloorPicker {...props} />}
    </details>
  );
}

function FloorPicker({ offices, centers, onEdit, onBind }: Props) {
  const [building, setBuilding] = useState('');
  const [level, setLevel] = useState('');
  const buildings = [
    ...new Map(
      offices.map((o) => [o.propertyId, o.businessCenterName || 'Без БЦ']),
    ).entries(),
  ];
  const id =
    buildings.find(([key]) => key === building)?.[0] ?? buildings[0][0];
  const buildingRows = offices.filter((o) => o.propertyId === id);
  const levels = [...new Set(buildingRows.map((o) => o.floor || '—'))].sort(
    (a, b) => a.localeCompare(b, 'ru', { numeric: true }),
  );
  const floor = levels.includes(level) ? level : levels[0];
  const rows = buildingRows.filter((o) => (o.floor || '—') === floor);
  const site = centerCode(centers.find((b) => b.id === id));
  const key = site + '-' + floor;
  return (
    <div className={styles.main}>
      <div className={styles.tools}>
        <select
          className="input"
          aria-label="БЦ на плане"
          value={id}
          onChange={(e) => {
            setBuilding(e.target.value);
            setLevel('');
          }}
        >
          {buildings.map(([value, name]) => (
            <option key={value} value={value}>
              {name}
            </option>
          ))}
        </select>
        {levels.map((l) => (
          <button
            type="button"
            className={styles.level}
            key={l}
            aria-pressed={l === floor}
            onClick={() => setLevel(l)}
          >
            {l === '—' ? 'Этаж не указан' : l + ' этаж'}
          </button>
        ))}
        {site && sites[site] && (
          <a
            href={'https://mstyle.ru/' + sites[site] + '/'}
            target="_blank"
            rel="noreferrer"
          >
            БЦ на mstyle.ru ↗
          </a>
        )}
      </div>
      <Floor
        key={id + '-' + key}
        planKey={available.has(key) ? key : null}
        rows={rows}
        onEdit={onEdit}
        onBind={onBind}
      />
    </div>
  );
}

function Floor({
  planKey,
  rows,
  onEdit,
  onBind,
}: Pick<Props, 'onEdit' | 'onBind'> & {
  planKey: string | null;
  rows: Office[];
}) {
  const [data, setData] = useState<Plan | null>(null);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState('');
  const [zoom, setZoom] = useState(false);
  useEffect(() => {
    if (!planKey) return;
    const controller = new AbortController();
    fetch('/floors/' + planKey + '.json', { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw Error();
        return res.json();
      })
      .then((plan) => {
        if (!plan.rooms?.length) throw Error();
        setData(plan);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [planKey]);
  const plan = failed ? null : data;
  const chosen = rows.find((o) => o.id === selected);
  const mapped = new Set<string>();
  const shapes = plan?.rooms.map((r) => {
    const matches = rows.filter((o) => o.number.trim() === r.number);
    const office = matches.length === 1 ? matches[0] : undefined;
    if (office) mapped.add(office.id);
    const label =
      'Офис ' +
      r.number +
      ' · ' +
      labels[state(office)] +
      (office && formatOfficeTenants(office)
        ? ' · ' + formatOfficeTenants(office)
        : '');
    return (
      <g
        key={r.number}
        data-state={state(office)}
        role={office ? 'button' : undefined}
        tabIndex={office ? 0 : undefined}
        aria-label={label}
        aria-pressed={office ? office.id === selected : undefined}
        onClick={() => office && setSelected(office.id)}
        onKeyDown={(e) => {
          if (office && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            setSelected(office.id);
          }
        }}
      >
        <title>{label}</title>
        <path d={r.d} />
        <text
          x={r.x}
          y={r.y}
          fontSize={plan.width > 2000 ? 31 : 22}
          textAnchor="middle"
          dominantBaseline="central"
        >
          {r.number}
        </text>
      </g>
    );
  });
  const unmatched = rows.filter((o) => !mapped.has(o.id));
  return (
    <>
      {plan && (
        <>
          <div className={styles.legend}>
            {Object.entries(labels).map(([k, label]) => (
              <span key={k} data-state={k}>
                {label}
              </span>
            ))}
            <button
              type="button"
              onClick={() => setZoom(!zoom)}
              aria-pressed={zoom}
            >
              {zoom ? <ZoomOut size={16} /> : <ZoomIn size={16} />}
              {zoom ? 'Уместить' : 'Увеличить'}
            </button>
          </div>
          <div className={styles.viewport}>
            <svg
              viewBox={`0 0 ${plan.width} ${plan.height}`}
              data-zoom={zoom}
              aria-label="План помещений"
              role="group"
            >
              <image
                href={'/floors/' + planKey + '.webp'}
                width={plan.width}
                height={plan.height}
                onError={() => setFailed(true)}
              />
              {shapes}
            </svg>
          </div>
          <div className={styles.selection}>
            {chosen && mapped.has(chosen.id) ? (
              <>
                <div>
                  <strong>{officeDisplayName(chosen)}</strong> ·{' '}
                  {labels[state(chosen)]}
                  <div>{formatOfficeTenants(chosen)}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => onBind(chosen)}
                >
                  {officeTenantIds(chosen).length
                    ? 'Изменить арендаторов'
                    : 'Назначить арендатора'}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => onEdit(chosen)}
                >
                  Открыть помещение
                </button>
              </>
            ) : (
              <span>
                Выберите офис на плане. Цвет показывает назначения в PASS с
                учётом фильтров.
              </span>
            )}
          </div>
        </>
      )}
      {planKey && !plan && !failed && <p>Загружаем план…</p>}
      {(!planKey || failed) && (
        <p>План этажа недоступен. Выберите помещение из списка.</p>
      )}
      {unmatched.length > 0 && (
        <div>
          {plan && <h3>Вне схемы · {unmatched.length}</h3>}
          <div className={styles.list}>
            {unmatched.map((o) => (
              <button
                type="button"
                key={o.id}
                data-state={state(o)}
                onClick={() => onEdit(o)}
              >
                {officeDisplayName(o)} · {labels[state(o)]}
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
