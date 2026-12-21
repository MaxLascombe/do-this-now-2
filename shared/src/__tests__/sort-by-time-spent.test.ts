import { describe, expect, it } from 'vitest'

import {
  compareByTimeSpent,
  nextTaskSort,
  parseTaskSort,
  sortByTimeSpent,
  taskSortLabel,
  TASK_SORTS,
} from '../task-sorting'
import { formatTimeSpent } from '../timer-utils'
import { makeTask } from './_factories'

const now = new Date('2026-05-15T12:00:00Z')
const ids = (ts: Array<{ id: string }>) => ts.map((t) => t.id)

describe('sortByTimeSpent', () => {
  it('orders by banked timer seconds, highest first', () => {
    const tasks = [
      makeTask({ id: 'small', timerAccumulatedSeconds: 60 }),
      makeTask({ id: 'big', timerAccumulatedSeconds: 3600 }),
      makeTask({ id: 'mid', timerAccumulatedSeconds: 600 }),
    ]
    sortByTimeSpent(tasks, now)
    expect(ids(tasks)).toEqual(['big', 'mid', 'small'])
  })

  it('includes the live run of a running timer', () => {
    const tasks = [
      makeTask({ id: 'banked', timerAccumulatedSeconds: 1000 }),
      // 500 banked + 20 min running = 1700s
      makeTask({
        id: 'running',
        timerAccumulatedSeconds: 500,
        timerStartedAt: new Date(now.getTime() - 20 * 60_000),
      }),
    ]
    sortByTimeSpent(tasks, now)
    expect(ids(tasks)).toEqual(['running', 'banked'])
  })

  it('accepts a rehydrated ISO-string timerStartedAt', () => {
    const tasks = [
      makeTask({ id: 'banked', timerAccumulatedSeconds: 100 }),
      makeTask({
        id: 'running',
        timerStartedAt: new Date(
          now.getTime() - 5 * 60_000,
        ).toISOString() as never,
      }),
    ]
    sortByTimeSpent(tasks, now)
    expect(ids(tasks)).toEqual(['running', 'banked'])
  })

  it('puts zero-time tasks last', () => {
    const tasks = [
      makeTask({ id: 'zero-a', due: '2026-5-1' }),
      makeTask({ id: 'some', due: '2026-6-1', timerAccumulatedSeconds: 1 }),
      makeTask({ id: 'zero-b', due: '2026-4-1' }),
    ]
    sortByTimeSpent(tasks, now)
    expect(ids(tasks)[0]).toBe('some')
  })

  it('breaks ties by due date, then title', () => {
    const tasks = [
      makeTask({ id: '3', title: 'B', due: '2026-5-2' }),
      makeTask({ id: '2', title: 'B', due: '2026-5-1' }),
      makeTask({ id: '1', title: 'A', due: '2026-5-1' }),
    ]
    sortByTimeSpent(tasks, now)
    expect(ids(tasks)).toEqual(['1', '2', '3'])
  })

  it('is a consistent comparator (antisymmetric, 0 on self)', () => {
    const cmp = compareByTimeSpent(now)
    const a = makeTask({ id: 'a', timerAccumulatedSeconds: 10 })
    const b = makeTask({ id: 'b', timerAccumulatedSeconds: 20 })
    expect(Math.sign(cmp(a, b))).toBe(-Math.sign(cmp(b, a)))
    expect(cmp(a, a)).toBe(0)
  })
})

describe('parseTaskSort', () => {
  it('keeps the pre-TIME stored values', () => {
    expect(parseTaskSort('CHRON')).toBe('CHRON')
    expect(parseTaskSort('TOP')).toBe('TOP')
  })

  it('accepts TIME', () => {
    expect(parseTaskSort('TIME')).toBe('TIME')
  })

  it('falls back to CHRON for unknown or corrupt values', () => {
    expect(parseTaskSort('NOPE')).toBe('CHRON')
    expect(parseTaskSort(null)).toBe('CHRON')
    expect(parseTaskSort(42)).toBe('CHRON')
  })
})

describe('nextTaskSort', () => {
  it('cycles date → priority → time spent → date', () => {
    expect(nextTaskSort('CHRON')).toBe('TOP')
    expect(nextTaskSort('TOP')).toBe('TIME')
    expect(nextTaskSort('TIME')).toBe('CHRON')
  })
})

describe('taskSortLabel', () => {
  it('labels every mode', () => {
    expect(TASK_SORTS.map((o) => taskSortLabel(o.key))).toEqual([
      'By date',
      'By priority',
      'By time spent',
    ])
  })
})

describe('formatTimeSpent', () => {
  it('formats coarse minutes', () => {
    expect(formatTimeSpent(0)).toBe('')
    expect(formatTimeSpent(30)).toBe('<1m spent')
    expect(formatTimeSpent(23 * 60 + 59)).toBe('23m spent')
    expect(formatTimeSpent(3600)).toBe('1h spent')
    expect(formatTimeSpent(3600 + 5 * 60)).toBe('1h05 spent')
    expect(formatTimeSpent(2 * 3600 + 30 * 60)).toBe('2h30 spent')
  })
})
