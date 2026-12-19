'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ListOrdered } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';

interface Row {
  id: string;
  status: 'active' | 'completed' | 'stopped';
  next_position: number;
  stop_reason: string | null;
  sequence: { id: string; name: string } | null;
}

/** Telesure R7: the drip sequences a contact is in (latest 5). */
export function ContactSequencesLine({ contactId }: { contactId: string }) {
  const t = useTranslations('Sequences');
  const [rows, setRows] = useState<Row[]>([]);

  useEffect(() => {
    let alive = true;
    void createClient()
      .from('sequence_enrollments')
      .select('id, status, next_position, stop_reason, sequence:sequences(id, name)')
      .eq('contact_id', contactId)
      .order('enrolled_at', { ascending: false })
      .limit(5)
      .then(({ data }) => {
        if (alive) setRows((data ?? []) as unknown as Row[]);
      });
    return () => {
      alive = false;
    };
  }, [contactId]);

  if (rows.length === 0) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
      <ListOrdered className="size-3" />
      <span>{t('contactSequences')}:</span>
      {rows.map((r) =>
        r.sequence ? (
          <Link key={r.id} href={`/sequences/${r.sequence.id}`} className="rounded bg-muted px-1.5 py-0.5 hover:text-foreground">
            {r.sequence.name} · {r.status === 'active' ? t('atMessage', { n: r.next_position }) : r.status === 'stopped' ? t(`reasons.${r.stop_reason ?? 'manual'}`) : t('finished')}
          </Link>
        ) : null,
      )}
    </div>
  );
}
