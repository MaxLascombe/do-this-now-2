import { describe, expect, it } from 'vitest'

import { medianSnoozesPerCompletion } from '../snooze-stats'

const row = (
  id: string,
  taskId: string | null,
  at: number,
  snoozeCount?: number,
) => ({
  id,
  taskId,
  completedAt: new Date(at),
  taskSnapshot: snoozeCount === undefined ? {} : { snoozeCount },
})

describe('medianSnoozesPerCompletion', () => {
  it('is null with no counted completions', () => {
    expect(medianSnoozesPerCompletion([])).toBeNull()
    expect(medianSnoozesPerCompletion([row('h1', 't1', 1)])).toBeNull()
  })

  it('takes the middle value of an odd sample', () => {
    const rows = [
      row('h1', 't1', 1, 4),
      row('h2', 't2', 2, 0),
      row('h3', 't3', 3, 1),
    ]
    expect(medianSnoozesPerCompletion(rows)).toBe(1)
  })

  it('averages the two middle values of an even sample', () => {
    const rows = [row('h1', 't1', 1, 1), row('h2', 't2', 2, 2)]
    expect(medianSnoozesPerCompletion(rows)).toBe(1.5)
  })

  it('skips snapshots that predate the counter', () => {
    const rows = [row('h1', 't1', 1), row('h2', 't2', 2, 3)]
    expect(medianSnoozesPerCompletion(rows)).toBe(3)
  })

  it('counts a repeating-fixed batch of sibling rows once', () => {
    const rows = [
      row('h1', 't1', 5, 6),
      row('h2', 't1', 5, 6),
      row('h3', 't1', 5, 6),
      row('h4', 't2', 7, 0),
      row('h5', 't3', 8, 0),
    ]
    expect(medianSnoozesPerCompletion(rows)).toBe(0)
  })

  it('keeps separate one-shot completions whose task link was cleared', () => {
    const rows = [
      row('h1', null, 5, 2),
      row('h2', null, 5, 2),
      row('h3', 't1', 9, 0),
    ]
    expect(medianSnoozesPerCompletion(rows)).toBe(2)
  })
})
