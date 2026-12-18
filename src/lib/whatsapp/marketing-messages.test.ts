import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MessageTemplate } from '@/types'
import {
  daysUntilSunset,
  fetchMmOnboardingStatus,
  isMarketingCategory,
  marketingFailureHint,
  sendPathFromPricing,
} from './marketing-messages'
import { normaliseMetaPricing } from '@/lib/platform/pricing'
import { sendTemplateMessage } from './meta-api'

const BASE = { phoneNumberId: 'pn-1', accessToken: 'tok', accountId: 'acct', to: '919876543210' } as const
const tpl = (category: string) =>
  ({ id: 't', name: 'offer', category, language: 'en', body_text: 'Hi', buttons: [] }) as unknown as MessageTemplate

let calls: { url: string; body: Record<string, unknown> }[] = []
let failFirstWith: number | null = null

beforeEach(() => {
  calls = []
  failFirstWith = null
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) })
      if (failFirstWith && calls.length === 1) {
        return new Response(JSON.stringify({ error: { code: failFirstWith, message: 'disabled' } }), { status: 400 })
      }
      return new Response(JSON.stringify({ messages: [{ id: `wamid.${calls.length}` }] }), { status: 200 })
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

describe('template routing', () => {
  it('sends MARKETING templates to /marketing_messages with fallback', async () => {
    const r = await sendTemplateMessage({ ...BASE, templateName: 'offer', template: tpl('Marketing') })
    expect(calls[0].url).toMatch(/\/pn-1\/marketing_messages$/)
    expect(calls[0].body).toMatchObject({ type: 'template', product_policy: 'CLOUD_API_FALLBACK' })
    expect(r).toEqual({ messageId: 'wamid.1', endpoint: 'marketing_messages' })
  })

  it('keeps utility templates and template-less sends on /messages', async () => {
    await sendTemplateMessage({ ...BASE, templateName: 'order', template: tpl('Utility') })
    await sendTemplateMessage({ ...BASE, templateName: 'legacy', params: ['a'] })
    expect(calls.map((c) => c.url.split('/').pop())).toEqual(['messages', 'messages'])
    expect(calls[0].body.product_policy).toBeUndefined()
  })

  it('retries once on /marketing_messages after 131063', async () => {
    failFirstWith = 131063
    const r = await sendTemplateMessage({ ...BASE, templateName: 'order', template: tpl('Utility') })
    expect(calls.map((c) => c.url.split('/').pop())).toEqual(['messages', 'marketing_messages'])
    expect(r.messageId).toBe('wamid.2')
  })

  it('does not retry other errors', async () => {
    failFirstWith = 131026
    await expect(sendTemplateMessage({ ...BASE, templateName: 'order', template: tpl('Utility') })).rejects.toThrow()
    expect(calls).toHaveLength(1)
  })
})

describe('helpers', () => {
  it('reads categories and pricing', () => {
    expect(isMarketingCategory('Marketing')).toBe(true)
    expect(isMarketingCategory('MARKETING')).toBe(true)
    expect(isMarketingCategory('Utility')).toBe(false)
    expect(isMarketingCategory(undefined)).toBe(false)
    expect(sendPathFromPricing('marketing_lite')).toBe('mm_api')
    expect(sendPathFromPricing('marketing')).toBe('cloud')
    expect(sendPathFromPricing('utility')).toBeNull()
    expect(normaliseMetaPricing({ category: 'marketing_lite', billable: true, type: 'regular' })).toMatchObject({
      category: 'marketing',
      billable: true,
    })
  })

  it('explains marketing failures', () => {
    expect(marketingFailureHint(131050)).toMatch(/opted out/)
    expect(marketingFailureHint(134101)).toMatch(/syncing/)
    expect(marketingFailureHint(131026)).toBeNull()
    expect(marketingFailureHint(null)).toBeNull()
  })

  it('counts days to the Cloud API cut-off', () => {
    expect(daysUntilSunset(new Date('2027-10-12T00:00:00Z'))).toBe(1)
    expect(daysUntilSunset(new Date('2027-10-14T00:00:00Z'))).toBeLessThan(0)
  })

  it('reads the onboarding status in either shape', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ marketing_messages_onboarding_status: 'ONBOARDED' }))))
    expect(await fetchMmOnboardingStatus('https://g/v27.0', 'waba', 't')).toBe('ONBOARDED')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ marketing_messages_onboarding_status: { status: 'eligible' } }))),
    )
    expect(await fetchMmOnboardingStatus('https://g/v27.0', 'waba', 't')).toBe('ELIGIBLE')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: 'no' } }), { status: 400 })))
    await expect(fetchMmOnboardingStatus('https://g/v27.0', 'waba', 't')).rejects.toThrow('no')
  })
})
