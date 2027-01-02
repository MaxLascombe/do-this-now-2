import { describe, expect, it } from 'vitest'

import { formatRepeat } from '../format'
import {
  dateString,
  newSafeDate,
  nextOccurrence,
  projectNextOccurrence,
} from '../helpers'
import { normalizeRepeatMode } from '../task-input'
import { sortTasks } from '../task-sorting'
import {
  applyFullCompletion,
  completeTaskTransition,
} from '../task-transitions'
import { makeTask } from './_factories'

// 2026-12-13 is a Sunday.
const today = newSafeDate('2026-12-13')
const now = new Date(2026, 11, 13, 15, 0)
const MWF: [boolean, boolean, boolean, boolean, boolean, boolean, boolean] = [
  false,
  true,
  false,
  true,
  false,
  true,
  false,
]
const key = (d: Date | undefined) => (d ? dateString(d) : undefined)

describe('nextOccurrence (ADR-0008)', () => {
  it('anchored weekly, 3 days late, steps from the old due date', () => {
    const t = makeTask({ repeat: 'Weekly', due: '2026-12-10' })
    expect(key(nextOccurrence(t, today))).toBe('2026-12-17')
  })

  it('rolling weekly, 3 days late, is a full week from today', () => {
    const t = makeTask({ repeat: 'Weekly', due: '2026-12-10', rolling: true })
    expect(key(nextOccurrence(t, today))).toBe('2026-12-20')
  })

  it('rolling weekly finished early also counts from today', () => {
    const t = makeTask({ repeat: 'Weekly', due: '2026-12-17', rolling: true })
    expect(key(nextOccurrence(t, today))).toBe('2026-12-20')
  })

  it('rolling Mon/Wed/Fri resumes at the next matching day after today', () => {
    const t = makeTask({
      repeat: 'Custom',
      repeatUnit: 'week',
      repeatWeekdays: MWF,
      due: '2026-12-2',
      rolling: true,
    })
    // Finished Tuesday 12-15 → Wednesday 12-16 (anchored: Fri 12-4).
    const tue = newSafeDate('2026-12-15')
    expect(key(nextOccurrence(t, tue))).toBe('2026-12-16')
    expect(key(nextOccurrence({ ...t, rolling: false }, tue))).toBe('2026-12-4')
  })

  it('rolling monthly counts a month from today', () => {
    const t = makeTask({ repeat: 'Monthly', due: '2026-11-20', rolling: true })
    expect(key(nextOccurrence(t, today))).toBe('2027-1-13')
  })

  it('non-repeating stays undefined', () => {
    expect(nextOccurrence(makeTask({ rolling: true }), today)).toBeUndefined()
  })
})

describe('projectNextOccurrence', () => {
  it('collapses an overdue rolling occurrence onto today', () => {
    const t = makeTask({ repeat: 'Daily', due: '2026-12-3', rolling: true })
    expect(key(projectNextOccurrence(t, newSafeDate('2026-12-3'), today))).toBe(
      '2026-12-14',
    )
  })

  it('steps a future rolling occurrence normally', () => {
    const t = makeTask({ repeat: 'Daily', due: '2026-12-3', rolling: true })
    expect(
      key(projectNextOccurrence(t, newSafeDate('2026-12-15'), today)),
    ).toBe('2026-12-16')
  })

  it('leaves anchored tasks owing every missed occurrence', () => {
    const t = makeTask({ repeat: 'Daily', due: '2026-12-3' })
    expect(key(projectNextOccurrence(t, newSafeDate('2026-12-3'), today))).toBe(
      '2026-12-4',
    )
  })
})

