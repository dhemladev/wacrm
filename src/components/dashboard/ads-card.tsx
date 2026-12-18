'use client'

import { useEffect, useState } from 'react'
import { ExternalLink, Megaphone } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { createClient } from '@/lib/supabase/client'
import { safeReferralUrl } from '@/lib/contacts/referral-source'
import { Skeleton } from './skeleton'

interface AdRow {
  ad_id: string
  headline: string | null
  source_url: string | null
  leads: number
  replied: number
  deals: number
  won: number
  revenue: number
}

/** Telesure R4: Click-to-WhatsApp ad results for the selected range. */
export function AdsCard({ days, currency }: { days: number; currency: string }) {
  const t = useTranslations('Dashboard.ads')
  const [rows, setRows] = useState<AdRow[] | null>(null)

  useEffect(() => {
    let alive = true
    const to = new Date()
    const from = new Date(to.getTime() - days * 24 * 60 * 60 * 1000)
    createClient()
      .rpc('ads_report', { p_from: from.toISOString(), p_to: to.toISOString() })
      .then(({ data }) => {
        if (alive) setRows(((data as AdRow[] | null) ?? []).map((r) => ({ ...r, revenue: Number(r.revenue) })))
      })
    return () => {
      alive = false
    }
  }, [days])

  const money = (v: number) =>
    new Intl.NumberFormat(undefined, { style: 'currency', currency: currency || 'INR', maximumFractionDigits: 0 }).format(v)

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Megaphone className="size-4 text-muted-foreground" aria-hidden />
          {t('title')}
        </CardTitle>
        <CardDescription>{t('description', { days })}</CardDescription>
      </CardHeader>
      <CardContent>
        {rows === null ? (
          <Skeleton className="h-24 w-full" />
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('empty')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="py-1.5 pr-3 font-medium">{t('ad')}</th>
                  <th className="py-1.5 pr-3 text-right font-medium">{t('leads')}</th>
                  <th className="py-1.5 pr-3 text-right font-medium">{t('replied')}</th>
                  <th className="py-1.5 pr-3 text-right font-medium">{t('deals')}</th>
                  <th className="py-1.5 pr-3 text-right font-medium">{t('won')}</th>
                  <th className="py-1.5 text-right font-medium">{t('revenue')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const url = safeReferralUrl(r.source_url)
                  return (
                    <tr key={r.ad_id} className="border-t border-border">
                      <td className="max-w-[240px] py-2 pr-3">
                        <span className="flex items-center gap-1 truncate text-foreground">
                          <span className="truncate">{r.headline || (r.ad_id === 'unknown' ? t('unknownAd') : t('adId', { id: r.ad_id }))}</span>
                          {url && (
                            <a href={url} target="_blank" rel="noopener noreferrer" aria-label={t('openAd')}>
                              <ExternalLink className="size-3 text-muted-foreground" />
                            </a>
                          )}
                        </span>
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">{r.leads}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{r.replied}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{r.deals}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{r.won}</td>
                      <td className="py-2 text-right tabular-nums">{money(r.revenue)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
