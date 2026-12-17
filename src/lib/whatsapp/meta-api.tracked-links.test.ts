import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MessageTemplate } from '@/types'

const createTrackedLinks = vi.fn()
const attachMessageId = vi.fn()
vi.mock('@/lib/links/tracked-links', () => ({ createTrackedLinks, attachMessageId }))

import { sendTemplateMessage } from './meta-api'

/**
 * Telesure click tracking: a template whose URL button is tracked gets
 * a fresh short-link code as the button's {{1}} value on every send,
 * and the link is tied to the WhatsApp message id Meta returns.
 */

let captured: Record<string, unknown> | null = null
const BASE = {
  phoneNumberId: 'pn-1',
  accessToken: 'tok',
  accountId: '11111111-2222-3333-4444-555555555555',
  to: '919876543210',
} as const

const template = {
  id: 't1',
  user_id: 'u1',
  name: 'diwali_sale',
  category: 'Marketing',
  language: 'en',
  body_text: 'Big sale!',
  buttons: [
    { type: 'QUICK_REPLY', text: 'Stop' },
    { type: 'URL', text: 'Shop now', url: 'https://tlsr.in/{{1}}', example: 'Ab3x9Kq' },
  ],
  link_destinations: { '1': 'https://shop.in/sale' },
} as unknown as MessageTemplate

beforeEach(() => {
  captured = null
  createTrackedLinks.mockReset()
  attachMessageId.mockReset()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      captured = JSON.parse(String(init.body))
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.OK' }] }), { status: 200 })
    }),
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('sendTemplateMessage with tracked links', () => {
  it('fills the tracked button with a fresh code and records the message id', async () => {
    createTrackedLinks.mockResolvedValue({ codes: { 1: 'Xy12AbC' }, ids: ['link-1'] })
    await sendTemplateMessage({ ...BASE, templateName: 'diwali_sale', template })

    expect(createTrackedLinks).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: BASE.accountId, phone: BASE.to, skipIndexes: [] }),
    )
    const components = (captured?.template as { components: unknown[] }).components
    expect(components).toContainEqual({
      type: 'button',
      sub_type: 'url',
      index: '1',
      parameters: [{ type: 'text', text: 'Xy12AbC' }],
    })
    expect(attachMessageId).toHaveBeenCalledWith(['link-1'], 'wamid.OK')
  })

  it('never touches tracking for templates without destinations', async () => {
    await sendTemplateMessage({
      ...BASE,
      templateName: 'plain',
      template: { ...template, link_destinations: null, buttons: [{ type: 'QUICK_REPLY', text: 'Hi' }] },
    })
    expect(createTrackedLinks).not.toHaveBeenCalled()
    expect(attachMessageId).not.toHaveBeenCalled()
  })

  it('keeps a value the caller supplied for that button', async () => {
    createTrackedLinks.mockResolvedValue({ codes: {}, ids: [] })
    await sendTemplateMessage({
      ...BASE,
      templateName: 'diwali_sale',
      template,
      messageParams: { buttonParams: { 1: 'manual' } },
    })
    expect(createTrackedLinks).toHaveBeenCalledWith(expect.objectContaining({ skipIndexes: [1] }))
    const components = (captured?.template as { components: { parameters?: unknown[] }[] }).components
    expect(components.at(-1)?.parameters).toEqual([{ type: 'text', text: 'manual' }])
    expect(attachMessageId).not.toHaveBeenCalled()
  })

  it('does not send when the link cannot be created', async () => {
    createTrackedLinks.mockRejectedValue(new Error('Could not create tracked links: db down'))
    await expect(
      sendTemplateMessage({ ...BASE, templateName: 'diwali_sale', template }),
    ).rejects.toThrow(/tracked links/)
    expect(captured).toBeNull()
  })
})
