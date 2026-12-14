import { describe, expect, it } from 'vitest'

import { dueTodayInput, isDueToday, taskToInput } from '../task-input'
import { makeTask } from './_factories'

const SUNDAY_EVENING = new Date(2026, 11, 13, 20, 30)

describe('dueTodayInput', () => {
  it('moves the due date to today in the stored YYYY-M-D form', () => {
    const input = dueTodayInput(makeTask({ due: '2026-12-2' }), SUNDAY_EVENING)
    expect(input.due).toBe('2026-12-13')
  })

  it('pulls a future task back to today', () => {
    const input = dueTodayInput(makeTask({ due: '2027-1-20' }), SUNDAY_EVENING)
    expect(input.due).toBe('2026-12-13')
  })

  it('keeps every other field as the task had it', () => {
    const task = makeTask({
      due: '2026-11-1',
      dueTime: '09:30',
      repeat: 'Weekly',
      timeFrame: 25,
      tags: ['home'],
      subtasks: [{ title: 'one', done: true }],
    })
    const { due: _due, ...rest } = dueTodayInput(task, SUNDAY_EVENING)
    const { due: _orig, ...expected } = taskToInput(task)
    expect(rest).toEqual(expected)
  })
})

describe('isDueToday', () => {
  it('is true only for today', () => {
    expect(isDueToday({ due: '2026-12-13' }, SUNDAY_EVENING)).toBe(true)
    expect(isDueToday({ due: '2026-12-12' }, SUNDAY_EVENING)).toBe(false)
    expect(isDueToday({ due: '2026-12-14' }, SUNDAY_EVENING)).toBe(false)
  })

  it('matches zero-padded stored dates too', () => {
    expect(isDueToday({ due: '2026-01-05' }, new Date(2026, 0, 5, 8))).toBe(
      true,
    )
  })
})
