'use client';

import { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { DayPicker } from 'react-day-picker';
import { ru } from 'react-day-picker/locale';
import { parseISO } from 'date-fns';
import { CalendarDays, ChevronDown } from 'lucide-react';
import {
  addDays,
  getLocalDateString,
  getMoscowDate,
  isValidVisitDateString,
} from '@/lib/local-date';
import 'react-day-picker/style.css';
import styles from './PassDateFilter.module.css';

export function PassDateFilter({
  value,
  onChange,
  journal = false,
}: {
  value: string;
  onChange: (day: string) => void;
  journal?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const today = getMoscowDate();
  const selected = isValidVisitDateString(value) ? parseISO(value) : undefined;
  const caption =
    selected?.toLocaleDateString('ru-RU', {
      day: 'numeric',
      month: 'short',
      ...(today.slice(0, 4) !== value.slice(0, 4)
        ? { year: 'numeric' }
        : { weekday: 'short' }),
    }) ?? 'Все даты';
  const label = journal ? 'Дата журнала' : 'Дата визита';
  function choose(date: string) {
    onChange(date);
    setOpen(false);
  }
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        type="button"
        className={styles.trigger}
        aria-label={label + ', ' + caption}
      >
        <CalendarDays size={17} aria-hidden />
        {caption}
        <ChevronDown size={15} aria-hidden />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          collisionPadding={{ left: 8, right: 8, top: 8, bottom: 12 }}
          aria-label={label}
          className={styles.picker}
        >
          <DayPicker
            mode="single"
            required
            autoFocus
            locale={ru}
            today={parseISO(today)}
            defaultMonth={selected ?? parseISO(today)}
            selected={selected}
            onSelect={(day) => choose(getLocalDateString(day))}
          />
          <div className={styles.shortcuts}>
            {[-1, 0, 1].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => choose(addDays(today, n))}
              >
                {['Вчера', 'Сегодня', 'Завтра'][n + 1]}
              </button>
            ))}
          </div>
          {!journal && (
            <button
              className={styles.reset}
              type="button"
              onClick={() => choose('')}
            >
              Все даты
            </button>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
