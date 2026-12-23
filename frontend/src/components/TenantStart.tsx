'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { User } from '@/lib/api';
import { isTenantOwner } from '@/lib/permissions';

export function TenantStart({ user }: { user: User }) {
  const key = 'company-reminder:' + user.id;
  const [prompt, show] = useState(false);
  useEffect(() => {
    try {
      show(Number(localStorage.getItem(key) || 0) < Date.now());
    } catch {
      show(true);
    }
  }, [key]);
  if (
    !isTenantOwner(user) ||
    user.company?.trim() ||
    user.profile_change_request ||
    !prompt
  )
    return null;
  return (
    <aside className="card mt-5 p-4 pr-12">
      <h2 className="font-semibold">Добавьте название компании</h2>
      <p className="text-sm text-[var(--muted)] mt-1">
        Так администратору будет проще узнать вас. Заполнить можно в любое
        время.
      </p>
      <div className="flex items-center gap-5 mt-2">
        <Link className="underline py-3" href="/profile#company">
          Заполнить
        </Link>
        <button
          className="py-3 text-sm"
          onClick={() => {
            show(false);
            try {
              localStorage.setItem(key, String(Date.now() + 604800000));
            } catch {}
          }}
        >
          Через неделю
        </button>
      </div>
    </aside>
  );
}
