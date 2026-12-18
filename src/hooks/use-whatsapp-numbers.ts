'use client';

import { useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';

export interface WhatsAppNumber {
  id: string;
  label: string | null;
  display_phone: string | null;
  phone_number_id: string;
  is_default: boolean;
  status: string | null;
}

/** Telesure R5: the workspace's WhatsApp numbers (main number first). */
export function useWhatsAppNumbers(reloadKey = 0): { numbers: WhatsAppNumber[]; loading: boolean } {
  const { accountId } = useAuth();
  const [numbers, setNumbers] = useState<WhatsAppNumber[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!accountId) return;
    let alive = true;
    createClient()
      .from('whatsapp_config')
      .select('id, label, display_phone, phone_number_id, is_default, status')
      .eq('account_id', accountId)
      .order('is_default', { ascending: false })
      .order('created_at', { ascending: true })
      .then(({ data }) => {
        if (!alive) return;
        setNumbers((data as WhatsAppNumber[] | null) ?? []);
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [accountId, reloadKey]);
  return { numbers, loading };
}
