'use client';
import { useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth';
import { useConfig } from '@/hooks/useConfig';
import { getPrimaryNavigation } from '@/lib/navigation';

export function useMobileOrder() {
  const { user } = useAuth();
  const [order, setOrder] = useState<string[]>([]);
  const key = 'pass24.mobile.' + user?.id + '.' + user?.role;
  useEffect(() => {
    function read() {
      try {
        const list = JSON.parse(localStorage.getItem(key) || '[]');
        if (Array.isArray(list))
          setOrder(list.filter((v) => typeof v === 'string'));
      } catch {
        setOrder([]);
      }
    }
    read();
    window.addEventListener('mobile-order', read);
    return () => window.removeEventListener('mobile-order', read);
  }, [key]);
  function save(items: string[]) {
    setOrder(items);
    try {
      localStorage.setItem(key, JSON.stringify(items));
      window.dispatchEvent(new Event('mobile-order'));
    } catch {
      /* Storage is optional. */
    }
  }
  const rank = (href: string) =>
    order.includes(href) ? order.indexOf(href) : 100;
  return {
    sort: (a: { href: string }, b: { href: string }) =>
      rank(a.href) - rank(b.href),
    save,
  };
}
export function MobilePreferences() {
  const { user } = useAuth(),
    config = useConfig(),
    { sort, save } = useMobileOrder();
  if (!user) return null;
  const links = getPrimaryNavigation(user, config).sort(sort);
  return (
    <details className="md:hidden card p-4 mt-4">
      <summary className="cursor-pointer">Настроить нижнее меню</summary>
      <p className="my-2 text-sm">
        В меню видны первые пять разделов. Порядок сохраняется на этом
        устройстве.
      </p>
      {links.map((link, i) => (
        <div className="flex items-center justify-between py-1" key={link.href}>
          {link.label}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={!i}
            aria-label={'Поднять ' + link.label}
            onClick={() => {
              const next = links.map((l) => l.href);
              [next[i - 1], next[i]] = [next[i], next[i - 1]];
              save(next);
            }}
          >
            ↑ Выше
          </button>
        </div>
      ))}
      <button
        type="button"
        className="btn btn-secondary mt-2"
        onClick={() => save([])}
      >
        Сбросить порядок
      </button>
    </details>
  );
}
