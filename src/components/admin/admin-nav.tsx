'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';

const LINKS = [
  { href: '/admin', label: 'Business' },
  { href: '/admin/clients', label: 'Clients' },
  { href: '/admin/plans', label: 'Plans' },
  { href: '/admin/staff', label: 'Staff' },
  { href: '/admin/settings', label: 'Invoice settings' },
];

export function AdminNav() {
  const pathname = usePathname();
  return (
    <nav className="-mb-px flex gap-5" aria-label="Admin">
      {LINKS.map((l) => {
        // '/admin' (Telesure R7 dashboard) is only active on itself.
        const active = pathname === l.href || (l.href !== '/admin' && pathname.startsWith(`${l.href}/`));
        return (
          <Link
            key={l.href}
            href={l.href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'border-b-2 py-2.5 text-sm font-medium transition-colors',
              active
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {l.label}
          </Link>
        );
      })}
    </nav>
  );
}
