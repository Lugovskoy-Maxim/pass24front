'use client';

import { formatVisitDateChip } from '@/lib/bookable-visit-dates';
import { Check } from 'lucide-react';

import { getLocalDateString, addDays } from '@/lib/local-date';
interface VisitDatePickerProps {
  value: string;
  bookableDates: string[];
  onChange: (date: string) => void;
  invalid?: boolean;
}

export function VisitDatePicker({
  value,
  bookableDates,
  onChange,
  invalid,
}: VisitDatePickerProps) {
  if (!bookableDates.length) {
    return (
      <p className="text-sm text-[var(--muted)]">
        Нет доступных дат для заказа. Проверьте настройки выходных дней
        бизнес-центра.
      </p>
    );
  }

  return (
    <div
      className="grid gap-2 w-full max-w-md"
      style={{
        gridTemplateColumns: `repeat(${Math.min(3, bookableDates.length)}, minmax(0,1fr))`,
      }}
      role="radiogroup"
      aria-label="Дата визита"
    >
      {bookableDates.map((date) => {
        const chip = formatVisitDateChip(date);
        const selected = value === date;

        return (
          <button
            key={date}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={
              selected ||
              (!bookableDates.includes(value) && date === bookableDates[0])
                ? 0
                : -1
            }
            onKeyDown={(event) => {
              const { key } = event;
              if (
                !['ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowRight'].includes(
                  key,
                )
              )
                return;
              event.preventDefault();
              const step = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1;
              const index =
                (bookableDates.indexOf(date) + step + bookableDates.length) %
                bookableDates.length;
              onChange(bookableDates[index]);
              event.currentTarget.parentElement
                ?.querySelectorAll('button')
                [index]?.focus();
            }}
            onClick={() => onChange(date)}
            className={[
              'relative min-w-0 rounded-xl border px-1 py-2.5 sm:px-3 sm:py-3 text-center transition-colors',
              selected
                ? 'border-[var(--status-approved-border)] bg-[var(--status-approved-soft)]'
                : 'border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)]',
              invalid && !selected
                ? 'border-[var(--status-rejected-border)]'
                : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            {selected && (
              <Check
                size={14}
                className="absolute right-1 top-1/2 -translate-y-1/2 text-[var(--status-approved)]"
                aria-hidden
              />
            )}
            <div className="text-[10px] sm:text-[11px] uppercase tracking-wide text-[var(--muted)] truncate">
              {chip.month}
            </div>
            <div className="text-2xl sm:text-3xl font-semibold leading-none mt-1 tabular-nums">
              {chip.day}
            </div>
            <div className="text-xs sm:text-sm text-[var(--muted)] mt-1.5 uppercase truncate">
              {date === getLocalDateString()
                ? 'Сегодня'
                : date === addDays(getLocalDateString(), 1)
                  ? 'Завтра'
                  : chip.weekday}
            </div>
          </button>
        );
      })}
    </div>
  );
}
