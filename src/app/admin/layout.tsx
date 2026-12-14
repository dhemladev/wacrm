import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { BrandMark } from '@/components/brand-mark';
import { AdminNav } from '@/components/admin/admin-nav';
import { getPlatformAdmin } from '@/lib/platform/admin-auth';

export const metadata: Metadata = {
  title: 'Admin',
  robots: { index: false, follow: false, nocache: true },
};

// Always re-check staff access and load fresh data.
export const dynamic = 'force-dynamic';

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const admin = await getPlatformAdmin();
  // Non-staff get a plain 404, so /admin's existence isn't advertised.
  if (!admin) notFound();

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-4">
          <div className="flex items-center gap-3">
            <BrandMark size={28} />
            <span className="text-sm font-semibold text-foreground">Telesure WACRM · Admin</span>
          </div>
          <div className="flex items-center gap-4 text-sm">
            <span className="hidden text-muted-foreground sm:inline">{admin.email}</span>
            <Link href="/dashboard" className="text-primary hover:underline">
              Back to app
            </Link>
          </div>
        </div>
        <div className="mx-auto max-w-6xl px-4">
          <AdminNav />
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
    </div>
  );
}
