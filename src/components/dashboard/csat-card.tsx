'use client'

import { useEffect, useState } from 'react'
import { Smile } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { createClient } from '@/lib/supabase/client'
import { Skeleton } from './skeleton'

interface CsatReport {
  total: number
  happy: number
  okay: number
  unhappy: number
  agents: { agent_id: string | null; name: string; total: number; happy: number }[]
}

export function csatPercent(happy: number, total: number): number | null {
  return total > 0 ? Math.round((happy / total) * 100) : null
}

/** Telesure R5: customer ratings after closed chats, for the selected range. */
export function CsatCard({ days }: { days: number }) {
  const t = useTranslations('Dashboard.csat')
  const [report, setReport] = useState<CsatReport | null>(null)

  useEffect(() => {
    let alive = true
    const to = new Date()
    const from = new Date(to.getTime() - days * 24 * 60 * 60 * 1000)
    createClient()
      .rpc('csat_report', { p_from: from.toISOString(), p_to: to.toISOString() })
      .then(({ data }) => {
        if (alive) setReport((data as CsatReport | null) ?? { total: 0, happy: 0, okay: 0, unhappy: 0, agents: [] })
      })
    return () => {
      alive = false
    }
  }, [days])

  const pct = report ? csatPercent(report.happy, report.total) : null

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Smile className="size-4 text-muted-foreground" aria-hidden />
          {t('title')}
        </CardTitle>
        <CardDescription>{t('description', { days })}</CardDescription>
      </CardHeader>
      <CardContent>
        {report === null ? (
          <Skeleton className="h-24 w-full" />
        ) : report.total === 0 ? (
          <p className="text-sm text-muted-foreground">{t('empty')}</p>
        ) : (
          <div className="space-y-3 text-sm">
            <p>
              <span className="text-2xl font-semibold text-foreground">{pct}%</span>{' '}
              <span className="text-muted-foreground">{t('happyShare', { count: report.total })}</span>
            </p>
            <p className="text-muted-foreground">
              😊 {report.happy} · 😐 {report.okay} · 😞 {report.unhappy}
            </p>
            {report.agents.length > 0 && (
              <table className="w-full">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="py-1 font-normal">{t('agent')}</th>
                    <th className="py-1 text-right font-normal">{t('ratings')}</th>
                    <th className="py-1 text-right font-normal">{t('happy')}</th>
                  </tr>
                </thead>
                <tbody>
                  {report.agents.map((a) => (
                    <tr key={a.agent_id ?? 'none'} className="border-t border-border">
                      <td className="py-1">{a.agent_id ? a.name : t('unassigned')}</td>
                      <td className="py-1 text-right">{a.total}</td>
                      <td className="py-1 text-right">{csatPercent(a.happy, a.total)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
