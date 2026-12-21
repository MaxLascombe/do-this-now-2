import { describe, expect, it } from 'vitest'

import {
  formatTimeSpent,
  msUntilTimeSpentChange,
  taskTimeSpentLabel,
} from '../timer-utils'
import { jumpBackTimer, resolveJumpBack, toJumpBackItem } from '../jump-back'
import { makeTask } from './_factories'

const NOW = new Date('2026-12-21T12:00:00.000Z')
const ago = (ms: number) => new Date(NOW.getTime() - ms)

describe('formatTimeSpent edges', () => {
  it('hides the chip below one second and for bad input', () => {
    expect(formatTimeSpent(0.9)).toBe('')
    expect(formatTimeSpent(-30)).toBe('')
  })
  it('shows <1m from the first second, minutes floored', () => {
    expect(formatTimeSpent(1)).toBe('<1m spent')
    expect(formatTimeSpent(59.9)).toBe('<1m spent')
    expect(formatTimeSpent(60)).toBe('1m spent')
    expect(formatTimeSpent(59 * 60 + 59)).toBe('59m spent')
    expect(formatTimeSpent(10 * 3600 + 9 * 60)).toBe('10h09 spent')
  })
})

describe('taskTimeSpentLabel (card chip visibility)', () => {
  it('is empty for an untouched task, so cards show no chip', () => {
    expect(taskTimeSpentLabel(makeTask(), NOW)).toBe('')
  })
  it('shows banked time on a paused task', () => {
    const task = makeTask({ timerAccumulatedSeconds: 3900 })
    expect(taskTimeSpentLabel(task, NOW)).toBe('1h05 spent')
  })
  it('adds the live run of a running timer', () => {
    const task = makeTask({
      timerAccumulatedSeconds: 600,
      timerStartedAt: ago(5 * 60_000),
    })
    expect(taskTimeSpentLabel(task, NOW)).toBe('15m spent')
  })
  it('copes with a rehydrated ISO-string timerStartedAt', () => {
    const task = makeTask({
      timerStartedAt: ago(120_000).toISOString() as unknown as Date,
    })
    expect(taskTimeSpentLabel(task, NOW)).toBe('2m spent')
  })
})

describe('msUntilTimeSpentChange (live tick)', () => {
  it('never ticks a paused task', () => {
    const task = makeTask({ timerAccumulatedSeconds: 3900 })
    expect(msUntilTimeSpentChange(task, NOW)).toBeNull()
  })
  it('waits for the next whole minute of timer value', () => {
    const task = makeTask({
      timerAccumulatedSeconds: 30,
      timerStartedAt: ago(10_000),
    })
    // 40s in → the label turns "1m spent" in 20s.
    expect(msUntilTimeSpentChange(task, NOW)).toBe(20_000)
  })
  it('ticks within the first second so "<1m spent" appears promptly', () => {
    const task = makeTask({ timerStartedAt: ago(250) })
    expect(msUntilTimeSpentChange(task, NOW)).toBe(750)
  })
  it('lands exactly on a boundary as a full minute away', () => {
    const task = makeTask({ timerStartedAt: ago(120_000) })
    expect(msUntilTimeSpentChange(task, NOW)).toBe(60_000)
  })
})

describe('Jump Back In timer fields', () => {
  it('resolveJumpBack carries each task timer for the chip', () => {
    const t = makeTask({ id: 'a', timerAccumulatedSeconds: 3900 })
    const [item] = resolveJumpBack(['a'], [t], new Date(2026, 4, 1), Infinity)
    expect(item).toMatchObject({ id: 'a', timerAccumulatedSeconds: 3900 })
    expect(taskTimeSpentLabel(jumpBackTimer(item!), NOW)).toBe('1h05 spent')
  })
  it('prefers the cached task (fresher) over the selection read', () => {
    const item = toJumpBackItem(makeTask({ timerAccumulatedSeconds: 60 }))
    const cached = makeTask({
      timerAccumulatedSeconds: 600,
      timerStartedAt: ago(60_000),
    })
    expect(taskTimeSpentLabel(jumpBackTimer(item, cached), NOW)).toBe(
      '11m spent',
    )
  })
  it('an item persisted without timer fields shows no chip', () => {
    const legacy = { id: 'x', emoji: '📝', title: 'Old' }
    expect(taskTimeSpentLabel(jumpBackTimer(legacy), NOW)).toBe('')
  })
})
