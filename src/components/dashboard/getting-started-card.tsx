'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Check, X } from 'lucide-react'
import { useTranslations } from 'next-intl'

import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { cn } from '@/lib/utils'

interface Step {
  id: 'whatsapp' | 'template' | 'teammate' | 'contacts' | 'automation' | 'broadcast' | 'plan'
  done: boolean
  href: string
}

/**
 * Telesure R7: compact getting-started list for owners and admins, shown
 * on the dashboard until every step is done or someone hides it.
 */
export function GettingStartedCard() {
  const t = useTranslations('Dashboard.gettingStarted')
  const [steps, setSteps] = useState<Step[] | null>(null)

  useEffect(() => {
    let alive = true
    void (async () => {
      const res = await fetch('/api/onboarding', { cache: 'no-store' })
      if (!res.ok) return
      const body = (await res.json()) as { show: boolean; steps: Step[] }
      if (alive && body.show) setSteps(body.steps)
    })()
    return () => {
      alive = false
    }
  }, [])

  if (!steps) return null
  const done = steps.filter((s) => s.done).length
  const nextId = steps.find((s) => !s.done)?.id

  async function hide() {
    setSteps(null)
    await fetch('/api/onboarding', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dismiss: true }) })
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3">
        <div>
          <CardTitle>{t('title')}</CardTitle>
          <CardDescription>{t('progress', { done, total: steps.length })}</CardDescription>
        </div>
        <button type="button" onClick={() => void hide()} className="text-muted-foreground hover:text-foreground" aria-label={t('hide')} title={t('hide')}>
          <X className="size-4" />
        </button>
      </CardHeader>
      <CardContent>
        <div className="mb-3 h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={done}>
          <div className="h-full rounded-full bg-status-good" style={{ width: `${(done / steps.length) * 100}%` }} />
        </div>
        <ol className="grid gap-2 sm:grid-cols-2">
          {steps.map((s) => (
            <li key={s.id} className="flex items-center gap-3 rounded-md border border-border p-2">
              <span className={cn('flex size-5 shrink-0 items-center justify-center rounded-full border', s.done ? 'border-status-good bg-status-good text-white' : 'border-border')}>
                {s.done ? <Check className="size-3" aria-hidden /> : null}
              </span>
              <span className={cn('min-w-0 flex-1 text-sm', s.done ? 'text-muted-foreground line-through' : 'text-foreground')}>{t(`steps.${s.id}`)}</span>
              {!s.done && (
                <Link href={s.href} className={buttonVariants({ variant: s.id === nextId ? 'default' : 'outline', size: 'sm' })}>
                  {t('go')}
                </Link>
              )}
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  )
}
