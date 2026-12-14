import { STATUS_LABELS, type EffectiveStatus } from '@/lib/platform/access';
import { cn } from '@/lib/utils';

const TONE: Record<EffectiveStatus, string> = {
  active: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400',
  trialing: 'border-sky-500/30 bg-sky-500/10 text-sky-400',
  past_due: 'border-amber-500/30 bg-amber-500/10 text-amber-400',
  pending: 'border-slate-500/30 bg-slate-500/10 text-muted-foreground',
  expired: 'border-orange-500/30 bg-orange-500/10 text-orange-400',
  suspended: 'border-red-500/30 bg-red-500/10 text-red-400',
  cancelled: 'border-slate-500/30 bg-slate-500/10 text-muted-foreground',
};

export function StatusBadge({ status }: { status: EffectiveStatus }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium',
        TONE[status],
      )}
    >
      {STATUS_LABELS[status]}
    </span>
  );
}
