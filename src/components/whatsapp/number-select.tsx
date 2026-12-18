'use client';

import { useTranslations } from 'next-intl';
import type { WhatsAppNumber } from '@/hooks/use-whatsapp-numbers';

/** Telesure R5: "Send from" picker. Renders nothing with one number. */
export function NumberSelect({
  numbers,
  value,
  onChange,
  className,
}: {
  numbers: WhatsAppNumber[];
  value: string | null;
  onChange: (id: string | null) => void;
  className?: string;
}) {
  const t = useTranslations('Common.numbers');
  if (numbers.length < 2) return null;
  const main = numbers.find((n) => n.is_default);
  return (
    <label className={className ?? 'block text-sm'}>
      <span className="mb-1.5 block font-medium text-foreground">{t('sendFrom')}</span>
      <select
        value={value ?? main?.id ?? ''}
        onChange={(e) => onChange(e.target.value === main?.id ? null : e.target.value)}
        className="h-9 w-full rounded-md border border-border bg-muted px-2 text-sm text-foreground"
      >
        {numbers.map((n) => (
          <option key={n.id} value={n.id}>
            {(n.label ? n.label + ' · ' : '') + (n.display_phone || n.phone_number_id)}
            {n.is_default ? ' (' + t('main') + ')' : ''}
          </option>
        ))}
      </select>
    </label>
  );
}
