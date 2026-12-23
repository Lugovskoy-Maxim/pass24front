'use client';

import { useAuth } from '@/lib/auth';
import Link from 'next/link';
import { Database, Globe, Link2, Webhook } from 'lucide-react';
import { AdminLayout } from '@/components/AdminLayout';
import { SettingsNav } from '@/components/SettingsNav';

export default function AdminSettingsPage() {
  const { user } = useAuth();
  const system = user?.role === 'admin';
  return (
    <AdminLayout
      title="Настройки"
      description={
        system
          ? 'Оформление портала, подключение WordPress и обмен данными с Mstyle.'
          : 'Оформление портала и информация для арендаторов.'
      }
    >
      <SettingsNav />
      <div className="grid sm:grid-cols-2 gap-4">
        <Link
          href="/admin/site"
          className="card p-5 hover:bg-[var(--surface-muted)]"
        >
          <Globe className="w-5 h-5 text-[var(--primary)] mb-2" />
          <div className="font-semibold">Сайт</div>
          <p className="text-sm text-[var(--muted)] mt-1">
            Бренд, цвета, SMS, FAQ.
          </p>
        </Link>
        {system && (
          <>
            <Link
              href="/admin/mysql"
              className="card p-5 hover:bg-[var(--surface-muted)]"
            >
              <Database className="w-5 h-5 text-[var(--primary)] mb-2" />
              <div className="font-semibold">MySQL</div>
              <p className="text-sm text-[var(--muted)] mt-1">
                Подключение, поля сайта, автопроверка.
              </p>
            </Link>
            <Link
              href="/admin/mysql/links"
              className="card p-5 hover:bg-[var(--surface-muted)]"
            >
              <Link2 className="w-5 h-5 text-[var(--primary)] mb-2" />
              <div className="font-semibold">Связи</div>
              <p className="text-sm text-[var(--muted)] mt-1">
                Сопоставление записей сайта с бизнес-центрами и офисами.
              </p>
            </Link>
            <Link
              href="/admin/integration"
              className="card p-5 hover:bg-[var(--surface-muted)]"
            >
              <Webhook className="w-5 h-5 text-[var(--primary)] mb-2" />
              <div className="font-semibold">API Mstyle</div>
              <p className="text-sm text-[var(--muted)] mt-1">
                Маршруты, примеры запросов и ответы API.
              </p>
            </Link>
          </>
        )}
      </div>
    </AdminLayout>
  );
}
