'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { QrCode } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';

/** Telesure R7: the WhatsApp link or website widget a contact first came from. */
export function SourceLinkLine({ contactId }: { contactId: string }) {
  const t = useTranslations('Growth');
  const [name, setName] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void createClient()
      .from('contacts')
      .select('first_source_link_id, link:wa_links!contacts_first_source_link_id_fkey(name)')
      .eq('id', contactId)
      .maybeSingle()
      .then(({ data }) => {
        const link = (data as { link?: { name: string } | null } | null)?.link;
        if (alive) setName(link?.name ?? null);
      });
    return () => {
      alive = false;
    };
  }, [contactId]);

  if (!name) return null;
  return (
    <Link href="/growth" className="mt-1 flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
      <QrCode className="size-3" />
      {t('firstSource')}: <span className="rounded bg-muted px-1.5 py-0.5">{name}</span>
    </Link>
  );
}
