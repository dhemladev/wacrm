import { beforeEach, describe, expect, it, vi } from 'vitest'

const rpc = vi.fn()
vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: () => ({ rpc }) }))

const afterCallbacks: (() => Promise<void>)[] = []
vi.mock('next/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next/server')>()
  return { ...actual, after: (fn: () => Promise<void>) => afterCallbacks.push(fn) }
})

const runAutomationsForTrigger = vi.fn()
vi.mock('@/lib/automations/engine', () => ({ runAutomationsForTrigger }))

import { GET, HEAD } from './route'

const PHONE_UA =
  'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'

function call(code: string, ua: string | null = PHONE_UA) {
  const headers = new Headers()
  if (ua) headers.set('user-agent', ua)
  return GET(new Request(`https://wacrm.telesure.in/r/${code}`, { headers }), {
    params: Promise.resolve({ code }),
  })
}

beforeEach(() => {
  rpc.mockReset()
  runAutomationsForTrigger.mockReset()
  afterCallbacks.length = 0
})

describe('/r/[code]', () => {
  it('counts a phone visit and redirects to the destination', async () => {
    rpc.mockResolvedValue({
      data: { destination: 'https://shop.in/sale', counted: true, first: true, account_id: 'acc', contact_id: 'c1' },
      error: null,
    })
    const res = await call('Ab3x9Kq')
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('https://shop.in/sale')
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(rpc).toHaveBeenCalledWith('record_link_click', { p_code: 'Ab3x9Kq', p_count: true })

    // The "Link clicked" automations run after the response.
    expect(afterCallbacks).toHaveLength(1)
    await afterCallbacks[0]()
    expect(runAutomationsForTrigger).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'acc', triggerType: 'link_clicked', contactId: 'c1' }),
    )
  })

  it('redirects preview bots without counting or firing automations', async () => {
    rpc.mockResolvedValue({ data: { destination: 'https://shop.in/sale', counted: false }, error: null })
    const res = await call('Ab3x9Kq', 'WhatsApp/2.24.1 A')
    expect(res.headers.get('location')).toBe('https://shop.in/sale')
    expect(rpc).toHaveBeenCalledWith('record_link_click', { p_code: 'Ab3x9Kq', p_count: false })
    expect(afterCallbacks).toHaveLength(0)
  })

  it('does not fire automations on repeat clicks', async () => {
    rpc.mockResolvedValue({
      data: { destination: 'https://shop.in/sale', counted: true, first: false, account_id: 'acc', contact_id: 'c1' },
      error: null,
    })
    await call('Ab3x9Kq')
    expect(afterCallbacks).toHaveLength(0)
  })

  it('sends unknown, malformed or failing codes to telesure.in', async () => {
    rpc.mockResolvedValue({ data: null, error: null })
    expect((await call('Zz9Zz9Z')).headers.get('location')).toBe('https://telesure.in/')

    const bad = await call('../../etc')
    expect(bad.headers.get('location')).toBe('https://telesure.in/')
    expect(rpc).toHaveBeenCalledTimes(1)

    rpc.mockResolvedValue({ data: null, error: { message: 'down' } })
    expect((await call('Ab3x9Kq')).headers.get('location')).toBe('https://telesure.in/')
  })

  it('HEAD never counts', async () => {
    rpc.mockResolvedValue({ data: { destination: 'https://shop.in/sale', counted: false }, error: null })
    await HEAD(new Request('https://wacrm.telesure.in/r/Ab3x9Kq', { method: 'HEAD' }), {
      params: Promise.resolve({ code: 'Ab3x9Kq' }),
    })
    expect(rpc).toHaveBeenCalledWith('record_link_click', { p_code: 'Ab3x9Kq', p_count: false })
  })
})
