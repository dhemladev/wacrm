import { describe, expect, it } from 'vitest'
import { classifyOptKeyword, isPhoneOptedOut } from './opt-out'

describe('classifyOptKeyword', () => {
  it('recognises opt-out keywords as a whole message, any case', () => {
    for (const s of ['STOP', 'stop', ' Stop ', 'STOP!', 'stop.', 'Unsubscribe', 'stop all', 'STOPALL', 'opt out', 'OPT-OUT']) {
      expect(classifyOptKeyword(s), s).toBe('stop')
    }
  })

  it('recognises opt-in keywords', () => {
    for (const s of ['START', 'start', 'Unstop', 'subscribe!', 'opt in']) {
      expect(classifyOptKeyword(s), s).toBe('start')
    }
  })

  it('ignores ordinary messages that merely contain the word', () => {
    for (const s of ['stop my order', "please don't stop", 'can you stop calling me tomorrow', 'started', 'cancel', '', '   ']) {
      expect(classifyOptKeyword(s), s).toBeNull()
    }
    expect(classifyOptKeyword(null)).toBeNull()
    expect(classifyOptKeyword(undefined)).toBeNull()
  })
})

describe('isPhoneOptedOut', () => {
  it('compares digits only', () => {
    const set = new Set(['919876543210'])
    expect(isPhoneOptedOut(set, '+91 98765 43210')).toBe(true)
    expect(isPhoneOptedOut(set, '919876543210')).toBe(true)
    expect(isPhoneOptedOut(set, '+91 98765 43211')).toBe(false)
    expect(isPhoneOptedOut(set, '')).toBe(false)
  })
})
