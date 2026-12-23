'use client';
import { useEffect, useState, useCallback } from 'react';
import { useAuth } from '@/lib/auth';

/** Persist only applied filters within this account's browser tab. */
export function useRegisterFilters<
  T extends Record<string, string | undefined>,
>(name: string, defaults: T) {
  const { user } = useAuth();
  const key = 'pass24.filters.' + user?.id + '.' + name;
  const [draft, setDraft] = useState<T>(defaults);
  const [active, setActive] = useState<T>(defaults);
  useEffect(() => {
    if (!user?.id) return;
    const query = new URLSearchParams(location.search);
    const saved = { ...defaults };
    if (
      !['office', 'highlight', 'user', 'new', 'search'].some((k) =>
        query.has(k),
      )
    ) {
      try {
        const values = JSON.parse(sessionStorage.getItem(key) || '{}');
        for (const k of Object.keys(defaults) as (keyof T)[]) {
          if (typeof values[k] === 'string')
            Object.assign(saved, { [k]: values[k] });
        }
      } catch {
        /* No stored filters. */
      }
    }
    if (query.has('search'))
      Object.assign(saved, { search: query.get('search') || '' });
    setDraft(saved);
    setActive(saved);
  }, [user?.id, key, defaults]);
  const apply = useCallback(
    (next: T) => {
      setActive(next);
      try {
        sessionStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* Memory only. */
      }
    },
    [key],
  );
  return [draft, setDraft, active, apply] as const;
}