describe('completion with Rolling', () => {
  it('fluid rolling completion reschedules from the given day', () => {
    const task = makeTask({
      repeat: 'Weekly',
      due: '2026-12-10',
      timeFrame: 30,
      timeframeType: 'fluid',
      rolling: true,
    })
    const result = applyFullCompletion({
      task,
      actualSeconds: 1800,
      now,
      today,
    })
    expect(result.completions).toBe(1)
    expect(result.nextTask?.due).toBe('2026-12-20')
  })

  it.each([
    // minutes worked, rows written, next due, seconds carried over
    [30, 1, '2026-12-14', 0],
    [45, 1, '2026-12-14', 900],
    [70, 2, '2026-12-15', 600],
  ])(
    'fixed rolling, 5 days late: %i min of a 30 min daily',
    (minutes, completions, due, carryover) => {
      const task = makeTask({
        repeat: 'Daily',
        due: '2026-12-8',
        timeFrame: 30,
        timeframeType: 'fixed',
        rolling: true,
      })
      const result = applyFullCompletion({
        task,
        actualSeconds: minutes * 60,
        now,
        today,
      })
      expect(result.completions).toBe(completions)
      expect(result.nextTask?.due).toBe(due)
      expect(result.nextTask?.timerAccumulatedSeconds).toBe(carryover)
    },
  )

  it('completeTaskTransition (optimistic path) agrees', () => {
    const task = makeTask({
      repeat: 'Weekly',
      due: '2026-12-10',
      timeFrame: 30,
      timeframeType: 'fluid',
      rolling: true,
    })
    const t = completeTaskTransition(task, now, today)
    expect(t.kind).toBe('finish-and-reschedule')
    if (t.kind === 'finish-and-reschedule')
      expect(t.nextTask.due).toBe('2026-12-20')
  })
})

describe('ranking', () => {
  it("an overdue rolling daily task earns the won't-come-back-today flag", () => {
    const anchored = makeTask({ id: 'a', repeat: 'Daily', due: '2026-12-8' })
    const rolling = makeTask({
      id: 'r',
      repeat: 'Daily',
      due: '2026-12-8',
      rolling: true,
    })
    const list = [anchored, rolling]
    sortTasks(list, today, now)
    expect(list.map((t) => t.id)).toEqual(['r', 'a'])
  })
})

describe('normalizeRepeatMode', () => {
  const base = {
    repeat: 'Weekly' as const,
    timeFrame: 30,
    timeframeType: 'fluid' as const,
    rolling: true,
  }

  it('keeps rolling on a fluid repeating task', () => {
    expect(normalizeRepeatMode(base, { isKeeper: false }).rolling).toBe(true)
  })

  it('keeps rolling on a fixed repeating task', () => {
    const out = normalizeRepeatMode(
      { ...base, timeframeType: 'fixed' as const },
      { isKeeper: false },
    )
    expect(out).toMatchObject({ timeframeType: 'fixed', rolling: true })
  })

  it('forces rolling off for a child (zero time frame)', () => {
    expect(
      normalizeRepeatMode({ ...base, timeFrame: 0 }, { isKeeper: false })
        .rolling,
    ).toBe(false)
  })

  it('stores one-offs as fluid with rolling off', () => {
    const out = normalizeRepeatMode(
      {
        ...base,
        repeat: 'No Repeat' as const,
        timeframeType: 'fixed' as const,
      },
      { isKeeper: false },
    )
    expect(out).toMatchObject({ timeframeType: 'fluid', rolling: false })
  })

  it('leaves a one-off Keeper fixed', () => {
    const out = normalizeRepeatMode(
      {
        ...base,
        repeat: 'No Repeat' as const,
        timeframeType: 'fixed' as const,
      },
      { isKeeper: true },
    )
    expect(out.timeframeType).toBe('fixed')
  })
})

describe('formatRepeat with Rolling', () => {
  it('appends · rolling', () => {
    expect(
      formatRepeat(
        'Weekly',
        1,
        'week',
        MWF.map(() => false),
        true,
      ),
    ).toBe('weekly · rolling')
    expect(formatRepeat('Custom', 1, 'week', MWF, true)).toBe(
      'weekly: mo, we, fr · rolling',
    )
  })

  it('stays null for one-offs', () => {
    expect(formatRepeat('No Repeat', 1, 'day', MWF, true)).toBeNull()
  })
})
