import { describe, expect, it } from 'vitest'

import {
  formatStuck,
  isStuck,
  stuckDismissKey,
  stuckThreshold,
} from '../stuck'

describe('stuckThreshold', () => {
  it('never goes below three snoozes', () => {
    expect(stuckThreshold(null)).toBe(3)
    expect(stuckThreshold(undefined)).toBe(3)
    expect(stuckThreshold(0)).toBe(3)
    expect(stuckThreshold(1)).toBe(3)
  })
  it('is twice the typical count, rounded up', () => {
    expect(stuckThreshold(2)).toBe(4)
    expect(stuckThreshold(2.5)).toBe(5)
    expect(stuckThreshold(4)).toBe(8)
  })
})

describe('isStuck', () => {
  it('fires at the threshold, not before', () => {
    expect(isStuck({ snoozeCount: 2 }, 0)).toBe(false)
    expect(isStuck({ snoozeCount: 3 }, 0)).toBe(true)
    expect(isStuck({ snoozeCount: 7 }, 4)).toBe(false)
    expect(isStuck({ snoozeCount: 8 }, 4)).toBe(true)
  })
  it('treats a missing count as zero', () => {
    expect(isStuck({ snoozeCount: undefined as unknown as number }, null)).toBe(
      false,
    )
  })
})

describe('formatStuck', () => {
  it('names the typical count when known', () => {
    expect(formatStuck(6, 1)).toBe('Snoozed 6× · usually 1×')
    expect(formatStuck(5, 1.5)).toBe('Snoozed 5× · usually 1.5×')
    expect(formatStuck(3, null)).toBe('Snoozed 3×')
  })
})

describe('stuckDismissKey', () => {
  it('is per occurrence', () => {
    expect(stuckDismissKey({ id: 'a', due: '2026-12-26' })).toBe(
      'a@2026-12-26',
    )
  })
})
