'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { QrCode } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';

type Names = { chat: string | null; first: string | null };

/**
 * Telesure R7: which WhatsApp link or website widget started this chat
 * (inbox) and which one first brought the contact in.
 */
export function SourceLinkLine({ contactId, conversationId = null }: { contactId: string; conversationId?: string | null }) {
  const t = useTranslations('Growth');
  const [names, setNames] = useState<Names>({ chat: null, first: null });

  useEffect(() => {
    let alive = true;
    const db = createClient();
    void Promise.all([
      db.from('contacts').select('link:wa_links!contacts_first_source_link_id_fkey(name)').eq('id', contactId).maybeSingle(),
      conversationId
        ? db.from('conversations').select('link:wa_links!conversations_source_link_id_fkey(name)').eq('id', conversationId).maybeSingle()
        : Promise.resolve({ data: null }),
    ]).then(([contact, chat]) => {
      const name = (r: { data: unknown }) => (r.data as { link?: { name: string } | null } | null)?.link?.name ?? null;
      if (alive) setNames({ first: name(contact), chat: name(chat) });
    });
    return () => {
      alive = false;
    };
  }, [contactId, conversationId]);

  const rows: [string, string][] = [];
  if (names.chat) rows.push([t('chatSource'), names.chat]);
  if (names.first && names.first !== names.chat) rows.push([t('firstSource'), names.first]);
  if (rows.length === 0) return null;
  return (
    <>
      {rows.map(([label, name]) => (
        <Link key={label} href="/growth" className="mt-1 flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
          <QrCode className="size-3" />
          {label}: <span className="rounded bg-muted px-1.5 py-0.5">{name}</span>
        </Link>
      ))}
    </>
  );
}
