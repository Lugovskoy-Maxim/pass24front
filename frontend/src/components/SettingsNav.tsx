'use client';

import { useAuth } from '@/lib/auth';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Database,
  Globe,
  Link2,
  SlidersHorizontal,
  Terminal,
  Webhook,
} from 'lucide-react';

const ITEMS = [
  {
    href: '/admin/settings',
    label: 'Обзор',
    exact: true,
    icon: SlidersHorizontal,
  },
  { href: '/admin/site', label: 'Сайт', icon: Globe },
  { href: '/admin/mysql', label: 'Подключение', exact: true, icon: Database },
  { href: '/admin/mysql/links', label: 'Связи', icon: Link2 },
  { href: '/admin/integration', label: 'API Mstyle', icon: Webhook },
  { href: '/admin/api-console', label: 'Прогон API', icon: Terminal },
];

export function SettingsNav() {
  const { user } = useAuth();
  const pathname = usePathname();
  return (
    <nav aria-label="Настройки" className="admin-settings-nav">
      {ITEMS.filter(
        (item) =>
          user?.role === 'admin' ||
          ['/admin/settings', '/admin/site'].includes(item.href),
      ).map(({ href, label, exact, icon: Icon }) => {
        const active = exact ? pathname === href : pathname.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? 'page' : undefined}
          >
            <Icon className="w-4 h-4" />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
