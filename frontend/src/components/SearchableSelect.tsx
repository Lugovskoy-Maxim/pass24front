'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import { matchesSearch } from '@/lib/search';
import {
  autoUpdate,
  computePosition,
  flip,
  offset,
  shift,
  size,
} from '@floating-ui/dom';

export interface SearchableSelectOption {
  value: string;
  label: string;
  searchText?: string;
}

/** Выбор только из допустимых вариантов; поиск доступен при любом количестве. */
export function SearchableSelect({
  id,
  value,
  onChange,
  options,
  placeholder,
  searchPlaceholder = 'Поиск по офисам',
  label,
  invalid,
  disabled,
  required,
  describedBy,
  clearOnSearch = false,
  officeWords = false,
  emptyMessage = 'Офисы не найдены. Измените запрос.',
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  options: SearchableSelectOption[];
  placeholder: string;
  searchPlaceholder?: string;
  label: string;
  invalid?: boolean;
  disabled?: boolean;
  required?: boolean;
  describedBy?: string;
  clearOnSearch?: boolean;
  officeWords?: boolean;
  emptyMessage?: string;
}) {
  const uid = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [focusedIndex, setFocusedIndex] = useState(0);
  const panel = useRef<HTMLDivElement>(null);
  const choices = query.trim()
    ? options
    : [{ value: '', label: placeholder }, ...options];
  const matching = choices.filter((option) =>
    matchesSearch(option.searchText || option.label, query, officeWords),
  );
  const activeIndex = Math.min(focusedIndex, matching.length - 1);
  const selected = options.find((option) => option.value === value);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const select = (option: SearchableSelectOption) => {
    onChange(option.value);
    close();
  };
  const show = () => {
    setQuery('');
    setFocusedIndex(
      Math.max(0, options.findIndex((option) => option.value === value) + 1),
    );
    setOpen(true);
  };
  useEffect(() => {
    if (!open || disabled) return;
    const anchor = trigger.current;
    const menu = panel.current;
    if (!anchor || !menu) return;
    const stop = autoUpdate(anchor, menu, () => {
      const padding = {
        top: 8,
        left: 8,
        right: 8,
        bottom: (document.querySelector('.mobile-nav')?.clientHeight || 0) + 8,
      };
      void computePosition(anchor, menu, {
        strategy: 'fixed',
        placement: 'bottom-start',
        middleware: [
          offset(6),
          flip({ padding }),
          shift({ padding }),
          size({
            padding,
            apply({ availableHeight, availableWidth, rects }) {
              menu.style.width =
                Math.max(0, Math.min(rects.reference.width, availableWidth)) +
                'px';
              menu.style.maxHeight =
                Math.max(0, Math.min(340, availableHeight)) + 'px';
            },
          }),
        ],
      }).then(({ x, y }) => {
        menu.style.left = x + 'px';
        menu.style.top = y + 'px';
      });
    });
    search.current?.focus({ preventScroll: true });
    const dismiss = (event: PointerEvent | FocusEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
      stop();
    };
  }, [open, disabled]);
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const option = document.getElementById(`${uid}-option-${activeIndex}`);
    const list = option?.parentElement;
    if (!option || !list) return;
    const row = option.getBoundingClientRect();
    const bounds = list.getBoundingClientRect();
    if (row.top < bounds.top) list.scrollTop += row.top - bounds.top;
    if (row.bottom > bounds.bottom)
      list.scrollTop += row.bottom - bounds.bottom;
  }, [open, activeIndex, query, uid]);
  return (
    <div ref={root} className="search-select">
      <button
        ref={trigger}
        id={id}
        type="button"
        className={`input search-select__trigger ${invalid ? 'input--invalid' : ''}`}
        disabled={disabled}
        aria-label={[label, selected?.label, required && 'обязательное поле']
          .filter(Boolean)
          .join(', ')}
        aria-describedby={describedBy}
        aria-expanded={open && !disabled}
        aria-controls={`${uid}-options`}
        aria-haspopup="listbox"
        onClick={() => (open ? close() : show())}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            show();
          }
        }}
      >
        <span title={selected?.label || placeholder}>
          {selected?.label || placeholder}
        </span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && !disabled && (
        <div className="search-select__panel" ref={panel}>
          <div className="search-select__search">
            <Search size={16} aria-hidden="true" />
            <input
              ref={search}
              type="text"
              role="combobox"
              aria-label={`Поиск: ${label}`}
              aria-expanded="true"
              aria-autocomplete="list"
              aria-controls={`${uid}-options`}
              aria-activedescendant={
                activeIndex >= 0 ? `${uid}-option-${activeIndex}` : undefined
              }
              value={query}
              placeholder={searchPlaceholder}
              autoComplete="off"
              onChange={(event) => {
                if (clearOnSearch && value && event.target.value.trim())
                  onChange('');
                setQuery(event.target.value);
                setFocusedIndex(0);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  close();
                }
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault();
                  setFocusedIndex((index) =>
                    matching.length
                      ? (Math.min(index, matching.length - 1) +
                          (event.key === 'ArrowDown'
                            ? 1
                            : matching.length - 1)) %
                        matching.length
                      : 0,
                  );
                }
                if (event.key === 'Enter') {
                  event.preventDefault();
                  if (matching[activeIndex]) select(matching[activeIndex]);
                }
              }}
            />
          </div>
          <div
            id={`${uid}-options`}
            role="listbox"
            aria-label={label}
            className="search-select__options"
          >
            {matching.map((option, index) => (
              <button
                key={option.value}
                id={`${uid}-option-${index}`}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={option.value === value}
                className={`search-select__option ${index === activeIndex ? 'is-focused' : ''}`}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => select(option)}
              >
                <span>{option.label}</span>
                {option.value === value && (
                  <Check size={16} aria-hidden="true" />
                )}
              </button>
            ))}
          </div>
          <p className="search-select__result" role="status" aria-live="polite">
            {matching.length
              ? `Найдено: ${matching.filter((option) => option.value).length}`
              : emptyMessage}
          </p>
        </div>
      )}
    </div>
  );
}
